"""Create tables and figures only from completed live trial records."""
import csv
import json
from pathlib import Path
from score import score_file


def report(directory):
    directory = Path(directory)
    raw = directory / "trials.jsonl"
    if not raw.exists():
        raise FileNotFoundError("No trial records; no research results to report")
    summary = score_file(raw, directory)
    rows = json.loads((directory / "scored.json").read_text(encoding="utf-8"))
    with (directory / "comparison_table.csv").open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(["Configuration", "Executable correct", "Executable denominator", "Accuracy", "Prompt-cluster 95% CI lower", "CI upper", "Ambiguous handled", "Ambiguous denominator", "Failed trials"])
        for config in "ABC":
            s = summary["configurations"].get(config, {})
            n = s.get("specified_n", 0)
            ci = s.get("cluster_ci95") or [None, None]
            writer.writerow([config, s.get("specified_correct", 0), n,
                             s.get("specified_correct", 0)/n if n else None, *ci,
                             s.get("ambiguous_correct", 0), s.get("ambiguous_n", 0), s.get("failures", 0)])
    failures = [r for r in rows if not r["task_correct"]]
    (directory / "failure_analysis.json").write_text(json.dumps(failures, indent=2), encoding="utf-8")
    try:
        import matplotlib.pyplot as plt
    except ImportError:
        return summary
    plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 10, "savefig.dpi": 300})
    fig, ax = plt.subplots(figsize=(7, 4))
    xs, ys, lows, highs = [], [], [], []
    for config in "ABC":
        s = summary["configurations"].get(config, {})
        if not s.get("specified_n"):
            continue
        rate = s["specified_correct"] / s["specified_n"]
        ci = s["cluster_ci95"]
        xs.append(config); ys.append(rate)
        lows.append(rate-ci[0]); highs.append(ci[1]-rate)
    if xs:
        ax.bar(xs, ys, color=["#64748b", "#0f766e", "#1d4ed8"][:len(xs)], width=.55)
        ax.errorbar(xs, ys, yerr=[lows, highs], fmt="none", ecolor="black", capsize=5)
    ax.set_ylim(0, 1)
    ax.set_ylabel("Exact strategy, signals and paper decisions")
    ax.set_xlabel("Configuration")
    ax.set_title("Strategy pilot (8 executable prompts, one run each)" if summary["planned"] == 30
                 else "Executable strategy generation (32 prompts × 3 repetitions)")
    ax.text(.99, -.24, f"Observed {len(rows)}/{summary['planned']} planned trials across both groups",
            transform=ax.transAxes, ha="right", fontsize=8)
    fig.tight_layout()
    fig.savefig(directory / "comparison.png", bbox_inches="tight")
    fig.savefig(directory / "comparison.pdf", bbox_inches="tight")
    plt.close(fig)
    return summary


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    print(json.dumps(report(parser.parse_args().directory), indent=2))
