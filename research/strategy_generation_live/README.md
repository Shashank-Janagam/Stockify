# Adaptive AEGIS strategy generation experiment

## Current 40-request pilot

Use `python research/strategy_generation_live/pilot40.py` for offline preflight. The prior full protocol below is paused. Use only the pilot with a verified free project alias via `--free-key` and set `--gap` in seconds to respect the available quota. Preserve the results/pilot40 directory across resumes. Each request reserves a permanent slot before transmission. No automatic retries or key rotation. Any interrupted requests consume their slots.

The fixed purposive sample is S02, S07, S11, S15, S19, S23, S27, S30, S34 and S36. All three arms see each prompt once in rotating order. A and C use one call each. B uses a fixed single-agent workflow with a generation tool, local validation and one feedback turn. Maximum 10 + 20 + 10 requests. All use the same Gemini REST transport, provider safety defaults, temperature zero, 4096 output token limit and a two-request ceiling per trial. C runs the adaptive graph with the research transport. Latency includes pacing. Interpret eight executable and two ambiguous prompts separately. The intervals describe prompt resampling only. No repetition or full-suite inference is supported.

This directory is an independent research harness. It does not write production data, place orders, access brokers, or alter application code. No trial is a live trade. `run.py` uses the frozen prompts and `score.py` alone reads the frozen expected strategies and signals. The input fixture hashes are verified before scoring.

## Prior evidence and why this run is needed

The `strategy_audit_20261217` audit contains 40 prompts (32 executable, 8 ambiguous) and a fixed 280-bar fixture. Its corrected deterministic validator/backtest passed 40/40 and its signal/paper-decision comparisons passed 32/32. It did **not** make model calls or assess strategy generation. The `results/live_pilot` experiment had 10 different financial tasks, three configurations, one repetition, 30 trials and 32 model calls (126,336 tokens recorded). Its tasks are not these strategy prompts. The `adaptive_live_40` traces likewise concern different broad tasks. Existing traces therefore cannot estimate strategy-generation accuracy for the frozen 40 cases.

## Conditions

* A: standalone model, no tools.
* B: one model-driven agent with isolated generation and deterministic Studio validation tools.
* C: the production `build_graph(adaptive=True)` route for a strategy draft, which routes to `studio_read` and `prepare_strategy_draft`; it is a fast path, not the multi-agent planner. Database reads are disabled and the route is checked before invoking the graph.

All use the configured Gemini model ID `gemini-3.5-flash-lite`, temperature zero, the same prompt fixture defaults, and a five-model-call trial ceiling. The production C system prompt and Studio normalization differ from A/B; the harness records all request/response messages and these are material configuration differences. The provider may expose resolved model version in response metadata; if absent, it is missing rather than inferred. Output caps and provider safety settings follow SDK defaults because the C production path does not set them; exact parity cannot be asserted.

## Plan and API budget

There are 40 prompts × 3 conditions × 3 repetitions = 360 trials. A and C normally take one model call each; B can take up to five, so nominal usage is about 360–720 calls and the hard upper bound is 840 calls with the current per-trial cap (A/C one each, B five). At the prior pilot's mean of roughly 3,948 tokens per call this is approximately 1.4–3.3 million tokens; actual input length, tool loops and model metadata may differ. No spend estimate is reliable without the project's current price/quota. The default cap is 100 calls per UTC day and 30 seconds between calls, yielding a multi-day run. Stop on rate limits; inspect the provider dashboard before each resumption. Do not enable billing to complete the study.

The repository has four configured Gemini key aliases and `AEGIS_MODEL=gemini-3.5-flash-lite`; the harness does not print keys. A credential in a local file does not prove model availability, free-tier status or remaining quota. Verify those in the Gemini AI Studio project dashboard before `--live`.

## Run

Offline preflight: `python research/strategy_generation_live/run.py`

Offline mock smoke only: `python research/strategy_generation_live/smoke.py`

After confirming free-tier quota and reviewing this protocol, a small live batch can be started with `python research/strategy_generation_live/run.py --live --max-new-trials 3`. Resume by repeating with a larger `--max-new-trials`. Each trial is appended and fsynced to `results/trials.jsonl`; existing keys are skipped. Keep the same model/settings across resumes. `--daily-call-cap` and `--min-call-gap` can be lowered to match the project's quota. A rate-limited trial remains in the denominator; remove/retry it only under a documented new analysis plan.

Generate tables and figures with `python research/strategy_generation_live/report.py research/strategy_generation_live/results`. Outputs are `scored.csv/json`, `summary.json`, `comparison_table.csv`, `failure_analysis.json`, and publication-ready PNG/PDF comparison charts when matplotlib is installed. Partial results are explicitly marked incomplete; no accuracy claim should be made from a partial run. The 95% interval resamples prompts, preserving their repetitions as clusters. Failures, timeouts and invalid outputs count as incorrect in the primary denominator.

The offline scorer checks exact normalized trees and risk parameters, then separately evaluates buy/sell signals and paper decisions with the independent scalar oracle. The eight ambiguous cases are scored for clarification/rejection and unsupported assumptions, apart from executable-case accuracy. All raw responses, per-call messages, token metadata if reported, latency, errors, tool traces and generated outputs are retained in the trial ledger. Missing token counts remain null.
