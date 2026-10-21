"""
Episode store (Section 5.2/5.3) — permanent storage for formed
episodes, separate from the raw timeline. Production target is the
same Postgres instance as the timeline; SQLite here for the same
reason as timeline_store.py.

Episodes aren't event data duplicated — this stores the episode's own
identity (time window, title, project, status, boundary explanation,
derived structure) plus the *original event IDs* that compose it, so
the full detail (which file, which terminal command, which browser tab,
which commit) is reconstructed by joining back to TimelineStore, one
source of truth.

Schema v2 adds `data` (JSON of the v2 episode structure), `status` and
`updated_at` to the v1 table in place (ALTER TABLE), so an existing
data/live_episodes.db upgrades without losing anything.
"""
import json
import sqlite3
import threading
from datetime import datetime

from memory.episode_segmentation import Episode

SCHEMA = """
CREATE TABLE IF NOT EXISTS episodes (
    episode_id TEXT PRIMARY KEY,
    start TEXT,
    end TEXT,
    goal TEXT,
    problem TEXT,
    resolution TEXT,
    result TEXT,
    project TEXT,
    created_at TEXT
);
CREATE TABLE IF NOT EXISTS episode_events (
    episode_id TEXT,
    event_id TEXT,
    PRIMARY KEY (episode_id, event_id)
);
CREATE TABLE IF NOT EXISTS episode_meta (
    key TEXT PRIMARY KEY,
    value TEXT
);
"""
V2_COLUMNS = {"data": "TEXT", "status": "TEXT", "updated_at": "TEXT"}


def episode_record(ep: Episode) -> dict:
    """JSON-safe representation of everything segmentation derived —
    events are referenced by id, never copied."""
    return {
        "episode_id": ep.episode_id,
        "title": ep.title,
        "kind": ep.kind,
        "project": ep.project,
        "objective": ep.objective,
        "status": ep.status,
        "confidence": ep.confidence,
        "boundary": ep.boundary,
        "assignments": ep.assignments,
        "related": ep.related,
        "details": ep.details,
        "goal": ep.goal,
        "problem": ep.problem,
        "resolution": ep.resolution,
        "result": ep.result,
        "event_ids": [e.event_id for e in ep.events],
    }


def episode_from_record(rec: dict, events_by_id: dict) -> Episode:
    events = [events_by_id[i] for i in rec.get("event_ids", []) if i in events_by_id]
    events.sort(key=lambda e: (e.timestamp, e.event_id))
    return Episode(
        episode_id=rec["episode_id"], events=events,
        goal=rec.get("goal", ""), problem=rec.get("problem", ""),
        resolution=rec.get("resolution", ""), result=rec.get("result", ""),
        title=rec.get("title", ""), kind=rec.get("kind", "work"), project=rec.get("project", ""),
        objective=rec.get("objective"), status=rec.get("status", "finalized"),
        confidence=rec.get("confidence", 0.0), boundary=rec.get("boundary", {}),
        assignments=rec.get("assignments", {}), related=rec.get("related", []),
        details=rec.get("details", {}),
    )


class EpisodeStore:
    def __init__(self, db_path=":memory:"):
        # See TimelineStore for why check_same_thread=False + a lock.
        self.conn = sqlite3.connect(db_path, check_same_thread=False, timeout=10)
        self.lock = threading.RLock()
        with self.lock:
            self.conn.executescript(SCHEMA)
            existing = {row[1] for row in self.conn.execute("PRAGMA table_info(episodes)")}
            for col, kind in V2_COLUMNS.items():
                if col not in existing:
                    self.conn.execute(f"ALTER TABLE episodes ADD COLUMN {col} {kind}")
            self.conn.commit()

    def _insert(self, ep):
        project = ep.project or (ep.events[0].project if ep.events else "")
        now = datetime.now().isoformat()
        self.conn.execute(
            "INSERT OR REPLACE INTO episodes (episode_id, start, end, goal, problem, resolution, result, "
            "project, created_at, data, status, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (ep.episode_id, ep.start.isoformat(), ep.end.isoformat(), ep.goal, ep.problem,
             ep.resolution, ep.result, project, now, json.dumps(episode_record(ep)), ep.status, now),
        )
        self.conn.execute("DELETE FROM episode_events WHERE episode_id = ?", (ep.episode_id,))
        self.conn.executemany(
            "INSERT OR IGNORE INTO episode_events VALUES (?,?)",
            [(ep.episode_id, e.event_id) for e in ep.events],
        )

    def replace_all(self, episodes):
        """Full rebuild: the persisted set is replaced wholesale — the
        events underneath (the real durable record) are untouched in the
        timeline store."""
        with self.lock:
            self.conn.execute("DELETE FROM episodes")
            self.conn.execute("DELETE FROM episode_events")
            for ep in episodes:
                self._insert(ep)
            self.conn.commit()

    def replace(self, remove_ids, episodes):
        """Incremental update: atomically drop the re-segmented episodes
        and write their replacements."""
        with self.lock:
            for eid in remove_ids:
                self.conn.execute("DELETE FROM episodes WHERE episode_id = ?", (eid,))
                self.conn.execute("DELETE FROM episode_events WHERE episode_id = ?", (eid,))
            for ep in episodes:
                self._insert(ep)
            self.conn.commit()

    def update_related(self, episodes):
        with self.lock:
            for ep in episodes:
                row = self.conn.execute("SELECT data FROM episodes WHERE episode_id = ?", (ep.episode_id,)).fetchone()
                if not row or not row[0]:
                    continue
                data = json.loads(row[0])
                if data.get("related") != ep.related:
                    data["related"] = ep.related
                    self.conn.execute("UPDATE episodes SET data = ? WHERE episode_id = ?",
                                      (json.dumps(data), ep.episode_id))
            self.conn.commit()

    def load_records(self):
        """v2 records for every stored episode. v1 rows (no `data`) are
        returned with what they have, flagged so callers re-segment."""
        with self.lock:
            rows = self.conn.execute(
                "SELECT episode_id, start, end, goal, problem, resolution, result, project, data, status "
                "FROM episodes ORDER BY start"
            ).fetchall()
            members = {}
            for eid, evid in self.conn.execute("SELECT episode_id, event_id FROM episode_events"):
                members.setdefault(eid, []).append(evid)
        out = []
        for eid, start, end, goal, problem, resolution, result, project, data, status in rows:
            if data:
                rec = json.loads(data)
                rec["event_ids"] = rec.get("event_ids") or members.get(eid, [])
            else:
                rec = {"episode_id": eid, "goal": goal, "problem": problem, "resolution": resolution,
                       "result": result, "project": project, "title": goal, "status": "finalized",
                       "event_ids": members.get(eid, []), "legacy_v1": True}
            out.append(rec)
        return out

    def episode_ids_for_events(self, event_ids):
        ids = list(event_ids)
        if not ids:
            return {}
        out = {}
        with self.lock:
            for i in range(0, len(ids), 500):
                chunk = ids[i:i + 500]
                marks = ",".join("?" * len(chunk))
                for eid, evid in self.conn.execute(
                        f"SELECT episode_id, event_id FROM episode_events WHERE event_id IN ({marks})", chunk):
                    out[evid] = eid
        return out

    def get_meta(self, key, default=None):
        with self.lock:
            row = self.conn.execute("SELECT value FROM episode_meta WHERE key = ?", (key,)).fetchone()
        return json.loads(row[0]) if row else default

    def set_meta(self, key, value):
        with self.lock:
            self.conn.execute("INSERT OR REPLACE INTO episode_meta VALUES (?, ?)", (key, json.dumps(value)))
            self.conn.commit()

    def all_episode_ids(self):
        with self.lock:
            return [row[0] for row in self.conn.execute("SELECT episode_id FROM episodes")]

    def clear(self):
        with self.lock:
            self.conn.execute("DELETE FROM episodes")
            self.conn.execute("DELETE FROM episode_events")
            self.conn.execute("DELETE FROM episode_meta")
            self.conn.commit()

    def count(self):
        with self.lock:
            return self.conn.execute("SELECT COUNT(*) FROM episodes").fetchone()[0]
