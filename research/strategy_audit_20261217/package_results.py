"""Create the final before/after research package without overwriting the baseline."""
import csv,hashlib,json,shutil,platform,importlib.metadata
from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
ROOT=Path(__file__).resolve().parent
REPO=ROOT.parents[1]
BEFORE=ROOT/"results"
AFTER=ROOT/"results_corrected"
before=json.loads((BEFORE/"summary.json").read_text())
after=json.loads((AFTER/"summary.json").read_text())
metrics=[
 ("Validation contract","validator_contract_pass",40),
 ("Backtest contract","backtest_contract_pass",40),
 ("Exact signal vectors","exact_signal_matches",32),
 ("Paper decisions with oracle signals","paper_decision_matches_with_oracle_signals",32),
 ("Paper decisions with engine signals","paper_end_to_end_matches",32),
 ("Silent rule alterations","normalization_changed_rules",40)]
with (AFTER/"before_after.csv").open("w",newline="") as f:
    writer=csv.writer(f);writer.writerow(["metric","before","after","denominator"])
    for label,key,n in metrics:writer.writerow([label,before[key],after[key],n])
# Verify the original traces and unchanged ground truths.
for name in ("ground_truth","expected_signals"):
    assert hashlib.sha256((ROOT/(name+".json")).read_bytes()).hexdigest()==(ROOT/(name+".sha256")).read_text().strip()
hashes=json.loads((BEFORE/"trace_hashes.json").read_text())
assert all(hashlib.sha256((BEFORE/k).read_bytes()).hexdigest()==v for k,v in hashes.items())
traces=[json.loads((AFTER/f"S{i:02}.json").read_text()) for i in range(1,41)]
assert len(traces)==40
(AFTER/"trace_hashes.json").write_text(json.dumps({f"S{i:02}.json":hashlib.sha256((AFTER/f"S{i:02}.json").read_bytes()).hexdigest()
                                                 for i in range(1,41)},indent=2))
sources=list((REPO/"AutoTrading/indicator_engine").rglob("*.py"))
sources += [REPO/f for f in ("AutoTrading/backtest.py","AutoTrading/live.py","AutoTrading/session_auth.py",
 "AutoTrading/requirements.txt","Aegis/tools/strategy_config.py","Aegis/tools/strategy_tools.py",
 "Aegis/models/llm_factory.py","Aegis/agents/strategyAgent.py","Stockify-Frontend/src/pages/PaperBullStudio.tsx",
 "Stockify-Backend/modules/paperbull/paperbull.routes.js",
 "Stockify-Backend/modules/paperbull/strategyValidation.js",
 "Stockify-Backend/modules/websocket/autoTradingWsProxy.js",
 "Stockify-Frontend/src/components/NestedBuilder.tsx","Stockify-Frontend/src/components/studio/strategyPersistence.ts")]
snapshot=ROOT/"corrected_source"
snapshot.mkdir(exist_ok=True)
manifest={}
for source in sources:
    relative=source.relative_to(REPO)
    target=snapshot/relative;target.parent.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(source,target)
    manifest[str(relative)]=hashlib.sha256(source.read_bytes()).hexdigest()
(AFTER/"complete_source_hashes.json").write_text(json.dumps(manifest,indent=2))
(AFTER/"environment.json").write_text(json.dumps({"python":platform.python_version(),
    "packages":{p:importlib.metadata.version(p) for p in ("numpy","pandas","pydantic","matplotlib","langchain-core","firebase-admin")},
    "mode":"offline","model_calls":0},indent=2))
fig,ax=plt.subplots(figsize=(10,4.5))
data=metrics[:5]
x=range(len(data))
ax.bar([i-.18 for i in x],[before[k]/n for _,k,n in data],.36,label="Before")
ax.bar([i+.18 for i in x],[after[k]/n for _,k,n in data],.36,label="Corrected")
ax.set_xticks(list(x),["Validation","Backtest API","Exact signals","Paper + oracle","Paper + engine"],rotation=15)
ax.set_ylim(0,1.15);ax.set_ylabel("Fraction matching frozen expectations");ax.legend()
ax.set_title("AEGIS before and after corrections — offline, synthetic data")
fig.tight_layout()
for ext in ("png","svg","pdf"):fig.savefig(AFTER/("before_after."+ext),dpi=180)
latex=["\\begin{tabular}{lrrr}","Metric & Before & After & N \\\\","\\hline"]
for label,key,n in metrics:latex.append(f"{label} & {before[key]} & {after[key]} & {n} \\\\")
latex.append("\\end{tabular}")
(AFTER/"before_after.tex").write_text("\n".join(latex))
table="\n".join(f"| {label} | {before[key]}/{n} | {after[key]}/{n} |" for label,key,n in metrics)
(ROOT/"CORRECTIONS_AND_RESULTS.md").write_text(f"""# Corrected AEGIS evaluation package

This package preserves the existing audit and compares corrected code against the same
40 frozen cases and the same precomputed oracle signals. It supports an offline engineering
evaluation of strategy semantics and execution consistency.

## Before and after

| Metric | Before | Corrected |
|---|---:|---:|
{table}

Mean signal agreement changed from {before['mean_signal_agreement']:.2%} to {after['mean_signal_agreement']:.2%}.
The original four matching paper cases required no trades. All 28 cases with expected trade
activity now match the independent decision reference.

The measured single-pass median offline latency was {before['median_offline_ms']:.2f} ms before
and {after['median_offline_ms']:.2f} ms after. P95 was {before['p95_offline_ms']:.2f} ms before and
{after['p95_offline_ms']:.2f} ms after. These are local mixed-workload observations, not a latency
improvement claim, provider comparison or statistically controlled timing study.
Input/output token usage and live generation accuracy remain unmeasured. No inference
requests were made. The zero call count must not be presented as zero-token model generation.

## Corrections

- Strict rule validation replaces missing-rule, unknown-operator and malformed-value defaults.
  Unknown parameters and unselected MACD/Bollinger components now fail explicitly.
- Explicit crossover operators compare both the current and previous bar. The generation
  prompt, editor and engine schemas support the same operators.
- RSI uses an arithmetic Wilder seed; EMA and MACD have declared warm-up behavior.
  Undefined values cannot trigger inequality signals.
- The backtester reports missing or unusable market data, insufficient warm-up, invalid capital,
  dates and candle intervals as failures without fabricated performance metrics.
- Stop-loss fields have explicit units. stopLossPct means percentage points;
  stop_loss_pct means a fraction. Conflicts and invalid values are rejected.
- Paper decisions execute sell conditions. Delivery sessions do not inherit an unconditional
  intraday liquidation rule. Stops still evaluate on ticks.
- Paper candles use the saved timeframe and evaluate signals on completed bars once per candle.
  Warm-up history excludes the current unfinished bucket. Indicators are cached between candles.
- OBI requires actual order-book volumes. It is no longer synthesized from OHLCV.
- Saved strategies are validated on the Node server. Updates retain identity and increment revision.
  A case-insensitive compound unique index protects names per user. The index is initialized
  on a subsequent save; this evaluation did not create it on the hosted database.
  If existing duplicate names prevent index creation, saves fail visibly rather than silently
  modifying or deleting existing records.
- Session HTTP and WebSocket access verifies Firebase identity. Session listing, rejoining and
  stopping are user-scoped. The WebSocket proxy forwards session credentials.
  Embedded database credentials and fallback account identity were removed. Simulation no
  longer silently switches its requested source mode.
- Existing unit tests were adjusted to select the evaluator's signal column and to assert
  the documented warm-up convention. None of the 40 research expectations was changed.

## Verification

The implementation passed 50 AEGIS tests, 30 engine/access tests, the isolated Express
strategy persistence checks, and frontend TypeScript/production builds. The Express tests
use temporary storage. Auth tests mock identity verification and do not replace a real
authenticated integration trial.

Original raw traces are in results/. Corrected raw traces are in results_corrected/.
Both have trace_hashes.json. Ground truth hashes are unchanged. Intermediate after-v1/v2/v3
and after-final directories are development traces and are excluded from the final comparison.
The corrected runtime source snapshot is in corrected_source/, with hashes in
results_corrected/complete_source_hashes.json. Environment versions are recorded.

The original implementation was identified by source hashes, but a full copy of its
uncommitted source tree was not captured before changes. Original raw results are preserved;
exact source-level reproduction of the baseline requires that original source tree.
The selected corrected runtime files are snapshotted for reproduction with this repository.

## Reproduction

From the repository root, install the existing project development dependencies and run:

- python -B research/strategy_audit_20261217/run_audit.py --output another_new_results_directory
- From Aegis, python -B -m unittest discover -s tests
- From AutoTrading, python -B -m pytest indicator_engine/tests -q
- node --experimental-test-module-mocks Stockify-Backend/tests/strategyPersistence.mjs
- From Stockify-Frontend, node_modules/.bin/tsc -b and node_modules/.bin/vite build

The audit runner refuses to overwrite existing case traces.
package_results.py rebuilds derived reports/figures from saved baseline and corrected results.
score_recorded_generation.py can score separately captured model responses without making
API calls. It reports incomplete coverage explicitly and retains the trace file hash.

## Boundaries for the research paper

These results demonstrate conformance on a frozen synthetic fixture, after inspecting those
test cases. Treat them as regression results, not held-out evidence of generalization.
The additional edge tests are separate from the 40-case score. The 40 cases reuse one market
path and are not independent samples of trading returns.

The paper test executes the actual extracted decision block with fixed bar prices and a fixed
10:00 clock. It does not exercise the entire Redis/WebSocket pipeline. The live candle and
identity behavior has separate unit coverage. Full live/paper event-delivery parity, market
calendars, slippage, fees, spreads and liquidity remain outside the measured protocol.

Historical backtests assume same-close fills. Paper sessions use completed-bar signals and
fill at the next observed tick. Exact real-feed profit parity should not be claimed.
No real orders, account writes, paid model calls, commits or pushes were made by this evaluation.

A complete paper about natural-language strategy generation still needs recorded responses
for the frozen prompts, independent human semantic review, provider usage metadata, repeated
model trials, and a held-out dataset. No model accuracy or profitability claim is supported here.
""",encoding="utf8")
print("Packaged corrected source, immutable traces, tables, figures and limitations")
