"""Produce research tables from the immutable case definitions and saved run traces."""
import csv,hashlib,importlib.metadata,json,platform,statistics
from pathlib import Path

ROOT=Path(__file__).resolve().parent
OUT=ROOT/"results"
cases=json.loads((ROOT/"ground_truth.json").read_text())["cases"]
traces=[json.loads((OUT/(c["id"]+".json")).read_text()) for c in cases]
summary=json.loads((OUT/"summary.json").read_text())
categories=json.loads((OUT/"by_category.json").read_text())
fields=[]
def flatten(value,prefix=""):
    if isinstance(value,dict):
        return {k:v for key,item in value.items() for k,v in flatten(item,prefix+"/"+key).items()}
    if isinstance(value,list):
        return {k:v for i,item in enumerate(value) for k,v in flatten(item,prefix+"/"+str(i)).items()}
    return {prefix:value}
for trace in traces:
    c=trace["case"];actual=trace.get("actual_signals",{});expected=trace["expectation"]
    orig=flatten({s:c["expected"][s+"Dsl"] for s in ("buy","sell")})
    got=flatten(trace["normalized"])
    mature=[a==b for side in ("buy","sell") for a,b in zip(actual.get(side,[])[60:],expected.get(side,[])[60:])]
    fields.append({"id":c["id"],"category":c["category"],
        "normalized_leaf_retention":sum(got.get(k)!=None and got.get(k)==v for k,v in orig.items())/len(orig) if orig else None,
        "post_warmup_signal_agreement":sum(mature)/len(mature) if mature else None,
        "expected_trade_events":len(expected.get("paper_trades",[])),
        "actual_paper_events":len(trace.get("paper_actual",[])),
        "oracle_signal_paper_events":len(trace.get("paper_with_oracle_signals",[])),
        "prompt_tokens_estimate":trace["metrics"]["prompt_content_tokens"],
        "spec_tokens_estimate":trace["metrics"]["expected_spec_tokens"]})
with (OUT/"parameter_and_signal_analysis.csv").open("w",newline="") as f:
    writer=csv.DictWriter(f,fieldnames=list(fields[0]));writer.writeheader();writer.writerows(fields)
(OUT/"environment.json").write_text(json.dumps({"python":platform.python_version(),
    "packages":{name:importlib.metadata.version(name) for name in
       ("pandas","numpy","pydantic","matplotlib","sqlglot","langchain-core","tiktoken")},
    "network":"market download stubbed; HTTP and socket.create_connection blocked",
    "model":"none","mode":"offline deterministic",
    "frozen_cases":(ROOT/"ground_truth.sha256").read_text().strip(),
    "frozen_signals":(ROOT/"expected_signals.sha256").read_text().strip()},indent=2))
rows="\n".join(f"| {r['category']} | {r['n']} | {r['validation']}/{r['n']} | {r['backtest']}/{r['n']} | "
    +(f"{r['exact_signals']}/{r['n']} | {r['paper_decision']}/{r['n']} |" if r["category"]!="ambiguity" else "N/A | N/A |")
    for r in categories)
active=[r for r in fields if r["expected_trade_events"]>0]
passive=[r["id"] for r in fields if r["category"]!="ambiguity" and r["expected_trade_events"]==0]
changed=[t["case"]["id"] for t in traces if not t["metrics"]["normalization_preserves_rules"]]
(report:=ROOT/"REPORT.md").write_text(f"""# AEGIS strategy generation and algorithmic trading audit

Audit date 2026-12-17. This evaluates the existing implementation before corrections.
No production source was changed, no provider inference was requested, and no real orders
or account writes were performed. Existing research results were left in place.

## Scope and claims

Forty separate prompts and ground-truth configurations cover eight indicator, six crossover,
eight multi-indicator, six risk, four nested-logic and eight ambiguity cases.
An independently written scalar reference calculated indicator values, signals and paper decisions
before importing production code. Ground truth and expected signals are SHA-256 frozen.
Each case uses the same seeded 280-bar synthetic daily fixture. Cases are independent requests,
but reuse the same market path. These are deterministic engineering cases, not 40 statistically
independent samples of market performance.

Natural-language generation correctness, model parameter extraction, provider latency and billed
tokens are **not measured**. The prompts are ready for a later authorized model evaluation.
No saved model outputs with these ground truths were available. Supplying the ground truth as
model output would measure plumbing and cannot establish generation accuracy.
The executable audit begins at the configuration boundary. Reported parameter retention is
normalizer fidelity, not language-model parameter accuracy.

## Pipeline inspected

1. Frontend chat posts to authenticated Node proxy and Python FastAPI.
2. Adaptive routes may bypass planning for explicit drafts or draft-card backtests.
   General requests use intent parsing, planning and strategy specialist tools.
3. Generation uses the selected model through get_llm, with JSON parsing followed by rule validation.
   Strategy drafts become strategy_draft payloads and the Studio visual editor.
4. Client save validates fields and POSTs or PUTs through PaperBull routes into user-owned MongoDB
   documents. This audit inspected those paths without writing to MongoDB.
5. Single/ad-hoc backtests resolve specs, normalize tickers, rules, dates and stop-loss units,
   then invoke AutoTrading /evaluate. That engine again normalizes or defaults the rule trees.
6. AutoTrading evaluates indicators on OHLCV, calculates signals, and performs long-only simulated
   close-price fills with stop loss and end-of-test liquidation.
7. Live/paper sessions load a saved strategy and consume ticks. The inspected decision block
   updates in-memory cash/positions and emits frontend events. It uses separate exit and
   clock behavior from the backtest engine. No WebSocket, Redis, MongoDB or brokerage session
   was started by this audit.

## Results

| Category | N | Validator contract | Backtest contract | Exact signals | Paper decisions with oracle signals |
|---|---:|---:|---:|---:|---:|
{rows}

The validation contract is acceptance of specified executable rules or rejection of invalid/
underspecified rules. Unsupported crossover support counts as a capability failure.
Backtest contract tests response compatibility and invalid-input rejection only. Successful
responses do **not** establish semantic correctness or accurate returns.

- Validator contract met in {summary['validator_contract_pass']}/40 cases.
- Backtest contract met in {summary['backtest_contract_pass']}/40 cases. All 32 specified cases
  returned success, including normalized crossovers. All eight ambiguity probes also returned
  success, violating the reject/clarify contract.
- Normalization modified {summary['normalization_changed_rules']}/40 rule trees.
  Affected IDs are {', '.join(changed)}.
- Exactly matching buy AND sell signal vectors occurred in {summary['exact_signal_matches']}/32
  executable cases. Mean bar-level agreement was {summary['mean_signal_agreement']:.2%}.
- Paper decisions matched in {summary['paper_decision_matches_with_oracle_signals']}/32 cases when
  supplied oracle signals. Cases with no expected actions were {', '.join(passive) or 'none'}.
  Full per-case event counts distinguish vacuous matches from exercised trading behavior.
- Single-pass median offline configuration-to-backtest processing was
  {summary['median_offline_ms']:.2f} ms, empirical P95 {summary['p95_offline_ms']:.2f} ms.
  This excludes LLM generation, HTTP, market downloads and live-feed waits. P95 is the
  nearest-rank observation over 40 cases, not a population estimate.
- Provider token consumption is unavailable. Actual LLM calls made by the audit were zero.
  Local cl100k_base prompt estimates span {min(r['prompt_tokens_estimate'] for r in fields)}–
  {max(r['prompt_tokens_estimate'] for r in fields)} tokens. They cover test text only and exclude
  system instructions, schemas, history and output. They are not Gemini/Groq billing counts.

## Failure analysis and proposed corrections

### F1. Paper execution omits the strategy sell branch — high priority

The live loop calculates latest_sell but the decision block handles stop loss, buy, and
15:15 liquidation only. S04 is a clean isolate with exact SMA signals. The oracle expects ten
trade events and production paper decisions produce one. This is independent of LLM accuracy.
Propose one shared position transition routine for backtest and paper execution, including
explicit sell conditions and a declared end-of-day policy.

### F2. Crossover semantics unsupported and silently changed — high priority

S09–S14 define a crossing event using the current AND previous bar. Production validation
rejects crosses_above/crosses_below. Backtest normalization converts unknown comparisons to >,
including crosses_below. A persistent greater-than condition is not a crossing event.
Propose explicit temporal comparison operators shared by generator schema, visual editor,
validator, normalizer and paper evaluator. Until implemented, reject crossover requests as
unsupported rather than returning a materially different strategy.

### F3. Invalid or ambiguous rules become successful backtests — high priority

All S33–S40 ambiguity cases produce success. Empty groups, malformed comparisons and missing
values may be replaced with default EMA/RSI rules or threshold 50. Indicator evaluation exceptions
are caught and transformed into false signals. Unknown indicators can therefore look like a
valid zero-trade strategy. Propose strict validation at /evaluate, typed errors and zero fallback
substitution. Report invalid-rule, missing-parameter and unsupported-indicator failures separately.

### F4. No market data is reported as total capital loss — high priority

The separate empty-data sentinel returns success=true, no stock reports, final_capital=0 and
roi=-100 with 100000 initial cash. It is excluded from the 40-case headline results.
Propose an explicit insufficient-data result with no performance metrics. Distinguish missing
data, indicator warm-up, and a valid period with no trades.

### F5. Stop-loss unit mismatch across boundaries — high priority

S23 sends stopLossPct=0.5, meaning half a percent in Studio. The direct backtest endpoint treats
values below one as ratios, so this becomes a 50% stop. Paper divides Studio percentage points
by 100. This bypasses the correct AEGIS adapter conversion and exposes inconsistency between
public entry points. Propose one canonical internal fraction field and explicit unit conversion
at each external boundary, with ambiguous legacy units rejected or versioned.

### F6. Indicator seed, warm-up and component semantics differ — medium priority

The independent RSI uses an initial arithmetic mean followed by Wilder recursion. Production
starts an EWM immediately. EMA/MACD production also emits values before the protocol's full
warm-up. These are declared convention differences, not proof that every alternative is wrong.
Post-warm-up agreement is provided separately in parameter_and_signal_analysis.csv.
Bollinger/MACD without a column silently selects the first output column. The validator accepts
the underspecified Bollinger case S40. Propose documented indicator conventions, explicit component
selection and a shared warm-up mask. Unknown parameter names should fail instead of being filtered.

### F7. Backtest and paper risk/event timing differ — medium priority

Backtest stops exit at the close and skip the rest of that bar. Paper uses ticks, ignores sell
conditions and liquidates at 15:15. It may evaluate candles still being formed, while backtest
uses completed bars. This audit isolates the decision block at a fixed 10:00 clock. It does not
measure tick-to-bar construction, slippage or event delivery. Propose explicit fill timing,
bar-close policy and strategy product/session semantics before comparing profit metrics.

### F8. Saved configuration, overrides and storage validation — further work

The adapter supports name-based saved strategy resolution and explicit JSON. Date override
helpers and recent-card handling have dedicated existing regression tests, but they are not
included in the frozen 40-case experiment. Creation/edit/save routes use multiple schema and
percentage conversion paths. The PaperBull backend persists request bodies without canonical
strategy validation. Name uniqueness is checked with findOne before insertOne, which is not a
race-safe uniqueness guarantee. Propose canonical server-side validation, revision tracking and
a reviewed unique index after examining existing duplicate names. Do not migrate data during
this audit.

### F9. Deployment identity and configuration risks from static inspection

The paper session interface accepts a supplied userId, and saved-strategy lookup contains a
fallback account identity. live.py also contains an embedded database credential fallback.
No credential values are reproduced in these artifacts. These observations require a separate
review before exposing the paper endpoints publicly. Propose authenticated identity propagation,
removal of identity/credential fallbacks and secret rotation through the established process.

## Threats to validity

One seed, one instrument label, a single synthetic market path and a single offline timing pass
do not establish real-market returns, statistical significance or strategy robustness.
Close-price fills omit fees, spreads, liquidity, gaps, exchange calendars and order latency.
The paper test extracts and executes the actual AST decision block rather than importing live.py;
therefore it tests cash/position decisions without testing the surrounding feed or persistence.
No live LLM accuracy ranking, model comparison or before/after improvement is claimed.
The oracle chooses explicit seed/warm-up conventions. Exact signal results are sensitive to
those conventions; paper omission and crossover/default findings are separately isolated.
Ambiguity probes inject incomplete configurations rather than observing how a model handles
their natural-language prompts. They test downstream safeguards, not clarification quality.

## Reproduction and artifacts

Run from the repository root with the existing Python development environment.

- python -B research/strategy_audit_20261217/run_audit.py
- python -B research/strategy_audit_20261217/analyze.py

freeze_cases.py and freeze_signals.py authored the protocol and oracle before execution.
They refuse to replace existing frozen files. The runner verifies both hashes.
REPORT.md is this report. ground_truth.json contains prompts/specs.
expected_signals.json contains OHLCV, expected signals and paper events.
results/S01.json through S40.json preserve all normalized rules, actual signal vectors,
mismatch indices, backtest responses and paper events. results/comparison.csv is the main table.
results/source_hashes.json identifies the production snapshot. results/environment.json identifies
the local libraries. results/comparison.png, .svg and .pdf provide exportable figures.

## External context

The crossover convention follows a transition from below to above, consistent with
[TradingView's moving average explanation](https://www.tradingview.com/support/solutions/43000502589-moving-averages/).
Provider usage should eventually be measured from returned metadata rather than the local
text-only estimate. See [Google's token-counting guidance](https://firebase.google.com/docs/ai-logic/count-tokens).
""",encoding="utf8")
print("Wrote",report)
print("Cases with no expected paper actions:",passive)
with (OUT/"failures.csv").open("w",newline="") as f:
    writer=csv.writer(f)
    writer.writerow(["case","failure","evidence"])
    for trace in traces:
        row=trace["metrics"];case=trace["case"]
        checks=[
            (not row["validator_contract_pass"],"validation_contract",trace.get("validation_error","accepted underspecified input")),
            (not row["normalization_preserves_rules"],"silent_normalization",trace["normalized"]),
            (case["expect_rejection"] and row["backtest_success"],"invalid_backtest_success","expected rejection"),
            (row.get("exact_signal_match") is False,"signal_disagreement",trace.get("signal_mismatches")),
            (row.get("paper_decision_match") is False,"paper_decision_mismatch",
             {"expected":trace["expectation"].get("paper_trades"),"actual":trace.get("paper_with_oracle_signals")})]
        for failed,code,evidence in checks:
            if failed:writer.writerow([case["id"],code,json.dumps(evidence)])
latex=["\\begin{tabular}{lrrrrr}","Category & N & Validation & Compatibility & Signals & Paper \\\\",
       "\\hline"]
for r in categories:
    latex.append(r["category"].replace("_","\\_")+f" & {r['n']} & {r['validation']} & {r['backtest']} & "+
                 (f"{r['exact_signals']} & {r['paper_decision']}" if r["category"]!="ambiguity" else "-- & --")+" \\\\")
latex.append("\\end{tabular}")
(OUT/"comparison.tex").write_text("\n".join(latex))
import matplotlib.pyplot as plt
fig,ax=plt.subplots(figsize=(8,4))
counts=[sum(not t["metrics"]["validator_contract_pass"] for t in traces),
        sum(not t["metrics"]["normalization_preserves_rules"] for t in traces),
        sum(t["metrics"].get("exact_signal_match") is False for t in traces),
        sum(t["metrics"].get("paper_decision_match") is False for t in traces)]
ax.barh(["Validation contract (N=40)","Normalization changed (N=40)",
         "Signal vector mismatch (N=32)","Paper decision mismatch (N=32)"],counts,color="#b45309")
ax.set_xlabel("Number of cases");ax.set_xlim(0,40)
ax.set_title("Failure counts against the frozen offline protocol")
for i,n in enumerate(counts):ax.text(n+.4,i,str(n),va="center")
fig.tight_layout()
for ext in ("png","svg","pdf"):fig.savefig(OUT/("failure_counts."+ext),dpi=180)
raw_hashes={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in OUT.glob("S??.json")}
(OUT/"trace_hashes.json").write_text(json.dumps(raw_hashes,indent=2))
