"""Independent scalar indicator and trading reference. No application imports."""
import math
import statistics

NAN=float("nan")
def ewma(values,alpha):
    result=[]; current=None
    for x in values:
        current=x if current is None else alpha*x+(1-alpha)*current
        result.append(current)
    return result

def series(node,data):
    c=data["close"]; p=node.get("params",{}); kind=node["indicator"].upper()
    period=p.get("period",20)
    if kind=="CLOSE":return c[:]
    if kind=="EMA":
        return [NAN if i<period-1 else x for i,x in enumerate(ewma(c,2/(period+1)))]
    if kind=="SMA":
        return [statistics.mean(c[i-period+1:i+1]) if i>=period-1 else NAN for i in range(len(c))]
    if kind=="RSI":
        gains=[max(c[i]-c[i-1],0) for i in range(1,len(c))]
        losses=[max(c[i-1]-c[i],0) for i in range(1,len(c))]
        out=[NAN]*len(c)
        gain=statistics.mean(gains[:period]); loss=statistics.mean(losses[:period])
        for i in range(period,len(c)):
            if i>period:
                gain=(gain*(period-1)+gains[i-1])/period
                loss=(loss*(period-1)+losses[i-1])/period
            out[i]=100-100/(1+gain/loss) if loss else (100 if gain else NAN)
        return out
    if kind=="MACD":
        fast,slow,signal=p.get("fast",12),p.get("slow",26),p.get("signal",9)
        macd=[a-b for a,b in zip(ewma(c,2/(fast+1)),ewma(c,2/(slow+1)))]
        line=ewma(macd,2/(signal+1))
        column=p["column"]
        result={"macd":macd,"macd_signal":line,"macd_hist":[a-b for a,b in zip(macd,line)]}[column]
        return [NAN if i<slow+signal-2 else x for i,x in enumerate(result)]
    raise ValueError("No independent definition")

def signals(node,data):
    if "operator" in node:
        groups=[signals(c,data) for c in node["conditions"]]
        return [all(v) if node["operator"]=="AND" else any(v) for v in zip(*groups)]
    lhs=series(node,data); raw=node["value"]
    rhs=series(raw,data) if isinstance(raw,dict) else [raw]*len(lhs)
    def compare(i,op):
        a,b=lhs[i],rhs[i]
        if not math.isfinite(a) or not math.isfinite(b):return False
        return {">":a>b,"<":a<b,">=":a>=b,"<=":a<=b,"==":a==b,"!=":a!=b}[op]
    out=[]
    for i in range(len(lhs)):
        op=node["comparison"]
        if op=="crosses_above":out.append(i>0 and compare(i,">") and compare(i-1,"<="))
        elif op=="crosses_below":out.append(i>0 and compare(i,"<") and compare(i-1,">="))
        else:out.append(compare(i,op))
    return out

def trades(spec,data,buy,sell):
    cash=spec["capital"]; qty=0; entry=0; high=0; out=[]
    for i,price in enumerate(data["close"]):
        high=max(high,price) if qty else 0
        pct=spec["stopLossPct"]/100
        stop=qty and spec["stopLossType"]!="none" and price<=(high if spec["stopLossType"]=="trailing" else entry)*(1-pct)
        if qty and (stop or sell[i]):
            cash+=qty*price; out.append([i,"SELL",qty]);qty=0
        elif buy[i] and not qty:
            qty=math.floor(cash/price)
            if qty:
                cash-=qty*price;entry=high=price;out.append([i,"BUY",qty])
    return out
