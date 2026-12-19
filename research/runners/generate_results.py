"""
Publication-quality IEEE table and chart generator.
Reads actual experimental outputs from aggregated_summary.json and scored_trials.json
and exports LaTeX/Markdown tables plus PNG, SVG, and PDF figures.
Never hardcodes numbers.
"""

import argparse
import json
import os
import sys
from typing import Any, Dict, List

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

RESEARCH_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG_LABELS = {
    "config_d_adaptive": "Config D\n(Adaptive AEGIS)",
    "baseline_a_standalone": "Baseline A\n(Standalone)",
    "baseline_b_single_agent": "Baseline B\n(Single-Agent)",
    "config_c_aegis": "Config C\n(AEGIS)",
}


def _save_fig(fig: plt.Figure, out_dir: str, stem: str) -> None:
    for ext in ("png", "svg", "pdf"):
        fig.savefig(os.path.join(out_dir, f"{stem}.{ext}"), dpi=300, bbox_inches="tight")
    plt.close(fig)


def generate_tables(summary: Dict[str, Any], out_dir: str) -> None:
    overall = summary.get("overall", {})
    configs = [c for c in CONFIG_LABELS if c in overall]

    md_lines = [
        "| Configuration | n | Task Comp. (%) | Num. Acc. (%) | Tool F1 | Halluc. (%) | Median Lat. (ms) | P95 Lat. (ms) | Mean Tokens | Failures (%) |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    tex_lines = [
        "\\begin{table}[t]",
        "\\centering",
        "\\caption{Overall Experimental Comparison Across Architectures}",
        "\\begin{tabular}{lrrrrrrrrr}",
        "\\hline",
        "Config & $n$ & Task\\% & Num\\% & Tool F1 & Halluc\\% & Med(ms) & P95(ms) & Tokens & Fail\\% \\\\",
        "\\hline",
    ]

    for c in configs:
        m = overall[c]
        n = m["task_completion"]["n"]
        tc = (m["task_completion"]["mean"] or 0.0) * 100
        na = (m["numerical_accuracy"]["mean"] or 0.0) * 100
        f1 = m["tool_f1"]["mean"] or 0.0
        hr = (m["hallucination_rate"]["mean"] or 0.0) * 100
        ml = m["latency_ms"]["median"] or 0.0
        p95 = m["latency_ms"]["p95"] or 0.0
        tok = m["total_tokens"]["mean"] or 0.0
        fail = ((m["is_failure"]["mean"] or 0.0) + (m["is_timeout"]["mean"] or 0.0)) * 100
        label = CONFIG_LABELS[c].replace("\n", " ")
        md_lines.append(f"| {label} | {n} | {tc:.1f} | {na:.1f} | {f1:.3f} | {hr:.1f} | {ml:.1f} | {p95:.1f} | {tok:.0f} | {fail:.1f} |")
        tex_lines.append(f"{label} & {n} & {tc:.1f} & {na:.1f} & {f1:.3f} & {hr:.1f} & {ml:.1f} & {p95:.1f} & {tok:.0f} & {fail:.1f} \\\\")

    tex_lines.extend(["\\hline", "\\end{tabular}", "\\end{table}"])

    with open(os.path.join(out_dir, "table_overall.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(md_lines) + "\n")
    with open(os.path.join(out_dir, "table_overall.tex"), "w", encoding="utf-8") as f:
        f.write("\n".join(tex_lines) + "\n")


def generate_charts(summary: Dict[str, Any], scored_rows: List[Dict[str, Any]], plots_dir: str) -> None:
    os.makedirs(plots_dir, exist_ok=True)
    overall = summary.get("overall", {})
    configs = [c for c in CONFIG_LABELS if c in overall]
    labels = [CONFIG_LABELS[c] for c in configs]
    x = np.arange(len(configs))

    # 1. Overall comparison (Task Completion & Numerical Accuracy with 95% CI)
    fig, ax = plt.subplots(figsize=(6.5, 4.0))
    tc_means = [(overall[c]["task_completion"]["mean"] or 0) * 100 for c in configs]
    tc_ci = [(overall[c]["task_completion"]["ci95"] or 0) * 100 for c in configs]
    na_means = [(overall[c]["numerical_accuracy"]["mean"] or 0) * 100 for c in configs]
    na_ci = [(overall[c]["numerical_accuracy"]["ci95"] or 0) * 100 for c in configs]
    w = 0.35
    ax.bar(x - w / 2, tc_means, w, yerr=tc_ci, capsize=4, label="Task Completion (%)")
    ax.bar(x + w / 2, na_means, w, yerr=na_ci, capsize=4, label="Numerical Accuracy (%)")
    ax.set_xticks(x)
    ax.set_xticklabels(labels)
    ax.set_ylim(0, 110)
    ax.set_ylabel("Percentage (%)")
    ax.set_title("Overall Performance Comparison (95% CI)")
    ax.legend()
    ax.grid(axis="y", linestyle="--", alpha=0.4)
    _save_fig(fig, plots_dir, "fig1_overall_comparison")

    # 2. Accuracy by task category
    by_cat = summary.get("by_category", {})
    all_cats = sorted({cat for cfg_d in by_cat.values() for cat in cfg_d.keys()})
    if all_cats:
        fig, ax = plt.subplots(figsize=(10.5, 4.5))
        cx = np.arange(len(all_cats))
        bw = 0.25
        for idx, c in enumerate(configs):
            vals = [(by_cat.get(c, {}).get(cat, {}).get("task_completion", {}).get("mean") or 0) * 100 for cat in all_cats]
            ax.bar(cx + (idx - 1) * bw, vals, bw, label=CONFIG_LABELS[c].replace("\n", " "))
        ax.set_xticks(cx)
        ax.set_xticklabels([k.replace("_", "\n") for k in all_cats], fontsize=8)
        ax.set_ylim(0, 110)
        ax.set_ylabel("Task Completion (%)")
        ax.set_title("Task Completion Accuracy by Category")
        ax.legend()
        ax.grid(axis="y", linestyle="--", alpha=0.4)
        _save_fig(fig, plots_dir, "fig2_accuracy_by_category")

    # 3. Tool selection performance (Precision, Recall, F1)
    fig, ax = plt.subplots(figsize=(6.5, 4.0))
    w = 0.25
    for idx, metric in enumerate(("tool_precision", "tool_recall", "tool_f1")):
        vals = [overall[c][metric]["mean"] or 0 for c in configs]
        ax.bar(x + (idx - 1) * w, vals, w, label=metric.replace("tool_", "").title())
    ax.set_xticks(x)
    ax.set_xticklabels(labels)
    ax.set_ylim(0, 1.15)
    ax.set_ylabel("Score")
    ax.set_title("Tool Selection Precision, Recall, and F1")
    ax.legend()
    ax.grid(axis="y", linestyle="--", alpha=0.4)
    _save_fig(fig, plots_dir, "fig3_tool_selection")

    # 4. Hallucination comparison
    fig, ax = plt.subplots(figsize=(5.5, 3.8))
    h_vals = [(overall[c]["hallucination_rate"]["mean"] or 0) * 100 for c in configs]
    h_ci = [(overall[c]["hallucination_rate"]["ci95"] or 0) * 100 for c in configs]
    ax.bar(x, h_vals, 0.5, yerr=h_ci, capsize=4, color="#dc2626", alpha=0.85)
    ax.set_xticks(x)
    ax.set_xticklabels(labels)
    ax.set_ylabel("Hallucination Rate (%)")
    ax.set_title("Unsupported Claim & Hallucination Rate")
    ax.grid(axis="y", linestyle="--", alpha=0.4)
    _save_fig(fig, plots_dir, "fig4_hallucination_rate")

    # 5. Latency distribution (Boxplot)
    fig, ax = plt.subplots(figsize=(6.0, 4.0))
    lat_data = [[r["latency_ms"] for r in scored_rows if r["configuration"] == c] for c in configs]
    ax.boxplot(lat_data, tick_labels=labels, showfliers=True)
    ax.set_ylabel("End-to-End Latency (ms)")
    ax.set_title("Response Latency Distribution")
    ax.grid(axis="y", linestyle="--", alpha=0.4)
    _save_fig(fig, plots_dir, "fig5_latency_distribution")

    # 6. Token consumption comparison
    fig, ax = plt.subplots(figsize=(5.8, 3.8))
    tok_vals = [overall[c]["total_tokens"]["mean"] or 0 for c in configs]
    tok_ci = [overall[c]["total_tokens"]["ci95"] or 0 for c in configs]
    ax.bar(x, tok_vals, 0.5, yerr=tok_ci, capsize=4)
    ax.set_xticks(x)
    ax.set_xticklabels(labels)
    ax.set_ylabel("Mean Total Tokens / Trial")
    ax.set_title("Token Consumption Comparison")
    ax.grid(axis="y", linestyle="--", alpha=0.4)
    _save_fig(fig, plots_dir, "fig6_token_consumption")

    # 7. Transaction reliability
    fig, ax = plt.subplots(figsize=(6.5, 4.0))
    w = 0.25
    tx_c = [(overall[c]["transaction_correctness"]["mean"] or 0) * 100 for c in configs]
    conf_c = [(overall[c]["confirmation_compliance"]["mean"] or 0) * 100 for c in configs]
    dup_c = [(overall[c]["duplicate_transaction_rate"]["mean"] or 0) * 100 for c in configs]
    ax.bar(x - w, tx_c, w, label="Tx Correctness (%)")
    ax.bar(x, conf_c, w, label="Confirm Compliance (%)")
    ax.bar(x + w, dup_c, w, label="Duplicate Tx Rate (%)")
    ax.set_xticks(x)
    ax.set_xticklabels(labels)
    ax.set_ylim(0, 110)
    ax.set_ylabel("Percentage (%)")
    ax.set_title("Transaction Reliability & Idempotency")
    ax.legend()
    ax.grid(axis="y", linestyle="--", alpha=0.4)
    _save_fig(fig, plots_dir, "fig7_transaction_reliability")

    # 8. Performance by task complexity
    by_diff = summary.get("by_difficulty", {})
    diffs = [d for d in ("easy", "medium", "hard", "adversarial") if any(d in by_diff.get(c, {}) for c in configs)]
    if diffs:
        fig, ax = plt.subplots(figsize=(7.0, 4.0))
        dx = np.arange(len(diffs))
        bw = 0.25
        for idx, c in enumerate(configs):
            vals = [(by_diff.get(c, {}).get(d, {}).get("task_completion", {}).get("mean") or 0) * 100 for d in diffs]
            ax.bar(dx + (idx - 1) * bw, vals, bw, label=CONFIG_LABELS[c].replace("\n", " "))
        ax.set_xticks(dx)
        ax.set_xticklabels([d.title() for d in diffs])
        ax.set_ylim(0, 110)
        ax.set_ylabel("Task Completion (%)")
        ax.set_title("Performance by Task Complexity")
        ax.legend()
        ax.grid(axis="y", linestyle="--", alpha=0.4)
        _save_fig(fig, plots_dir, "fig8_performance_by_complexity")

    # 9. Failure category distribution
    fig, ax = plt.subplots(figsize=(6.0, 3.8))
    fail_vals = [(overall[c]["is_failure"]["mean"] or 0) * 100 for c in configs]
    to_vals = [(overall[c]["is_timeout"]["mean"] or 0) * 100 for c in configs]
    ax.bar(x - 0.18, fail_vals, 0.35, label="Errors (%)")
    ax.bar(x + 0.18, to_vals, 0.35, label="Timeouts (%)")
    ax.set_xticks(x)
    ax.set_xticklabels(labels)
    ax.set_ylabel("Rate (%)")
    ax.set_title("Failure & Timeout Distribution")
    ax.legend()
    ax.grid(axis="y", linestyle="--", alpha=0.4)
    _save_fig(fig, plots_dir, "fig9_failure_distribution")


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate IEEE tables and plots from benchmark results")
    parser.add_argument("--results-dir", default="results/smoke_test")
    parser.add_argument("--plots-dir", default="plots/smoke_test")
    args = parser.parse_args()

    res_dir = os.path.join(RESEARCH_ROOT, args.results_dir)
    plots_dir = os.path.join(RESEARCH_ROOT, args.plots_dir)
    with open(os.path.join(res_dir, "aggregated_summary.json"), "r", encoding="utf-8") as f:
        summary = json.load(f)
    with open(os.path.join(res_dir, "scored_trials.json"), "r", encoding="utf-8") as f:
        scored_rows = json.load(f)

    generate_tables(summary, res_dir)
    generate_charts(summary, scored_rows, plots_dir)
    print(f"Generated tables in {res_dir} and charts in {plots_dir}")


if __name__ == "__main__":
    main()
