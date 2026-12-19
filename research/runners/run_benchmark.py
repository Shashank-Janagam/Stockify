"""
Configurable experimental benchmark runner for PaperBull AEGIS IEEE evaluation.

Supports:
- Baseline A (standalone LLM), Baseline B (single-agent LLM), Config C (AEGIS)
- Category selection, repetitions, fixed seeds, concurrency, and rate limiting
- Fresh isolated DB & conversation state per trial
- Structured execution traces, timeout/error tracking, and experiment resumption
- Pre-flight token/cost estimation & explicit authorization gate for paid live LLM runs
- JSON, JSONL, and CSV exports with Git/dependency provenance
"""

import argparse
import csv
import dataclasses
import hashlib
import importlib.metadata
import json
import os
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeoutError
from typing import Any, Dict, List, Optional, Set, Tuple

RESEARCH_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if RESEARCH_ROOT not in sys.path:
    sys.path.insert(0, RESEARCH_ROOT)

from baselines.aegis_runner import AegisConfiguration
from baselines.base import TrialTrace, estimate_cost_usd
from baselines.single_agent_llm import SingleAgentLLMBaseline
from baselines.standalone_llm import StandaloneLLMBaseline
from datasets.generate_dataset import build_dataset
from datasets.schema import BenchmarkDataset
from evaluators.aggregator import aggregate_scores
from evaluators.metrics import score_trial
from fixtures.synthetic_db import SyntheticAccountDB
from fixtures.tool_registry import SyntheticToolSuite

from baselines.adaptive import AdaptiveConfiguration

CONFIG_REGISTRY = {
    "config_d_adaptive": AdaptiveConfiguration(),
    "baseline_a_standalone": StandaloneLLMBaseline(),
    "baseline_b_single_agent": SingleAgentLLMBaseline(),
    "config_c_aegis": AegisConfiguration(),
}


def _git_commit_hash() -> str:
    try:
        return subprocess.check_output(
            ["git", "rev-parse", "HEAD"],
            cwd=RESEARCH_ROOT,
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
    except Exception:
        return "unknown"


def _git_dirty() -> bool:
    try:
        out = subprocess.check_output(
            ["git", "status", "--porcelain"],
            cwd=RESEARCH_ROOT,
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        return bool(out)
    except Exception:
        return True


def _sha256_file(path: str) -> Optional[str]:
    if not os.path.exists(path):
        return None
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _framework_hashes() -> Dict[str, Optional[str]]:
    rel_files = [
        "baselines/base.py",
        "baselines/adaptive.py",
        "baselines/standalone_llm.py",
        "baselines/single_agent_llm.py",
        "baselines/aegis_runner.py",
        "evaluators/metrics.py",
        "evaluators/aggregator.py",
        "runners/run_benchmark.py",
        "runners/isolated_trial.py",
        "datasets/benchmark_100.json",
    ]
    from pathlib import Path
    root = Path(RESEARCH_ROOT)
    for folder in ("fixtures","datasets","configs","../Aegis/graphs","../Aegis/models","../Aegis/agents","../Aegis/tools","../Aegis/parsers","../Aegis/execution"):
        for path in (root / folder).rglob("*.json" if folder=="configs" else "*.py"):
            rel_files.append(os.path.relpath(path,root).replace(os.sep,"/"))
    return {rf: _sha256_file(os.path.join(RESEARCH_ROOT, rf)) for rf in sorted(set(rel_files))}


def _dependency_versions() -> Dict[str, str]:
    pkgs = ["pydantic", "numpy", "matplotlib", "langchain-core", "langgraph", "requests"]
    out: Dict[str, str] = {"python": sys.version.split()[0]}
    for p in pkgs:
        try:
            out[p] = importlib.metadata.version(p)
        except Exception:
            out[p] = "not-installed"
    return out


class RateLimiter:
    def __init__(self, rpm: int):
        self.min_interval = 60.0 / max(1, rpm) if rpm > 0 else 0.0
        self._lock = threading.Lock()
        self._last = 0.0

    def wait(self) -> None:
        if self.min_interval <= 0:
            return
        with self._lock:
            now = time.perf_counter()
            sleep_for = self._last + self.min_interval - now
            if sleep_for > 0:
                time.sleep(sleep_for)
            self._last = time.perf_counter()


def estimate_experiment_cost(num_tasks: int, num_configs: int, repetitions: int, model: str) -> Dict[str, Any]:
    planned_trials = num_tasks * num_configs * repetitions
    est_in_per_trial = 900
    est_out_per_trial = 350
    total_in = planned_trials * est_in_per_trial
    total_out = planned_trials * est_out_per_trial
    est_cost = estimate_cost_usd(model, total_in, total_out)
    return {
        "planned_trials": planned_trials,
        "estimated_input_tokens": total_in,
        "estimated_output_tokens": total_out,
        "estimated_total_tokens": total_in + total_out,
        "estimated_cost_usd": est_cost,
        "model": model,
    }


def _load_dataset(dataset_path: str) -> BenchmarkDataset:
    abs_path = os.path.join(RESEARCH_ROOT, dataset_path)
    if os.path.exists(abs_path):
        with open(abs_path, "r", encoding="utf-8") as f:
            return BenchmarkDataset.model_validate_json(f.read())
    return build_dataset()


def run_experiment(cfg: Dict[str, Any], resume: bool = False, authorize_paid_run: bool = False) -> Dict[str, Any]:
    dataset = _load_dataset(cfg.get("dataset_path", "datasets/benchmark_100.json"))
    categories = set(cfg.get("categories") or [])
    max_per_cat = int(cfg.get("max_tasks_per_category") or 999)

    selected_tasks = []
    per_cat_counts: Dict[str, int] = {}
    for t in dataset.tasks:
        if categories and t.category not in categories:
            continue
        cnt = per_cat_counts.get(t.category, 0)
        if cnt >= max_per_cat:
            continue
        per_cat_counts[t.category] = cnt + 1
        selected_tasks.append(t)

    configs_to_run = cfg.get("configurations") or [k for k in CONFIG_REGISTRY if k != "config_d_adaptive"]
    repetitions = int(cfg.get("repetitions", 1))
    model = cfg.get("model", "gemini-3.5-flash-lite")
    temperature = float(cfg.get("temperature", 0.1))
    seed = int(cfg.get("seed", 42))
    timeout_seconds = float(cfg.get("timeout_seconds", 30))
    concurrency = max(1, int(cfg.get("concurrency", 1)))
    use_mock_llm = bool(cfg.get("use_mock_llm", True))

    cost_est = estimate_experiment_cost(len(selected_tasks), len(configs_to_run), repetitions, model)
    if not use_mock_llm and not authorize_paid_run:
        raise RuntimeError(
            "Paid live LLM evaluation requires explicit authorization (--authorize-paid-run). "
            f"Planned trials: {cost_est['planned_trials']}, "
            f"est. tokens: {cost_est['estimated_total_tokens']:,}, "
            f"est. cost USD: {cost_est['estimated_cost_usd']}"
        )

    out_dir = os.path.join(RESEARCH_ROOT, cfg.get("output_dir", "results/smoke_test"))
    original = os.path.realpath(os.path.join(RESEARCH_ROOT, "results/live_pilot"))
    if os.path.normcase(os.path.realpath(out_dir)) == os.path.normcase(original):
        raise ValueError("Original pilot is archived. Select a new output directory.")
    os.makedirs(out_dir, exist_ok=True)
    traces_path = os.path.join(out_dir, "raw_traces.jsonl")
    ledger_path = os.path.join(out_dir, "checkpoint_ledger.json")

    def _make_trial_uid(cfg_name: str, task_id: str, rep: int) -> str:
        return f"{cfg_name}::{task_id}::rep{rep}"

    completed_keys: Set[Tuple[str, str, int]] = set()
    seen_uids: Set[str] = set()
    existing_traces: List[TrialTrace] = []
    if resume and os.path.exists(traces_path):
        with open(traces_path, "r", encoding="utf-8") as f:
            for line in f:
                if not line.strip():
                    continue
                try:
                    d = json.loads(line)
                except json.JSONDecodeError:
                    # Ignore truncated trailing line from a hard interruption
                    continue
                uid_key = d.get("trial_uid") or _make_trial_uid(d["configuration"], d["task_id"], int(d["repetition"]))
                if uid_key in seen_uids:
                    continue
                seen_uids.add(uid_key)
                d.setdefault("trial_uid", uid_key)
                completed_keys.add((d["configuration"], d["task_id"], int(d["repetition"])))
                existing_traces.append(TrialTrace(**d))

    jobs: List[Tuple[str, Any, int]] = []
    for cfg_name in configs_to_run:
        for rep in range(1, repetitions + 1):
            for task in selected_tasks:
                if (cfg_name, task.task_id, rep) not in completed_keys:
                    jobs.append((cfg_name, task, rep))

    limiter = RateLimiter(int(cfg.get("rate_limit_rpm", 0)))
    task_by_id = {t.task_id: t for t in selected_tasks}
    write_lock = threading.Lock()
    stop_event = threading.Event()

    def _exec_job(job: Tuple[str, Any, int]) -> Optional[TrialTrace]:
        if stop_event.is_set():
            return None
        cfg_name, task, rep = job
        limiter.wait()
        if stop_event.is_set():
            return None
        if not use_mock_llm:
            # A spawned process can actually be terminated; a Python thread cannot.
            from runners.isolated_trial import run_isolated_trial
            return run_isolated_trial(cfg_name, task, rep, model, temperature,
                seed + rep, timeout_seconds, False, _make_trial_uid(cfg_name, task.task_id, rep))
        runner = CONFIG_REGISTRY[cfg_name]
        db = SyntheticAccountDB(":memory:")
        db.seed_state(task.initial_state)
        uid = task.initial_state.get("user_id", "eval_user_1")
        tool_suite = SyntheticToolSuite(db=db, user_id=uid, execute_immediately=False)
        trial_seed = seed + rep
        t_uid = _make_trial_uid(cfg_name, task.task_id, rep)
        trial_context: Dict[str, Any] = {}

        try:
            with ThreadPoolExecutor(max_workers=1) as inner_pool:
                fut = inner_pool.submit(
                    runner.run_trial,
                    task=task,
                    db=db,
                    tool_suite=tool_suite,
                    repetition=rep,
                    model=model,
                    temperature=temperature,
                    seed=trial_seed,
                    timeout_seconds=timeout_seconds,
                    use_mock_llm=use_mock_llm,
                    trial_context=trial_context,
                )
                tr = fut.result(timeout=timeout_seconds)
                tr.trial_uid = t_uid
                return tr
        except FuturesTimeoutError:
            cb = trial_context.get("callback")
            in_tok = cb.input_tokens if (cb is not None and cb.llm_calls > 0) else None
            out_tok = cb.output_tokens if (cb is not None and cb.llm_calls > 0) else None
            tot_tok = (in_tok + out_tok) if (in_tok is not None and out_tok is not None) else None
            calls_cnt = cb.llm_calls if (cb is not None and cb.llm_calls > 0) else None
            return TrialTrace(
                trial_uid=t_uid,
                task_id=task.task_id,
                category=task.category,
                difficulty=task.difficulty,
                configuration=cfg_name,
                repetition=rep,
                seed=trial_seed,
                model=model,
                status="timeout",
                latency_ms=timeout_seconds * 1000.0,
                tool_calls=list(tool_suite.recorder.calls),
                input_tokens=in_tok,
                output_tokens=out_tok,
                total_tokens=tot_tok,
                llm_api_calls=calls_cnt,
                api_cost_usd=estimate_cost_usd(model, in_tok, out_tok) if (in_tok is not None and out_tok is not None) else None,
                error_message=f"Trial exceeded timeout ({timeout_seconds}s)",
                db_snapshot={"orders": db.get_orders(uid), "balance": db.get_balance(uid)},
            )
        finally:
            db.close()

    new_traces: List[TrialTrace] = []
    max_budget_usd = cfg.get("max_budget_usd")
    spent_usd = sum(float(tr.api_cost_usd or 0.0) for tr in existing_traces)
    total_calls = sum(int(getattr(tr, "llm_api_calls", 0) or 0) for tr in existing_traces)
    total_tokens = sum(int(tr.total_tokens or 0) for tr in existing_traces)

    if jobs:
        if resume and os.path.exists(traces_path):
            # Rewrite clean deduplicated existing traces so truncated/duplicate lines cannot corrupt appends
            with open(traces_path, "w", encoding="utf-8") as clean_f:
                for tr in existing_traces:
                    clean_f.write(json.dumps(dataclasses.asdict(tr), default=str) + "\n")
        file_mode = "a" if resume and os.path.exists(traces_path) else "w"
        with open(traces_path, file_mode, encoding="utf-8") as trace_file:
            with ThreadPoolExecutor(max_workers=concurrency) as pool:
                for tr in pool.map(_exec_job, jobs):
                    if tr is None:
                        continue
                    with write_lock:
                        if tr.trial_uid in seen_uids:
                            continue
                        seen_uids.add(tr.trial_uid)
                        new_traces.append(tr)
                        trace_file.write(json.dumps(dataclasses.asdict(tr), default=str) + "\n")
                        trace_file.flush()
                        os.fsync(trace_file.fileno())

                        spent_usd += float(tr.api_cost_usd or 0.0)
                        total_calls += int(getattr(tr, "llm_api_calls", 0) or 0)
                        total_tokens += int(tr.total_tokens or 0)
                        with open(ledger_path, "w", encoding="utf-8") as lf:
                            json.dump({
                                "completed_trials": len(seen_uids),
                                "total_llm_api_calls": total_calls,
                                "total_tokens": total_tokens,
                                "cumulative_cost_usd": round(spent_usd, 8),
                                "max_budget_usd": max_budget_usd,
                            }, lf, indent=2)

                        if max_budget_usd is not None and spent_usd > float(max_budget_usd):
                            print(f"[BudgetGuard] Stopping early: spent ${spent_usd:.6f} > max_budget_usd ${float(max_budget_usd):.6f}")
                            stop_event.set()
                            break

    all_traces = existing_traces + new_traces
    scored_rows = [score_trial(task_by_id[tr.task_id], tr) for tr in all_traces if tr.task_id in task_by_id]
    aggregated = aggregate_scores(scored_rows)

    # Export JSON & CSV
    with open(os.path.join(out_dir, "scored_trials.json"), "w", encoding="utf-8") as f:
        json.dump(scored_rows, f, indent=2)

    if scored_rows:
        fieldnames = list(scored_rows[0].keys())
        with open(os.path.join(out_dir, "scored_trials.csv"), "w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=fieldnames)
            writer.writeheader()
            writer.writerows(scored_rows)

    with open(os.path.join(out_dir, "aggregated_summary.json"), "w", encoding="utf-8") as f:
        json.dump(aggregated, f, indent=2)

    metadata = {
        "experiment_name": cfg.get("experiment_name"),
        "git_commit": _git_commit_hash(),
        "git_dirty": _git_dirty(),
        "framework_hashes": _framework_hashes(),
        "effective_config_sha256": hashlib.sha256(json.dumps(cfg,sort_keys=True,default=str).encode()).hexdigest(),
        "dependencies": _dependency_versions(),
        "config": cfg,
        "cost_estimate": cost_est,
        "executed_trials": len(all_traces),
        "new_trials_this_run": len(new_traces),
    }
    with open(os.path.join(out_dir, "metadata.json"), "w", encoding="utf-8") as f:
        json.dump(metadata, f, indent=2)

    return {"metadata": metadata, "aggregated": aggregated, "output_dir": out_dir}


def rescore_traces(raw_traces_path: str, dataset_path: str, out_dir: str) -> Dict[str, Any]:
    """Re-score an existing raw_traces.jsonl read-only into a separate output directory."""
    if os.path.normcase(os.path.realpath(out_dir)) == os.path.normcase(os.path.dirname(os.path.realpath(raw_traces_path))):
        raise ValueError("Rescore into a separate directory")
    dataset = _load_dataset(dataset_path)
    task_by_id = {t.task_id: t for t in dataset.tasks}
    traces: List[TrialTrace] = []
    with open(raw_traces_path, "r", encoding="utf-8") as f:
        for line in f:
            if line.strip():
                traces.append(TrialTrace(**json.loads(line)))

    scored_rows = [score_trial(task_by_id[tr.task_id], tr) for tr in traces if tr.task_id in task_by_id]
    aggregated = aggregate_scores(scored_rows)
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "scored_trials.json"), "w", encoding="utf-8") as f:
        json.dump(scored_rows, f, indent=2)
    if scored_rows:
        with open(os.path.join(out_dir, "scored_trials.csv"), "w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=list(scored_rows[0].keys()))
            writer.writeheader()
            writer.writerows(scored_rows)
    with open(os.path.join(out_dir, "aggregated_summary.json"), "w", encoding="utf-8") as f:
        json.dump(aggregated, f, indent=2)
    return aggregated


def main() -> None:
    parser = argparse.ArgumentParser(description="Run AEGIS IEEE Benchmark")
    parser.add_argument("--config", default="configs/smoke_test.json")
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--live-llm", action="store_true")
    parser.add_argument("--authorize-paid-run", action="store_true")
    parser.add_argument("--repetitions", type=int, default=None)
    parser.add_argument("--rescore-from", default=None, help="Read-only raw_traces.jsonl to re-score into output_dir")
    args = parser.parse_args()

    cfg_path = os.path.join(RESEARCH_ROOT, args.config)
    with open(cfg_path, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    if args.rescore_from:
        out_dir = os.path.join(RESEARCH_ROOT, cfg.get("output_dir", "results/rescore"))
        rescore_traces(os.path.join(RESEARCH_ROOT, args.rescore_from), cfg.get("dataset_path", "datasets/benchmark_100.json"), out_dir)
        print(f"Re-scored {args.rescore_from} -> {out_dir}")
        return

    if args.live_llm:
        cfg["use_mock_llm"] = False
    if args.repetitions is not None:
        cfg["repetitions"] = args.repetitions

    res = run_experiment(cfg, resume=args.resume, authorize_paid_run=args.authorize_paid_run)
    print(f"Completed {res['metadata']['executed_trials']} trials -> {res['output_dir']}")


if __name__ == "__main__":
    main()
