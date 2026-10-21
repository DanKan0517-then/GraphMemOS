"""
Episode segmentation benchmark on the labeled fixtures in
evaluation/segmentation_fixtures.py — v1 (greedy adjacent-pair scoring)
vs v2 (event-vs-episode threads). Prints per-scenario and total metrics.

    python3 evaluation/segmentation_benchmark.py

Acceptance criteria (enforced by tests/test_segmentation.py for v2):
  incorrect merges = 0, fragmentation = 0, duplicate episodes = 0,
  coverage = 100%, boundary accuracy = 100% on every scenario.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from evaluation.segmentation_fixtures import all_scenarios, evaluate  # noqa: E402
from memory.episode_segmentation import MemoryFormationEngine  # noqa: E402

COLUMNS = ["true_episodes", "predicted_episodes", "incorrect_merges", "fragmentation",
           "duplicate_episodes", "coverage", "boundary_accuracy", "pair_f1"]
SHORT = ["true", "pred", "merge", "frag", "dup", "cover", "bound", "F1"]


def run():
    results = {"v1": [], "v2": []}
    for sc in all_scenarios():
        engine = MemoryFormationEngine()
        results["v1"].append(evaluate(sc, engine.segment_pairwise(list(sc.events))))
        results["v2"].append(evaluate(sc, MemoryFormationEngine().segment(list(sc.events))))
    return results


def totals(rows):
    n = len(rows)
    return {
        "true_episodes": sum(r["true_episodes"] for r in rows),
        "predicted_episodes": sum(r["predicted_episodes"] for r in rows),
        "incorrect_merges": sum(r["incorrect_merges"] for r in rows),
        "fragmentation": sum(r["fragmentation"] for r in rows),
        "duplicate_episodes": sum(r["duplicate_episodes"] for r in rows),
        "coverage": round(sum(r["coverage"] for r in rows) / n, 3),
        "boundary_accuracy": round(sum(r["boundary_accuracy"] for r in rows) / n, 3),
        "pair_f1": round(sum(r["pair_f1"] for r in rows) / n, 3),
    }


def main():
    results = run()
    for version in ("v1", "v2"):
        print(f"\n{version}  " + "".join(f"{h:>7}" for h in SHORT))
        for r in results[version]:
            print(f"{r['scenario']:<4}" + "".join(f"{r[c]:>7}" for c in COLUMNS))
        t = totals(results[version])
        print("all " + "".join(f"{t[c]:>7}" for c in COLUMNS))


if __name__ == "__main__":
    main()
