"""
Minimal evaluation harness for two of the five Section 7 metrics:
  - Memory Retrieval Accuracy: does the top vector-search hit match the
    ground-truth episode for a question about that episode?
  - Temporal Retrieval Accuracy: does the matched episode's time window
    contain the ground-truth timestamp?

This runs against the two-episode session produced by
demo/simulate_session.py. It's intentionally small — a real benchmark
run (Section 7) needs several 30-minute controlled sessions with
ground truth recorded per the report's plan; this proves the scoring
methodology works end to end on real output.
"""
import os
import sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from demo.simulate_session import run


def evaluate():
    result = run()
    episodes = result["episodes"]
    reasoning_inputs = (result["graph"], result["vectors"], episodes)

    from retrieval.reasoning_engine import ReasoningEngine
    engine = ReasoningEngine(*reasoning_inputs)

    # ground truth: question -> expected episode_id
    test_cases = [
        ("why did database.py change?", episodes[0].episode_id),
        ("what happened with the JWT auth work?", episodes[0].episode_id),
        ("what did I do with README.md?", episodes[1].episode_id),
    ]

    correct_retrieval = 0
    correct_temporal = 0
    for question, expected_id in test_cases:
        result = engine.answer(question)
        matched = result["matched_episode"]
        if matched == expected_id:
            correct_retrieval += 1
        expected_ep = next(e for e in episodes if e.episode_id == expected_id)
        matched_ep = next(e for e in episodes if e.episode_id == matched)
        # temporal accuracy: matched episode's window overlaps expected's
        if not (matched_ep.end < expected_ep.start or matched_ep.start > expected_ep.end):
            correct_temporal += 1

    n = len(test_cases)
    print("\n" + "=" * 60)
    print("EVALUATION (Section 7 metrics, on this demo session)")
    print("=" * 60)
    print(f"Memory Retrieval Accuracy:   {correct_retrieval}/{n} "
          f"({100*correct_retrieval/n:.0f}%)")
    print(f"Temporal Retrieval Accuracy: {correct_temporal}/{n} "
          f"({100*correct_temporal/n:.0f}%)")
    print("\nNote: this is a 2-episode smoke test, not the full Software")
    print("Workflow Memory Benchmark (Section 7) — that needs several")
    print("real 30-minute sessions with recorded ground truth.")


if __name__ == "__main__":
    evaluate()
