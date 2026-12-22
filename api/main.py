"""
GraphMemOS API (Section 5.2 "Reasoning / RAG Engine" row) — the local
service every connector, the dashboard and the voice assistant talk to.

Run:   python -m api                        (binds GRAPHMEMOS_HOST:GRAPHMEMOS_PORT,
                                             default 127.0.0.1:8765 — see core/config.py)
  or:  uvicorn api.main:app --host 127.0.0.1 --port 8765

Two data paths are kept strictly apart:
  live capture  real events from integrations/ via POST /live/ingest,
                persisted in data/live_timeline.db; episodes, workspace
                snapshots, settings, connector health and conversations in
                data/live_episodes.db
  demo session  POST /run-demo-session builds a scripted sandbox session in
                memory only (/episodes, /events, /stats, /ask, /graph); it
                never writes to the live databases

Main groups:
  /live/*         ingestion, event feed (+ SSE stream), episodes, Q&A (compat)
  /memory/*       v2 episodes with explanations, timeline, search, boundaries
  /workspace/*    versioned snapshots, restoration plan → confirmed execution
  /assistant/*    unified voice/text conversation (intent router)
  /voice/*        server-side speech-to-text
  /connectors/*   health/heartbeats, pause/resume
  /settings, /privacy/delete, /system/*, /health, /config
"""
import asyncio
import collections
import contextlib
import fnmatch
import json
import logging
import os
import re
import threading
import time
from types import SimpleNamespace
from datetime import datetime, timedelta
from typing import List, Optional

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from assistant.service import AssistantService
from collector.event_bus import EventBus
from collector.event_schema import Event, random_event_id, stable_event_id
from collector.tab_state import tabs_open_at, BROWSER_CONNECTORS
from control.app_control import APPS, AppController
from control.ui_control import UIController
from control.connector_manager import MANAGED, ConnectorManager
from core import config
from demo.simulate_session import run as run_demo_session
from graph.graph_store import GraphStore
from memory.episode_segmentation import SegmentationConfig, _vscode_workspace_from_title
from memory.pauses import PauseClock
from memory.episode_service import EpisodeService
from retrieval.reasoning_engine import GROQ_MODEL, ReasoningEngine
from retrieval.vector_search import VectorStore
from storage.episode_store import EpisodeStore
from storage.state_store import StateStore
from storage.timeline_store import TimelineStore
from voice import stt
from workspace import restore as restore_mod
from workspace.snapshots import SnapshotManager

logging.basicConfig(level=os.environ.get("GRAPHMEMOS_LOG_LEVEL", "INFO"),
                    format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("graphmemos.api")

app = FastAPI(title="GraphMemOS API", version="0.2.0")

# Only the dashboard (same origin), localhost tools and browser extensions
# may call the API from a browser. A permissive "*" would let any website
# you visit read your captured history or trigger actions on this Mac.
ALLOWED_ORIGIN_RE = re.compile(r"^(https?://(localhost|127\.0\.0\.1)(:\d+)?|chrome-extension://[a-p]{32}|"
                               r"moz-extension://[0-9a-f\-]+|vscode-webview://.*)$")
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=ALLOWED_ORIGIN_RE.pattern,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def reject_foreign_origins(request: Request, call_next):
    origin = request.headers.get("origin")
    if request.method not in ("GET", "HEAD", "OPTIONS") and origin and origin != "null" \
            and not ALLOWED_ORIGIN_RE.match(origin):
        return JSONResponse({"error": f"origin {origin} is not allowed"}, status_code=403)
    return await call_next(request)


_state = {"graph": None, "vectors": None, "episodes": None, "events": None, "timeline": None}

# ---- live stores ---------------------------------------------------------
# Persistence: every accepted event is written to a real SQLite file (not
# ":memory:"); episodes, snapshots and app state live next to it. The graph
# and vector index stay in-memory/derived: both are pure, cheap functions
# of the persisted episodes, rebuilt whenever episodes change.
_DATA_DIR = config.data_dir()

_live_timeline = TimelineStore(db_path=os.path.join(_DATA_DIR, "live_timeline.db"))
_live_episode_store = EpisodeStore(db_path=os.path.join(_DATA_DIR, "live_episodes.db"))
_state_store = StateStore(db_path=os.path.join(_DATA_DIR, "live_episodes.db"))
_live_bus = EventBus()
_live_bus.subscribe(_live_timeline.insert)

_live_state = {"graph": None, "vectors": None, "episodes": None, "all_events": None}
_derived_lock = threading.RLock()

ALLOWED_LIVE_CONNECTORS = {
    "terminal", "vscode", "chrome", "brave", "filesystem", "git", "github", "system", "calendar", "user",
}

# The Memory Formation Engine leans heavily on matching `project` across
# events to bind them into one episode. Connectors grounded in a real
# project (VS Code, terminal, git, filesystem, GitHub) report it
# accurately; Chrome tabs and the active-window tracker structurally
# can't know it (a browser tab isn't tied to a repo). So: the most recent
# project seen from a grounded connector becomes the active project, and
# gets applied — *marked as inferred* (metadata.project_source) so
# segmentation weighs it as weak evidence — to events that don't have one.
#
# It's time-bounded on purpose: several watchers can run for *different*
# projects at once. A commit landing in project A must not silently
# relabel a browser search you're doing for project B just because A's
# watcher happened to fire more recently. Past this window, "unknown but
# separate" beats "confidently wrong".
_active_project = {"name": None, "at": None}
PROJECT_GROUNDED_CONNECTORS = {"vscode", "terminal", "git", "filesystem", "github"}
PROJECT_CONTEXTLESS_CONNECTORS = {"chrome", "brave", "system"}
PROJECT_STALE_AFTER_MINUTES = 20
GENERIC_PROJECT_NAMES = {"", "browser", "unknown"}
MAX_CLIENT_CLOCK_SKEW = timedelta(minutes=5)
MAX_BACKDATE = timedelta(days=7)

_API_DIR = os.path.dirname(os.path.abspath(__file__))
_DASHBOARD_PATH = os.path.join(_API_DIR, "dashboard.html")
_HOME_PATH = os.path.join(_API_DIR, "home.html")
_WEB_DIR = os.path.join(_API_DIR, "web")
if os.path.isdir(_WEB_DIR):
    app.mount("/static", StaticFiles(directory=_WEB_DIR), name="static")


# ---- settings cache (read on every ingest) -------------------------------

_settings_cache = {"value": None, "at": 0.0}


def _settings():
    if _settings_cache["value"] is None or time.monotonic() - _settings_cache["at"] > 2:
        _settings_cache["value"] = _state_store.get_settings()
        _settings_cache["at"] = time.monotonic()
    return _settings_cache["value"]


def _llm_allowed():
    if os.environ.get("GRAPHMEMOS_EXTERNAL_LLM") == "0":
        return False
    choice = _settings().get("external_llm")
    if choice is None:
        return bool(os.environ.get("GROQ_API_KEY"))
    return bool(choice) and bool(os.environ.get("GROQ_API_KEY"))


def _segmentation_config():
    cfg = SegmentationConfig()
    for key, value in (_settings().get("segmentation") or {}).items():
        if key in SegmentationConfig.__dataclass_fields__ and key != "weights":
            setattr(cfg, key, value)
    return cfg


# ---- live event broadcaster (SSE) ------------------------------------------

class Broadcaster:
    def __init__(self, size=500):
        self.items = collections.deque(maxlen=size)
        self.seq = 0
        self.lock = threading.Lock()

    def publish(self, kind, payload):
        with self.lock:
            self.seq += 1
            self.items.append((self.seq, kind, payload))

    def since(self, seq):
        with self.lock:
            return [item for item in self.items if item[0] > seq], self.seq


_broadcast = Broadcaster()


# ---- episodes: incremental service + derived graph/vectors ----------------

def _pause_clock():
    s = _settings()
    return PauseClock.from_records(s.get("capture_pauses"),
                                   ongoing_since=s.get("capture_paused_at") if s.get("capture_paused") else None)


_episode_service = EpisodeService(_live_timeline, _live_episode_store, config_provider=_segmentation_config,
                                  pauses_provider=_pause_clock)
_snapshots = SnapshotManager(_state_store, _live_timeline)
_controller = AppController()
_ui = UIController(executor=_controller.executor, frontmost_bundle=_controller.frontmost_bundle)
_controller.ui = _ui


def _on_episodes_updated(episodes, info):
    graph = GraphStore()
    for ep in episodes:
        graph.add_episode(ep)
    graph.link_sequential_episodes(episodes)
    vectors = VectorStore()
    vectors.upsert(episodes)
    with _derived_lock:
        _live_state["graph"] = graph
        _live_state["vectors"] = vectors
        _live_state["episodes"] = episodes
    try:
        _snapshots.sync(episodes, None if info.get("mode") == "full" else info.get("changed_ids"))
    except Exception:
        log.exception("snapshot sync failed")
    _broadcast.publish("episodes", {"mode": info.get("mode"), "episodes": len(episodes),
                                    "changed": info.get("changed_ids", [])[:50],
                                    "removed": info.get("removed_ids", [])[:50]})


_episode_service.listeners.append(_on_episodes_updated)
try:
    # Rebuild whatever was persisted from a prior run so the Episodes page
    # isn't empty right after an API restart.
    _episode_service.load()
    if _live_state["episodes"] is None:
        _on_episodes_updated(_episode_service.episodes, {"mode": "full"})
except Exception:
    log.exception("loading persisted episodes failed")


def _engine(scope_episodes=None):
    with _derived_lock:
        episodes = _live_state["episodes"] or []
        return ReasoningEngine(_live_state["graph"], _live_state["vectors"], episodes, allow_llm=_llm_allowed(),
                               event_source=lambda: _live_timeline.query(limit=5000))


def _llm_client_factory():
    if not _llm_allowed():
        return None, None
    try:
        from groq import Groq
        return Groq(api_key=os.environ["GROQ_API_KEY"], timeout=15), GROQ_MODEL
    except Exception:
        return None, None


_connectors = ConnectorManager(lambda: _state_store.get_settings(), _DATA_DIR)

_assistant = AssistantService(state=_state_store, episode_service=_episode_service, engine_factory=_engine,
                              controller=_controller, snapshots=_snapshots, llm_client_factory=_llm_client_factory,
                              ui=_ui,
                              # resolved at call time: the endpoints are defined further down
                              capture=SimpleNamespace(pause=lambda: capture_pause(), resume=lambda: capture_resume(),
                                                      status=lambda: _capture_status()))


@contextlib.asynccontextmanager
async def _lifespan(_app):
    if not config.flag("GRAPHMEMOS_DISABLE_WORKER"):
        _episode_service.start_worker()
    if not config.flag("GRAPHMEMOS_DISABLE_CONNECTORS"):
        # watchers need the API to be accepting requests; start them just after
        threading.Timer(1.5, lambda: (_connectors.start_all(), _connectors.supervise())).start()
    log.info("GraphMemOS API ready on %s (data: %s)", config.api_url(), _DATA_DIR)
    yield
    _episode_service.stop_worker()
    _connectors.shutdown()


app.router.lifespan_context = _lifespan


# ---- request / response models ------------------------------------------

class Question(BaseModel):
    question: str = Field(..., min_length=1, max_length=2000)


class LiveEventIn(BaseModel):
    connector: str = Field(..., max_length=32)
    event_type: str = Field(..., max_length=64)
    project: str = Field("", max_length=200)
    file_path: Optional[str] = Field(None, max_length=4096)
    summary: str = Field("", max_length=4000)
    metadata: dict = {}
    # Optional, for idempotency and correct ordering: a stable identity of
    # the source event (commit SHA, GitHub event id, shell history entry)
    # and when it actually happened.
    source_id: Optional[str] = Field(None, max_length=500)
    timestamp: Optional[str] = Field(None, max_length=64)


class HeartbeatIn(BaseModel):
    connector: str = Field(..., max_length=32)
    status: str = Field("ok", max_length=32)
    error: Optional[str] = Field(None, max_length=2000)
    setup_required: bool = False
    details: dict = {}


class AssistantIn(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)
    conversation_id: Optional[str] = Field(None, max_length=64)
    source: str = Field("text", pattern="^(text|voice)$")


class RestorePlanIn(BaseModel):
    snapshot_id: Optional[str] = None
    episode_id: Optional[str] = None
    query: Optional[str] = Field(None, max_length=500)
    version: Optional[int] = None


class RestoreExecuteIn(BaseModel):
    snapshot_id: str
    step_ids: List[str]
    version: Optional[int] = None


class CaptureIn(BaseModel):
    episode_id: Optional[str] = None


class BoundaryIn(BaseModel):
    note: str = Field("", max_length=200)


class SettingsPatch(BaseModel):
    autostart_connectors: Optional[List[str]] = None
    connector_args: Optional[dict] = None
    paused_connectors: Optional[List[str]] = None
    exclusions: Optional[dict] = None
    external_llm: Optional[bool] = None
    stt_engine: Optional[str] = Field(None, pattern="^(auto|browser|local|groq|off)$")
    tts_enabled: Optional[bool] = None
    wake_word_enabled: Optional[bool] = None
    segmentation: Optional[dict] = None


class DeleteIn(BaseModel):
    connector: Optional[str] = None
    start: Optional[str] = None
    end: Optional[str] = None
    include_snapshots: bool = False
    include_conversations: bool = False


# ---- serialization -----------------------------------------------------------

def _event_dict(e, episode_id=None):
    return {
        "event_id": e.event_id,
        "timestamp": e.timestamp.isoformat(),
        "time": e.timestamp.strftime("%H:%M:%S"),
        "connector": e.connector,
        "event_type": e.event_type,
        "project": e.project,
        "file_path": e.file_path,
        "summary": e.summary,
        "metadata": e.metadata,
        "episode_id": episode_id,
    }


def _last_matching(events, predicate):
    matches = [e for e in events if predicate(e)]
    return max(matches, key=lambda e: e.timestamp) if matches else None


def build_workspace_snapshot(ep, all_events):
    """v1 "last state" shape kept for /live/episodes and the classic
    dashboard; v2 snapshots (workspace/snapshots.py) are what restoration
    uses."""
    history = [e for e in all_events if e.timestamp <= ep.end]
    vscode_event = _last_matching(
        history, lambda e: e.connector == "vscode" and e.event_type in ("file_opened", "file_changed")
    )
    terminal_event = _last_matching(history, lambda e: e.connector == "terminal" and e.metadata.get("cwd"))
    git_event = _last_matching(history, lambda e: e.connector == "git" and e.metadata.get("branch"))
    snapshot = {}
    if vscode_event:
        snapshot["vscode"] = {"file": vscode_event.file_path, "abs_path": vscode_event.metadata.get("abs_path"),
                              "line": vscode_event.metadata.get("line")}
    browser_tabs = {c: tabs_open_at(history, c, ep.end) for c in BROWSER_CONNECTORS}
    browser_tabs = {c: tabs for c, tabs in browser_tabs.items() if tabs}
    if browser_tabs:
        snapshot["browser_tabs"] = browser_tabs
    if terminal_event:
        snapshot["terminal"] = {"cwd": terminal_event.metadata.get("cwd")}
    if git_event:
        snapshot["git"] = {"branch": git_event.metadata.get("branch")}
    return snapshot


def _episode_dict(ep, all_events=None, include_workspace=True):
    history = all_events if all_events is not None else ep.events
    d = {
        "episode_id": ep.episode_id,
        "goal": ep.goal,
        "problem": ep.problem,
        "resolution": ep.resolution,
        "result": ep.result,
        "files_touched": ep.files_touched,
        # Full date+time — persisted episodes can genuinely span days.
        "start": ep.start.strftime("%Y-%m-%d %H:%M:%S"),
        "end": ep.end.strftime("%Y-%m-%d %H:%M:%S"),
        "event_count": len(ep.events),
        "connectors": sorted({e.connector for e in ep.events}),
        "events": [_event_dict(e) for e in sorted(ep.events, key=lambda e: e.timestamp)],
        "title": ep.title or ep.goal,
        "kind": ep.kind,
        "project": ep.project,
        "status": ep.status,
        "confidence": ep.confidence,
        "boundary": ep.boundary,
    }
    if include_workspace:
        d["workspace"] = build_workspace_snapshot(ep, history)
    return d


def _episode_summary(ep, snapshot_ids=None):
    d = ep.details or {}
    return {
        "episode_id": ep.episode_id,
        "title": ep.title or ep.goal,
        "kind": ep.kind,
        "project": ep.project,
        "status": ep.status,
        "confidence": ep.confidence,
        "start": ep.start.isoformat(),
        "end": ep.end.isoformat(),
        "duration_seconds": round(ep.duration_seconds),
        "event_count": len(ep.events),
        "connectors": sorted({e.connector for e in ep.events}),
        "applications": d.get("applications", []),
        "files": [f["path"] for f in d.get("files", [])][:8],
        "commit_count": len(d.get("commits", [])),
        "browser_count": len(d.get("browser", [])),
        "objective": ep.objective,
        "outcome": d.get("outcome"),
        "boundary": ep.boundary,
        "related": ep.related,
        "problem": ep.problem,
        "resolution": ep.resolution,
        "result": ep.result,
        "has_snapshot": (f"ws_{ep.episode_id}" in snapshot_ids) if snapshot_ids is not None else None,
    }


def _connector_stats(all_events):
    by_connector = {}
    for e in all_events:
        entry = by_connector.setdefault(e.connector, {"count": 0, "last_seen": None})
        entry["count"] += 1
        if entry["last_seen"] is None or e.timestamp > entry["last_seen"]:
            entry["last_seen"] = e.timestamp
    return {
        name: {"count": v["count"], "last_seen": v["last_seen"].strftime("%H:%M:%S"),
               "last_seen_at": v["last_seen"].isoformat()}
        for name, v in by_connector.items()
    }


# ---- pages -----------------------------------------------------------------

@app.get("/")
def home():
    return FileResponse(_HOME_PATH)


@app.get("/app")
def dashboard():
    index = os.path.join(_WEB_DIR, "index.html")
    return FileResponse(index if os.path.exists(index) else _DASHBOARD_PATH)


@app.get("/classic")
def classic_dashboard():
    return FileResponse(_DASHBOARD_PATH)


# ---- demo (scripted, in-memory only) ----------------------------------------

@app.post("/run-demo-session")
def run_demo():
    result = run_demo_session()
    _state["graph"] = result["graph"]
    _state["vectors"] = result["vectors"]
    _state["episodes"] = result["episodes"]
    _state["events"] = result["events"]
    _state["timeline"] = result["timeline"]
    return {"episodes": [_episode_dict(ep, result["events"]) for ep in result["episodes"]], "demo": True}


@app.get("/episodes")
def episodes():
    if _state["episodes"] is None:
        return {"error": "Call /run-demo-session first."}
    return {"episodes": [_episode_dict(ep, _state["events"]) for ep in _state["episodes"]], "demo": True}


@app.get("/events")
def events():
    if _state["events"] is None:
        return {"error": "Call /run-demo-session first."}
    return {"events": [_event_dict(e) for e in sorted(_state["events"], key=lambda e: e.timestamp)], "demo": True}


@app.get("/stats")
def stats():
    if _state["episodes"] is None:
        return {"error": "Call /run-demo-session first."}
    real_connectors = {"filesystem", "git"}
    return {
        "event_count": len(_state["events"]),
        "real_event_count": sum(1 for e in _state["events"] if e.connector in real_connectors),
        "episode_count": len(_state["episodes"]),
        "graph_nodes": _state["graph"].node_count(),
        "graph_edges": _state["graph"].edge_count(),
        "vectors_indexed": len(_state["episodes"]),
        "connectors": _connector_stats(_state["events"]),
        "demo": True,
    }


@app.post("/ask")
def ask(q: Question):
    if _state["episodes"] is None:
        return {"error": "Call /run-demo-session first."}
    engine = ReasoningEngine(_state["graph"], _state["vectors"], _state["episodes"], allow_llm=_llm_allowed())
    return engine.answer(q.question) | {"demo": True}


@app.get("/graph")
def demo_graph(episode_id: str):
    if _state["graph"] is None:
        return {"error": "Call /run-demo-session first."}
    return _graph_json(_state["graph"], episode_id)


# ---- health / config ---------------------------------------------------------

@app.get("/health")
def health():
    return {"status": "ok", "version": app.version, "api_url": config.api_url(), "port": config.port(),
            "time": datetime.now().isoformat()}


@app.get("/config")
def get_config():
    return config.summary() | {
        "llm": {"configured": bool(os.environ.get("GROQ_API_KEY")), "allowed": _llm_allowed(), "model": GROQ_MODEL},
        "dry_run_actions": _controller.executor.dry_run,
        "supported_apps": [{"app_id": s.app_id, "name": s.name} for s in APPS.values()],
    }


# ---- live capture ------------------------------------------------------------

def _parse_client_ts(raw, now):
    if not raw:
        return now, None
    try:
        ts = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if ts.tzinfo:
            ts = ts.astimezone().replace(tzinfo=None)
    except ValueError:
        return now, f"unparseable timestamp {raw!r}; used arrival time"
    if ts > now + MAX_CLIENT_CLOCK_SKEW or ts < now - MAX_BACKDATE:
        return now, f"timestamp {raw} outside the accepted window; used arrival time"
    return ts, None


def _is_own_dashboard(url):
    """Browsing GraphMemOS's own dashboard isn't activity worth remembering."""
    try:
        from urllib.parse import urlparse
        u, api = urlparse(url), urlparse(config.api_url())
        local = {"127.0.0.1", "localhost", api.hostname}
        return u.hostname in local and (u.port or 80) == (api.port or 80)
    except ValueError:
        return False


def _excluded_by_settings(e: LiveEventIn, settings):
    ex = settings.get("exclusions") or {}
    url = str((e.metadata or {}).get("url") or "")
    if url and _is_own_dashboard(url):
        return "GraphMemOS's own dashboard"
    for pat in ex.get("url_patterns") or []:
        if pat and (fnmatch.fnmatch(url, pat) or (("*" not in pat) and pat in url)):
            return f"url matches {pat}"
    paths = [p for p in (e.file_path, (e.metadata or {}).get("abs_path"), (e.metadata or {}).get("cwd")) if p]
    for pat in ex.get("path_patterns") or []:
        if pat and any(fnmatch.fnmatch(str(p), pat) or (("*" not in pat) and pat in str(p)) for p in paths):
            return f"path matches {pat}"
    app_name = (e.metadata or {}).get("app")
    if app_name and app_name in (ex.get("apps") or []):
        return f"app {app_name} is excluded"
    if e.connector == "terminal":
        for pat in ex.get("command_patterns") or []:
            try:
                if pat and re.search(pat, e.summary or ""):
                    return f"command matches {pat}"
            except re.error:
                continue
    return None


def _cap_metadata(md):
    md = dict(md or {})
    raw = json.dumps(md, default=str)
    if len(raw) > 64 * 1024:
        if isinstance(md.get("diff"), str):
            md["diff"] = md["diff"][:4000]
        raw = json.dumps(md, default=str)
        if len(raw) > 64 * 1024:
            md = {k: v for k, v in md.items() if len(json.dumps(v, default=str)) < 4096}
            md["truncated"] = True
    return json.loads(json.dumps(md, default=str))


@app.post("/live/ingest")
def live_ingest(e: LiveEventIn):
    if e.connector not in ALLOWED_LIVE_CONNECTORS:
        return {"error": f"connector must be one of {sorted(ALLOWED_LIVE_CONNECTORS)}"}

    settings = _settings()
    if settings.get("capture_paused"):
        _state_store.record_event(e.connector, accepted=False)
        _capture_dropped["count"] += 1
        return {"stored": False, "reason": "capture_paused"}
    if e.connector in (settings.get("paused_connectors") or []):
        _state_store.record_event(e.connector, accepted=False)
        return {"stored": False, "reason": "paused"}
    reason = _excluded_by_settings(e, settings)
    if reason:
        _state_store.record_event(e.connector, accepted=False)
        return {"stored": False, "reason": "excluded", "detail": reason}

    now = datetime.now()
    ts, ts_note = _parse_client_ts(e.timestamp, now)
    metadata = _cap_metadata(e.metadata)
    if ts_note:
        metadata["timestamp_note"] = ts_note
    project = (e.project or "").strip()

    if e.connector == "system":
        ws = _vscode_workspace_from_title(metadata.get("window_title") or "") \
            if metadata.get("app") in ("Code", "Visual Studio Code", "Cursor") else None
        if ws:
            project = ws
            metadata["project_source"] = "window_title"
    if e.connector in PROJECT_GROUNDED_CONNECTORS and project or metadata.get("project_source") == "window_title":
        _active_project["name"] = project
        _active_project["at"] = now
    elif e.connector in PROJECT_CONTEXTLESS_CONNECTORS and project.lower() in GENERIC_PROJECT_NAMES \
            and _active_project["name"]:
        age_minutes = (now - _active_project["at"]).total_seconds() / 60
        if age_minutes <= PROJECT_STALE_AFTER_MINUTES:
            project = _active_project["name"]
            metadata["project_source"] = "inferred"

    event_id = stable_event_id(e.connector, e.source_id) if e.source_id else random_event_id()
    if e.source_id and _live_timeline.exists(event_id):
        return {"stored": False, "duplicate": True, "event_id": event_id}

    event = _live_bus.publish(Event(
        event_id=event_id,
        timestamp=ts,
        connector=e.connector,
        event_type=e.event_type,
        project=project,
        file_path=e.file_path,
        summary=e.summary,
        metadata=metadata,
    ), dedupe=not e.source_id)  # a stable source identity makes the time-window heuristic unnecessary
    stored = event is not None
    if stored:
        _state_store.record_event(e.connector, accepted=True, at=now)
        _episode_service.mark_dirty()
        _broadcast.publish("event", _event_dict(event))
    return {"stored": stored, "event_id": event_id, "duplicate": not stored}


@app.get("/live/events")
def live_events(limit: Optional[int] = Query(None, ge=1, le=5000), before: Optional[str] = None,
                since: Optional[str] = None, connector: Optional[str] = None, event_type: Optional[str] = None,
                project: Optional[str] = None, q: Optional[str] = Query(None, max_length=200)):
    index = _episode_service.event_index()
    if limit is None and not any((before, since, connector, event_type, project, q)):
        # unfiltered: full history, oldest first (original behaviour)
        return {"events": [_event_dict(e, index.get(e.event_id)) for e in _live_timeline.all_events()]}
    rows = _live_timeline.query(limit=limit or 200, before=before, since=since, connector=connector,
                                event_type=event_type, project=project, text=q)
    return {"events": [_event_dict(e, index.get(e.event_id)) for e in rows], "newest_first": True}


@app.get("/live/facets")
def live_facets():
    return _live_timeline.facets()


@app.get("/live/stream")
async def live_stream(request: Request, after: int = 0):
    """Server-sent events: `event` for each newly ingested event, `episodes`
    when episode formation updates. EventSource reconnects automatically."""
    async def gen():
        seq = after or _broadcast.since(10 ** 12)[1]
        yield f"retry: 3000\nevent: hello\ndata: {json.dumps({'seq': seq})}\n\n"
        last_ping = time.monotonic()
        while True:
            if await request.is_disconnected():
                break
            items, latest = _broadcast.since(seq)
            for item_seq, kind, payload in items:
                yield f"id: {item_seq}\nevent: {kind}\ndata: {json.dumps(payload, default=str)}\n\n"
                seq = item_seq
            if time.monotonic() - last_ping > 15:
                yield ": ping\n\n"
                last_ping = time.monotonic()
            await asyncio.sleep(0.5)
    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.post("/live/segment")
def live_segment():
    episodes = _episode_service.rebuild(reason="manual re-segmentation")
    if not episodes:
        return {"error": "No live events captured yet. Run the terminal hook / VS Code / Chrome connector first."}
    all_events = _live_timeline.all_events()
    return {"episodes": [_episode_dict(ep, all_events) for ep in episodes]}


@app.get("/live/episodes")
def live_episodes():
    episodes = _episode_service.episodes
    if not episodes:
        return {"error": "Call /live/segment first."}
    all_events = _live_timeline.all_events()
    return {"episodes": [_episode_dict(ep, all_events) for ep in episodes]}


@app.get("/live/stats")
def live_stats():
    with _derived_lock:
        graph = _live_state["graph"]
        episodes = _live_state["episodes"] or []
    facets = _live_timeline.facets()
    connectors = {}
    for name, v in facets["connectors"].items():
        ts = datetime.fromisoformat(v["last_seen"])
        connectors[name] = {"count": v["count"], "last_seen": ts.strftime("%H:%M:%S"), "last_seen_at": ts.isoformat()}
    total = sum(v["count"] for v in facets["connectors"].values())
    return {
        "event_count": total,
        "real_event_count": total,
        "episode_count": len(episodes),
        "provisional_count": sum(1 for ep in episodes if ep.status == "provisional"),
        "graph_nodes": graph.node_count() if graph else 0,
        "graph_edges": graph.edge_count() if graph else 0,
        "vectors_indexed": len(episodes),
        "connectors": connectors,
        "active_project": _active_project["name"],
        "groq_configured": bool(os.environ.get("GROQ_API_KEY")),
        "llm_allowed": _llm_allowed(),
        "last_update": _episode_service.last_update,
        "snapshot_count": len(_snapshots.list({ep.episode_id for ep in episodes})),
    }


@app.post("/live/ask")
def live_ask(q: Question):
    """Same engine the assistant uses for questions (voice or text)."""
    if not _episode_service.episodes and not _live_timeline.count():
        return {"error": "Call /live/segment first."}
    return _engine().answer(q.question)


def _graph_json(graph_store, episode_id, depth=2):
    """Serializes the real subgraph around one episode for the Knowledge
    Graph view — actual node kinds/labels/edges from graph_store."""
    subgraph = graph_store.traverse_from(episode_id, depth=depth)
    nodes = [{"id": n, "kind": d.get("kind", "Unknown"), "label": _node_label(n, d)}
             for n, d in subgraph.nodes(data=True)]
    edges = [{"source": u, "target": v, "relation": d.get("relation", "")}
             for u, v, d in subgraph.edges(data=True)]
    return {"nodes": nodes, "edges": edges}


def _node_label(node_id, data):
    kind = data.get("kind")
    if kind == "Episode":
        return data.get("goal") or node_id
    if kind == "File":
        return data.get("path") or node_id
    if kind == "Project":
        return data.get("name") or node_id
    if kind == "BrowserResource":
        return data.get("title") or data.get("url") or node_id
    if kind == "TerminalCommand":
        return data.get("command") or node_id
    if kind == "Commit":
        return (data.get("message") or node_id)[:60]
    if kind in ("Problem", "Resolution", "Outcome"):
        return (data.get("text") or node_id)[:60]
    return node_id


@app.get("/live/graph")
def live_graph(episode_id: str):
    with _derived_lock:
        graph = _live_state["graph"]
    if graph is None:
        return {"error": "Call /live/segment first."}
    if episode_id not in graph.g:
        return {"error": f"Unknown episode {episode_id}"}
    return _graph_json(graph, episode_id)


class WorkspaceRestoreRequest(BaseModel):
    episode_id: str


@app.post("/live/workspace/restore")
def live_workspace_restore(req: WorkspaceRestoreRequest):
    """"Take Me Back" (classic dashboard button — the click is the
    confirmation): executes every ready step of the episode's persisted
    snapshot. Never checks out the git branch."""
    snap = _snapshots.for_episode(req.episode_id)
    if not snap:
        if not _episode_service.get(req.episode_id):
            return {"error": f"Unknown episode {req.episode_id}"}
        return {"error": "No restorable workspace was recorded for this episode."}
    p = restore_mod.plan(snap, _controller)
    out = restore_mod.execute(snap, [s["step_id"] for s in p["steps"] if s["status"] == "ready"], _controller)
    actions = [r["message"] for r in out["results"] if r.get("ok")]
    errors = [r["message"] for r in out["results"] if not r.get("ok")]
    errors += [f"{s['label']}: {s['reason']}" for s in p["steps"] if s["status"] in ("missing", "unavailable")]
    actions += [f"{s['label']} — {s['reason']}" for s in p["steps"] if s["status"] == "info"]
    return {"snapshot": snap, "actions": actions, "errors": errors, "status": out["status"], "results": out["results"]}


@app.post("/live/reset")
def live_reset():
    global _live_bus
    _live_bus = EventBus()
    _live_bus.subscribe(_live_timeline.insert)
    _live_timeline.clear()
    _episode_service.clear()
    _state_store.reset_connector_counts()
    _active_project["name"] = None
    _active_project["at"] = None
    _on_episodes_updated([], {"mode": "full"})
    with _derived_lock:
        _live_state["graph"] = None
        _live_state["vectors"] = None
        _live_state["episodes"] = None
        _live_state["all_events"] = None
    return {"status": "cleared"}


# ---- memory (v2 episodes) ------------------------------------------------------

@app.get("/memory/episodes")
def memory_episodes(limit: int = Query(200, ge=1, le=2000), project: Optional[str] = None,
                    kind: Optional[str] = None, q: Optional[str] = Query(None, max_length=200),
                    since: Optional[str] = None, until: Optional[str] = None, connector: Optional[str] = None):
    eps = list(_episode_service.episodes)
    if project:
        eps = [ep for ep in eps if (ep.project or "").lower() == project.lower()]
    if kind:
        kinds = set(kind.split(","))
        eps = [ep for ep in eps if ep.kind in kinds]
    if connector:
        eps = [ep for ep in eps if any(e.connector == connector for e in ep.events)]
    if since:
        eps = [ep for ep in eps if ep.end.isoformat() >= since]
    if until:
        eps = [ep for ep in eps if ep.start.isoformat() <= until]
    if q:
        ql = q.lower()
        eps = [ep for ep in eps if ql in (ep.title or "").lower() or ql in (ep.project or "").lower()
               or any(ql in (e.summary or "").lower() or ql in (e.file_path or "").lower() for e in ep.events)]
    eps.sort(key=lambda ep: ep.start, reverse=True)
    snapshot_ids = {s["snapshot_id"] for s in _state_store.list_snapshots(limit=5000)}
    projects = sorted({ep.project for ep in _episode_service.episodes if ep.project})
    return {"episodes": [_episode_summary(ep, snapshot_ids) for ep in eps[:limit]], "total": len(eps),
            "projects": projects, "last_update": _episode_service.last_update}


@app.get("/memory/episodes/{episode_id}")
def memory_episode(episode_id: str):
    ep = _episode_service.get(episode_id)
    if not ep:
        raise HTTPException(404, f"Unknown episode {episode_id}")
    events = []
    for e in sorted(ep.events, key=lambda e: e.timestamp):
        d = _event_dict(e, ep.episode_id)
        d["assignment"] = ep.assignments.get(e.event_id)
        events.append(d)
    window = _live_timeline.events_between(ep.start, ep.end)
    excluded = [{"event": _event_dict(e), "reason": _episode_service.excluded[e.event_id]["reason"]}
                for e in window if e.event_id in _episode_service.excluded][:100]
    index = _episode_service.event_index()
    concurrent = sorted({index[e.event_id] for e in window if e.event_id in index and index[e.event_id] != ep.episode_id})
    by_id = {x.episode_id: x for x in _episode_service.episodes}
    related = [r | {"title": by_id[r["episode_id"]].title if r["episode_id"] in by_id else None,
                    "start": by_id[r["episode_id"]].start.isoformat() if r["episode_id"] in by_id else None}
               for r in ep.related]
    return _episode_summary(ep) | {
        "related": related,
        "details": ep.details,
        "events": events,
        "excluded_in_window": excluded,
        "concurrent_episode_ids": concurrent,
        "snapshot": _snapshots.for_episode(ep.episode_id),
        "explanation": {
            "start_reason": ep.boundary.get("start_reason"),
            "end_reason": ep.boundary.get("end_reason"),
            "status": ep.status,
            "confidence": ep.confidence,
            "signals_used": ["time gaps", "project identity", "files", "commits", "content similarity",
                             "app continuity", "meeting windows", "explicit boundaries"],
        },
    }


@app.get("/memory/timeline")
def memory_timeline(days: int = Query(14, ge=1, le=365)):
    """Day buckets of episodes for the Memory Timeline view."""
    cutoff = datetime.now() - timedelta(days=days)
    buckets = {}
    for ep in _episode_service.episodes:
        if ep.end < cutoff:
            continue
        day = ep.start.date().isoformat()
        b = buckets.setdefault(day, {"date": day, "episodes": [], "active_seconds": 0, "projects": set()})
        b["episodes"].append(_episode_summary(ep))
        b["active_seconds"] += ep.duration_seconds
        if ep.project:
            b["projects"].add(ep.project)
    out = []
    for day in sorted(buckets, reverse=True):
        b = buckets[day]
        b["episodes"].sort(key=lambda x: x["start"])
        b["projects"] = sorted(b["projects"])
        b["active_seconds"] = round(b["active_seconds"])
        out.append(b)
    return {"days": out, "breaks": _episode_service.breaks[-200:]}


@app.get("/memory/search")
def memory_search(q: str = Query(..., min_length=1, max_length=200), limit: int = Query(50, ge=1, le=500)):
    rows = _live_timeline.query(limit=limit, text=q)
    index = _episode_service.event_index()
    by_id = {ep.episode_id: ep for ep in _episode_service.episodes}
    hits = []
    for e in rows:
        eid = index.get(e.event_id)
        hits.append(_event_dict(e, eid) | {"episode_title": by_id[eid].title if eid in by_id else None})
    eps = [x for x in _episode_service.episodes if q.lower() in (x.title or "").lower()
           or q.lower() in (x.project or "").lower()]
    return {"query": q, "events": hits, "episodes": [_episode_summary(x) for x in eps[:20]]}


@app.post("/memory/boundary")
def memory_boundary(body: BoundaryIn):
    """Explicit user task boundary: everything after this starts new episodes."""
    event = _live_bus.publish(Event(connector="user", event_type="task_boundary",
                                    summary=f"Task boundary{': ' + body.note if body.note else ''}",
                                    metadata={"note": body.note}))
    _episode_service.mark_dirty()
    return {"stored": event is not None, "event_id": event.event_id if event else None}


@app.get("/memory/excluded")
def memory_excluded(limit: int = Query(200, ge=1, le=2000)):
    items = list(_episode_service.excluded.items())[-limit:]
    events = {e.event_id: e for e in _live_timeline.get_many([k for k, _ in items])}
    return {"excluded": [{"event": _event_dict(events[k]) if k in events else {"event_id": k}, "reason": v["reason"]}
                         for k, v in reversed(items)]}


# ---- workspace ---------------------------------------------------------------------

def _live_ids():
    return {ep.episode_id for ep in _episode_service.episodes}


@app.get("/workspace/snapshots")
def workspace_snapshots(limit: int = Query(100, ge=1, le=1000), project: Optional[str] = None):
    snaps = _snapshots.list(_live_ids(), limit=limit * 2)
    if project:
        snaps = [s for s in snaps if (s.get("project") or "").lower() == project.lower()]
    return {"snapshots": snaps[:limit]}


@app.get("/workspace/snapshots/{snapshot_id}")
def workspace_snapshot(snapshot_id: str, version: Optional[int] = None):
    snap = _state_store.get_snapshot(snapshot_id, version)
    if not snap:
        raise HTTPException(404, f"Unknown snapshot {snapshot_id}")
    return snap | {"versions": _state_store.snapshot_versions(snapshot_id)}


@app.post("/workspace/snapshots")
def workspace_capture(body: CaptureIn):
    if body.episode_id:
        ep = _episode_service.get(body.episode_id)
        if not ep:
            raise HTTPException(404, f"Unknown episode {body.episode_id}")
    else:
        work = [ep for ep in _episode_service.episodes if ep.kind == "work"]
        if not work:
            raise HTTPException(409, "No captured work activity to snapshot yet.")
        ep = max(work, key=lambda e: e.end)
    return _snapshots.capture(ep)


@app.post("/workspace/restore/plan")
def workspace_plan(body: RestorePlanIn):
    snap = None
    resolution = None
    if body.snapshot_id:
        snap = _state_store.get_snapshot(body.snapshot_id, body.version)
    elif body.episode_id:
        snap = _snapshots.for_episode(body.episode_id)
    elif body.query:
        from assistant.resolver import resolve_episode
        ep, resolution = resolve_episode(body.query, _episode_service.episodes, require_coding=True,
                                         breaks=_assistant._breaks())
        if ep:
            snap = _snapshots.for_episode(ep.episode_id)
    if not snap:
        raise HTTPException(404, resolution or "No matching workspace snapshot.")
    return restore_mod.plan(snap, _controller) | {"resolution": resolution}


@app.post("/workspace/restore/execute")
def workspace_execute(body: RestoreExecuteIn):
    out = _assistant.execute_restore(body.snapshot_id, body.step_ids, body.version)
    if out is None:
        raise HTTPException(404, f"Unknown snapshot {body.snapshot_id}")
    return out


# ---- assistant -------------------------------------------------------------------

@app.post("/assistant/message")
def assistant_message(body: AssistantIn):
    return _assistant.handle(body.text, conversation_id=body.conversation_id, source=body.source)


@app.post("/assistant/route")
def assistant_route(body: AssistantIn):
    """Intent preview only — never executes anything."""
    return _assistant.preview(body.text, conversation_id=body.conversation_id)


@app.get("/assistant/conversations")
def assistant_conversations():
    return {"conversations": _state_store.conversations()}


@app.get("/assistant/conversations/{conversation_id}")
def assistant_conversation(conversation_id: str):
    return {"conversation_id": conversation_id, "turns": _state_store.turns(conversation_id),
            "context": _state_store.get_context(conversation_id)}


# ---- voice --------------------------------------------------------------------------

def _wake_agent_status():
    h = _state_store.connector_health().get("voice_agent")
    if not h or not h.get("last_heartbeat"):
        return {"state": "not_running", "detail": "GraphMemOS Voice isn't running (Mac: run scripts/install_autostart.sh; Windows: run integrations\\voice-agent-windows\\hi-gem.ps1 -Install)"}
    age = _ago_seconds(h["last_heartbeat"])
    if age is None or age > 90:
        return {"state": "not_running", "detail": f"no heartbeat for {int(age or 0)}s", **h}
    state = {"ok": "listening", "paused": "paused", "error": "needs_permission"}.get(h["status"], h["status"])
    return {"state": state, "detail": h.get("error") or h.get("details", {}).get("phase"), **h}


@app.get("/voice/status")
def voice_status():
    return {"engine": _settings().get("stt_engine", "auto"), "tts_enabled": _settings().get("tts_enabled", True),
            "wake_word_enabled": _settings().get("wake_word_enabled", True), "wake_agent": _wake_agent_status(),
            "server": stt.status(_llm_allowed())}


@app.post("/voice/agent/heartbeat")
def voice_agent_heartbeat(hb: HeartbeatIn):
    _state_store.record_heartbeat("voice_agent", hb.status, hb.error, hb.setup_required, _cap_metadata(hb.details))
    return {"ok": True, "wake_word_enabled": _settings().get("wake_word_enabled", True)}


@app.post("/voice/transcribe")
async def voice_transcribe(request: Request, engine: Optional[str] = None, locale: str = "en-US"):
    """Raw audio body (audio/webm, audio/mp4, audio/wav…). Processed in a
    temp dir and deleted; never stored."""
    audio = await request.body()
    chosen = engine or _settings().get("stt_engine", "auto")
    try:
        result = await asyncio.to_thread(stt.transcribe, audio, request.headers.get("content-type", ""),
                                         chosen, _llm_allowed(), locale)
    except stt.STTError as exc:
        return JSONResponse({"error": str(exc), "code": exc.code, "setup_required": exc.setup_required},
                            status_code=422)
    return result


# ---- system ------------------------------------------------------------------------

@app.get("/system/frontmost")
def system_frontmost():
    """The real frontmost app right now (lsappinfo; no permission needed)."""
    front = None if _controller.executor.dry_run else _controller.frontmost_app()
    last = _live_timeline.query(limit=1, connector="system")
    return {"frontmost": front,
            "last_focus_event": _event_dict(last[0]) if last else None}


@app.get("/system/apps")
def system_apps():
    out = []
    for spec in APPS.values():
        if _controller.executor.dry_run:
            out.append({"app_id": spec.app_id, "name": spec.name, "installed": None, "running": None})
        else:
            out.append({"app_id": spec.app_id, "name": spec.name, "installed": _controller.is_installed(spec.app_id),
                        "running": _controller.is_running(spec.app_id)})
    return {"apps": out, "dry_run": _controller.executor.dry_run}


# ---- connectors ------------------------------------------------------------------------

PY = "source .venv/bin/activate && export PYTHONPATH=$(pwd) &&"
CONNECTOR_INFO = {
    "terminal": {"label": "Terminal (zsh)", "heartbeat": None,
                 "setup": f'Add to ~/.zshrc:  source "{os.path.join(config.REPO_ROOT, "integrations", "terminal_hook.zsh")}"',
                 "permissions": None,
                 "note": "Reports only when you run a command — no heartbeat, so idle means no recent commands."},
    "vscode": {"label": "VS Code", "heartbeat": 30,
               "setup": "Open integrations/vscode-extension in VS Code and press F5, or package it with `npx vsce package` and install the .vsix.",
               "permissions": None},
    "chrome": {"label": "Chrome", "heartbeat": 60,
               "setup": "chrome://extensions → Developer mode → Load unpacked → integrations/chrome-extension",
               "permissions": None},
    "brave": {"label": "Brave", "heartbeat": 60,
              "setup": "brave://extensions → Developer mode → Load unpacked → integrations/chrome-extension",
              "permissions": None},
    "filesystem": {"label": "Filesystem / Finder", "heartbeat": 30,
                   "setup": "Started automatically by GraphMemOS (whole disk, OS noise filtered).",
                   "permissions": "For Desktop/Documents/Downloads/iCloud: System Settings → Privacy & Security → Full Disk Access → add Python (see README)."},
    "git": {"label": "Git", "heartbeat": 30,
            "setup": "Started automatically by GraphMemOS (discovers every repo under your home folder).", "permissions": None},
    "github": {"label": "GitHub", "heartbeat": 60,
               "setup": "Started automatically by GraphMemOS. Needs the GitHub CLI logged in: run `gh auth login` once.",
               "permissions": "Requires an authenticated GitHub CLI (`gh auth status`)."},
    "system": {"label": "Active window", "heartbeat": 30,
               "setup": "Started automatically by GraphMemOS.",
               "permissions": "Approve the prompt to let Python control System Events (System Settings → Privacy & Security → Automation)."},
    "calendar": {"label": "Calendar", "heartbeat": 60,
                 "setup": "Started automatically by GraphMemOS.",
                 "permissions": "Approve the prompt to let Python control Calendar (System Settings → Privacy & Security → Automation)."},
}


def _ago_seconds(iso):
    if not iso:
        return None
    try:
        return (datetime.now() - datetime.fromisoformat(iso)).total_seconds()
    except ValueError:
        return None


@app.post("/connectors/heartbeat")
def connector_heartbeat(hb: HeartbeatIn):
    if hb.connector not in ALLOWED_LIVE_CONNECTORS:
        return {"error": f"connector must be one of {sorted(ALLOWED_LIVE_CONNECTORS)}"}
    _state_store.record_heartbeat(hb.connector, hb.status, hb.error, hb.setup_required, _cap_metadata(hb.details))
    s = _settings()
    return {"ok": True, "paused": bool(s.get("capture_paused")) or hb.connector in (s.get("paused_connectors") or [])}


@app.get("/connectors")
def connectors():
    health = _state_store.connector_health()
    facets = _live_timeline.facets()["connectors"]
    paused = set(_settings().get("paused_connectors") or [])
    all_paused = bool(_settings().get("capture_paused"))
    out = []
    for name, info in CONNECTOR_INFO.items():
        h = health.get(name, {})
        last_event = h.get("last_event_at") or (facets.get(name) or {}).get("last_seen")
        hb_age = _ago_seconds(h.get("last_heartbeat"))
        ev_age = _ago_seconds(last_event)
        interval = info["heartbeat"]
        if all_paused:
            state, detail = "paused", "Capture is paused — nothing is recorded until you resume."
        elif name in paused:
            state, detail = "paused", "Paused in Settings — events are being dropped."
        elif interval and hb_age is not None and hb_age <= interval * 2.5:
            if h.get("status") == "error":
                state, detail = "error", h.get("error") or "reported an error"
            elif h.get("status") == "stopped":
                state, detail = "disconnected", "stopped"
            else:
                state, detail = "connected", "heartbeat received"
        elif ev_age is not None and ev_age <= 300:
            state, detail = "connected", "recent events"
        elif not interval and ev_age is not None:
            state, detail = "idle", "no commands run recently"
        elif h.get("status") == "error" and hb_age is not None and hb_age <= 600:
            state, detail = "error", h.get("error") or "reported an error"
        elif last_event or h.get("last_heartbeat"):
            state, detail = "disconnected", "no heartbeat or events recently"
        else:
            state, detail = "not_seen", "never connected"
        out.append({
            "connector": name, "label": info["label"], "state": state, "detail": detail,
            "last_event_at": last_event, "last_heartbeat": h.get("last_heartbeat"),
            "last_error": h.get("error"), "last_error_at": h.get("last_error_at"),
            "setup_required": bool(h.get("setup_required")) or state == "not_seen",
            "events_total": (facets.get(name) or {}).get("count", 0),
            "events_received": h.get("events_received", 0), "events_rejected": h.get("events_rejected", 0),
            "details": h.get("details", {}), "setup": info["setup"], "permissions": info["permissions"],
            "note": info.get("note"), "paused": all_paused or name in paused,
            "process": _connectors.status(name) if name in MANAGED else None,
        })
    for c in out:
        proc = c["process"]
        if proc and c["state"] in ("not_seen", "disconnected") and proc["running"]:
            c["state"], c["detail"] = "starting", "watcher process is running, waiting for its first heartbeat"
        if proc and c["state"] in ("not_seen", "disconnected") and not proc["running"] and proc["last_exit"] not in (None, 0):
            c["detail"] = f"watcher exited with code {proc['last_exit']} — see its log"
    return {"connectors": out, "api_url": config.api_url()}


def _managed(name):
    if name not in MANAGED:
        raise HTTPException(404, f"{name} isn't a process GraphMemOS can run (it lives in your shell, editor or browser)")


@app.post("/connectors/{name}/start")
def connector_start(name: str, take_over: bool = False):
    _managed(name)
    return _connectors.start(name, take_over=take_over)


@app.post("/connectors/{name}/stop")
def connector_stop(name: str):
    _managed(name)
    return _connectors.stop(name)


@app.post("/connectors/{name}/restart")
def connector_restart(name: str):
    _managed(name)
    return _connectors.restart(name)


@app.post("/connectors/{name}/autostart")
def connector_autostart(name: str, enabled: bool = True):
    _managed(name)
    current = _connectors.autostart_list()
    new = sorted(set(current) | {name}) if enabled else [n for n in current if n != name]
    _state_store.update_settings({"autostart_connectors": new})
    _settings_cache["value"] = None
    if enabled:
        _connectors.procs[name].stopped_by_user = False
        _connectors.start(name)
    return _connectors.status(name)


@app.get("/connectors/{name}/log")
def connector_log(name: str, lines: int = Query(80, ge=1, le=1000)):
    _managed(name)
    return {"connector": name, "log": _connectors.tail(name, lines), "path": _connectors.log_path(name)}


# ---- global capture pause ---------------------------------------------------------

_capture_dropped = {"count": 0}


def _capture_status():
    s = _settings()
    return {"paused": bool(s.get("capture_paused")), "paused_at": s.get("capture_paused_at"),
            "dropped_while_paused": _capture_dropped["count"] if s.get("capture_paused") else 0}


@app.get("/capture/status")
def capture_status():
    return _capture_status()


@app.post("/capture/pause")
def capture_pause():
    """Stop storing events from every connector until /capture/resume."""
    if not _settings().get("capture_paused"):
        _capture_dropped["count"] = 0
        _state_store.update_settings({"capture_paused": True, "capture_paused_at": datetime.now().isoformat()})
        _settings_cache["value"] = None
    status = _capture_status()
    _broadcast.publish("capture", status)
    return status


MAX_PAUSE_RECORDS = 2000


@app.post("/capture/resume")
def capture_resume():
    s = _settings()
    changes = {"capture_paused": False, "capture_paused_at": None}
    if s.get("capture_paused") and s.get("capture_paused_at"):
        record = {"start": s["capture_paused_at"], "end": datetime.now().isoformat()}
        changes["capture_pauses"] = ((s.get("capture_pauses") or []) + [record])[-MAX_PAUSE_RECORDS:]
    _state_store.update_settings(changes)
    _settings_cache["value"] = None
    _episode_service.mark_dirty()   # provisional episodes were held open by the pause
    status = _capture_status()
    _broadcast.publish("capture", status)
    return status


def _set_paused(name, paused):
    if name not in CONNECTOR_INFO:
        raise HTTPException(404, f"Unknown connector {name}")
    current = set(_settings().get("paused_connectors") or [])
    current = current | {name} if paused else current - {name}
    _state_store.update_settings({"paused_connectors": sorted(current)})
    _settings_cache["value"] = None
    return {"paused_connectors": sorted(current)}


@app.post("/connectors/{name}/pause")
def connector_pause(name: str):
    return _set_paused(name, True)


@app.post("/connectors/{name}/resume")
def connector_resume(name: str):
    return _set_paused(name, False)


# ---- settings / privacy ---------------------------------------------------------------

@app.get("/settings")
def get_settings():
    return _settings() | {"_effective": {"external_llm_allowed": _llm_allowed(),
                                         "segmentation": _segmentation_config().to_dict()}}


SEGMENTATION_LIMITS = {"max_gap_minutes": (5, 480), "temporal_decay_minutes": (1, 240),
                       "context_attach_minutes": (0, 120), "commit_boundary_minutes": (0, 240),
                       "join_threshold": (0.05, 0.95), "follow_up_days": (0, 30)}


@app.patch("/settings")
def patch_settings(body: SettingsPatch):
    changes = {k: v for k, v in body.model_dump().items() if v is not None}
    if "autostart_connectors" in changes:
        bad = set(changes["autostart_connectors"]) - set(MANAGED)
        if bad:
            raise HTTPException(422, f"not launchable connectors: {sorted(bad)}")
    if "connector_args" in changes:
        ca = changes["connector_args"]
        if not all(k in MANAGED and isinstance(v, list) and all(isinstance(x, str) and len(x) < 500 for x in v)
                   for k, v in ca.items()):
            raise HTTPException(422, "connector_args must map a connector to a list of string arguments")
    if "paused_connectors" in changes:
        bad = set(changes["paused_connectors"]) - set(CONNECTOR_INFO)
        if bad:
            raise HTTPException(422, f"unknown connectors: {sorted(bad)}")
    if "exclusions" in changes:
        ex = changes["exclusions"]
        clean = {}
        for key in ("url_patterns", "path_patterns", "apps", "command_patterns"):
            vals = ex.get(key) or []
            if not isinstance(vals, list) or not all(isinstance(v, str) and len(v) < 300 for v in vals):
                raise HTTPException(422, f"exclusions.{key} must be a list of short strings")
            clean[key] = [v.strip() for v in vals if v.strip()][:100]
        for pat in clean["command_patterns"]:
            try:
                re.compile(pat)
            except re.error as exc:
                raise HTTPException(422, f"invalid command pattern {pat!r}: {exc}")
        changes["exclusions"] = clean
    resegment = False
    if "segmentation" in changes:
        seg = {}
        for key, value in changes["segmentation"].items():
            if key not in SEGMENTATION_LIMITS:
                raise HTTPException(422, f"unknown segmentation setting {key}")
            lo, hi = SEGMENTATION_LIMITS[key]
            if not isinstance(value, (int, float)) or not lo <= value <= hi:
                raise HTTPException(422, f"{key} must be between {lo} and {hi}")
            seg[key] = value
        changes["segmentation"] = seg
        resegment = True
    _state_store.update_settings(changes)
    _settings_cache["value"] = None
    if resegment:
        threading.Thread(target=_episode_service.rebuild, kwargs={"reason": "segmentation settings changed"},
                         daemon=True).start()
    return get_settings()


@app.post("/privacy/delete")
def privacy_delete(body: DeleteIn):
    def parse(v):
        try:
            return datetime.fromisoformat(v) if v else None
        except ValueError:
            raise HTTPException(422, f"invalid datetime {v!r}")
    removed = _live_timeline.delete(connector=body.connector, start=parse(body.start), end=parse(body.end))
    if body.include_snapshots:
        _state_store.delete_snapshots()
    if body.include_conversations:
        _state_store.delete_conversations()
    _episode_service.rebuild(reason="captured data deleted")
    return {"deleted_events": removed, "snapshots_deleted": body.include_snapshots,
            "conversations_deleted": body.include_conversations}
