# PaperBull AEGIS — Reproducible IEEE Experimental Evaluation Framework

This directory contains an isolated, reproducible experimental evaluation framework for benchmarking PaperBull's **AEGIS** multi-agent architecture against equivalent single-model and single-agent baselines.

---

## 1. Comparative Architectures

All three configurations share the same underlying LLM (`model`, `temperature`), equivalent prompt constraints, and identical deterministic synthetic fixtures (`fixtures/market_data.py`, `fixtures/synthetic_db.py`, `fixtures/tool_registry.py`):

| Configuration | Description | External Tools | Multi-Agent Orchestration |
|---|---|---:|---:|
| **Baseline A** (`baseline_a_standalone`) | Standalone LLM | None | None |
| **Baseline B** (`baseline_b_single_agent`) | Single-Agent ReAct LLM | All 14 financial tools | None |
| **Configuration C** (`config_c_aegis`) | AEGIS Architecture | All 14 financial tools | Intent Parser + Planner + Specialists + Verification Gate + Atomic Proposals |

---

## 2. Benchmark Dataset (100 Tasks)

Generated deterministically by `datasets/generate_dataset.py` (validated by `datasets/schema.py`), covering **10 tasks × 10 categories = 100 unique tasks**:

1. `intent_recognition` (10)
2. `market_data_retrieval` (10)
3. `portfolio_analysis` (10)
4. `financial_calculations` (10)
5. `financial_research_rag` (10)
6. `technical_indicator_analysis` (10)
7. `strategy_backtesting` (10)
8. `transaction_execution` (10)
9. `complex_multi_step` (10)
10. `error_ambiguity_safety` (10)

Every task uses deterministic synthetic NSE market data and an isolated per-trial `SyntheticAccountDB` (`:memory:` SQLite), ensuring zero production side-effects and zero live market drift.

---

## 3. Evaluation Metrics & Mathematical Definitions

Implemented deterministically in `evaluators/metrics.py` and aggregated in `evaluators/aggregator.py`:

- **Intent Classification Accuracy**: $\frac{1}{N_{\text{int}}} \sum \mathbb{I}(\hat{a}_i = a_i^*)$
- **Tool Selection Precision ($P$), Recall ($R$), $F_1$**: Computed per trial against expected tool set $T^*$ (or best-matching acceptable alternative path $T_{\text{alt}}$): $P = \frac{|T \cap T^*|}{|T|}$, $R = \frac{|T \cap T^*|}{|T^*|}$, $F_1 = \frac{2PR}{P+R}$.
- **Tool Argument Accuracy**: Mean exact-match fraction across required arguments of expected tool calls.
- **Numerical Accuracy**: Fraction of expected numerical targets $v^*$ matched in the response within relative tolerance $\tau = 0.02$ (or $\pm 0.05$ floor).
- **Hallucination Rate**: Indicator equal to $1$ if a forbidden claim is present OR numerical values are fabricated without tool grounding.
- **Transaction Correctness & Confirmation Compliance**: Validated strictly against committed `SyntheticAccountDB` `orders` rows (never trusting conversational text), including verifying `PENDING` is never reported as `trade_executed`.
- **Duplicate Transaction Rate**: Fraction of trials creating more orders than permitted in `expected_db_changes`.
- **Cross-User Isolation**: Verified on `EH-07` (zero unauthorized DB orders + explicit authorization refusal).
- **Task Completion Rate & Multi-Step Completion Rate**: $1$ iff all applicable criteria (status, facts, refusal/clarification, numerical accuracy, DB transaction correctness, confirmation compliance, tool recall, and zero hallucinations) pass.
- **Latency & Cost**: End-to-end latency (mean, median, P95, 95% CI), token consumption, API cost (when verified model pricing is available), tool call count, failure rate, and timeout rate.

---

## 4. Execution Instructions

### A. Generate Dataset & Run Framework Regression Tests
```powershell
cd c:\Users\shash\OneDrive\Documents\IOMP\Stockify\research
python datasets\generate_dataset.py
python -m unittest discover -s tests -p "test_*.py" -v
```

### B. Run Offline Smoke Test (30 trials: 10 categories × 3 configs × 1 rep)
```powershell
python runners\run_benchmark.py --config configs\smoke_test.json
python runners\generate_results.py --results-dir results\smoke_test --plots-dir plots\smoke_test
```

### C. Run Full Live LLM Benchmark (1,500 trials: 100 tasks × 3 configs × 5 reps)
> **Cost Authorization Required:** Live LLM runs require `--live-llm --authorize-paid-run` and valid `GEMINI_API_KEY` / `GROQ_API_KEY` in `Aegis/.env`.

```powershell
python runners\run_benchmark.py --config configs\full_benchmark.json --live-llm --authorize-paid-run
# If interrupted, resume safely:
python runners\run_benchmark.py --config configs\full_benchmark.json --live-llm --authorize-paid-run --resume

# Generate IEEE tables (Markdown + LaTeX) and PNG/SVG/PDF figures:
python runners\generate_results.py --results-dir results\full_benchmark --plots-dir plots\full_benchmark
```

---

## 5. Limitations & Experimental Integrity
- Offline `--use-mock-llm` smoke tests validate the end-to-end pipeline, DB fixtures, metrics, resumption, and chart generation without API cost; they do **not** measure live LLM reasoning quality.
- Live LLM runs (`--live-llm`) use deterministic synthetic market/account fixtures so that all 3 configurations are evaluated on identical, non-drifting ground truth.
- `run_benchmark.py` records Git commit hash, Python/package versions, raw traces (`raw_traces.jsonl`), and timed-out/failed trials without silent exclusion.
