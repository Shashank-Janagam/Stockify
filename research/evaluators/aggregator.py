"""
Statistical aggregator for experimental results: computes sample counts,
means, standard deviations, 95% confidence intervals, median/P95 latencies,
and paired comparisons across configurations.
"""

import math
from typing import Any, Dict, List, Optional

import numpy as np


def _summarize_metric(values: List[float]) -> Dict[str, Optional[float]]:
    if not values:
        return {"n": 0, "mean": None, "std": None, "ci95": None, "median": None, "p95": None}
    arr = np.array(values, dtype=float)
    n = len(arr)
    mean = float(np.mean(arr))
    std = float(np.std(arr, ddof=1)) if n > 1 else 0.0
    ci95 = float(1.96 * std / math.sqrt(n)) if n > 1 else 0.0
    return {
        "n": int(n),
        "mean": round(mean, 4),
        "std": round(std, 4),
        "ci95": round(ci95, 4),
        "median": round(float(np.median(arr)), 4),
        "p95": round(float(np.percentile(arr, 95)), 4),
    }


METRIC_KEYS = [
    "intent_accuracy",
    "task_completion",
    "multi_step_completion",
    "tool_precision",
    "tool_recall",
    "tool_f1",
    "tool_arg_accuracy",
    "numerical_accuracy",
    "hallucination_rate",
    "transaction_correctness",
    "confirmation_compliance",
    "duplicate_transaction_rate",
    "cross_user_isolation",
    "latency_ms",
    "total_tokens",
    "llm_api_calls",
    "num_tool_calls",
    "is_failure",
    "is_timeout",
]


def aggregate_scores(scored_rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    by_config: Dict[str, List[Dict[str, Any]]] = {}
    for row in scored_rows:
        by_config.setdefault(row["configuration"], []).append(row)

    overall: Dict[str, Any] = {}
    by_category: Dict[str, Any] = {}
    by_difficulty: Dict[str, Any] = {}

    for cfg, rows in by_config.items():
        overall[cfg] = {}
        for k in METRIC_KEYS:
            vals = [float(r[k]) for r in rows if r.get(k) is not None]
            overall[cfg][k] = _summarize_metric(vals)

        costs = [float(r["api_cost_usd"]) for r in rows if r.get("api_cost_usd") is not None]
        overall[cfg]["total_api_cost_usd"] = round(sum(costs), 6) if costs else None

        cat_groups: Dict[str, List[Dict[str, Any]]] = {}
        diff_groups: Dict[str, List[Dict[str, Any]]] = {}
        for r in rows:
            cat_groups.setdefault(r["category"], []).append(r)
            diff_groups.setdefault(r["difficulty"], []).append(r)

        by_category[cfg] = {
            cat: {
                "n": len(crows),
                "task_completion": _summarize_metric([float(x["task_completion"]) for x in crows if x.get("task_completion") is not None]),
                "hallucination_rate": _summarize_metric([float(x["hallucination_rate"]) for x in crows if x.get("hallucination_rate") is not None]),
                "latency_ms": _summarize_metric([float(x["latency_ms"]) for x in crows if x.get("latency_ms") is not None]),
            }
            for cat, crows in cat_groups.items()
        }
        by_difficulty[cfg] = {
            diff: {
                "n": len(drows),
                "task_completion": _summarize_metric([float(x["task_completion"]) for x in drows if x.get("task_completion") is not None]),
                "latency_ms": _summarize_metric([float(x["latency_ms"]) for x in drows if x.get("latency_ms") is not None]),
            }
            for diff, drows in diff_groups.items()
        }

    # Paired comparisons: Config C vs Baseline A and Baseline B on matching (task_id, repetition)
    paired_comparisons: Dict[str, Any] = {}
    index_by_cfg_key = {
        (r["configuration"], r["task_id"], r["repetition"]): r
        for r in scored_rows
    }
    for target, label, peers in [
        ("config_c_aegis","config_c",("baseline_a_standalone","baseline_b_single_agent")),
        ("config_d_adaptive","config_d",("baseline_a_standalone","baseline_b_single_agent","config_c_aegis"))]:
        if target not in by_config:
            continue
        for base in peers:
            if base not in by_config:
                continue
            diffs_tc: List[float] = []
            for r in by_config[target]:
                other = index_by_cfg_key.get((base, r["task_id"], r["repetition"]))
                if other is not None:
                    diffs_tc.append(float(r["task_completion"]) - float(other["task_completion"]))
            paired_comparisons[f"{label}_minus_{base}_task_completion"] = _summarize_metric(diffs_tc)

    return {
        "overall": overall,
        "by_category": by_category,
        "by_difficulty": by_difficulty,
        "paired_comparisons": paired_comparisons,
    }
