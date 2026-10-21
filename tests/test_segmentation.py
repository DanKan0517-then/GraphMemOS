import random

import pytest

from evaluation.segmentation_fixtures import SCENARIOS, all_scenarios, evaluate, label_to_episode
from memory.episode_segmentation import MemoryFormationEngine, extract_features
from collector.event_schema import Event


@pytest.mark.parametrize("make", SCENARIOS, ids=lambda f: f.__name__)
def test_scenario_meets_acceptance_criteria(make):
    sc = make()
    episodes = MemoryFormationEngine().segment(list(sc.events))
    m = evaluate(sc, episodes)
    assert m["incorrect_merges"] == 0, m
    assert m["fragmentation"] == 0, m
    assert m["duplicate_episodes"] == 0, m
    assert m["coverage"] == 1.0, m
    assert m["boundary_accuracy"] == 1.0, m


def test_v2_beats_v1_baseline():
    v1 = v2 = 0
    for sc in all_scenarios():
        v1 += evaluate(sc, MemoryFormationEngine().segment_pairwise(list(sc.events)))["fragmentation"]
        v2 += evaluate(sc, MemoryFormationEngine().segment(list(sc.events)))["fragmentation"]
    assert v2 < v1


@pytest.mark.parametrize("make", SCENARIOS, ids=lambda f: f.__name__)
def test_deterministic_and_order_independent(make):
    sc = make()
    a = MemoryFormationEngine().segment(list(sc.events))
    shuffled = list(sc.events)
    random.Random(7).shuffle(shuffled)
    b = MemoryFormationEngine().segment(shuffled)
    assert [(ep.episode_id, [e.event_id for e in ep.events]) for ep in a] == \
           [(ep.episode_id, [e.event_id for e in ep.events]) for ep in b]


def test_every_event_is_explained():
    for sc in all_scenarios():
        engine = MemoryFormationEngine()
        episodes = engine.segment(list(sc.events))
        in_eps = {e.event_id for ep in episodes for e in ep.events}
        excluded = {x["event_id"] for x in engine.last_run["excluded"]}
        assert in_eps | excluded == {e.event_id for e in sc.events}
        for ep in episodes:
            assert ep.boundary["start_reason"] and ep.boundary["end_reason"]
            for e in ep.events:
                assert ep.assignments[e.event_id]["reason"]
        for x in engine.last_run["excluded"]:
            assert x["reason"]


def test_follow_up_is_linked_not_merged():
    from evaluation.segmentation_fixtures import scenario_follow_up
    sc = scenario_follow_up()
    episodes = MemoryFormationEngine().segment(sc.events)
    by_label = label_to_episode(sc, episodes)
    a, b = by_label["A"], by_label["B"]
    assert a.episode_id != b.episode_id
    assert any(r["episode_id"] == a.episode_id and r["relation"] == "follow_up_of" for r in b.related)


def test_meeting_is_its_own_bounded_episode():
    from evaluation.segmentation_fixtures import scenario_meeting_during_work
    sc = scenario_meeting_during_work()
    episodes = MemoryFormationEngine().segment(sc.events)
    by_label = label_to_episode(sc, episodes)
    assert by_label["M"].kind == "meeting"
    assert by_label["M"].title == "Quarterly planning"
    assert by_label["A"].kind == "work"
    assert any(r["relation"] == "concurrent_with" for r in by_label["A"].related)


def test_structure_is_evidence_based():
    from evaluation.segmentation_fixtures import scenario_multiple_issues, scenario_continuous_coding
    ep = MemoryFormationEngine().segment(scenario_multiple_issues().events)[0]
    assert ep.title.startswith("Expire tokens")
    assert ep.objective == {"text": "Expire tokens and fix refresh (#41, #42)", "source": "commit message", "inferred": False}
    assert {"dev/payments-api#41", "dev/payments-api#42"} <= set(ep.details["issues"])
    assert ep.details["outcome"]["status"] == "pushed"
    ep = MemoryFormationEngine().segment(scenario_continuous_coding().events)[0]
    assert ep.problem.startswith("Command failed: pytest")
    assert ep.resolution == "Modified tokens.py" or ep.resolution == "Modified auth.py"
    assert {f["path"] for f in ep.details["files"]} == {"auth.py", "tokens.py"}


def test_no_fabricated_objective_without_evidence():
    from evaluation.segmentation_fixtures import scenario_concurrent_projects
    eps = MemoryFormationEngine().segment(scenario_concurrent_projects().events)
    infra = next(ep for ep in eps if ep.project == "infra-scripts")
    assert infra.objective is None  # only terminal commands: no task is invented


def test_vscode_window_title_gives_project_hint():
    f = extract_features(Event(connector="system", event_type="app_focused",
                               summary="Switched to Code: auth.py — payments-api",
                               metadata={"app": "Code", "window_title": "auth.py — payments-api"}))
    assert (f.project, f.strength) == ("payments-api", "hint")
    f = extract_features(Event(connector="system", event_type="app_focused", project="Brave Browser",
                               summary="Switched to Brave Browser", metadata={"app": "Brave Browser"}))
    assert f.project == ""  # legacy rows stored the app name as project: ignored


def test_provisional_until_inactivity_gap_passes():
    from evaluation.segmentation_fixtures import scenario_continuous_coding, BASE
    from datetime import timedelta
    sc = scenario_continuous_coding()
    ep = MemoryFormationEngine().segment(sc.events, now=BASE + timedelta(minutes=20))[0]
    assert ep.status == "provisional"
    ep = MemoryFormationEngine().segment(sc.events, now=BASE + timedelta(hours=3))[0]
    assert ep.status == "finalized"


def test_empty_input():
    assert MemoryFormationEngine().segment([]) == []
