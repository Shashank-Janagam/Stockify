from compare_v2 import *
from collections import Counter
from random import Random
from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.utils import simpleSplit

out=ROOT/"v2"
rows=json.loads((out/"comparison.json").read_text())
assert len(set((r["case"],r["arm"],r["phase"]) for r in rows))==len(rows)==72
records=[json.loads(x) for x in (out/"trials.jsonl").read_text(encoding="utf8").splitlines()]
ids=[i for r in records for i in r["request_ids"]]
assert sorted(ids)==list(range(1,len(ids)+1)) and len(ids)<=60
raw=[json.loads((out/f"request-{i:02}.response").read_text(encoding="utf8")) for i in ids]
print(Counter(r.get("modelVersion") for r in raw))
stats=dict(requests=len(ids),retries=sum(r["retries"] for r in records),
           missing=sum("usageMetadata" not in r for r in raw),
           tokens=sum(r.get("usageMetadata",{}).get("totalTokenCount",0) for r in raw))
print(stats)
groups=[]
for phase,g,label in [("pilot40","original","Prior"),("v2","original","Repeat"),("v2","new","Unseen")]:
    for arm in "ABC":
        sub=[r for r in rows if (r["phase"],r["group"],r["arm"])==(phase,g,arm)]
        ex=[r for r in sub if r["case"] in CASES]
        amb=[r for r in sub if r["case"] not in CASES]
        accepted=sum(r["handling"]==("needs_clarification" if r["case"]=="S34" else "rejected") for r in amb)
        n=len(ex)
        rng=Random(1729)
        samples=sorted(sum(rng.choice(ex)["semantic"] for _ in ex)/n for _ in range(5000))
        groups.append([label,arm,*[f"{sum(r[k] for r in ex)}/{n}" for k in ("strict","semantic","signals","decisions")],f"{accepted}/{len(amb)}",f"{samples[124]:.0%} - {samples[4874]:.0%}"])
print(groups)
(out/"metrics.json").write_text(json.dumps(dict(stats=stats,columns=["sample","arm","strict","semantic","signals","decisions","ambiguity","semantic_ci95"],rows=groups),indent=2))
c=Canvas(str(out/"AEGIS-comparison.pdf"),pagesize=(595,842))
def line(x,y,s,size=10,b=False,color="#19374B"):
    font="Helvetica-Bold" if b else "Helvetica"
    c.setFillColor(color)
    c.setFont(font,size)
    assert x+c.stringWidth(s,font,size)<576,s
    c.drawString(x,842-y,s)
def paragraph(y,s):
    for part in simpleSplit(s,"Helvetica",10.5,505):
        line(44,y,part,10.5)
        y+=15
    return y
def title(page,s):
    line(44,44,"ADAPTIVE AEGIS    /    STRATEGY GENERATION                                      STUDY 02     /     "+page,10,True,"#007467")
    line(44,91,s,23,True)
def table(y,xs,data):
    for i,row in enumerate(data):
        c.setFillColor("#19374B" if not i else ("#E4F2F0" if i%2 else "#F3F6FA"))
        c.rect(44,842-y-23,507,23,fill=1,stroke=0)
        for x,s in zip(xs,row):
            line(x,y+15,s,9,i==0,"white" if not i else "#19374B")
        y+=23
title("01","Specification and execution agreement")
paragraph(123,"A is the standalone model, B is the single agent with Studio validation, and C is the Adaptive AEGIS draft route. The repeat uses the ten prior pilot prompts. Four additional prompts test generalization. Each arm received each prompt once.")
table(181,[51,110,151,206,272,325,390,465],[["Sample","Arm","Strict","Semantic","Signals","Decisions","Ambiguity","95% CI"]]+groups)
paragraph(434,"The interval covers semantic agreement using 5,000 prompt bootstrap samples. Small samples yield wide or degenerate intervals, especially at 100%. Ambiguity counts explicit clarification for missing RSI details and rejection for unsupported logic. All failures remain in denominators.")
line(44,506,"How the scoring changed",14,True)
paragraph(531,"Strict agreement compares normalized specifications including group operators. Semantic agreement removes only single-child AND and OR wrappers. Multi-child operators remain meaningful. Both checks retain instrument, timeframe, dates, capital, periods and risk units.")
paragraph(600,"Replay runs on the requested inclusive dates with fresh indicator warm-up and starting capital. It rejects windows outside the 280 daily bars. This reduces prior C replay agreement from 6/8 to 5/8 because S23 used a different date range. Replay uses the independent scalar oracle and synthetic close fills.")
line(44,684,"Study limits",14,True)
paragraph(707,"A and B received clearer schema guidance. C received parser and validation changes. Provider availability and retry policy also changed. Three original prompts contain structured rules. The four new prompts were authored for this study and were unseen by the model in the pilot. These comparisons cannot isolate the effect of orchestration.")
c.showPage()
title("02","Failure analysis and reproducibility")
def describe(r):
    if r["handling"]:return {"needs_clarification":"Clarify","invalid_output":"Unstructured"}.get(r["handling"],r["handling"])
    if r["strict"]:return "Exact"
    if r["semantic"]:return "Equivalent"
    if r["error"]:return "HTTP error" if "HTTP" in r["error"] else "Invalid"
    return "Mismatch"
table(115,[52,135,259,398],[["Prompt","A","B","C"]]+[[k]+[describe(next(r for r in rows if r["case"]==k and r["phase"]=="v2" and r["arm"]==a)) for a in "ABC"] for k in dict.fromkeys(r["case"] for r in rows if r["phase"]=="v2")])
paragraph(485,"H1 tests an RSI strategy with a different instrument and capital. H2 specifies 75 basis points and a 212-day window. H3 requests a MACD histogram with custom periods. H4 uses unsupported NAND. Equivalent indicates semantic agreement only. See comparison.csv for individual differences.")
line(44,562,"Requests and errors",14,True)
paragraph(586,f"Gemini 3.5 Flash-Lite, temperature zero. The repeat and unseen prompts used {len(ids)} requests, including {stats['retries']} retries. The provider reported {stats['tokens']:,} tokens with {stats['missing']} missing usage records. Each arm allowed one retry for selected transient errors while capacity remained. Prior scores retain all four original HTTP 503 failures. The prior diagnostic retries were excluded.")
line(44,680,"Deterministic control",14,True)
paragraph(706,"Validation and backtest contracts passed 40/40, with exact signals on 32/32. The archived decision block reproduced 32/32. The current async block with simulated fills matched sides and bars on 32/32 but quantities on only 4/32. It reserves 2% and caps the budget at allocated capital. This differs from the frozen full-cash policy.")
c.showPage()
title("03","Interpreting the failures")
paragraph(132,"On the original eight executable prompts all three configurations matched the normalized meaning, exact signal vectors and trading decisions. AEGIS retained seven single-condition OR exit wrappers where the reference used AND. Its strict agreement therefore remained 1/8.")
paragraph(218,"On unseen H2, A nested an indicator object where a string was required. On H3, C returned the requested MACD histogram and periods but retained the 100,000 default instead of 60,000. Entry and exit signals agreed while share quantities differed. A subsequent fix for sentence-final punctuation passed an offline replay of the saved H3 response. The live failure remains scored.")
paragraph(324,"On H4, A and B asked for clarification where the protocol required rejection of NAND. C rejected it locally. C also handled S34 and S36 before inference. B exposed an internal validation error in its S36 rejection. Status scoring does not measure explanation quality.")
paragraph(414,"Two transient HTTP 503 responses recovered on retry. The retry policy applies to the evaluation transport. It does not retry orders. This run used one repetition per prompt. The four newly authored prompts are a small holdout, not an independently collected benchmark. H3 became a debugging example after the run.")
c.save()
