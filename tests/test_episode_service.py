from datetime import timedelta

from evaluation.segmentation_fixtures import all_scenarios, BASE
from memory.episode_service import EpisodeService
from storage.episode_store import EpisodeStore
from storage.timeline_store import TimelineStore


def _service(tmp_path, name="a", clock=None):
    tl = TimelineStore(str(tmp_path / f"{name}_timeline.db"))
    st = EpisodeStore(str(tmp_path / f"{name}_episodes.db"))
    return tl, st, EpisodeService(tl, st, clock=clock or (lambda: BASE + timedelta(days=30)))


def _shape(episodes):
    return [(ep.episode_id, tuple(e.event_id for e in ep.events), ep.status) for ep in episodes]


def _stream(tmp_path):
    """All fixture scenarios on one timeline, each shifted onto its own day."""
    events = []
    for day, sc in enumerate(all_scenarios()):
        for e in sc.events:
            e.timestamp = e.timestamp + timedelta(days=day * 3)
            events.append(e)
    return events


def test_incremental_equals_full_rebuild(tmp_path):
    events = sorted(_stream(tmp_path), key=lambda e: e.timestamp)
    tl, st, svc = _service(tmp_path, "inc")
    for i, e in enumerate(events):
        tl.insert(e)
        if i % 7 == 0:
            svc.update()
    svc.update()
    tl2, st2, full = _service(tmp_path, "full")
    tl2.insert_many(events)
    full.rebuild()
    assert _shape(svc.episodes) == _shape(full.episodes)


def test_late_out_of_order_event_is_reprocessed(tmp_path):
    events = sorted(_stream(tmp_path), key=lambda e: e.timestamp)
    held_back = events[5]
    tl, st, svc = _service(tmp_path, "late")
    for e in events:
        if e is not held_back:
            tl.insert(e)
    svc.rebuild()
    tl.insert(held_back)  # arrives long after its timestamp
    svc.update()
    tl2, st2, full = _service(tmp_path, "late_full")
    tl2.insert_many(events)
    full.rebuild()
    assert _shape(svc.episodes) == _shape(full.episodes)


def test_idempotent_reprocessing_and_duplicate_ingestion(tmp_path):
    events = _stream(tmp_path)
    tl, st, svc = _service(tmp_path, "idem")
    tl.insert_many(events)
    first = _shape(svc.rebuild())
    tl.insert_many(events)            # duplicate ingestion: same ids, ignored
    svc.update()
    svc.update()
    assert _shape(svc.episodes) == first
    assert _shape(svc.rebuild()) == first
    assert len({ep.episode_id for ep in svc.episodes}) == len(svc.episodes)


def test_survives_restart(tmp_path):
    events = _stream(tmp_path)
    tl, st, svc = _service(tmp_path, "restart")
    tl.insert_many(events)
    before = _shape(svc.rebuild())
    # new process: fresh store objects over the same files
    tl_b = TimelineStore(str(tmp_path / "restart_timeline.db"))
    st_b = EpisodeStore(str(tmp_path / "restart_episodes.db"))
    svc_b = EpisodeService(tl_b, st_b, clock=lambda: BASE + timedelta(days=30))
    svc_b.load()
    assert _shape(svc_b.episodes) == before
    assert svc_b.last_update is None or svc_b.last_update["mode"] != "full"  # loaded, not rebuilt


def test_v1_database_is_migrated(tmp_path):
    import sqlite3
    path = tmp_path / "old_episodes.db"
    conn = sqlite3.connect(path)
    conn.executescript("""
        CREATE TABLE episodes (episode_id TEXT PRIMARY KEY, start TEXT, end TEXT, goal TEXT, problem TEXT,
                               resolution TEXT, result TEXT, project TEXT, created_at TEXT);
        CREATE TABLE episode_events (episode_id TEXT, event_id TEXT, PRIMARY KEY (episode_id, event_id));
        INSERT INTO episodes VALUES ('ep_1','2026-01-01T09:00:00','2026-01-01T10:00:00','Work on x','','','In progress','p',datetime('now'));
    """)
    conn.commit(); conn.close()
    store = EpisodeStore(str(path))
    recs = store.load_records()
    assert recs[0]["legacy_v1"] is True
    tl = TimelineStore(str(tmp_path / "old_timeline.db"))
    svc = EpisodeService(tl, store, clock=lambda: BASE)
    svc.load()  # v1 rows trigger a rebuild rather than being trusted
    assert svc.last_update["mode"] == "full"
