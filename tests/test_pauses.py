from datetime import timedelta

from evaluation.segmentation_fixtures import BASE, _Builder
from memory.episode_segmentation import MemoryFormationEngine
from memory.episode_service import EpisodeService
from memory.pauses import PauseClock
from storage.episode_store import EpisodeStore
from storage.timeline_store import TimelineStore

M = lambda m: BASE + timedelta(minutes=m)  # noqa: E731


def _resumed_after_pause():
    """Auth work 0–20m, capture paused 25–145m (2h), the same work resumes at 150m —
    first with a related docs page, then more edits."""
    b = _Builder("pause")
    b.vscode_save(0, "auth", "GraphMemOS", "api/auth.py")
    b.term(8, "auth", "GraphMemOS", "pytest tests/test_auth.py", exit_code=1)
    b.vscode_save(20, "auth", "GraphMemOS", "api/auth.py")
    b.add(150, "chrome", "page_visit", "auth", summary="JWT token expiry — PyJWT docs",
          metadata={"url": "https://pyjwt.readthedocs.io/en/stable/usage.html", "title": "PyJWT usage"})
    b.vscode_save(153, "auth", "GraphMemOS", "api/auth.py")
    b.term(156, "auth", "GraphMemOS", "pytest tests/test_auth.py")
    return b.events


PAUSE = PauseClock([(M(25), M(145))])


def test_without_pause_record_the_gap_splits_the_task():
    eps = MemoryFormationEngine().segment(_resumed_after_pause(), now=M(300))
    assert len(eps) == 2
    assert eps[0].end == M(20) and eps[1].start >= M(150)


def test_paused_time_does_not_count_as_inactivity():
    eps = MemoryFormationEngine(pauses=PAUSE).segment(_resumed_after_pause(), now=M(300))
    assert len(eps) == 1, [ep.boundary for ep in eps]
    ep = eps[0]
    assert ep.details["paused_minutes"] == 120
    # timestamps are untouched: the episode still spans real clock time
    assert ep.start == M(0) and ep.end == M(156)
    reasons = [a["reason"] for a in ep.assignments.values()]
    assert any("capture pause" in r for r in reasons)


def test_unrelated_work_after_a_pause_is_still_a_new_episode():
    b = _Builder("other")
    b.vscode_save(0, "a", "GraphMemOS", "api/auth.py")
    b.vscode_save(20, "a", "GraphMemOS", "api/auth.py")
    b.vscode_save(150, "b", "billing-service", "invoice.go")
    b.vscode_save(155, "b", "billing-service", "invoice.go")
    eps = MemoryFormationEngine(pauses=PAUSE).segment(b.events, now=M(300))
    assert [ep.project for ep in eps] == ["GraphMemOS", "billing-service"]


def test_ongoing_pause_keeps_the_episode_open():
    """While paused, the last episode must not be finalized as 'inactive'."""
    events = _resumed_after_pause()[:3]
    paused_now = PauseClock([(M(25), M(200))])         # still paused at 200m
    ep = MemoryFormationEngine(pauses=paused_now).segment(events, now=M(200))[0]
    assert ep.status == "provisional"
    assert MemoryFormationEngine().segment(events, now=M(200))[0].status == "finalized"


def test_incremental_update_across_a_pause_matches_full_rebuild(tmp_path):
    events = _resumed_after_pause()

    def service(name):
        tl = TimelineStore(str(tmp_path / f"{name}_tl.db"))
        st = EpisodeStore(str(tmp_path / f"{name}_ep.db"))
        return tl, EpisodeService(tl, st, clock=lambda: M(300), pauses_provider=lambda: PAUSE)

    tl, inc = service("inc")
    for e in events:
        tl.insert(e)
        inc.update()                       # one event at a time, across the pause
    tl2, full = service("full")
    tl2.insert_many(events)
    full.rebuild()
    shape = lambda svc: [(ep.episode_id, [e.event_id for e in ep.events]) for ep in svc.episodes]  # noqa: E731
    assert shape(inc) == shape(full) and len(inc.episodes) == 1


def test_pause_clock_arithmetic():
    p = PauseClock([(M(60), M(180)), (M(240), M(270))])
    assert p.minutes(M(50), M(185)) == 15
    assert p.minutes(M(0), M(300)) == 150
    assert p.back(M(190), timedelta(minutes=45)) == M(25)
    assert p.back(M(280), timedelta(minutes=45)) == M(205)
    assert p.back(M(200), timedelta(minutes=10)) == M(190)   # no pause in reach
    merged = PauseClock([(M(0), M(10)), (M(5), M(20))])
    assert merged.intervals == [(M(0), M(20))]
