"""Offline companion tables for the paired pilot, preserving the original scores."""
import csv
import json
from collections import Counter
from pathlib import Path
from statistics import median

from score import canonical_strategy, frozen, oracle

out = Path(__file__).resolve().parent / "results" / "pilot40"
rows = json.loads((out / "scored.json").read_text(encoding="utf8"))
records = [json.loads(s) for s in (out / "trials.jsonl").read_text(encoding="utf8").splitlines()]
summary = json.loads((out / "summary.json").read_text(encoding="utf8"))
fixed = frozen("expected_signals")
assert len(records) == len(rows) == 30
ids = sorted(i for r in records for i in r["request_ids"])
assert ids == list(range(1, len(ids)+1)) and len(ids) <= 40
responses = [json.loads((out / f"request-{i:02}.response").read_text(encoding="utf8")) for i in ids]
versions = Counter(r.get("modelVersion", "missing") for r in responses)
assert len({r["case_id"] for r in rows}) == 10
details = []
for r, s in zip(records, rows):
    k = s["case_id"]
    assert (r["case_id"], r["configuration"]) == (k, s["configuration"])
    if s["exact_signals"] is None:
        continue
    config = canonical_strategy(r["generated_strategy"])
    data = fixed["fixture"]
    expected = fixed["expected"][k]
    buy, sell = [oracle.signals(config[side], data) for side in ("buyDsl", "sellDsl")]
    trades = oracle.trades(config, data, buy, sell)
    assert (buy == expected["buy"] and sell == expected["sell"]) == s["exact_signals"]
    assert (trades == expected["paper_trades"]) == s["paper_decisions_match"]
    details.append(dict(case=k, arm=r["configuration"], buy=buy, sell=sell, trades=trades))
(out / "executions.json").write_text(json.dumps(details), encoding="utf8")

def total(items):
    return sum(items) if None not in items else None

table = []
for a in "ABC":
    arm = [r for r in rows if r["configuration"] == a]
    ex = [r for r in arm if not r["ambiguous"]]
    amb = [r for r in arm if r["ambiguous"]]
    assert len(ex) == 8 and len(amb) == 2
    ci = summary["configurations"][a]["cluster_ci95"]
    table.append(dict(arm=a, calls=sum(r["model_calls"] for r in arm),
        tools=sum(r["tool_calls"] for r in arm),
        executable_n=len(ex), evaluated=sum(r["exact_signals"] is not None for r in ex),
        strict=sum(r["task_correct"] for r in ex), lower=ci[0], upper=ci[1],
        signals=sum(r["exact_signals"] is True for r in ex),
        decisions=sum(r["paper_decisions_match"] is True for r in ex),
        ambiguity_n=len(amb), handled=sum(r["task_correct"] for r in amb),
        clarified=sum(r["clarification"] for r in amb), rejected=sum(r["rejection"] for r in amb),
        assumed=sum(r["unsupported_assumption"] for r in amb),
        input_tokens=total([r["input_tokens"] for r in arm]),
        output_tokens=total([r["output_tokens"] for r in arm]),
        median_request_ms=median(c["latency_ms"] for r in records if r["configuration"] == a for c in r["model_trace"])))
with (out / "pilot.csv").open("w", newline="", encoding="utf8") as f:
    writer = csv.DictWriter(f, fieldnames=list(table[0]))
    writer.writeheader()
    writer.writerows(table)
result = dict(versions=versions, reported_tokens=sum(r.get("usageMetadata",{}).get("totalTokenCount",0) for r in responses),
              missing_usage=sum("usageMetadata" not in r for r in responses), arms=table)
(out / "pilot.json").write_text(json.dumps(result,indent=2),encoding="utf8")
print(result)
