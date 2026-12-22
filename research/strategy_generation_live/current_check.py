"""Offline execution only. Frozen expectations are verified, never regenerated."""
import ast,asyncio,contextlib,copy,csv,hashlib,io,json,os,socket,statistics,sys,time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT=Path(__file__).resolve().parent.parent/"strategy_audit_20261217"
REPO=ROOT.parents[1]
sys.path[:0]=[str(REPO/"Aegis"),str(REPO/"AutoTrading")]
import pandas as pd
import tiktoken
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

def frozen(name):
    raw=(ROOT/(name+".json")).read_bytes()
    assert hashlib.sha256(raw).hexdigest()==(ROOT/(name+".sha256")).read_text().strip()
    return json.loads(raw)
manifest=frozen("ground_truth")
fixture=frozen("expected_signals")
OUT=Path(__file__).resolve().parent/(sys.argv[sys.argv.index("--output")+1] if "--output" in sys.argv else "current_run")
if OUT.exists() and any(OUT.glob("S??.json")):
    raise SystemExit("Choose a new --output directory to preserve existing raw traces")
OUT.mkdir(exist_ok=True)
files=["Aegis/tools/strategy_tools.py","Aegis/tools/strategy_config.py","Aegis/graphs/strategy_read.py",
       "Aegis/agents/base.py","AutoTrading/backtest.py","AutoTrading/live.py",
       "AutoTrading/indicator_engine/dsl/evaluator.py","AutoTrading/indicator_engine/registry.py",
       "AutoTrading/indicator_engine/indicators/rsi.py"]
(OUT/"source_hashes.json").write_text(json.dumps({f:hashlib.sha256(((REPO/f)).read_bytes()).hexdigest() for f in files},indent=2))
rows=[]
enc=tiktoken.get_encoding("cl100k_base")
frame=pd.DataFrame(fixture["fixture"],index=pd.date_range("2026-01-01",periods=280,freq="D"))
download=frame.rename(columns={c:c.capitalize() for c in frame.columns})
# Extract the actual paper decision block without importing live.py or opening its connections.
tree=ast.parse((REPO/"AutoTrading/live.py").read_text(encoding="utf8"))
block=None
for node in ast.walk(tree):
    if isinstance(node,ast.Try) and node.body and isinstance(node.body[0],ast.Assign):
        if any(isinstance(t,ast.Name) and t.id=="trade_executed" for t in node.body[0].targets):
            end=next(i for i,n in enumerate(node.body) if isinstance(n,ast.Assign) and
                     any(isinstance(t,ast.Name) and t.id=="payload" for t in n.targets))
            import math
            async def paper_order(session,side,qty,reason):
                if not qty:
                    return None
                sign = 1 if side=="BUY" else -1
                session.shares_held += sign*qty
                session.current_capital -= sign*qty*session.price
                session.buy_price=session.highest_price=session.price if sign>0 else 0
                return dict(side=side,qty=qty)
            lines=ast.unparse(ast.Module(body=node.body[:end],type_ignores=[]))
            import textwrap
            exec("async def decide(session,latest_buy,latest_sell,tick_price,sl_pct,sl_type):\n    for once in [1]:\n"+textwrap.indent(lines,"        ")+"\n        return trade_executed",globals())
            block=decide
assert block

def paper(spec,buy,sell):
    async def run():
        session=SimpleNamespace(current_capital=spec["capital"],allocated_capital=spec["capital"],
            shares_held=0,buy_price=0.,highest_price=0.,product_type="Delivery",
            order_lock=asyncio.Lock(),pending=False,session_ended=False)
        result=[]
        for i,price in enumerate(frame.close):
            session.price=price
            event=await block(session,buy[i],sell[i],price,spec["stopLossPct"]/100,spec["stopLossType"])
            if event:result.append([i,event["side"],event["qty"]])
        return result
    return asyncio.run(run())

class Request:
    def __init__(self,payload):self.payload=payload
    async def json(self):return self.payload

def evaluate_case(case,backtest,validate,DSL,Eval):
    spec=case["expected"];oracle=fixture["expected"][case["id"]]
    trace={"case":case,"expectation":oracle,"llm_calls":0,"provider_tokens":None}
    row={"id":case["id"],"category":case["category"],"expect_rejection":case["expect_rejection"],
         "generation_correctness":"not_measured","parameter_accuracy":"not_measured","provider_tokens":None}
    start=time.perf_counter()
    try:
        checked=validate(copy.deepcopy(spec))
        row["validator_accepts"]=True
        trace["validated"]=checked
        row["validator_contract_pass"]=not case["expect_rejection"]
    except Exception as ex:
        row["validator_accepts"]=False
        row["validator_contract_pass"]=case["expect_rejection"] or False
        trace["validation_error"]={"type":type(ex).__name__,"message":str(ex)}
    normalized={}
    try:
        for side in ("buy","sell"):
            normalized[side]=backtest.normalize_condition_tree(copy.deepcopy(spec[side+"Dsl"]),
                                backtest.DEFAULT_BUY_STRATEGY if side=="buy" else backtest.DEFAULT_SELL_STRATEGY)
    except Exception as ex:
        trace["normalization_error"]={"type":type(ex).__name__,"message":str(ex)}
    trace["normalized"]=normalized
    row["normalization_preserves_rules"]=("normalization_error" in trace or
        all(normalized.get(s)==spec[s+"Dsl"] for s in ("buy","sell")))
    actual={}
    try:
        for side in ("buy","sell"):
            actual[side]=Eval().evaluate(DSL(**normalized[side]),frame)["signal"].fillna(False).astype(bool).tolist()
        trace["actual_signals"]=actual
        if not case["expect_rejection"]:
            agreements=[a==b for side in ("buy","sell") for a,b in zip(actual[side],oracle[side])]
            row["signal_agreement"]=sum(agreements)/len(agreements)
            row["exact_signal_match"]=all(agreements)
            trace["signal_mismatches"]={s:[i for i,(a,b) in enumerate(zip(actual[s],oracle[s])) if a!=b] for s in ("buy","sell")}
            executed=paper(spec,actual["buy"],actual["sell"])
            # Isolate paper decisions from differences in indicator calculation as well.
            decisions=paper(spec,oracle["buy"],oracle["sell"])
            trace.update(paper_actual=executed,paper_with_oracle_signals=decisions)
            row["paper_decision_match"]=decisions==oracle["paper_trades"]
            row["paper_end_to_end_match"]=executed==oracle["paper_trades"]
    except Exception as ex:
        trace["signal_error"]={"type":type(ex).__name__,"message":str(ex)}
        row["signal_error"]=True
    payload=dict(ticker="TCS.NS",buy_strategy=spec["buyDsl"],sell_strategy=spec["sellDsl"],
                 initial_capital=spec["capital"],start_date=spec["startDate"],end_date=spec["endDate"],
                 timeframe=spec["timeframe"],stopLossPct=spec["stopLossPct"],stopLossType=spec["stopLossType"])
    # Direct engine input intentionally uses the documented camel-case Studio fields.
    with patch.object(backtest.yf,"download",return_value=download.copy()):
        bt_start=time.perf_counter()
        with contextlib.redirect_stdout(io.StringIO()) as log:
            result=asyncio.run(backtest.evaluate_strategy(Request(payload)))
        row["backtest_ms"]=(time.perf_counter()-bt_start)*1000
    trace["backtest"]=result;trace["backtest_stdout"]=log.getvalue()
    row["backtest_success"]=result.get("success") is True
    row["backtest_contract_pass"]=(not row["backtest_success"]) if case["expect_rejection"] else (
        row["backtest_success"] and len(result.get("stock_reports",[]))==1)
    row["offline_ms"]=(time.perf_counter()-start)*1000
    row["prompt_content_tokens"]=len(enc.encode(case["prompt"]))
    row["expected_spec_tokens"]=len(enc.encode(json.dumps(spec,separators=(",",":"))))
    trace["metrics"]=row
    (OUT/(case["id"]+".json")).write_text(json.dumps(trace,indent=2,default=str),encoding="utf8")
    return row

import requests
with patch.object(socket,"create_connection",side_effect=AssertionError("Network disabled during audit")), \
        patch.object(requests.sessions.Session,"request",side_effect=AssertionError("HTTP disabled during audit")):
    import backtest
    from indicator_engine.dsl import DSLEvaluator,LogicalCondition
    from tools.strategy_config import studio_config
    for case in manifest["cases"]:
        rows.append(evaluate_case(case,backtest,studio_config,LogicalCondition,DSLEvaluator))
    # Empty-data sentinel, outside the 40 frozen cases and excluded from headline scores.
    with patch.object(backtest.yf,"download",return_value=pd.DataFrame()),contextlib.redirect_stdout(io.StringIO()):
        empty=asyncio.run(backtest.evaluate_strategy(Request({"ticker":"TCS.NS","initial_capital":100000})))
    (OUT/"empty_data_probe.json").write_text(json.dumps(empty,indent=2))
keys=list(dict.fromkeys(k for row in rows for k in row))
with (OUT/"comparison.csv").open("w",newline="") as f:
    writer=csv.DictWriter(f,fieldnames=keys);writer.writeheader();writer.writerows(rows)
valid=[r for r in rows if not r["expect_rejection"]]
summary={"cases":40,"executable_ground_truth":len(valid),"ambiguity_cases":40-len(valid),
    "validator_contract_pass":sum(r["validator_contract_pass"] for r in rows),
    "backtest_contract_pass":sum(r["backtest_contract_pass"] for r in rows),
    "normalization_changed_rules":sum(not r["normalization_preserves_rules"] for r in rows),
    "exact_signal_matches":sum(r.get("exact_signal_match",False) for r in valid),
    "mean_signal_agreement":statistics.mean(r.get("signal_agreement",0) for r in valid),
    "paper_decision_matches_with_oracle_signals":sum(r.get("paper_decision_match",False) for r in valid),
    "paper_end_to_end_matches":sum(r.get("paper_end_to_end_match",False) for r in valid),
    "median_offline_ms":statistics.median(r["offline_ms"] for r in rows),
    "p95_offline_ms":sorted(r["offline_ms"] for r in rows)[37],
    "llm_calls":0,"provider_tokens":None,"live_generation_accuracy":None}
(OUT/"summary.json").write_text(json.dumps(summary,indent=2))
categories=list(dict.fromkeys(r["category"] for r in rows))
table=[]
for c in categories:
    subset=[r for r in rows if r["category"]==c]
    table.append({"category":c,"n":len(subset),
        "validation":sum(r["validator_contract_pass"] for r in subset),
        "backtest":sum(r["backtest_contract_pass"] for r in subset),
        "exact_signals":sum(r.get("exact_signal_match",False) for r in subset),
        "paper_decision":sum(r.get("paper_decision_match",False) for r in subset)})
(OUT/"by_category.json").write_text(json.dumps(table,indent=2))
fig,axes=plt.subplots(1,2,figsize=(12,4.5))
x=range(len(table))
axes[0].bar([i-.18 for i in x],[r["validation"]/r["n"] for r in table],.36,label="Validation contract")
axes[0].bar([i+.18 for i in x],[r["backtest"]/r["n"] for r in table],.36,label="Backtest contract")
axes[0].set_xticks(list(x),[r["category"] for r in table],rotation=30,ha="right")
axes[0].set_ylim(0,1.1);axes[0].legend(fontsize=8);axes[0].set_ylabel("Fraction passing")
axes[1].scatter([r["id"] for r in valid],[r.get("signal_agreement",0) for r in valid],s=20)
axes[1].set_xticks(list(range(0,len(valid),4)),[r["id"] for r in valid][::4])
axes[1].set_ylim(0,1.05);axes[1].set_ylabel("Bar-level signal agreement");axes[1].set_xlabel("Executable case")
fig.suptitle("AEGIS strategy audit — synthetic fixtures, no model calls")
fig.tight_layout()
for ext in ("png","svg","pdf"):fig.savefig(OUT/("comparison."+ext),dpi=180)
print(json.dumps(summary,indent=2))
