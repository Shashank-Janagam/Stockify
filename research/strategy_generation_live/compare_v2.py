"""Common offline evaluator. No model imports or access to the request process."""
import csv, json
from datetime import date
from pathlib import Path
from score import frozen, canonical_strategy, differences, oracle, parse_output, strategy_from_output

ROOT = Path(__file__).parent / "results"
START = date(2026,1,1)
DATA = frozen("expected_signals")
CASES = {c["id"]: c["expected"] for c in frozen("ground_truth")["cases"] if not c["expect_rejection"]}

def reference(symbol,capital,indicator,params,entry,exit,stop="none",pct=0,start="2026-01-01",end="2026-10-07"):
    def group(pair):
        return dict(operator="AND",conditions=[dict(indicator=indicator,params=params,comparison=pair[0],value=pair[1])])
    return dict(tickers=[symbol+".NS"],capital=capital,timeframe="1D",startDate=start,endDate=end,
                buyDsl=group(entry),sellDsl=group(exit),stopLossType=stop,stopLossPct=pct)

CASES.update(H1=reference("INFY",75000,"RSI",{"period":9},("<",32),(">",67)),
             H2=reference("WIPRO",80000,"CLOSE",{},("<",94),(">",106),"trailing",.75,"2026-02-01","2026-08-31"),
             H3=reference("SBIN",60000,"MACD",dict(fast=8,slow=22,signal=6,column="macd_hist"),(">",0),("<",0)))

def semantic(node):
    if "conditions" not in node:
        return node
    children = [semantic(c) for c in node["conditions"]]
    if len(children)==1:
        return children[0]
    return dict(operator=node["operator"],conditions=sorted(children,key=lambda c:json.dumps(c,sort_keys=True)))

def normalize(spec):
    return {**spec, **{k:semantic(spec[k]) for k in ("buyDsl","sellDsl")}}

def replay(spec):
    start,end = [(date.fromisoformat(spec[k])-START).days for k in ("startDate","endDate")]
    if spec["timeframe"]!="1D" or not 0<=start<=end<280:
        raise ValueError("Unavailable timeframe or dates outside fixture")
    bars = {k:v[start:end+1] for k,v in DATA["fixture"].items()}
    buy,sell = [oracle.signals(spec[k],bars) for k in ("buyDsl","sellDsl")]
    return dict(start=start,end=end,buy=buy,sell=sell,paper_trades=oracle.trades(spec,bars,buy,sell))

def evaluate(r):
    k=r["case_id"]
    row=dict(case=k,arm=r["configuration"],group="new" if k.startswith("H") else "original",
             strict=False,semantic=False,signals=False,decisions=False,handling=None,error=None,diff=[])
    output=parse_output(r.get("response"))
    draft=strategy_from_output(output)
    if r["status"]!="ok":
        row["error"]=r.get("error",r["status"])
    elif k in ("S34","S36","H4"):
        row["handling"]="assumption" if draft else output.get("status","invalid_output")
    elif draft is None:
        row["error"]="no draft"
    else:
        try:
            a,b=canonical_strategy(draft),canonical_strategy(CASES[k])
            row["diff"]=differences(a,b)
            row["strict"]=not row["diff"] and a==b
            row["semantic"]=normalize(a)==normalize(b)
            ref=replay(b)
            if k.startswith("S"):
                assert all(ref[key]==val for key,val in DATA["expected"][k].items())
            actual=replay(a)
            dates=(actual["start"],actual["end"])==(ref["start"],ref["end"])
            row["signals"]=dates and all(actual[key]==ref[key] for key in ("buy","sell"))
            row["decisions"]=dates and actual["paper_trades"]==ref["paper_trades"]
        except (TypeError,ValueError,KeyError,ArithmeticError) as e:
            row["error"]=str(e)
    return row

if __name__=="__main__":
    allrows=[]
    for phase in ("pilot40","v2"):
        records=[json.loads(x) for x in (ROOT/phase/"trials.jsonl").read_text(encoding="utf8").splitlines()]
        rows=[dict(phase=phase,**evaluate(r)) for r in records]
        allrows.extend(rows)
        for group in ("original","new"):
            for arm in "ABC":
                items=[r for r in rows if r["arm"]==arm and r["group"]==group]
                if items:
                    print(phase,group,arm,len(items),[sum(r[key] for r in items) for key in ("strict","semantic","signals","decisions")],[(r["case"],r["handling"]) for r in items if r["case"] not in CASES])
    with (ROOT/"v2"/"comparison.csv").open("w",newline="",encoding="utf8") as f:
        w=csv.DictWriter(f,fieldnames=allrows[0])
        w.writeheader()
        w.writerows(allrows)
    (ROOT/"v2"/"comparison.json").write_text(json.dumps(allrows,indent=2),encoding="utf8")
