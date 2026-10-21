"""
Application state that must survive restarts but isn't activity data:
user settings, connector health, versioned workspace snapshots, and the
assistant's conversation history/context.

Lives in the same SQLite file as the episode store (data/live_episodes.db)
rather than a new database — one durable location for everything derived
from the timeline, and the timeline itself stays the only source of
truth for raw activity.
"""
import json
import sqlite3
import threading
import uuid
from datetime import datetime

SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS connector_health (
    connector TEXT PRIMARY KEY,
    status TEXT,
    error TEXT,
    setup_required INTEGER DEFAULT 0,
    details TEXT,
    last_heartbeat TEXT,
    last_event_at TEXT,
    last_error_at TEXT,
    events_received INTEGER DEFAULT 0,
    events_rejected INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS workspace_snapshots (
    snapshot_id TEXT,
    version INTEGER,
    schema_version INTEGER,
    episode_id TEXT,
    project TEXT,
    source TEXT,
    captured_at TEXT,
    content_hash TEXT,
    data TEXT,
    PRIMARY KEY (snapshot_id, version)
);
CREATE INDEX IF NOT EXISTS idx_snapshots_episode ON workspace_snapshots(episode_id);
CREATE TABLE IF NOT EXISTS conversation_turns (
    turn_id TEXT PRIMARY KEY,
    conversation_id TEXT,
    role TEXT,
    text TEXT,
    payload TEXT,
    created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_turns_conv ON conversation_turns(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS conversation_context (
    conversation_id TEXT PRIMARY KEY,
    context TEXT,
    updated_at TEXT
);
"""

DEFAULT_SETTINGS = {
    # Master switch: while true, /live/ingest stores nothing from any
    # connector until the user explicitly resumes.
    "capture_paused": False,
    "capture_paused_at": None,
    # Finished pauses [{"start", "end"}]: episode formation treats this time
    # as not having happened, so work resumed after a pause stays one task.
    "capture_pauses": [],
    "paused_connectors": [],
    # Privacy exclusions applied at ingest: matching events are never stored.
    "exclusions": {"url_patterns": [], "path_patterns": [], "apps": [], "command_patterns": []},
    # Consent for sending captured evidence to an external LLM (Groq).
    # None = "follow configuration": on when GROQ_API_KEY is set.
    "external_llm": None,
    # Speech recognition engine: auto | browser | local | groq
    "stt_engine": "auto",
    "tts_enabled": True,
    # System-wide "Hi Gem" agent (integrations/voice-agent) listens only when on.
    "wake_word_enabled": True,
    "segmentation": {},
    # Python watchers the API launches and supervises (None = all of them).
    "autostart_connectors": None,
    # Per-connector argument overrides, e.g. {"filesystem": ["~/code"]}.
    "connector_args": {},
}


class StateStore:
    def __init__(self, db_path=":memory:"):
        self.conn = sqlite3.connect(db_path, check_same_thread=False, timeout=10)
        self.lock = threading.RLock()
        with self.lock:
            self.conn.executescript(SCHEMA)
            self.conn.commit()

    # ---- settings --------------------------------------------------------

    def get_settings(self):
        with self.lock:
            rows = self.conn.execute("SELECT key, value FROM settings").fetchall()
        merged = json.loads(json.dumps(DEFAULT_SETTINGS))
        for key, value in rows:
            merged[key] = json.loads(value)
        return merged

    def update_settings(self, changes: dict):
        now = datetime.now().isoformat()
        with self.lock:
            for key, value in changes.items():
                if key not in DEFAULT_SETTINGS:
                    raise KeyError(key)
                self.conn.execute("INSERT OR REPLACE INTO settings VALUES (?,?,?)", (key, json.dumps(value), now))
            self.conn.commit()
        return self.get_settings()

    # ---- connector health -------------------------------------------------

    def record_heartbeat(self, connector, status, error=None, setup_required=False, details=None):
        now = datetime.now().isoformat()
        with self.lock:
            self.conn.execute(
                "INSERT INTO connector_health (connector, status, error, setup_required, details, last_heartbeat, last_error_at) "
                "VALUES (?,?,?,?,?,?,?) ON CONFLICT(connector) DO UPDATE SET status=excluded.status, "
                "error=excluded.error, setup_required=excluded.setup_required, details=excluded.details, "
                "last_heartbeat=excluded.last_heartbeat, "
                "last_error_at=COALESCE(excluded.last_error_at, connector_health.last_error_at)",
                (connector, status, error, int(bool(setup_required)), json.dumps(details or {}), now,
                 now if error else None),
            )
            self.conn.commit()

    def record_event(self, connector, accepted=True, at=None):
        now = (at or datetime.now()).isoformat()
        col = "events_received" if accepted else "events_rejected"
        with self.lock:
            self.conn.execute(
                f"INSERT INTO connector_health (connector, last_event_at, {col}) VALUES (?,?,1) "
                f"ON CONFLICT(connector) DO UPDATE SET {col}={col}+1" +
                (", last_event_at=excluded.last_event_at" if accepted else ""),
                (connector, now if accepted else None),
            )
            self.conn.commit()

    def connector_health(self):
        with self.lock:
            rows = self.conn.execute(
                "SELECT connector, status, error, setup_required, details, last_heartbeat, last_event_at, "
                "last_error_at, events_received, events_rejected FROM connector_health"
            ).fetchall()
        return {
            r[0]: {"status": r[1], "error": r[2], "setup_required": bool(r[3]),
                   "details": json.loads(r[4]) if r[4] else {}, "last_heartbeat": r[5],
                   "last_event_at": r[6], "last_error_at": r[7], "events_received": r[8] or 0,
                   "events_rejected": r[9] or 0}
            for r in rows
        }

    def reset_connector_counts(self):
        with self.lock:
            self.conn.execute("UPDATE connector_health SET events_received=0, events_rejected=0, last_event_at=NULL")
            self.conn.commit()

    # ---- workspace snapshots ---------------------------------------------

    def save_snapshot(self, snapshot_id, episode_id, project, source, data, content_hash, schema_version):
        """Append a new version unless the content is unchanged. Returns
        (version, created_new)."""
        with self.lock:
            row = self.conn.execute(
                "SELECT version, content_hash FROM workspace_snapshots WHERE snapshot_id = ? "
                "ORDER BY version DESC LIMIT 1", (snapshot_id,)
            ).fetchone()
            if row and row[1] == content_hash:
                return row[0], False
            version = (row[0] + 1) if row else 1
            data = dict(data, snapshot_id=snapshot_id, version=version)
            self.conn.execute(
                "INSERT INTO workspace_snapshots VALUES (?,?,?,?,?,?,?,?,?)",
                (snapshot_id, version, schema_version, episode_id, project, source,
                 datetime.now().isoformat(), content_hash, json.dumps(data)),
            )
            self.conn.commit()
            return version, True

    def get_snapshot(self, snapshot_id, version=None):
        with self.lock:
            if version is None:
                row = self.conn.execute(
                    "SELECT data FROM workspace_snapshots WHERE snapshot_id = ? ORDER BY version DESC LIMIT 1",
                    (snapshot_id,)).fetchone()
            else:
                row = self.conn.execute(
                    "SELECT data FROM workspace_snapshots WHERE snapshot_id = ? AND version = ?",
                    (snapshot_id, version)).fetchone()
        return json.loads(row[0]) if row else None

    def snapshot_versions(self, snapshot_id):
        with self.lock:
            rows = self.conn.execute(
                "SELECT version, captured_at FROM workspace_snapshots WHERE snapshot_id = ? ORDER BY version",
                (snapshot_id,)).fetchall()
        return [{"version": v, "captured_at": c} for v, c in rows]

    def list_snapshots(self, limit=100):
        """Latest version of each snapshot, newest first."""
        with self.lock:
            rows = self.conn.execute(
                "SELECT w.data FROM workspace_snapshots w JOIN ("
                "  SELECT snapshot_id, MAX(version) AS v FROM workspace_snapshots GROUP BY snapshot_id"
                ") latest ON w.snapshot_id = latest.snapshot_id AND w.version = latest.v "
                "ORDER BY w.captured_at DESC LIMIT ?", (limit,)).fetchall()
        snaps = [json.loads(r[0]) for r in rows]
        snaps.sort(key=lambda s: s.get("as_of") or "", reverse=True)
        return snaps

    def delete_snapshots(self):
        with self.lock:
            self.conn.execute("DELETE FROM workspace_snapshots")
            self.conn.commit()

    # ---- conversations ----------------------------------------------------

    def add_turn(self, conversation_id, role, text, payload=None):
        turn_id = uuid.uuid4().hex[:12]
        with self.lock:
            self.conn.execute(
                "INSERT INTO conversation_turns VALUES (?,?,?,?,?,?)",
                (turn_id, conversation_id, role, text, json.dumps(payload or {}), datetime.now().isoformat()),
            )
            self.conn.commit()
        return turn_id

    def turns(self, conversation_id, limit=100):
        with self.lock:
            rows = self.conn.execute(
                "SELECT turn_id, role, text, payload, created_at FROM conversation_turns "
                "WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?", (conversation_id, limit)).fetchall()
        return [{"turn_id": t, "role": r, "text": x, "payload": json.loads(p) if p else {}, "created_at": c}
                for t, r, x, p, c in reversed(rows)]

    def conversations(self, limit=20):
        with self.lock:
            rows = self.conn.execute(
                "SELECT conversation_id, MAX(created_at), COUNT(*) FROM conversation_turns "
                "GROUP BY conversation_id ORDER BY MAX(created_at) DESC LIMIT ?", (limit,)).fetchall()
        return [{"conversation_id": c, "updated_at": u, "turns": n} for c, u, n in rows]

    def get_context(self, conversation_id):
        with self.lock:
            row = self.conn.execute("SELECT context FROM conversation_context WHERE conversation_id = ?",
                                    (conversation_id,)).fetchone()
        return json.loads(row[0]) if row else {}

    def set_context(self, conversation_id, context):
        with self.lock:
            self.conn.execute("INSERT OR REPLACE INTO conversation_context VALUES (?,?,?)",
                              (conversation_id, json.dumps(context), datetime.now().isoformat()))
            self.conn.commit()

    def delete_conversations(self):
        with self.lock:
            self.conn.execute("DELETE FROM conversation_turns")
            self.conn.execute("DELETE FROM conversation_context")
            self.conn.commit()
