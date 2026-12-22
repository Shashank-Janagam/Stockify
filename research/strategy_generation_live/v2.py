"""Paired pilot. Single-attempt Gemini transport, persistent 40-request ceiling."""
import argparse
import json
import os
import time
from unittest.mock import patch

import requests
from dotenv import dotenv_values
from langchain_core.messages import AIMessage, HumanMessage
from run import (AEGIS, HERE, MODEL, Meter, append_record, common_messages,
                 content, prompt_cases, trial)
from score import parse_output, strategy_from_output

IDS = "S02 S07 S11 S15 S19 S23 S27 S30 S34 S36".split()
NEW = {
"H1":"INFY daily: buy RSI(9) below 32, sell above 67; capital 75000, no stop.",
"H2":"WIPRO: buy close below 94, sell above 106; 75 bps trailing stop; capital 80000; 2026-02-01 through 2026-08-31.",
"H3":"SBIN daily: buy MACD histogram above zero, sell below zero, 8/22/6, capital 60000.",
"H4":"ITC: combine price and EMA rules using NAND."
}
IDS += list(NEW)
OUT = HERE / "results" / "v2"
LIMIT = 60


class Gemini:
    def __init__(self, key, directory):
        self.key = key
        self.directory = directory
        self.attempts = []

    def invoke(self, messages):
        for attempt in range(2):
            before = len(self.attempts)
            try:
                result = self.send(messages)
                self.events.append([self.attempts[-1],attempt,None])
                return result
            except (RuntimeError, requests.Timeout, requests.ConnectionError) as exc:
                if before == len(self.attempts):
                    raise
                self.events.append([self.attempts[-1],attempt,str(exc)])
                if attempt or (isinstance(exc, RuntimeError) and str(exc).split()[-1] not in ("500","502","503","504")) or self.attempts[-1] >= self.ceiling:
                    raise
                time.sleep(15)

    def send(self, messages):
        # Exclusive reservation before each POST survives crashes and resumes.
        for i in range(1, self.ceiling + 1):
            path = self.directory / f"request-{i:02}.json"
            try:
                with path.open("x", encoding="utf8") as f:
                    json.dump(self.identity, f)
                    f.flush()
                    os.fsync(f.fileno())
                break
            except FileExistsError:
                continue
        else:
            raise RuntimeError("Combined request cap reached")
        self.attempts.append(i)
        body = {"contents": [], "generationConfig": {"temperature": 0, "maxOutputTokens": 4096}}
        for msg in messages:
            parts = [{"text": content(msg)}]
            if msg.type == "system":
                body["systemInstruction"] = {"parts": parts}
            else:
                body["contents"].append({"role": "model" if msg.type == "ai" else "user", "parts": parts})
        response = requests.post(
            f"https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent",
            headers={"x-goog-api-key": self.key}, json=body, timeout=(10, 90), allow_redirects=False)
        path.with_suffix(".response").write_text(response.text.replace(self.key, "[redacted]"), encoding="utf8")
        if response.status_code != 200:
            raise RuntimeError(f"Gemini HTTP {response.status_code}")
        data = response.json()
        candidate = data["candidates"][0]
        text = "".join(p.get("text", "") for p in candidate.get("content", {}).get("parts", []) if not p.get("thought"))
        usage = data.get("usageMetadata", {})
        counts = [usage.get(k) for k in ("promptTokenCount", "candidatesTokenCount", "totalTokenCount")]
        return AIMessage(content=text, response_metadata={"model_version": data.get("modelVersion"),
                         "finish": candidate.get("finishReason"), "usage": usage},
                         usage_metadata=dict(zip(("input_tokens", "output_tokens", "total_tokens"), counts))
                         if None not in counts else None)


def agent(prompt, meter, llm):
    from tools.strategy_config import studio_config
    from langchain_core.tools import tool

    @tool
    def generate(description: str) -> str:
        """Generate a strategy from the task."""
        return content(meter.invoke(llm, common_messages(description)))

    @tool
    def validate(payload: str) -> str:
        """Check the proposed strategy with Studio."""
        try:
            return json.dumps({"config": studio_config(strategy_from_output(parse_output(payload)))})
        except Exception as exc:
            return json.dumps({"error": str(exc)})

    def call(fn, args):
        event = {"name": fn.name, "args": args}
        meter.tools.append(event)
        event["response"] = fn.invoke(args)
        return event["response"]

    draft = call(generate, {"description": prompt})
    feedback = call(validate, {"payload": draft})
    messages = common_messages(prompt) + [AIMessage(content=draft), HumanMessage(content=
        "Studio validation: " + feedback + ". Review against the original request. "
        "Return final JSON, preserving justified clarification or rejection.")]
    final = content(meter.invoke(llm, messages))
    if strategy_from_output(parse_output(final)):
        checked = json.loads(call(validate, {"payload": final}))
        if "error" in checked:
            return json.dumps({"status": "invalid_output", **checked})
        return json.dumps(checked)
    return final


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--free-key", choices=[f"GEMINI_API_KEY{i}" for i in range(1, 5)])
    parser.add_argument("--gap", type=float, default=31)
    args = parser.parse_args()
    cases = {c["id"]: c for c in prompt_cases()}
    cases.update({k:dict(id=k,prompt=v) for k,v in NEW.items()})
    plan = [(cases[k], a) for i, k in enumerate(IDS) for a in ("ABC", "BCA", "CAB")[i % 3]]
    print("42 trials, maximum 60 requests", IDS, flush=True)
    if not args.free_key:
        return
    from models import llm_factory
    import run
    run.SCHEMA += ' Each condition uses indicator, params, comparison, value. Indicator operands use indicator and params. MACD params are fast, slow, signal and column (macd, macd_signal or macd_hist). Use period for RSI, EMA and SMA. CLOSE params are empty. Preserve dates and units. 100 bps equals 1%.'
    key = dotenv_values(AEGIS / ".env")[args.free_key]
    if not key or not 0 < args.gap < 3600:
        raise ValueError("Check key alias or gap")
    OUT.mkdir(parents=True, exist_ok=True)
    raw = OUT / "trials.jsonl"
    past = [json.loads(line) for line in raw.read_text(encoding="utf8").splitlines()] if raw.exists() else []
    done = {(r["case_id"], r["configuration"]) for r in past}
    client = Gemini(key, OUT)
    Meter.min_gap = args.gap
    Meter.daily_cap = LIMIT
    Meter.calls_today = len(list(OUT.glob("request-*.json")))
    if Meter.calls_today:
        Meter.last_call_at = time.monotonic()
    os.environ["LANGCHAIN_TRACING_V2"] = os.environ["LANGSMITH_TRACING"] = "false"
    with patch.object(llm_factory, "get_llm", lambda **kw: client), patch.object(run, "single_agent", agent):
        for case, arm in plan:
            identity = (case["id"], arm)
            if identity in done:
                continue
            if Meter.calls_today + (2 if arm == "B" else 1) > LIMIT:
                break
            future = sum(2 if a=="B" else 1 for c,a in plan if (c["id"],a) not in done and (c["id"],a)!=identity)
            client.ceiling = LIMIT - future
            client.events = []
            client.identity = identity
            client.attempts = []
            row = trial(case, arm, 1, 2)
            errors = [c["error"] for c in row["model_trace"] if "error" in c]
            if errors and row["status"] == "ok":
                row.update(status="error", error=errors[0])
            row.update(request_ids=client.attempts, model_calls=len(client.attempts), protocol="v2", attempts=client.events, retries=sum(e[1] for e in client.events))
            done.add(identity)
            Meter.calls_today = len(list(OUT.glob("request-*.json")))
            append_record(raw, row)
            print(identity, row["status"], Meter.calls_today, flush=True)
            if any("429" in e or "403" in e or "401" in e for e in errors):
                break

if __name__=="__main__": main()
