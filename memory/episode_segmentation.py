"""
Memory Formation Engine — the project's core research contribution
(Section 4.3). Implements:

    Episode Score = wt*Temporal + ws*Semantic + wp*Project
                     + wf*File Relationship + wg*Git Relationship

v1 scored *adjacent event pairs* and cut the timeline wherever a pair
fell below threshold. On real capture data that fragmented badly (one
evening produced 297 episodes, 173 of them single app-switch events):
a single Gmail tab between two VS Code saves split a coding session in
three, and an unrelated repo's commit in the middle of the hour merged
two tasks.

v2 keeps the same composite score but applies it between an incoming
event and each *open episode* ("thread"), which is what lets it:

  - absorb short interruptions and breaks (a 5-minute gap or a quick
    email check doesn't end a coding session),
  - keep concurrent projects apart (two repos interleaved in one hour
    stay two episodes, because project identity conflicts are penalised),
  - treat context-only signals (focus switches, browser tabs) as weaker
    evidence that attaches to the work it accompanies rather than
    driving boundaries by itself,
  - honour explicit boundaries: long inactivity, a commit followed by
    work on unrelated files, a branch switch, a user "new task" marker,
  - bound meetings by their calendar start/end,
  - explain every decision: each event records which signals put it in
    its episode, each episode records why it started and ended, and
    events dropped as noise are listed with a reason.

Segmentation is deterministic: the same events always produce the same
episodes with the same ids (derived from each episode's first event),
which is what makes re-processing after a restart idempotent and lets
the incremental updater (memory/episode_service.py) re-run only the
tail of the timeline and still agree with a full rebuild. For that
reason semantic similarity uses corpus-independent token vectors rather
than a TF-IDF fit over "whatever events happen to be loaded".
"""
import hashlib
import math
import os
import re
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Dict, List, Optional
from urllib.parse import urlparse

from collector.event_schema import Event
from memory.pauses import NO_PAUSES, PauseClock


# ---------------------------------------------------------------------------
# Episode model
# ---------------------------------------------------------------------------

@dataclass(eq=False)  # identity semantics: episodes are used as dict keys/set members
class Episode:
    episode_id: str
    events: List[Event] = field(default_factory=list)
    goal: str = ""
    problem: str = ""
    resolution: str = ""
    result: str = ""
    # v2 structure — everything below is derived strictly from events.
    title: str = ""
    kind: str = "work"                 # work | meeting | browsing | context
    project: str = ""
    objective: Optional[dict] = None   # {"text", "source", "inferred"}
    status: str = "finalized"          # provisional | finalized
    confidence: float = 0.0
    boundary: dict = field(default_factory=dict)
    assignments: Dict[str, dict] = field(default_factory=dict)
    related: list = field(default_factory=list)
    details: dict = field(default_factory=dict)

    @property
    def start(self):
        return self.events[0].timestamp

    @property
    def end(self):
        return self.events[-1].timestamp

    @property
    def files_touched(self):
        return sorted({e.file_path for e in self.events if e.file_path})

    @property
    def duration_seconds(self):
        return (self.end - self.start).total_seconds() if self.events else 0


@dataclass
class SegmentationConfig:
    # (wt, ws, wp, wf, wg). Section 4.3 starts from hand-set values; v2
    # raises project weight because it compares against a whole episode
    # (where project identity is reliable) rather than one neighbour.
    weights: tuple = (0.30, 0.15, 0.35, 0.20, 0.15)
    join_threshold: float = 0.35
    continuity_seconds: float = 180      # context events this close follow the current focus
    temporal_decay_minutes: float = 20
    max_gap_minutes: float = 45          # inactivity that always closes an episode
    context_attach_minutes: float = 10   # context events attach to work this recent
    commit_boundary_minutes: float = 10  # commit + this gap + unrelated files => new task
    project_conflict_penalty: float = 0.5
    meeting_default_minutes: float = 30
    noise_max_events: int = 2            # context-only fragments this small are noise
    noise_max_seconds: float = 120
    follow_up_days: float = 3
    near_duplicate_seconds: float = 2

    def to_dict(self):
        return {k: (list(v) if isinstance(v, tuple) else v)
                for k, v in ((k, getattr(self, k)) for k in self.__dataclass_fields__)}


# ---------------------------------------------------------------------------
# Event features
# ---------------------------------------------------------------------------

GROUNDED_CONNECTORS = {"vscode", "terminal", "git", "github", "filesystem"}
CONTEXT_CONNECTORS = {"system", "chrome", "brave"}
BROWSER_CONNECTORS = {"chrome", "brave"}

_HOME_NAME = os.path.basename(os.path.expanduser("~")).lower()
GENERIC_PROJECTS = {
    "", "browser", "unknown", "github", "desktop", "downloads", "documents",
    "home", "~", "tmp", "untitled", "users", "/", _HOME_NAME,
}
BREAK_APPS = {"loginwindow", "ScreenSaverEngine"}
NOISE_APPS = {"Dock", "SystemUIServer", "Control Center", "Notification Center",
              "UserNotificationCenter", "Spotlight", "WindowManager", "universalAccessAuthWarn"}
EDITOR_APPS = {"Code", "Visual Studio Code", "Code - Insiders", "Cursor", "VSCodium"}
DEV_APPS = EDITOR_APPS | {"Terminal", "iTerm2", "Warp", "Ghostty", "Xcode", "PyCharm",
                          "IntelliJ IDEA", "GitHub Desktop", "Postman"}
APP_LABELS = {"vscode": "VS Code", "terminal": "Terminal", "chrome": "Chrome", "brave": "Brave",
              "filesystem": "Finder/Filesystem", "git": "Git", "github": "GitHub",
              "calendar": "Calendar", "Code": "VS Code", "Visual Studio Code": "VS Code",
              "Google Chrome": "Chrome", "Brave Browser": "Brave"}

DEV_HOST_HINTS = ("github.com", "gitlab", "stackoverflow.com", "stackexchange.com", "readthedocs",
                  "pypi.org", "npmjs.com", "developer.", "docs.", "devdocs", "mdn", "localhost",
                  "127.0.0.1", "python.org", "fastapi", "huggingface", "vercel", "render.com",
                  "cloud.google", "aws.amazon", "learn.microsoft", "api.", "chatgpt.com",
                  "claude.ai", "anthropic.com", "console.groq")
DEV_PATH_HINTS = ("/docs", "/doc/", "/api", "/reference", "/guide", "/tutorial", "/issues", "/pull")
# Productivity suites whose hosts would otherwise match "docs." etc.
NON_DEV_HOSTS = ("docs.google.com", "drive.google.com", "mail.google.com", "calendar.google.com",
                 "meet.google.com", "outlook.", "teams.microsoft")

STOPWORDS = set("""
a an the and or of to in on for with at by from into onto is are was were be been it this that
these those i you we my your our me as if then than so not no yes do did does done can could
should would will just also via per new old open opened opening close closed closing tab tabs
switched switch changed change changes created create deleted delete renamed rename file files
folder command run ran git commit http https www com org net io html php index users
""".split())
_TOKEN = re.compile(r"[a-z][a-z0-9]{2,}")


def _stem(word):
    for suffix in ("ations", "ation", "ings", "ing", "ers", "er", "ed", "es", "s"):
        if len(word) > len(suffix) + 3 and word.endswith(suffix):
            return word[: -len(suffix)]
    return word


def _tokens(*texts):
    counter = Counter()
    for text in texts:
        if not text:
            continue
        for word in _TOKEN.findall(str(text).lower().replace("_", " ").replace("-", " ")):
            if word not in STOPWORDS:
                counter[_stem(word)] += 1
    return counter


def _cosine(a: Counter, b: Counter):
    if not a or not b:
        return 0.0
    dot = sum(v * b.get(k, 0) for k, v in a.items())
    if not dot:
        return 0.0
    na = math.sqrt(sum(v * v for v in a.values()))
    nb = math.sqrt(sum(v * v for v in b.values()))
    return dot / (na * nb)


def _norm_project(name):
    return re.sub(r"[^a-z0-9]", "", (name or "").lower())


def _vscode_workspace_from_title(title):
    """VS Code window titles look like "auth.py — myproject" (optionally
    prefixed "[Extension Development Host]"): the last segment is the
    open workspace — a real project signal from a contextless connector."""
    if not title:
        return None
    parts = [p.strip() for p in re.split(r"\s[—–-]\s", title) if p.strip()]
    if len(parts) < 2:
        return None
    ws = parts[-1]
    ws = re.sub(r"^\[.*?\]\s*", "", ws)
    ws = re.sub(r"\s*\(Workspace\)$", "", ws)
    if ws.lower() in ("visual studio code", "code") or len(ws) > 80:
        return None
    return ws


def _parse_dt(value):
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return dt.astimezone().replace(tzinfo=None) if dt.tzinfo else dt
    except ValueError:
        return None


@dataclass
class _Features:
    event: Event
    kind: str                  # work | context | meeting | boundary | break | noise
    project: str = ""          # display name
    project_key: str = ""
    strength: Optional[str] = None   # strong | hint | weak | None
    files: frozenset = frozenset()
    commit_files: frozenset = frozenset()
    tokens: Counter = field(default_factory=Counter)
    app: str = ""
    url: str = ""
    domain: str = ""
    dev_relevant: bool = False
    branch: str = ""
    issues: frozenset = frozenset()
    meeting_end: Optional[datetime] = None


def extract_features(e: Event) -> _Features:
    md = e.metadata or {}
    connector = e.connector
    project = (e.project or "").strip()
    generic = project.lower() in GENERIC_PROJECTS

    if connector == "user" and e.event_type == "task_boundary":
        return _Features(event=e, kind="boundary")

    files = set()
    if e.file_path:
        files.add(os.path.basename(e.file_path))
    commit_files = frozenset(os.path.basename(f) for f in (md.get("changed_files") or []) if f)
    issues = set()
    if md.get("number"):
        issues.add(f"{md.get('repo', project)}#{md['number']}")
    for m in re.finditer(r"#(\d+)", e.summary or ""):
        issues.add(f"{md.get('repo', project)}#{m.group(1)}")

    f = _Features(
        event=e, kind="work", files=frozenset(files), commit_files=commit_files,
        branch=md.get("branch") or "", issues=frozenset(issues),
    )

    if connector == "calendar":
        f.kind = "meeting"
        start = _parse_dt(md.get("start")) or e.timestamp
        f.meeting_end = _parse_dt(md.get("end"))
        if f.meeting_end is None or f.meeting_end <= start:
            f.meeting_end = None
        f.tokens = _tokens(md.get("title"), e.summary)
        return f

    if connector == "filesystem" and e.file_path and (
            os.path.basename(e.file_path).startswith((".", "~$"))
            or e.file_path.endswith((".crdownload", ".part", ".download", ".tmp", ".swp"))):
        f.kind = "noise"  # hidden/temp files (browser download partials, Office lock files)
        return f

    if connector in GROUNDED_CONNECTORS:
        f.kind = "work"
        if not generic:
            f.project, f.project_key = project, _norm_project(project)
            # A filesystem watcher's "project" is just the watched folder
            # unless the file sits inside a real repo.
            f.strength = "weak" if connector == "filesystem" and not md.get("repo_root") else "strong"
        f.tokens = _tokens(e.summary, *(os.path.splitext(x)[0] for x in files | set(commit_files)),
                           md.get("title"), md.get("branch"))
        f.dev_relevant = True
        f.app = APP_LABELS.get(connector, connector)
        return f

    # ---- contextless connectors ------------------------------------
    f.kind = "context"
    if connector == "system":
        app = md.get("app") or (e.summary or "").replace("Switched to ", "").split(":")[0].strip()
        f.app = APP_LABELS.get(app, app)
        if app in BREAK_APPS:
            f.kind = "break"
            return f
        if app in NOISE_APPS:
            f.kind = "noise"
            return f
        title = md.get("window_title") or ""
        f.tokens = _tokens(title)
        f.dev_relevant = app in DEV_APPS
        if app in EDITOR_APPS:
            ws = _vscode_workspace_from_title(title)
            if ws and ws.lower() not in GENERIC_PROJECTS:
                f.project, f.project_key, f.strength = ws, _norm_project(ws), "hint"
                return f
        # Any project on a focus event was inferred server-side (the app
        # name itself is never a project): weak evidence at best.
        if not generic and project != app:
            f.project, f.project_key, f.strength = project, _norm_project(project), "weak"
        return f

    if connector in BROWSER_CONNECTORS:
        url = md.get("url") or ""
        parsed = urlparse(url) if url else None
        f.url = url
        f.domain = (parsed.hostname or "") if parsed else ""
        f.app = APP_LABELS.get(connector, connector)
        title = md.get("title") or (e.summary or "").split(": ", 1)[-1]
        path_words = (parsed.path if parsed else "").replace("/", " ")
        f.tokens = _tokens(title, path_words)
        host = f.domain.lower()
        f.dev_relevant = not any(h in host for h in NON_DEV_HOSTS) and (
            any(h in host for h in DEV_HOST_HINTS)
            or any(h in (parsed.path.lower() if parsed else "") for h in DEV_PATH_HINTS))
        if not generic:
            f.project, f.project_key, f.strength = project, _norm_project(project), "weak"
        return f

    # unknown connector: treat as context with no project
    f.tokens = _tokens(e.summary)
    return f


# ---------------------------------------------------------------------------
# Episode builder (a thread of related events while segmenting)
# ---------------------------------------------------------------------------

class _Thread:
    def __init__(self, first: _Features, start_reason: str):
        self.features: List[_Features] = []
        self.kind = "meeting" if first.kind == "meeting" else ("work" if first.kind == "work" else "context")
        self.project_counts = Counter()
        self.strong_counts = Counter()
        self.project_names = {}
        self.files = set()
        self.tokens = Counter()
        self.apps = set()
        self.branch = ""
        self.issues = set()
        self.last_ts = first.event.timestamp
        self.last_work_ts = None
        self.last_commit_ts = None
        self.closed_reason = None
        self.start_reason = start_reason
        self.meeting_end = None
        if first.kind == "meeting":
            self.meeting_end = first.meeting_end
        self.assignments = {}

    @property
    def project_key(self):
        if not self.project_counts:
            return ""
        return self.project_counts.most_common(1)[0][0]

    @property
    def project(self):
        return self.project_names.get(self.project_key, "")

    @property
    def has_strong_project(self):
        return bool(self.strong_counts)

    def add(self, f: _Features, assignment: dict):
        self.features.append(f)
        self.assignments[f.event.event_id] = assignment
        ts = f.event.timestamp
        self.last_ts = max(self.last_ts, ts)
        if f.kind == "work":
            if self.kind == "context":
                self.kind = "work"
            self.last_work_ts = ts if self.last_work_ts is None else max(self.last_work_ts, ts)
        if f.project_key and f.strength in ("strong", "hint"):
            self.project_counts[f.project_key] += 2 if f.strength == "strong" else 1
            self.strong_counts[f.project_key] += 1
            self.project_names.setdefault(f.project_key, f.project)
        elif f.project_key and f.strength == "weak" and not self.project_counts:
            # weak evidence only names an otherwise project-less episode
            self.project_counts[f.project_key] += 0.25
            self.project_names.setdefault(f.project_key, f.project)
        self.files |= f.files | f.commit_files
        if f.kind == "work" or f.dev_relevant:
            self.tokens.update(f.tokens)
        if f.app:
            self.apps.add(f.app)
        if f.branch:
            self.branch = f.branch
        self.issues |= f.issues
        if f.event.event_type in ("commit_created", "push"):
            self.last_commit_ts = ts


# ---------------------------------------------------------------------------
# Engine
# ---------------------------------------------------------------------------

class MemoryFormationEngine:
    def __init__(self, weights=None, boundary_threshold=None,
                 temporal_decay_minutes=None, config: Optional[SegmentationConfig] = None,
                 pauses: Optional[PauseClock] = None):
        self.config = config or SegmentationConfig()
        # gaps are measured in active time: paused capture isn't inactivity
        self.pauses = pauses or NO_PAUSES
        if weights is not None:
            self.config.weights = tuple(weights)
        if boundary_threshold is not None:
            self.config.join_threshold = boundary_threshold
        if temporal_decay_minutes is not None:
            self.config.temporal_decay_minutes = temporal_decay_minutes
        self.wt, self.ws, self.wp, self.wf, self.wg = self.config.weights
        self.boundary_threshold = self.config.join_threshold
        self.temporal_decay_minutes = self.config.temporal_decay_minutes
        self.last_run = {"excluded": [], "breaks": [], "stats": {}}

    # ---- individual similarity signals (Section 4.3, pairwise) -------
    # Kept for compatibility and for the v1 baseline in the benchmark.

    def temporal_similarity(self, e1: Event, e2: Event) -> float:
        delta_minutes = abs((e2.timestamp - e1.timestamp).total_seconds()) / 60
        return math.exp(-delta_minutes / self.temporal_decay_minutes)

    def semantic_similarity(self, e1: Event, e2: Event) -> float:
        return _cosine(_tokens(e1.summary), _tokens(e2.summary))

    def project_similarity(self, e1: Event, e2: Event) -> float:
        return 1.0 if e1.project and e1.project == e2.project else 0.0

    def file_relationship(self, e1: Event, e2: Event) -> float:
        return 1.0 if e1.file_path and e1.file_path == e2.file_path else 0.0

    def git_relationship(self, e1: Event, e2: Event, commit_file_sets) -> float:
        """1.0 if a later commit's changed-file set links e1's file and e2's
        file together (retroactive linking, per Section 4.3)."""
        if not e1.file_path or not e2.file_path:
            return 0.0
        for files in commit_file_sets:
            if e1.file_path in files and e2.file_path in files:
                return 1.0
        return 0.0

    def episode_score(self, e1: Event, e2: Event, commit_file_sets) -> float:
        return (
            self.wt * self.temporal_similarity(e1, e2)
            + self.ws * self.semantic_similarity(e1, e2)
            + self.wp * self.project_similarity(e1, e2)
            + self.wf * self.file_relationship(e1, e2)
            + self.wg * self.git_relationship(e1, e2, commit_file_sets)
        )

    def segment_pairwise(self, events: List[Event]) -> List[Episode]:
        """v1 greedy adjacent-pair segmentation (Section 4.3 as first
        built, weights 0.25/0.30/0.15/0.20/0.10, threshold 0.35). Kept
        only as the baseline the benchmark compares v2 against."""
        if not events:
            return []
        saved = (self.wt, self.ws, self.wp, self.wf, self.wg)
        self.wt, self.ws, self.wp, self.wf, self.wg = (0.25, 0.30, 0.15, 0.20, 0.10)
        try:
            events = sorted(events, key=lambda e: e.timestamp)
            commit_file_sets = [e.metadata.get("changed_files", []) for e in events
                                if e.event_type == "commit_created"]
            episodes = []
            current = Episode(episode_id="ep_1", events=[events[0]])
            for prev, cur in zip(events, events[1:]):
                if self.episode_score(prev, cur, commit_file_sets) >= 0.35:
                    current.events.append(cur)
                else:
                    episodes.append(current)
                    current = Episode(episode_id=f"ep_{len(episodes) + 1}", events=[cur])
            episodes.append(current)
            return episodes
        finally:
            self.wt, self.ws, self.wp, self.wf, self.wg = saved

    # ---- v2: event-vs-episode scoring -----------------------------------

    def _score(self, f: _Features, t: _Thread, commits, is_focus):
        cfg = self.config
        ts = f.event.timestamp
        ref = t.last_work_ts if (f.kind == "work" and t.last_work_ts) else t.last_ts
        gap_min = max(0.0, self.pauses.minutes(ref, ts))
        temporal = math.exp(-gap_min / cfg.temporal_decay_minutes)
        semantic = _cosine(f.tokens, t.tokens)

        project = 0.0
        tk = t.project_key
        if f.project_key and tk:
            same = f.project_key == tk
            if not t.has_strong_project:
                # the episode's project is itself only inferred: agreement
                # is mild evidence, disagreement is no evidence at all
                project = 0.5 if same and (f.strength in ("strong", "hint") or f.dev_relevant) else 0.0
            elif f.strength == "strong":
                project = 1.0 if same else -1.0
            elif f.strength == "hint":
                project = 0.8 if same else -0.5
            elif f.strength == "weak" and f.dev_relevant:
                project = 0.5 if same else 0.0

        file_rel = 1.0 if (f.files | f.commit_files) & t.files else 0.0
        git_rel = 0.0
        if f.commit_files and f.commit_files & t.files:
            git_rel = 1.0
        elif f.files:
            t_start = t.features[0].event.timestamp
            for c_ts, c_files in commits:
                if c_ts >= t_start and f.files & c_files and t.files & c_files:
                    git_rel = 1.0
                    break

        app_bonus = 0.1 if (f.kind == "context" and f.app and f.app in t.apps) else 0.0
        focus_bonus = 0.05 if is_focus else 0.0
        penalty = cfg.project_conflict_penalty * -project if project < 0 else 0.0

        score = (self.wt * temporal + self.ws * semantic + self.wp * max(project, 0.0)
                 + self.wf * file_rel + self.wg * git_rel + app_bonus + focus_bonus - penalty)
        signals = {
            "gap_minutes": round(gap_min, 1),
            "temporal": round(temporal, 3),
            "semantic": round(semantic, 3),
            "project": project,
            "file": file_rel,
            "git": git_rel,
            "app_continuity": app_bonus > 0,
            "focus": is_focus,
        }
        paused = self.pauses.paused_seconds(ref, ts) if self.pauses else 0
        if paused >= 60:
            signals["paused_minutes"] = round(paused / 60)
        return score, signals

    def _veto(self, f: _Features, t: _Thread):
        """Hard task-boundary rules. Returns a reason string, or None."""
        cfg = self.config
        ts = f.event.timestamp
        if t.kind == "meeting":
            # work keeps its own thread during a meeting; context events
            # during the meeting window belong to the meeting
            if f.kind == "work":
                return "work events don't join meeting episodes"
            if t.meeting_end and ts > t.meeting_end + timedelta(minutes=2):
                return "after the meeting's scheduled end"
            return None
        if f.kind == "context" and t.kind == "work":
            since_work = self.pauses.minutes(t.last_work_ts or t.last_ts, ts)
            related = (f.dev_relevant and f.project_key and f.project_key == t.project_key) \
                or _cosine(f.tokens, t.tokens) >= 0.2 or f.strength == "hint"
            if since_work > cfg.context_attach_minutes and not related:
                return f"context event {since_work:.0f}m after the episode's last work activity"
        if f.kind == "work" and t.last_commit_ts and t.last_work_ts == t.last_commit_ts:
            gap = self.pauses.minutes(t.last_commit_ts, ts)
            linked = (f.files | f.commit_files) & t.files
            if gap > cfg.commit_boundary_minutes and not linked and f.event.event_type not in ("push", "commit_created"):
                return f"previous task was closed by a commit {gap:.0f}m earlier and this touches different files"
        if f.event.event_type == "branch_switched" and t.branch and f.branch and f.branch != t.branch \
                and f.project_key == t.project_key:
            return f"branch switched from {t.branch} to {f.branch}"
        return None

    # ---- segmentation -------------------------------------------------

    def segment(self, events: List[Event], now: Optional[datetime] = None,
                previous_ts: Optional[datetime] = None) -> List[Episode]:
        """`previous_ts` is the timestamp of the last event *before* this
        batch, when segmenting only a tail window (incremental updates),
        so boundary explanations match a full rebuild."""
        cfg = self.config
        now = now or datetime.now()
        excluded, breaks = [], []
        if not events:
            self.last_run = {"excluded": [], "breaks": [], "stats": {"events": 0, "episodes": 0}}
            return []

        events = sorted(events, key=lambda e: (e.timestamp, e.event_id))
        feats: List[_Features] = []
        seen_ids, recent_sigs = set(), {}
        for e in events:
            if e.event_id in seen_ids:
                excluded.append({"event_id": e.event_id, "reason": "duplicate event id"})
                continue
            seen_ids.add(e.event_id)
            sig = (e.connector, e.event_type, e.file_path, e.summary)
            prev = recent_sigs.get(sig)
            if prev is not None and (e.timestamp - prev).total_seconds() < cfg.near_duplicate_seconds:
                excluded.append({"event_id": e.event_id, "reason": "near-duplicate of an event moments earlier"})
                continue
            recent_sigs[sig] = e.timestamp
            feats.append(extract_features(e))

        commits = [(f.event.timestamp, f.commit_files) for f in feats if f.commit_files]

        open_threads: List[_Thread] = []
        done: List[_Thread] = []
        focus: Optional[_Thread] = None
        prev_ts = previous_ts

        def close(t, reason):
            t.closed_reason = reason
            open_threads.remove(t)
            done.append(t)

        for f in feats:
            ts = f.event.timestamp
            # 1. close threads idle past the hard inactivity gap
            for t in list(open_threads):
                if t.kind == "meeting":
                    # meetings are bounded by the calendar, in wall-clock time
                    limit = t.meeting_end + timedelta(minutes=2) if t.meeting_end \
                        else t.features[0].event.timestamp + timedelta(minutes=cfg.meeting_default_minutes)
                    if ts > limit:
                        close(t, "meeting ended")
                    continue
                gap = self.pauses.minutes(t.last_ts, ts)
                if gap > cfg.max_gap_minutes:
                    close(t, f"inactive for {gap:.0f}m (limit {cfg.max_gap_minutes:.0f}m)")
            if focus not in open_threads:
                focus = None

            if f.kind in ("noise", "break", "boundary"):
                if f.kind == "boundary":
                    for t in list(open_threads):
                        close(t, "explicit task boundary")
                    focus = None
                    excluded.append({"event_id": f.event.event_id, "reason": "explicit task boundary marker"})
                elif f.kind == "break":
                    breaks.append(ts)
                    excluded.append({"event_id": f.event.event_id, "reason": f"screen locked / screensaver ({f.app})"})
                else:
                    excluded.append({"event_id": f.event.event_id, "reason": f"system UI focus ({f.app}) carries no task signal"})
                prev_ts = ts
                continue

            gap_reason = None
            if prev_ts is not None and self.pauses.minutes(prev_ts, ts) > cfg.max_gap_minutes:
                gap_reason = f"first activity after {self.pauses.minutes(prev_ts, ts):.0f}m of inactivity"

            if f.kind == "meeting":
                t = _Thread(f, "meeting started")
                t.add(f, {"score": None, "signals": {}, "reason": "meeting start"})
                open_threads.append(t)
                prev_ts = ts
                continue

            # 2. score against every open thread
            best, best_score, best_signals, best_rank, vetoes = None, -1e9, None, None, []
            for t in open_threads:
                veto = self._veto(f, t)
                if veto:
                    vetoes.append((t, veto))
                    continue
                if t.kind == "meeting":
                    # context during a meeting belongs to it, unless it names a project
                    score = 0.2 if f.strength in ("strong", "hint") else 0.4
                    signals = {"during_meeting": True}
                else:
                    score, signals = self._score(f, t, commits, t is focus)
                # A work event prefers an episode that already holds strong
                # evidence for its project over a context-only thread that
                # merely happens to be the most recent one.
                strong_match = (f.kind == "work" and t.kind == "work" and t.has_strong_project
                                and signals.get("project", 0) >= 1 and score >= cfg.join_threshold)
                rank = (strong_match, score)
                if best is None or rank > best_rank:
                    best, best_score, best_signals, best_rank = t, score, signals, rank

            if (f.kind == "context" and focus is not None and focus in open_threads
                    and focus.kind != "meeting"
                    and (best is None or best_score < cfg.join_threshold)
                    and all(t is not focus for t, _ in vetoes)
                    and self.pauses.seconds(focus.last_ts, ts) <= cfg.continuity_seconds
                    and self._score(f, focus, commits, True)[1]["project"] >= 0):
                # Attention continuity: a focus switch or page load seconds
                # after the previous activity continues it, whatever its text.
                gap_s = self.pauses.seconds(focus.last_ts, ts)
                best, best_score = focus, cfg.join_threshold
                best_signals = {"gap_minutes": round(gap_s / 60, 1), "continuity": True}

            if best is not None and best_score >= cfg.join_threshold:
                reason = self._join_reason(f, best_signals)
                best.add(f, {"score": round(best_score, 3), "signals": best_signals, "reason": reason})
                if f.kind == "work" or best.kind != "work":
                    focus = best
            else:
                # branch switches / commit boundaries close the thread they veto
                for t, veto in vetoes:
                    if veto.startswith("branch switched"):
                        close(t, veto)
                if gap_reason:
                    start_reason = gap_reason
                elif vetoes and not best:
                    start_reason = vetoes[0][1]
                elif best is not None:
                    conflict = best_signals.get("project", 0) < 0
                    if conflict:
                        start_reason = f"project changed ({best.project or '?'} → {f.project})"
                    else:
                        start_reason = (f"no open episode matched (best score {best_score:.2f} "
                                        f"< threshold {cfg.join_threshold})")
                elif prev_ts is None:
                    start_reason = "first captured activity"
                else:
                    start_reason = "no open episode"
                t = _Thread(f, start_reason)
                t.add(f, {"score": None, "signals": {}, "reason": "first event of episode"})
                open_threads.append(t)
                focus = t
            prev_ts = ts

        for t in list(open_threads):
            close(t, None)

        episodes = self._finalize(done, feats, excluded, now)
        self.last_run = {
            "excluded": excluded,
            "breaks": [b.isoformat() for b in breaks],
            "stats": {"events": len(events), "episodes": len(episodes), "excluded": len(excluded)},
            "config": cfg.to_dict(),
        }
        return episodes

    @staticmethod
    def _join_reason(f, s):
        bits = []
        if s.get("during_meeting"):
            return "occurred during the meeting"
        if s.get("continuity"):
            return f"continuous activity ({s.get('gap_minutes', 0) * 60:.0f}s after the previous event)"
        if s.get("project", 0) > 0:
            bits.append("same project" if s["project"] >= 1 else
                        ("editor window shows this project" if s["project"] >= 0.8 else "inferred same project"))
        if s.get("file"):
            bits.append("same file")
        if s.get("git"):
            bits.append("linked by a commit")
        if s.get("semantic", 0) >= 0.2:
            bits.append(f"related content ({s['semantic']:.2f})")
        if s.get("app_continuity"):
            bits.append("same app")
        if not bits:
            bits.append(f"{s.get('gap_minutes', 0):.0f}m after previous activity")
        else:
            bits.append(f"{s.get('gap_minutes', 0):.0f}m gap")
        if s.get("paused_minutes"):
            bits.append(f"continued after a {s['paused_minutes']}m capture pause")
        return ", ".join(bits)

    # ---- post-processing ----------------------------------------------

    def _absorb_interleaved(self, threads):
        """Project-less fragments that happened *inside* a work episode's
        time span — a 2-minute detour to the browser, an `mkdir` run from
        ~ — are part of that session, not separate episodes, provided
        nothing about them contradicts it."""
        hosts = sorted((t for t in threads if t.kind == "work"),
                       key=lambda t: (not t.has_strong_project, -len(t.features)))
        survivors = []
        for t in threads:
            if t.has_strong_project or t.kind == "meeting" or (t in hosts and len(t.features) > 3):
                survivors.append(t)
                continue
            t_start = t.features[0].event.timestamp
            t_end = t.last_ts
            slack = timedelta(minutes=2)
            host = None
            for h in hosts:
                if h is t or h.closed_reason == "absorbed":
                    continue
                h_start = h.features[0].event.timestamp
                h_end = h.last_ts
                if not (h_start - slack <= t_start and t_end <= h_end + slack):
                    continue
                weak_keys = {f.project_key for f in t.features if f.project_key}
                if weak_keys and h.project_key not in weak_keys:
                    continue
                dev_ratio = sum(1 for f in t.features if f.dev_relevant) / len(t.features)
                short = self.pauses.seconds(t_start, t_end) <= 180
                if short or dev_ratio >= 0.5 or _cosine(t.tokens, h.tokens) >= 0.1 or weak_keys:
                    host = h
                    break
            if host is None:
                survivors.append(t)
                continue
            for f in t.features:
                host.add(f, {"score": None, "signals": {"absorbed": True},
                             "reason": "interleaved with this episode's work (absorbed short detour)"})
            host.features.sort(key=lambda f: f.event.timestamp)
            t.closed_reason = "absorbed"
        return [t for t in survivors if t.closed_reason != "absorbed"]

    def _finalize(self, threads, feats, excluded, now):
        cfg = self.config
        threads = self._absorb_interleaved(threads)
        kept = []
        for t in threads:
            work = [f for f in t.features if f.kind == "work"]
            if t.kind == "context" and not work:
                dur = self.pauses.seconds(t.features[0].event.timestamp, t.last_ts)
                if len(t.features) <= cfg.noise_max_events and dur <= cfg.noise_max_seconds:
                    for f in t.features:
                        excluded.append({"event_id": f.event.event_id,
                                         "reason": "isolated context switch with no surrounding work activity"})
                    continue
            kept.append(t)

        all_ts = sorted(f.event.timestamp for f in feats)
        episodes = []
        for t in kept:
            evs = sorted((f.event for f in t.features), key=lambda e: (e.timestamp, e.event_id))
            seed = evs[0].event_id
            ep = Episode(episode_id="ep_" + hashlib.sha1(seed.encode()).hexdigest()[:10], events=evs)
            ep.project = t.project
            ep.assignments = t.assignments
            ep.kind = t.kind
            if ep.kind == "context":
                browser = sum(1 for e in evs if e.connector in BROWSER_CONNECTORS)
                ep.kind = "browsing" if browser * 2 >= len(evs) else "context"
            # next activity after this episode, for the end-boundary explanation
            end_reason = t.closed_reason
            if end_reason is None:
                idle = self.pauses.minutes(ep.end, now)
                if idle < cfg.max_gap_minutes:
                    ep.status = "provisional"
                    end_reason = "still open — may be extended by new activity"
                else:
                    end_reason = "end of captured history"
            ep.boundary = {"start_reason": t.start_reason, "end_reason": end_reason}
            self._build_details(ep, t)
            paused = self.pauses.paused_seconds(ep.start, ep.end)
            if paused >= 60:
                ep.details["paused_minutes"] = round(paused / 60)
            self._infer_structure(ep)
            ep.title = self._title(ep)
            ep.goal = ep.title
            ep.confidence = self._confidence(ep, t)
            episodes.append(ep)

        episodes.sort(key=lambda ep: (ep.start, ep.episode_id))
        self._link_related(episodes)
        return episodes

    def _confidence(self, ep, t):
        scores = [a["score"] for a in t.assignments.values() if a.get("score") is not None]
        cohesion = min(1.0, (sum(scores) / len(scores)) / 0.7) if scores else 0.5
        strong = [f for f in t.features if f.strength in ("strong", "hint") and f.project_key]
        consistency = (sum(1 for f in strong if f.project_key == t.project_key) / len(strong)) if strong else 0.5
        size = min(1.0, len(ep.events) / 5)
        return round(0.5 * cohesion + 0.3 * consistency + 0.2 * size, 2)

    def _build_details(self, ep, t):
        apps = []
        for f in t.features:
            label = f.app or APP_LABELS.get(f.event.connector, f.event.connector)
            if label and label not in apps:
                apps.append(label)
        files = {}
        for e in ep.events:
            if not e.file_path or e.connector not in ("vscode", "filesystem", "git"):
                continue
            entry = files.setdefault(e.file_path, {"path": e.file_path, "abs_path": None, "events": 0,
                                                   "last_change": None, "lines": None, "last_at": None})
            entry["events"] += 1
            entry["abs_path"] = e.metadata.get("abs_path") or entry["abs_path"]
            entry["last_change"] = e.event_type
            entry["last_at"] = e.timestamp.isoformat()
            if e.metadata.get("lines"):
                entry["lines"] = e.metadata["lines"]
        commits = [{"sha": e.metadata.get("sha"), "message": e.summary.replace("Git commit: ", "", 1),
                    "files": e.metadata.get("changed_files", []), "branch": e.metadata.get("branch"),
                    "event_id": e.event_id, "at": e.timestamp.isoformat()}
                   for e in ep.events if e.event_type == "commit_created"]
        github = [{"type": e.event_type, "summary": e.summary, "number": e.metadata.get("number"),
                   "title": e.metadata.get("title"), "url": e.metadata.get("url"),
                   "event_id": e.event_id, "at": e.timestamp.isoformat()}
                  for e in ep.events if e.connector == "github"]
        browser, seen_urls = [], {}
        for f in t.features:
            if f.event.connector in BROWSER_CONNECTORS and f.event.event_type == "tab_opened":
                key = f.url or f.event.summary
                if key in seen_urls:
                    seen_urls[key]["visits"] += 1
                    continue
                item = {"title": f.event.metadata.get("title") or f.event.summary.split(": ", 1)[-1],
                        "url": f.url, "browser": f.event.connector, "visits": 1,
                        "dev_relevant": f.dev_relevant, "event_id": f.event.event_id}
                seen_urls[key] = item
                browser.append(item)
        terminal = [{"command": e.summary, "exit_code": e.metadata.get("exit_code"), "cwd": e.metadata.get("cwd"),
                     "event_id": e.event_id, "at": e.timestamp.isoformat()}
                    for e in ep.events if e.connector == "terminal"]
        meetings = [{"title": e.metadata.get("title") or e.summary, "calendar": e.metadata.get("calendar"),
                     "start": e.metadata.get("start"), "end": e.metadata.get("end"), "event_id": e.event_id}
                    for e in ep.events if e.connector == "calendar"]

        findings = []
        failed = [c for c in terminal if str(c["exit_code"]) not in ("", "0", "None")]
        if failed:
            findings.append({"text": f"{len(failed)} terminal command(s) failed, last: {failed[-1]['command']}",
                             "evidence": [c["event_id"] for c in failed]})
            later_ok = [c for c in terminal if str(c["exit_code"]) == "0" and c["at"] > failed[-1]["at"]
                        and c["command"].split()[:1] == failed[-1]["command"].split()[:1]]
            if later_ok:
                findings.append({"text": f"`{later_ok[-1]['command']}` later succeeded",
                                 "evidence": [later_ok[-1]["event_id"]]})
        for c in commits:
            findings.append({"text": f"Committed: {c['message'].splitlines()[0] if c['message'] else c['sha']}",
                             "evidence": [c["event_id"]]})

        pushes = [e for e in ep.events if e.connector == "github" and e.event_type == "push"]
        if pushes:
            outcome = {"status": "pushed", "evidence": pushes[-1].event_id}
        elif commits:
            outcome = {"status": "committed", "evidence": commits[-1]["event_id"]}
        elif any(g["type"] in ("issues", "pull_request") and "Closed" in g["summary"] for g in github):
            outcome = {"status": "closed_issue_or_pr", "evidence": github[-1]["event_id"]}
        elif terminal and str(terminal[-1]["exit_code"]) == "0" and failed:
            outcome = {"status": "resolved_failure", "evidence": terminal[-1]["event_id"]}
        elif ep.status == "provisional":
            outcome = {"status": "in_progress", "evidence": None}
        else:
            outcome = {"status": "unknown", "evidence": None}

        ep.details = {
            "applications": apps,
            "files": sorted(files.values(), key=lambda x: x["last_at"] or "", reverse=True),
            "commits": commits,
            "github": github,
            "browser": browser,
            "terminal": terminal,
            "meetings": meetings,
            "findings": findings,
            "outcome": outcome,
            "branch": t.branch or None,
            "issues": sorted(t.issues),
        }

    def _title(self, ep):
        d = ep.details
        if ep.kind == "meeting" and d["meetings"]:
            ep.objective = {"text": d["meetings"][0]["title"], "source": "calendar", "inferred": False}
            return d["meetings"][0]["title"]
        if d["commits"]:
            msg = (d["commits"][-1]["message"] or "").splitlines()[0][:90]
            ep.objective = {"text": msg, "source": "commit message", "inferred": False}
            return msg
        items = [g for g in d["github"] if g.get("title")]
        if items:
            g = items[-1]
            ep.objective = {"text": g["title"], "source": f"GitHub #{g['number']}", "inferred": False}
            return f"#{g['number']} {g['title']}"[:90]
        branch = d.get("branch")
        if branch and branch not in ("main", "master", "DETACHED_HEAD", "develop"):
            ep.objective = {"text": branch, "source": "branch name", "inferred": True}
        files = [f["path"] for f in d["files"]][:2]
        project = ep.project or ""
        if files:
            if not ep.objective:
                ep.objective = {"text": f"Work on {', '.join(files)}", "source": "edited files", "inferred": True}
            return (f"{project}: " if project else "") + "editing " + ", ".join(files)
        if d["terminal"]:
            if not ep.objective:
                ep.objective = None
            first = (d["terminal"][0]["command"] or "").strip().splitlines()[0][:40] if d["terminal"][0]["command"] else ""
            return (f"{project}: " if project else "") + f"terminal session ({len(d['terminal'])} cmd, `{first}`)"
        if ep.kind == "browsing" and d["browser"]:
            domains = Counter(urlparse(b["url"]).hostname or "?" for b in d["browser"] if b.get("url"))
            top = ", ".join(h.replace("www.", "") for h, _ in domains.most_common(2)) or "web"
            return (f"{project}: " if project else "") + f"browsing {top}"
        if d["github"]:
            return d["github"][-1]["summary"][:90]
        apps = ", ".join(d["applications"][:2]) or "activity"
        return (f"{project}: " if project else "") + apps

    def _link_related(self, episodes):
        cfg = self.config
        by_project = {}
        for ep in episodes:
            key = _norm_project(ep.project)
            if key:
                by_project.setdefault(key, []).append(ep)
        for eps in by_project.values():
            for i, b in enumerate(eps):
                for a in reversed(eps[:i]):
                    gap_days = (b.start - a.end).total_seconds() / 86400
                    if gap_days < 0 or gap_days > cfg.follow_up_days:
                        continue
                    shared_files = set(a.files_touched) & set(b.files_touched)
                    shared_issues = set(a.details.get("issues", [])) & set(b.details.get("issues", []))
                    same_branch = a.details.get("branch") and a.details.get("branch") == b.details.get("branch") \
                        and a.details["branch"] not in ("main", "master")
                    reasons = []
                    if shared_files:
                        reasons.append(f"shares files {', '.join(sorted(shared_files)[:3])}")
                    if shared_issues:
                        reasons.append(f"same issue {', '.join(sorted(shared_issues)[:2])}")
                    if same_branch:
                        reasons.append(f"same branch {a.details['branch']}")
                    if reasons:
                        b.related.append({"episode_id": a.episode_id, "relation": "follow_up_of", "reason": "; ".join(reasons)})
                        a.related.append({"episode_id": b.episode_id, "relation": "followed_up_by", "reason": "; ".join(reasons)})
                        break
                else:
                    prev = [a for a in eps[:i] if a.end <= b.start]
                    if prev:
                        a = prev[-1]
                        b.related.append({"episode_id": a.episode_id, "relation": "previous_in_project",
                                          "reason": f"previous episode in {b.project}"})
        meetings = [ep for ep in episodes if ep.kind == "meeting"]
        for m in meetings:
            for ep in episodes:
                if ep is m or ep.kind == "meeting":
                    continue
                if ep.start <= m.end and ep.end >= m.start:
                    m.related.append({"episode_id": ep.episode_id, "relation": "concurrent_with",
                                      "reason": "overlapped in time with the meeting"})
                    ep.related.append({"episode_id": m.episode_id, "relation": "concurrent_with",
                                       "reason": "a meeting overlapped this episode"})

    @staticmethod
    def _exit_code(event: Event):
        code = event.metadata.get("exit_code")
        try:
            return int(code)
        except (TypeError, ValueError):
            return None

    def _infer_structure(self, ep: Episode):
        """Rule-based Goal/Problem/Resolution/Result inference (Section 4.3
        says a short LLM prompt does this in the full system; this is the
        deterministic fallback so the pipeline runs without an LLM key)."""
        files = ep.files_touched
        commits = [e for e in ep.events if e.event_type == "commit_created"]
        failures = [e for e in ep.events
                    if e.event_type == "test_run" and not e.metadata.get("passed", True)]
        passes = [e for e in ep.events
                  if e.event_type == "test_run" and e.metadata.get("passed", False)]

        # Real terminal activity doesn't carry the demo's test_run/passed
        # shape — a real command's actual exit code is the equivalent
        # signal, so recognise it too instead of only the scripted one.
        cmd_events = [e for e in ep.events if e.event_type == "command_run"]
        failures += [e for e in cmd_events if self._exit_code(e) not in (None, 0)]
        passes += [e for e in cmd_events if self._exit_code(e) == 0]
        failures.sort(key=lambda e: e.timestamp)
        passes.sort(key=lambda e: e.timestamp)

        def _failure_text(event):
            return event.summary if event.event_type == "test_run" else f"Command failed: {event.summary}"

        def _success_text(event):
            return "Tests passing, no commit yet" if event.event_type == "test_run" else f"Command succeeded: {event.summary}"

        short_names = [os.path.basename(f) for f in files[:2]]
        ep.goal = f"Work on {', '.join(short_names) if short_names else (ep.project or ep.events[0].project)}"
        ep.problem = _failure_text(failures[0]) if failures else ""
        # Only claim a resolution when something actually changed *after*
        # the first failure — a failure with no later edit is unresolved.
        later_changes = [e for e in ep.events if failures and e.timestamp > failures[0].timestamp
                         and e.file_path and e.event_type in ("file_changed", "file_modified")]
        ep.resolution = f"Modified {later_changes[-1].file_path}" if later_changes else ""
        if commits:
            ep.result = commits[-1].summary
        elif passes and (not failures or passes[-1].timestamp > failures[-1].timestamp):
            ep.result = _success_text(passes[-1])
        elif ep.status == "provisional":
            ep.result = "In progress"
        else:
            ep.result = "No recorded outcome"
