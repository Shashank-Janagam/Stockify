# Corrected AEGIS evaluation package

This package preserves the existing audit and compares corrected code against the same
40 frozen cases and the same precomputed oracle signals. It supports an offline engineering
evaluation of strategy semantics and execution consistency.

## Before and after

| Metric | Before | Corrected |
|---|---:|---:|
| Validation contract | 33/40 | 40/40 |
| Backtest contract | 32/40 | 40/40 |
| Exact signal vectors | 8/32 | 32/32 |
| Paper decisions with oracle signals | 4/32 | 32/32 |
| Paper decisions with engine signals | 4/32 | 32/32 |
| Silent rule alterations | 11/40 | 0/40 |

Mean signal agreement changed from 88.52% to 100.00%.
The original four matching paper cases required no trades. All 28 cases with expected trade
activity now match the independent decision reference.

The measured single-pass median offline latency was 21.30 ms before
and 23.49 ms after. P95 was 36.14 ms before and
42.18 ms after. These are local mixed-workload observations, not a latency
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
