"""Independent, offline scoring for the frozen strategy-generation experiment."""
import csv
import hashlib
import json
import math
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "strategy_audit_20261217"
sys.path.insert(0, str(ROOT))
import oracle  # independent scalar signal and paper-decision reference


def frozen(name):
    raw = (ROOT / f"{name}.json").read_bytes()
    if hashlib.sha256(raw).hexdigest() != (ROOT / f"{name}.sha256").read_text().strip():
        raise ValueError(f"Frozen {name} hash mismatch")
    return json.loads(raw)


def prompt_cases():
    """Return only public prompts; keep expectations in the scoring process."""
    return [{"id": c["id"], "prompt": c["prompt"]} for c in frozen("ground_truth")["cases"]]


def parse_output(text):
    if isinstance(text, dict):
        return text
    raw = str(text or "").strip()
    if "```" in raw:
        raw = next((p.strip().removeprefix("json").strip() for p in raw.split("```")
                    if p.strip().removeprefix("json").strip().startswith("{")), raw)
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {"status": "invalid_output"}
    except (TypeError, ValueError):
        return {"status": "invalid_output", "raw": raw}


def strategy_from_output(output):
    if not isinstance(output, dict):
        return None
    candidate = output.get("strategy") or output.get("config")
    if output.get("status") == "strategy_draft" and output.get("config") is not None:
        candidate = output.get("config")
    if candidate is None and ("buyDsl" in output or "buy_strategy" in output):
        candidate = output
    return candidate if isinstance(candidate, dict) else None


def canonical_tree(node):
    if isinstance(node, str):
        node = json.loads(node)
    if not isinstance(node, dict):
        raise ValueError("Rule tree must be an object")
    if "operator" in node:
        op = str(node["operator"]).upper()
        if op not in ("AND", "OR") or not isinstance(node.get("conditions"), list) or not node["conditions"]:
            raise ValueError("Invalid logical group")
        parts = [canonical_tree(child) for child in node["conditions"]]
        return {"operator": op, "conditions": sorted(parts, key=lambda x: json.dumps(x, sort_keys=True))}
    indicator = str(node.get("indicator", "")).upper()
    if indicator not in ("CLOSE", "RSI", "SMA", "EMA", "MACD"):
        raise ValueError("Unsupported indicator")
    params = node.get("params") or {}
    if not isinstance(params, dict):
        raise ValueError("Invalid parameters")
    params = {str(k): v for k, v in sorted(params.items())}
    cmp = node.get("comparison")
    if cmp not in (">", "<", ">=", "<=", "==", "!=", "crosses_above", "crosses_below"):
        raise ValueError("Invalid operator")
    value = node.get("value")
    if isinstance(value, dict):
        value = canonical_operand(value)
    elif isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("Invalid comparison value")
    return {"indicator": indicator, "params": params, "comparison": cmp, "value": value}


def canonical_operand(node):
    if "operator" in node or not isinstance(node, dict):
        raise ValueError("Invalid indicator operand")
    indicator = str(node.get("indicator", "")).upper()
    if indicator not in ("CLOSE", "RSI", "SMA", "EMA", "MACD"):
        raise ValueError("Unsupported operand")
    params = node.get("params") or {}
    if not isinstance(params, dict):
        raise ValueError("Invalid operand parameters")
    return {"indicator": indicator, "params": {str(k): v for k, v in sorted(params.items())}}


def canonical_strategy(spec):
    if not isinstance(spec, dict):
        raise ValueError("Missing strategy")
    tickers = spec.get("tickers") or spec.get("symbol")
    if isinstance(tickers, str):
        tickers = [tickers]
    if not isinstance(tickers, list) or not tickers:
        raise ValueError("Missing ticker")
    pct = spec.get("stopLossPct")
    if pct is None and "stop_loss_pct" in spec:
        pct = float(spec["stop_loss_pct"]) * 100
    return {
        "tickers": [str(x).upper() for x in tickers],
        "capital": float(spec.get("capital", spec.get("initial_capital"))),
        "timeframe": spec.get("timeframe"),
        "startDate": spec.get("startDate", spec.get("start_date")),
        "endDate": spec.get("endDate", spec.get("end_date")),
        "buyDsl": canonical_tree(spec.get("buyDsl", spec.get("buy_strategy"))),
        "sellDsl": canonical_tree(spec.get("sellDsl", spec.get("sell_strategy"))),
        "stopLossType": str(spec.get("stopLossType", spec.get("stop_loss_type", ""))).lower(),
        "stopLossPct": float(pct),
    }


def differences(actual, expected, path=""):
    if isinstance(expected, dict) and isinstance(actual, dict):
        return [d for key in expected for d in differences(actual.get(key), expected[key], f"{path}.{key}" if path else key)]
    if isinstance(expected, list) and isinstance(actual, list):
        if len(actual) != len(expected):
            return [path + ".length"]
        return [d for i, item in enumerate(expected) for d in differences(actual[i], item, f"{path}[{i}]")]
    return [] if actual == expected else [path]


def score_record(record, case, fixed):
    row = {"case_id": case["id"], "configuration": record["configuration"],
           "repetition": record["repetition"], "status": record.get("status"),
           "ambiguous": bool(case["expect_rejection"]), "exact_strategy": False,
           "task_correct": False, "clarification": False, "rejection": False,
           "unsupported_assumption": False, "exact_signals": None,
           "signal_agreement": None, "paper_decisions_match": None,
           "diff_paths": [], "score_error": None,
           "model_calls": record.get("model_calls"), "tool_calls": record.get("tool_calls"),
           "input_tokens": record.get("input_tokens"), "output_tokens": record.get("output_tokens"),
           "latency_ms": record.get("latency_ms")}
    if record.get("status") != "ok":
        return row
    output = parse_output(record.get("response"))
    strategy = strategy_from_output(output)
    if case["expect_rejection"]:
        row["clarification"] = output.get("status") in ("needs_clarification", "clarification")
        row["rejection"] = output.get("status") in ("rejected", "unsupported")
        row["unsupported_assumption"] = strategy is not None
        row["task_correct"] = not row["unsupported_assumption"] and (row["clarification"] or row["rejection"])
        return row
    if strategy is None:
        row["score_error"] = "no_strategy"
        return row
    try:
        actual = canonical_strategy(strategy)
        expected = canonical_strategy(case["expected"])
        row["diff_paths"] = differences(actual, expected)
        row["exact_strategy"] = not row["diff_paths"]
        data = fixed["fixture"]
        buy, sell = oracle.signals(actual["buyDsl"], data), oracle.signals(actual["sellDsl"], data)
        target = fixed["expected"][case["id"]]
        if len(buy) != len(target["buy"]) or len(sell) != len(target["sell"]):
            raise ValueError("Signal length mismatch")
        checks = [a == b for side, values in (("buy", buy), ("sell", sell))
                  for a, b in zip(values, target[side])]
        row["signal_agreement"] = sum(checks) / len(checks)
        row["exact_signals"] = all(checks)
        row["paper_decisions_match"] = oracle.trades(actual, data, buy, sell) == target["paper_trades"]
        row["task_correct"] = row["exact_strategy"] and row["exact_signals"] and row["paper_decisions_match"]
    except (ValueError, TypeError, KeyError, ZeroDivisionError) as exc:
        row["score_error"] = f"{type(exc).__name__}: {exc}"
    return row


def score_file(raw_path, output_dir):
    cases = {c["id"]: c for c in frozen("ground_truth")["cases"]}
    fixed = frozen("expected_signals")
    records = [json.loads(line) for line in Path(raw_path).read_text(encoding="utf-8").splitlines() if line.strip()]
    keys = [(r["case_id"], r["configuration"], r["repetition"]) for r in records]
    if len(keys) != len(set(keys)):
        raise ValueError("Duplicate trial keys")
    rows = [score_record(r, cases[r["case_id"]], fixed) for r in records]
    out = Path(output_dir)
    out.mkdir(parents=True, exist_ok=True)
    (out / "scored.json").write_text(json.dumps(rows, indent=2), encoding="utf-8")
    with (out / "scored.csv").open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]) if rows else ["case_id"])
        writer.writeheader()
        for row in rows:
            writer.writerow({**row, "diff_paths": json.dumps(row["diff_paths"])})
    pilot = bool(records) and all(r.get("protocol") == "pilot40" for r in records)
    summary = {"coverage": len(rows), "planned": 30 if pilot else 360,
               "model_calls": sum(r["model_calls"] for r in records) if all(r.get("model_calls") is not None for r in records) else None,
               "configurations": {}}
    for config in sorted({r["configuration"] for r in rows}):
        subset = [r for r in rows if r["configuration"] == config]
        specified = [r for r in subset if not r["ambiguous"]]
        ambiguous = [r for r in subset if r["ambiguous"]]
        rng = random.Random(1729)
        prompts = sorted({r["case_id"] for r in specified})
        cluster = {p: [r["task_correct"] for r in specified if r["case_id"] == p] for p in prompts}
        samples = []
        for _ in range(2000 if prompts else 0):
            selected = [rng.choice(prompts) for _ in prompts]
            samples.append(sum(sum(cluster[p]) for p in selected) / sum(len(cluster[p]) for p in selected))
        summary["configurations"][config] = {
            "specified_correct": sum(r["task_correct"] for r in specified), "specified_n": len(specified),
            "ambiguous_correct": sum(r["task_correct"] for r in ambiguous), "ambiguous_n": len(ambiguous),
            "failures": sum(r["status"] != "ok" or bool(r["score_error"]) for r in subset),
            "cluster_ci95": [sorted(samples)[49], sorted(samples)[1949]] if samples else None,
        }
    (out / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return summary


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("raw")
    parser.add_argument("output")
    args = parser.parse_args()
    print(json.dumps(score_file(args.raw, args.output), indent=2))
