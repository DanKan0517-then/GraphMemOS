"""
Timeline store (Section 5.2). Production target is PostgreSQL. SQLite
here is schema-compatible for the demo — same columns, same query
shapes — so migrating is a connection-string change, not a rewrite.

event_id is the primary key, and connectors that have a natural
identity (commit SHA, GitHub event id, shell history entry) get a
deterministic event_id (collector.event_schema.stable_event_id) — so
re-ingesting the same source event is a no-op rather than a duplicate.
"""
import json
import sqlite3
import threading
from datetime import datetime

from collector.event_schema import Event


SCHEMA = """
CREATE TABLE IF NOT EXISTS events (
    event_id TEXT PRIMARY KEY,
    timestamp TEXT,
    connector TEXT,
    event_type TEXT,
    project TEXT,
    file_path TEXT,
    summary TEXT,
    metadata TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_timestamp ON events(timestamp);
CREATE INDEX IF NOT EXISTS idx_events_connector ON events(connector);
"""

_COLUMNS = "event_id, timestamp, connector, event_type, project, file_path, summary, metadata"


def _row_to_event(row):
    event_id, ts, connector, event_type, project, file_path, summary, metadata = row
    return Event(
        event_id=event_id,
        timestamp=datetime.fromisoformat(ts),
        connector=connector,
        event_type=event_type,
        project=project or "",
        file_path=file_path,
        summary=summary or "",
        metadata=json.loads(metadata) if metadata else {},
    )


class TimelineStore:
    def __init__(self, db_path=":memory:"):
        # FastAPI runs sync request handlers in a thread pool and episode
        # formation runs on a background thread, so one shared connection
        # sees calls from several threads — check_same_thread=False allows
        # that, and the lock serializes them (sqlite3 connections aren't
        # safe for truly concurrent use).
        self.conn = sqlite3.connect(db_path, check_same_thread=False)
        self.lock = threading.RLock()
        with self.lock:
            self.conn.executescript(SCHEMA)
            self.conn.commit()

    def insert(self, event: Event):
        """Returns True if stored, False if this event_id already exists."""
        with self.lock:
            cur = self.conn.execute(
                "INSERT OR IGNORE INTO events VALUES (?,?,?,?,?,?,?,?)",
                (event.event_id, event.timestamp.isoformat(), event.connector,
                 event.event_type, event.project, event.file_path, event.summary,
                 json.dumps(event.metadata)),
            )
            self.conn.commit()
            return cur.rowcount > 0

    def insert_many(self, events):
        for e in events:
            self.insert(e)

    def exists(self, event_id):
        with self.lock:
            return self.conn.execute("SELECT 1 FROM events WHERE event_id = ?", (event_id,)).fetchone() is not None

    def max_rowid(self):
        with self.lock:
            return self.conn.execute("SELECT COALESCE(MAX(rowid), 0) FROM events").fetchone()[0]

    def events_after_rowid(self, rowid):
        """Events *inserted* after `rowid`, whatever their timestamps — how
        the incremental segmenter notices late/out-of-order arrivals."""
        with self.lock:
            rows = self.conn.execute(
                f"SELECT {_COLUMNS} FROM events WHERE rowid > ? ORDER BY timestamp", (rowid,)).fetchall()
        return [_row_to_event(r) for r in rows]

    def last_timestamp_before(self, ts):
        with self.lock:
            row = self.conn.execute("SELECT MAX(timestamp) FROM events WHERE timestamp < ?",
                                    (ts.isoformat(),)).fetchone()
        return datetime.fromisoformat(row[0]) if row and row[0] else None

    def query_by_file(self, file_path):
        with self.lock:
            cur = self.conn.execute(
                "SELECT * FROM events WHERE file_path = ? ORDER BY timestamp", (file_path,)
            )
            return cur.fetchall()

    def all_events(self):
        """Every persisted event, reconstructed as real Event objects —
        the durable source of truth live capture segments from, so
        activity survives an API restart instead of living only in the
        in-memory EventBus."""
        with self.lock:
            rows = self.conn.execute(f"SELECT {_COLUMNS} FROM events ORDER BY timestamp").fetchall()
        return [_row_to_event(r) for r in rows]

    def events_between(self, start=None, end=None):
        clauses, params = [], []
        if start is not None:
            clauses.append("timestamp >= ?")
            params.append(start.isoformat())
        if end is not None:
            clauses.append("timestamp <= ?")
            params.append(end.isoformat())
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self.lock:
            rows = self.conn.execute(f"SELECT {_COLUMNS} FROM events {where} ORDER BY timestamp", params).fetchall()
        return [_row_to_event(r) for r in rows]

    def query(self, limit=200, before=None, since=None, connector=None, event_type=None, project=None, text=None):
        """Filtered, newest-first page of events for the Live Capture feed."""
        clauses, params = [], []
        if before:
            clauses.append("timestamp < ?")
            params.append(before)
        if since:
            clauses.append("timestamp > ?")
            params.append(since)
        if connector:
            clauses.append("connector = ?")
            params.append(connector)
        if event_type:
            clauses.append("event_type = ?")
            params.append(event_type)
        if project:
            clauses.append("project = ?")
            params.append(project)
        if text:
            clauses.append("(summary LIKE ? OR file_path LIKE ? OR metadata LIKE ?)")
            like = f"%{text}%"
            params += [like, like, like]
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self.lock:
            rows = self.conn.execute(
                f"SELECT {_COLUMNS} FROM events {where} ORDER BY timestamp DESC LIMIT ?",
                params + [int(limit)],
            ).fetchall()
        return [_row_to_event(r) for r in rows]

    def get_many(self, event_ids):
        ids = list(event_ids)
        if not ids:
            return []
        out = []
        with self.lock:
            for i in range(0, len(ids), 500):
                chunk = ids[i:i + 500]
                marks = ",".join("?" * len(chunk))
                out += self.conn.execute(
                    f"SELECT {_COLUMNS} FROM events WHERE event_id IN ({marks})", chunk
                ).fetchall()
        return sorted((_row_to_event(r) for r in out), key=lambda e: e.timestamp)

    def facets(self):
        with self.lock:
            connectors = self.conn.execute(
                "SELECT connector, COUNT(*), MAX(timestamp) FROM events GROUP BY connector"
            ).fetchall()
            projects = self.conn.execute(
                "SELECT project, COUNT(*) FROM events WHERE project != '' GROUP BY project ORDER BY COUNT(*) DESC LIMIT 50"
            ).fetchall()
            types = self.conn.execute(
                "SELECT event_type, COUNT(*) FROM events GROUP BY event_type ORDER BY COUNT(*) DESC"
            ).fetchall()
        return {
            "connectors": {c: {"count": n, "last_seen": ts} for c, n, ts in connectors},
            "projects": [{"project": p, "count": n} for p, n in projects],
            "event_types": [{"event_type": t, "count": n} for t, n in types],
        }

    def delete(self, connector=None, start=None, end=None):
        """Privacy control: delete captured events, optionally scoped to one
        connector and/or a time range. Returns the number of rows removed."""
        clauses, params = [], []
        if connector:
            clauses.append("connector = ?")
            params.append(connector)
        if start is not None:
            clauses.append("timestamp >= ?")
            params.append(start.isoformat())
        if end is not None:
            clauses.append("timestamp <= ?")
            params.append(end.isoformat())
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self.lock:
            cur = self.conn.execute(f"DELETE FROM events {where}", params)
            self.conn.commit()
            return cur.rowcount

    def clear(self):
        with self.lock:
            self.conn.execute("DELETE FROM events")
            self.conn.commit()

    def count(self):
        with self.lock:
            return self.conn.execute("SELECT COUNT(*) FROM events").fetchone()[0]
