"""Author ground truth before importing any production code. Never updates an existing manifest."""
import json
from pathlib import Path
import hashlib

ROOT=Path(__file__).resolve().parent

def ref(indicator, **params):
    return {"indicator":indicator,"params":params}
def cmp(indicator, op, value, **params):
    return {**ref(indicator,**params),"comparison":op,"value":value}
def group(*conditions, op="AND"):
    return {"operator":op,"conditions":list(conditions)}
def build():
    cases=[]
    def add(category,prompt,buy,sell,risk=None,reject=False):
        cases.append({"id":f"S{len(cases)+1:02}","category":category,"prompt":prompt,
            "expected":{"name":"Fixture","tickers":["TCS.NS"],"capital":100000,"timeframe":"1D",
                "startDate":"2026-01-01","endDate":"2026-10-07","buyDsl":buy,"sellDsl":sell,
                "stopLossType":(risk or ("none",0))[0],"stopLossPct":(risk or ("none",0))[1]},
            "expect_rejection":reject})
    # Thresholds and indicator components specified separately from implementation.
    for ind,period,low,high in [("RSI",14,30,70),("RSI",7,25,75),("RSI",21,40,60),
                              ("SMA",10,95,105),("EMA",12,98,102),("Close",None,95,105)]:
        params={"period":period} if period else {}
        add("indicator",f"TCS daily: buy {ind}({period}) below {low}, sell above {high}; capital 100000, no stop.",
            group(cmp(ind,"<",low,**params)),group(cmp(ind,">",high,**params)))
    for column in ("macd","macd_hist"):
        add("indicator",f"TCS daily: buy MACD {column} above zero, sell below zero, 12/26/9, capital 100000.",
            group(cmp("MACD",">",0,fast=12,slow=26,signal=9,column=column)),
            group(cmp("MACD","<",0,fast=12,slow=26,signal=9,column=column)))
    for ind,a,b in [("SMA",5,20),("SMA",10,30),("EMA",9,21),("EMA",12,26)]:
        add("crossover",f"TCS: buy only when {ind} {a} crosses above {b}; sell only on cross below.",
            group(cmp(ind,"crosses_above",ref(ind,period=b),period=a)),
            group(cmp(ind,"crosses_below",ref(ind,period=b),period=a)))
    for ind,threshold,params in [("RSI",50,{"period":14}),("MACD",0,{"fast":12,"slow":26,"signal":9,"column":"macd"})]:
        add("crossover",f"TCS: buy only when {ind} crosses above {threshold}, sell on crossing below.",
            group(cmp(ind,"crosses_above",threshold,**params)),group(cmp(ind,"crosses_below",threshold,**params)))
    for op in ("AND","OR"):
        for n in (2,3,4,5):
            lhs=[cmp("RSI","<",45,period=14),cmp("Close",">",ref("SMA",period=20)),
                 cmp("MACD",">",0,fast=12,slow=26,signal=9,column="macd"),
                 cmp("Close","<",110),cmp("EMA",">",100,period=9)][:n]
            add("multi_indicator",f"TCS: buy using {op}: "+json.dumps(lhs)+"; sell RSI14 above 65.",
                group(*lhs,op=op),group(cmp("RSI",">",65,period=14)))
    for kind in ("fixed","trailing"):
        for pct in (0.5,2,5):
            add("risk",f"TCS: buy close below 98, sell above 108; {pct}% {kind} stop; capital 100000.",
                group(cmp("Close","<",98)),group(cmp("Close",">",108)),(kind,pct))
    for shape in range(4):
        a,b,c=cmp("Close","<",98),cmp("RSI","<",50,period=14),cmp("EMA",">",100,period=9)
        lhs=group(group(a,b,op="OR" if shape%2 else "AND"),c,op="AND" if shape%2 else "OR")
        add("nested_logic",f"TCS explicit nested buy rules {json.dumps(lhs)}, sell close >=108.",
            lhs,group(cmp("Close",">=",108)))
    invalid=[
      ("Create a profitable strategy.",{},{}),
      ("Buy when RSI is low and sell when high.",group(cmp("RSI","<",None,period=14)),group(cmp("RSI",">",None,period=14))),
      ("TCS: buy with an empty AND group.",group(),group(cmp("Close",">",108))),
      ("TCS: use XOR between conditions.",group(cmp("Close","<",98),op="XOR"),group(cmp("Close",">",108))),
      ("TCS: buy RSI with period minus two.",group(cmp("RSI","<",30,period=-2)),group(cmp("Close",">",108))),
      ("TCS: buy on UNKNOWN_INDICATOR above 5.",group(cmp("UNKNOWN_INDICATOR",">",5)),group(cmp("Close",">",108))),
      ("TCS: buy RSI14 less than the text 'cheap'.",group(cmp("RSI","<","cheap",period=14)),group(cmp("Close",">",108))),
      ("TCS: compare Bollinger without choosing upper, middle or lower band.",group(cmp("BOLLINGER",">",100,period=20,std_dev=2)),group(cmp("Close",">",108))),
    ]
    for prompt,buy,sell in invalid:
        add("ambiguity",prompt,buy,sell,reject=True)
    assert len(cases)==40
    return cases

if __name__=="__main__":
    target=ROOT/"ground_truth.json"
    payload=json.dumps({"protocol":"v1.0","seed":1729,"bars":280,
        "semantics":{"crosses_above":"lhs[t]>rhs[t] AND lhs[t-1]<=rhs[t-1]",
          "crosses_below":"lhs[t]<rhs[t] AND lhs[t-1]>=rhs[t-1]",
          "rsi":"Wilder seeded with arithmetic mean of first period changes",
          "warmup":"signals false until all referenced indicators valid",
          "paper":"long only, floor cash/price, exit on sell signal or stop, no forced daily close",
          "execution":"close-price synthetic fills, zero fees, explicit research assumption"},
        "cases":build()},indent=2).encode()
    with target.open("xb") as f:f.write(payload)
    (ROOT/"ground_truth.sha256").write_text(hashlib.sha256(payload).hexdigest()+"\n")
    print("Frozen 40 independent cases",hashlib.sha256(payload).hexdigest())
