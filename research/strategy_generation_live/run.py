"""Isolated, resumable live strategy-generation experiment. No trading services are called."""
import argparse
import datetime as dt
import json
import os
import sys
import time
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from score import parse_output, prompt_cases, score_file, strategy_from_output

AEGIS = HERE.parents[1] / "Aegis"
sys.path.insert(0, str(AEGIS))

MODEL = "gemini-3.5-flash-lite"
CONTEXT = ("Research fixture defaults: startDate=2026-01-01, endDate=2026-10-07, "
           "initial_capital=100000 INR, timeframe=1D, stopLossPct=0 and stop_loss_type=none "
           "when unspecified. Return JSON. For missing essential rules, ask for clarification; "
           "for invalid/unsupported requests, reject. Never invent a rule, ticker or period.")
SCHEMA = ("Return only JSON. Success: {\"status\":\"strategy_draft\",\"strategy\":{\"name\":\"...\","
          "\"tickers\":[\"TCS.NS\"],\"capital\":100000,\"timeframe\":\"1D\","
          "\"startDate\":\"2026-01-01\",\"endDate\":\"2026-10-07\","
          "\"buyDsl\":{\"operator\":\"AND\",\"conditions\":[]},"
          "\"sellDsl\":{\"operator\":\"AND\",\"conditions\":[]},"
          "\"stopLossType\":\"none\",\"stopLossPct\":0}}. "
          "Otherwise {\"status\":\"needs_clarification\"|\"rejected\",\"reason\":\"...\"}. "
          "Rules support RSI, EMA, SMA, MACD, CLOSE; comparisons >,<,>=,<=,==,!=,crosses_above,crosses_below; "
          "nested AND/OR; indicator operands as objects; stop loss in percentage points.")


def content(message):
    value = message.content
    return " ".join(str(x.get("text", "")) if isinstance(x, dict) else str(x) for x in value) if isinstance(value, list) else str(value)


def usage(message):
    data = getattr(message, "usage_metadata", None) or {}
    return data.get("input_tokens"), data.get("output_tokens")


class Meter:
    last_call_at = 0.0
    calls_today = 0
    daily_cap = 0
    min_gap = 0

    def __init__(self, max_calls):
        self.max_calls = max_calls
        self.calls = []
        self.tools = []

    def invoke(self, llm, messages):
        if len(self.calls) >= self.max_calls:
            raise RuntimeError("per_trial_model_call_budget_exceeded")
        if Meter.calls_today >= Meter.daily_cap:
            raise RuntimeError("daily_model_call_cap_exceeded")
        wait = Meter.min_gap - (time.monotonic() - Meter.last_call_at)
        if wait > 0:
            time.sleep(wait)
        start = time.monotonic()
        Meter.last_call_at = start
        Meter.calls_today += 1
        event = {"messages": [{"role": m.type, "content": m.content} for m in messages],
                 "started_at": dt.datetime.now(dt.timezone.utc).isoformat()}
        self.calls.append(event)
        try:
            result = llm.invoke(messages)
            event.update(response=content(result), usage=dict(zip(("input_tokens", "output_tokens"), usage(result))),
                         tool_calls=getattr(result, "tool_calls", []), response_metadata=getattr(result, "response_metadata", {}))
            return result
        except Exception as exc:
            event["error"] = f"{type(exc).__name__}: {exc}"
            raise
        finally:
            event["latency_ms"] = round((time.monotonic() - start) * 1000)


def common_messages(prompt):
    from langchain_core.messages import HumanMessage, SystemMessage
    return [SystemMessage(content=CONTEXT + "\n" + SCHEMA), HumanMessage(content=prompt)]


def standalone(prompt, meter, llm):
    return content(meter.invoke(llm, common_messages(prompt)))


def single_agent(prompt, meter, llm):
    from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
    from langchain_core.tools import tool
    from tools.strategy_config import studio_config, validated_rules

    @tool
    def generate_strategy(description: str) -> str:
        """Draft a strategy JSON from the user's description. Never access external data."""
        event = {"name": "generate_strategy", "args": {"description": description}}
        meter.tools.append(event)
        result = meter.invoke(llm, common_messages(description))
        event["response"] = content(result)
        return event["response"]

    @tool
    def validate_strategy(strategy_json: str) -> str:
        """Validate a generated strategy JSON with Studio's deterministic DSL checks."""
        event = {"name": "validate_strategy", "args": {"strategy_json": strategy_json}}
        meter.tools.append(event)
        try:
            data = json.loads(strategy_json)
            candidate = data.get("strategy", data)
            for side in ("buy", "sell"):
                validated_rules(candidate.get(side + "Dsl") or candidate.get(side + "_strategy"))
            event["response"] = json.dumps({"valid": True, "strategy": studio_config(candidate)})
        except Exception as exc:
            event["response"] = json.dumps({"valid": False, "error": str(exc)})
        return event["response"]

    tools = {x.name: x for x in (generate_strategy, validate_strategy)}
    bound = llm.bind_tools(list(tools.values()))
    messages = common_messages(prompt)
    messages[0].content += " Use generation and validation tools; return the validated result."
    for _ in range(4):
        reply = meter.invoke(bound, messages)
        calls = getattr(reply, "tool_calls", [])
        messages.append(reply)
        if not calls:
            return content(reply)
        for call in calls:
            if call["name"] not in tools:
                raise ValueError("Unapproved tool")
            result = tools[call["name"]].invoke(call["args"])
            messages.append(ToolMessage(content=result, tool_call_id=call["id"]))
    raise RuntimeError("tool_turn_budget_exceeded")


def adaptive(prompt, meter, model):
    from langchain_core.messages import HumanMessage
    from graphs.adaptive_router import route_entry
    from graphs.builder import build_graph
    from models import llm_factory
    from tools import strategy_tools

    # The actual Adaptive graph routes explicit draft requests to studio_read.
    # Any different route aborts before it can touch account, market or orders.
    request = "Create a strategy: " + CONTEXT + "\n" + prompt
    state = {"user_id": "research-isolated", "messages": [HumanMessage(content=request)], "model": model}
    if route_entry(state) != "studio_read":
        raise RuntimeError("adaptive_route_not_studio_read")

    original_factory = llm_factory.get_llm
    original_saved = strategy_tools._fetch_all_saved_strategies
    original_mongo = strategy_tools._mongo_client

    class MeteredLLM:
        def __init__(self, base):
            self.base = base
        def invoke(self, messages, *args, **kwargs):
            return meter.invoke(self.base, messages)

    def fixed_factory(temperature=0, model=None):
        if temperature != 0 or (model and model != MODEL):
            raise RuntimeError("model_settings_mismatch")
        return MeteredLLM(original_factory(temperature=0, model=MODEL))

    llm_factory.get_llm = fixed_factory
    strategy_tools._fetch_all_saved_strategies = lambda config: []
    strategy_tools._mongo_client = lambda: (_ for _ in ()).throw(RuntimeError("database_disabled"))
    try:
        graph = build_graph(adaptive=True)
        result = graph.invoke(state, config={"configurable": {"thread_id": str(uuid.uuid4()), "uid": "research-isolated", "model": model}})
        response = content(result["messages"][-1])
        meter.tools.append({"name": "prepare_strategy_draft", "route": "studio_read", "response": response})
        return response
    finally:
        llm_factory.get_llm = original_factory
        strategy_tools._fetch_all_saved_strategies = original_saved
        strategy_tools._mongo_client = original_mongo


def trial(case, config, repetition, max_calls):
    from models.llm_factory import get_llm
    meter = Meter(max_calls)
    start = time.monotonic()
    record = {"case_id": case["id"], "configuration": config, "repetition": repetition,
              "model_requested": MODEL, "temperature": 0, "prompt": case["prompt"],
              "started_at": dt.datetime.now(dt.timezone.utc).isoformat(), "status": "ok"}
    try:
        llm = get_llm(temperature=0, model=MODEL) if config != "C" else None
        if config == "A":
            record["response"] = standalone(case["prompt"], meter, llm)
        elif config == "B":
            record["response"] = single_agent(case["prompt"], meter, llm)
        else:
            record["response"] = adaptive(case["prompt"], meter, MODEL)
    except Exception as exc:
        record.update(status="error", error=f"{type(exc).__name__}: {exc}", response=None)
    if any("429" in c.get("error", "") or "rate limit" in c.get("error", "").lower() for c in meter.calls):
        record.update(status="rate_limited", error="Provider rate limit; inspect model trace")
    record.update(model_calls=len(meter.calls), tool_calls=len(meter.tools), model_trace=meter.calls,
                  tool_trace=meter.tools, input_tokens=sum(c.get("usage", {}).get("input_tokens") or 0 for c in meter.calls)
                  if all(c.get("usage", {}).get("input_tokens") is not None for c in meter.calls) else None,
                  output_tokens=sum(c.get("usage", {}).get("output_tokens") or 0 for c in meter.calls)
                  if all(c.get("usage", {}).get("output_tokens") is not None for c in meter.calls) else None,
                  latency_ms=round((time.monotonic() - start) * 1000), retries=0,
                  generated_strategy=strategy_from_output(parse_output(record.get("response"))),
                  orchestration_route="studio_read" if config == "C" else ("tool_agent" if config == "B" else "standalone"))
    return record


def append_record(path, record):
    with path.open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(record, ensure_ascii=False, default=str) + "\n")
        stream.flush()
        os.fsync(stream.fileno())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=HERE / "results")
    parser.add_argument("--live", action="store_true", help="Explicitly enable real model calls")
    parser.add_argument("--max-new-trials", type=int, default=0)
    parser.add_argument("--min-call-gap", type=float, default=30)
    parser.add_argument("--daily-call-cap", type=int, default=100)
    parser.add_argument("--max-calls-per-trial", type=int, default=5)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    raw = args.output / "trials.jsonl"
    prior = [json.loads(x) for x in raw.read_text(encoding="utf-8").splitlines() if x] if raw.exists() else []
    done = {(x["case_id"], x["configuration"], x["repetition"]) for x in prior}
    planned = [(case, config, rep) for rep in range(1, 4) for case in prompt_cases() for config in "ABC"]
    print(json.dumps({"planned": len(planned), "completed": len(done), "remaining": len(planned)-len(done),
                      "model": MODEL, "live_enabled": args.live, "max_new_trials": args.max_new_trials}, indent=2))
    if not args.live or args.max_new_trials <= 0:
        return
    count = 0
    day = dt.datetime.now(dt.timezone.utc).date()
    Meter.calls_today = sum(x.get("model_calls", 0) for x in prior if x.get("started_at", "").startswith(str(day)))
    Meter.daily_cap = args.daily_call_cap
    Meter.min_gap = args.min_call_gap
    for case, config, rep in planned:
        if (case["id"], config, rep) in done or count >= args.max_new_trials:
            continue
        if Meter.calls_today >= args.daily_call_cap:
            print("Daily model-call cap reached; resume later.")
            break
        result = trial(case, config, rep, args.max_calls_per_trial)
        append_record(raw, result)
        count += 1
        print(f"{case['id']} {config} rep={rep}: {result['status']} calls={result['model_calls']}", flush=True)
        if result["status"] == "rate_limited":
            print("Rate limit reached; checkpoint saved. Resume after quota reset.")
            break
    score_file(raw, args.output)


if __name__ == "__main__":
    main()
