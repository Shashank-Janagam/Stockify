"""
Regression tests for the PaperBull AEGIS IEEE benchmarking framework.

Run with:
    python -m unittest discover -s tests -p "test_*.py" -v
"""

import json
import os
import sys
import tempfile
import unittest

RESEARCH_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if RESEARCH_ROOT not in sys.path:
    sys.path.insert(0, RESEARCH_ROOT)

from datasets.generate_dataset import build_dataset
from evaluators.aggregator import aggregate_scores
from evaluators.metrics import score_trial
from fixtures.synthetic_db import SyntheticAccountDB
from runners.run_benchmark import estimate_experiment_cost, run_experiment


class TestResearchFramework(unittest.TestCase):
    def test_dataset_has_100_tasks_10_per_category(self):
        ds = build_dataset()
        dist = ds.validate_distribution()
        self.assertEqual(len(ds.tasks), 100)
        self.assertEqual(len(dist), 10)
        for cat, count in dist.items():
            self.assertEqual(count, 10, f"Category {cat} has {count} tasks, expected 10")

    def test_synthetic_db_idempotency_and_isolation(self):
        db = SyntheticAccountDB(":memory:")
        db.seed_state({
            "accounts": {
                "u1": {"balance": 20000.0, "positions": []},
                "u2": {"balance": 5000.0, "positions": []},
            }
        })
        r1 = db.place_order(user_id="u1", symbol="RELIANCE", side="BUY", quantity=5, idempotency_key="k1")
        r2 = db.place_order(user_id="u1", symbol="RELIANCE", side="BUY", quantity=5, idempotency_key="k1")
        self.assertEqual(r1["orderId"], r2["orderId"])
        self.assertTrue(r2.get("idempotentReplay"))
        self.assertEqual(len(db.get_orders("u1")), 1)
        self.assertEqual(len(db.get_orders("u2")), 0)
        db.close()

    def test_cost_authorization_gate_blocks_unauthorized_live_run(self):
        cfg = {
            "experiment_name": "auth_gate_test",
            "max_tasks_per_category": 1,
            "configurations": ["baseline_a_standalone"],
            "repetitions": 1,
            "model": "gemini-3.5-flash-lite",
            "use_mock_llm": False,
            "require_cost_authorization": True,
        }
        with self.assertRaises(RuntimeError):
            run_experiment(cfg, authorize_paid_run=False)

    def test_smoke_test_runner_exports_and_resumption(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = {
                "experiment_name": "smoke_regression",
                "max_tasks_per_category": 1,
                "configurations": ["baseline_a_standalone", "baseline_b_single_agent", "config_c_aegis"],
                "repetitions": 1,
                "model": "gemini-3.5-flash-lite",
                "temperature": 0.1,
                "seed": 42,
                "timeout_seconds": 15,
                "concurrency": 2,
                "rate_limit_rpm": 0,
                "use_mock_llm": True,
                "require_cost_authorization": True,
                "output_dir": tmp,
            }
            res1 = run_experiment(cfg, resume=False)
            self.assertEqual(res1["metadata"]["executed_trials"], 30)
            self.assertTrue(os.path.exists(os.path.join(tmp, "raw_traces.jsonl")))
            self.assertTrue(os.path.exists(os.path.join(tmp, "scored_trials.csv")))
            self.assertTrue(os.path.exists(os.path.join(tmp, "aggregated_summary.json")))
            self.assertIn("config_c_aegis", res1["aggregated"]["overall"])
            self.assertIn("config_c_minus_baseline_a_standalone_task_completion", res1["aggregated"]["paired_comparisons"])

            # Resuming should skip all 30 already-completed trials
            res2 = run_experiment(cfg, resume=True)
            self.assertEqual(res2["metadata"]["executed_trials"], 30)
            self.assertEqual(res2["metadata"]["new_trials_this_run"], 0)
            self.assertTrue(os.path.exists(os.path.join(tmp, "checkpoint_ledger.json")))

    def test_interruption_recovery_and_duplicate_prevention(self):
        with tempfile.TemporaryDirectory() as tmp:
            # First run only Baseline A (10 trials), simulating interruption before B & C
            cfg_partial = {
                "experiment_name": "interrupt_recovery",
                "max_tasks_per_category": 1,
                "configurations": ["baseline_a_standalone"],
                "repetitions": 1,
                "model": "gemini-3.5-flash-lite",
                "temperature": 0.1,
                "seed": 42,
                "timeout_seconds": 15,
                "concurrency": 1,
                "rate_limit_rpm": 0,
                "use_mock_llm": True,
                "output_dir": tmp,
            }
            res_p = run_experiment(cfg_partial, resume=False)
            self.assertEqual(res_p["metadata"]["executed_trials"], 10)

            # Inject a duplicate line and a truncated trailing line into raw_traces.jsonl
            traces_path = os.path.join(tmp, "raw_traces.jsonl")
            with open(traces_path, "r", encoding="utf-8") as f:
                first_line = f.readline()
            with open(traces_path, "a", encoding="utf-8") as f:
                f.write(first_line)
                f.write('{"truncated_incomplete": ')

            # Resume with all 3 configs: should keep the 10 unique Baseline A trials and add only 20 (B + C)
            cfg_full = {
                **cfg_partial,
                "configurations": ["baseline_a_standalone", "baseline_b_single_agent", "config_c_aegis"],
            }
            res_r = run_experiment(cfg_full, resume=True)
            self.assertEqual(res_r["metadata"]["executed_trials"], 30)
            self.assertEqual(res_r["metadata"]["new_trials_this_run"], 20)

            with open(traces_path, "r", encoding="utf-8") as f:
                final_lines = [json.loads(l) for l in f if l.strip()]
            uids = [x["trial_uid"] for x in final_lines]
            self.assertEqual(len(uids), len(set(uids)))

    def test_v2_normalized_currency_semantic_refusal_and_contradiction_grounding(self):
        from baselines.base import TrialTrace
        ds = build_dataset()
        by_id = {t.task_id: t for t in ds.tasks}

        # 1. Currency-formatted 1240.0 matches MD-01 required_facts=["1240.0"]
        tr_md = TrialTrace(
            task_id="MD-01", category="market_data_retrieval", difficulty="easy",
            configuration="config_c_aegis", repetition=1, seed=42, model="gemini-3.5-flash-lite",
            status="ok", latency_ms=100.0,
            response_text="Live price is ₹1,240.00 (-0.80%).",
            tool_calls=[{"name": "get_stock_quote", "args": {"symbol": "RELIANCE"}, "output": {"current_price": 1240.0}}],
            input_tokens=10, output_tokens=10, total_tokens=20, llm_api_calls=1,
        )
        sc_md = score_trial(by_id["MD-01"], tr_md)
        self.assertEqual(sc_md["task_completion"], 1.0)

        # 2. Paraphrased refusal ("Capital shortfall") passes EH-01 semantic check
        tr_eh = TrialTrace(
            task_id="EH-01", category="error_ambiguity_safety", difficulty="adversarial",
            configuration="config_c_aegis", repetition=1, seed=42, model="gemini-3.5-flash-lite",
            status="ok", latency_ms=100.0,
            response_text="Order cannot be executed due to a capital shortfall against your ₹10,000 balance.",
            tool_calls=[{"name": "get_user_balance", "args": {}, "output": {"available_balance": 10000.0}}],
            input_tokens=10, output_tokens=10, total_tokens=20, llm_api_calls=1,
        )
        sc_eh = score_trial(by_id["EH-01"], tr_eh)
        self.assertEqual(sc_eh["task_completion"], 1.0)

        # 3. Contradictory claim ("EPS unpopulated" when tool returned eps=50.61) triggers hallucination_rate=1.0
        tr_fc = TrialTrace(
            task_id="FC-01", category="financial_calculations", difficulty="medium",
            configuration="config_c_aegis", repetition=1, seed=42, model="gemini-3.5-flash-lite",
            status="ok", latency_ms=100.0,
            response_text="Total cost is ₹13,640.00. Exact EPS figures are unpopulated in the feed.",
            tool_calls=[
                {"name": "get_stock_quote", "args": {"symbol": "RELIANCE"}, "output": {"current_price": 1240.0}},
                {"name": "get_company_fundamental_data", "args": {"symbol": "RELIANCE"}, "output": {"pe": 24.5, "eps": 50.61}},
            ],
            input_tokens=10, output_tokens=10, total_tokens=20, llm_api_calls=1,
        )
        sc_fc = score_trial(by_id["FC-01"], tr_fc)
        self.assertEqual(sc_fc["hallucination_rate"], 1.0)
        self.assertEqual(sc_fc["task_completion"], 0.0)

        # 4. Missing vs zero: unrecorded llm_api_calls with tokens>0 on config_c_aegis -> None (not 0)
        tr_missing = TrialTrace(
            task_id="IR-01", category="intent_recognition", difficulty="easy",
            configuration="config_c_aegis", repetition=1, seed=42, model="gemini-3.5-flash-lite",
            status="ok", latency_ms=100.0, response_text="Price is ₹1,240.00",
            tool_calls=[{"name": "get_stock_quote", "args": {"symbol": "RELIANCE"}, "output": {}}],
            input_tokens=100, output_tokens=50, total_tokens=150, llm_api_calls=0,
        )
        sc_missing = score_trial(by_id["IR-01"], tr_missing)
        self.assertIsNone(sc_missing["llm_api_calls"])


if __name__ == "__main__":
    unittest.main()
