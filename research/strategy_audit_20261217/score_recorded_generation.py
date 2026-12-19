"""Score separately recorded model responses without making API calls or executing tools."""
import argparse,csv,json,hashlib
from pathlib import Path
ROOT=Path(__file__).resolve().parent
parser=argparse.ArgumentParser()
parser.add_argument("traces",type=Path,help="JSONL with case_id, strategy OR needs_clarification, model, latency_ms and usage")
parser.add_argument("--output",type=Path,required=True)
args=parser.parse_args()
assert hashlib.sha256((ROOT/"ground_truth.json").read_bytes()).hexdigest()==(ROOT/"ground_truth.sha256").read_text().strip()
cases={c["id"]:c for c in json.loads((ROOT/"ground_truth.json").read_text())["cases"]}
seen=set();scores=[]
def canonical(spec):
    # Independent evaluation of the recorded JSON, not production validation.
    out=dict(spec)
    for side in ("buy","sell"):
        raw=out.get(side+"Dsl",out.get(side+"_strategy"))
        out[side+"Dsl"]=json.loads(raw) if isinstance(raw,str) else raw
    if "capital" not in out:out["capital"]=out.get("initial_capital")
    for key,alias in (("startDate","start_date"),("endDate","end_date"),("stopLossType","stop_loss_type")):
        if key not in out:out[key]=out.get(alias)
    if "stopLossPct" not in out:
        value=out.get("stop_loss_pct")
        out["stopLossPct"]=value*100 if isinstance(value,(int,float)) else None
    return out
for line in args.traces.read_text(encoding="utf8").splitlines():
    record=json.loads(line);case_id=record["case_id"]
    if case_id not in cases or case_id in seen:raise ValueError("Unknown or duplicate case")
    seen.add(case_id);case=cases[case_id]
    expected=case["expected"];actual=canonical(record.get("strategy") or {})
    # Names are not constrained in the prompts and are excluded from parameter accuracy.
    fields=[k for k in expected if k!="name"]
    correct=[actual.get(k)==expected[k] for k in fields]
    clarification=record.get("needs_clarification") is True and not record.get("strategy")
    scores.append({"case_id":case_id,"model":record.get("model"),"category":case["category"],
        "parameter_accuracy":None if case["expect_rejection"] else sum(correct)/len(correct),
        "exact_strategy":None if case["expect_rejection"] else all(correct),
        "task_correct":clarification if case["expect_rejection"] else all(correct),
        "latency_ms":record.get("latency_ms"),"input_tokens":(record.get("usage") or {}).get("input_tokens"),
        "output_tokens":(record.get("usage") or {}).get("output_tokens")})
if not scores:raise ValueError("No recorded responses")
args.output.mkdir(parents=True,exist_ok=False)
with (args.output/"scores.csv").open("w",newline="") as f:
    writer=csv.DictWriter(f,fieldnames=list(scores[0]));writer.writeheader();writer.writerows(scores)
(args.output/"coverage.json").write_text(json.dumps({"evaluated":len(scores),"required":40,
    "missing":sorted(set(cases)-seen),"complete":len(scores)==40,
    "source_sha256":hashlib.sha256(args.traces.read_bytes()).hexdigest()},indent=2))
print("Scored recorded responses only; no network calls or trading")
