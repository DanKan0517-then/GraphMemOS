"""
Workspace snapshots — what your workspace looked like at the end of an
episode, built only from real captured events, persisted (versioned) in
the state store so restoration works after any restart without
re-deriving anything from in-memory state.

Schema v2:
{
  "schema_version": 2, "snapshot_id", "version", "source": "auto"|"manual",
  "episode_id", "episode_title", "episode_start", "episode_end", "as_of",
  "project", "repo_root",
  "resources": {
    "vscode":   {"folder": str|None, "files": [{"abs_path", "path", "line", "last_at"}]},
    "terminal": {"cwd", "last_command"},
    "browser":  {"chrome": [{"url", "title"}], "brave": [...]},
    "git":      {"branch", "repo_root"}
  },
  "source_event_ids": [...],
  "notes": [...]
}
Only resources that were actually recorded appear; nothing is guessed.
"""
import hashlib
import json
import os
from datetime import datetime, timedelta

from collector.tab_state import BROWSER_CONNECTORS, tabs_open_at

SCHEMA_VERSION = 2
MAX_FILES = 5
CONTEXT_LOOKBACK = timedelta(hours=24)


def find_git_root(path):
    """Nearest enclosing git repo of a real path on disk, or None."""
    if not path:
        return None
    current = path if os.path.isdir(path) else os.path.dirname(path)
    for _ in range(40):
        if not current or current == os.path.dirname(current):
            return None
        if os.path.isdir(os.path.join(current, ".git")):
            return current
        current = os.path.dirname(current)
    return None


def _norm(name):
    return "".join(ch for ch in (name or "").lower() if ch.isalnum())


def _last(events, pred):
    hits = [e for e in events if pred(e)]
    return max(hits, key=lambda e: e.timestamp) if hits else None


def build_snapshot(ep, history, source="auto", snapshot_id=None):
    """`history` = events up to ep.end (episode events + preceding context)."""
    project = ep.project or ""
    pkey = _norm(project)
    in_ep = {e.event_id for e in ep.events}
    used = set()
    notes = []

    def same_project(e):
        return not pkey or _norm(e.project) == pkey

    # ---- VS Code folder + files ---------------------------------------
    file_events = [e for e in ep.events if e.connector in ("vscode", "filesystem")
                   and e.metadata.get("abs_path") and e.event_type not in ("file_deleted", "folder_deleted")]
    folder_votes = {}
    for e in file_events:
        ws = e.metadata.get("workspace_folder")
        if ws:
            folder_votes[ws] = folder_votes.get(ws, 0) + 2
            used.add(e.event_id)
    if not folder_votes:
        for e in file_events:
            root = e.metadata.get("repo_root") or find_git_root(e.metadata["abs_path"])
            if root:
                folder_votes[root] = folder_votes.get(root, 0) + 1
                used.add(e.event_id)
    if not folder_votes:
        for e in ep.events:
            root = e.metadata.get("repo_root")
            if root and e.connector in ("terminal", "git") and same_project(e):
                folder_votes[root] = folder_votes.get(root, 0) + 1
                used.add(e.event_id)
    folder = max(folder_votes, key=folder_votes.get) if folder_votes else None

    files, seen = [], set()
    for e in sorted(file_events, key=lambda e: e.timestamp, reverse=True):
        path = e.metadata["abs_path"]
        if path in seen or os.path.basename(path).startswith((".", "~$")):
            continue
        seen.add(path)
        line = e.metadata.get("line") if e.connector == "vscode" else None
        files.append({"abs_path": path, "path": e.file_path, "line": line, "last_at": e.timestamp.isoformat()})
        used.add(e.event_id)
        if len(files) >= MAX_FILES:
            break

    resources = {}
    if folder or files:
        resources["vscode"] = {"folder": folder, "files": files}

    # ---- terminal ------------------------------------------------------
    # prefer the episode's own project: an absorbed command run elsewhere
    # must not decide where the restored terminal opens
    term = _last(ep.events, lambda e: e.connector == "terminal" and e.metadata.get("cwd") and same_project(e) and pkey) \
        or _last(ep.events, lambda e: e.connector == "terminal" and e.metadata.get("cwd") and not pkey)
    if not term:
        term = _last(history, lambda e: e.connector == "terminal" and e.metadata.get("cwd")
                     and same_project(e) and pkey)
        if term:
            notes.append("terminal location carried over from before this episode")
    if term:
        resources["terminal"] = {"cwd": term.metadata["cwd"], "last_command": term.summary}
        used.add(term.event_id)

    # ---- browser tabs: only tabs visited during the episode that were
    # still open at its end (tab ids pair open/close events) -------------
    browser = {}
    for conn in BROWSER_CONNECTORS:
        visited = {e.metadata.get("tab_id") for e in ep.events
                   if e.connector == conn and e.event_type == "tab_opened"}
        tabs = [t for t in tabs_open_at(history, conn, ep.end) if t.get("url")]
        tab_ids = {}
        for e in history:
            if e.connector == conn and e.event_type == "tab_opened" and e.event_id in in_ep:
                tab_ids[e.metadata.get("url")] = e.event_id
        tabs = [t for t in tabs if t["url"] in tab_ids]
        if visited and tabs:
            browser[conn] = [{"url": t["url"], "title": t.get("title")} for t in tabs]
            used |= {tab_ids[t["url"]] for t in tabs}
    if browser:
        resources["browser"] = browser

    # ---- git branch (information only; never checked out for you) ------
    git_ev = _last(history, lambda e: e.connector == "git" and e.metadata.get("branch") and same_project(e))
    if git_ev:
        resources["git"] = {"branch": git_ev.metadata["branch"],
                            "repo_root": git_ev.metadata.get("repo_root") or folder}
        used.add(git_ev.event_id)

    repo_root = (resources.get("git") or {}).get("repo_root") or folder
    snapshot = {
        "schema_version": SCHEMA_VERSION,
        "snapshot_id": snapshot_id or f"ws_{ep.episode_id}",
        "source": source,
        "episode_id": ep.episode_id,
        "episode_title": ep.title or ep.goal,
        "episode_start": ep.start.isoformat(),
        "episode_end": ep.end.isoformat(),
        "episode_kind": ep.kind,
        "as_of": ep.end.isoformat(),
        "captured_at": datetime.now().isoformat(),
        "project": project,
        "repo_root": repo_root,
        "resources": resources,
        "source_event_ids": sorted(used),
        "notes": notes,
    }
    return snapshot


def content_hash(snapshot):
    payload = {k: snapshot.get(k) for k in ("project", "repo_root", "resources", "episode_end")}
    return hashlib.sha1(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()


def has_restorable(snapshot):
    r = snapshot.get("resources") or {}
    return bool(r.get("vscode") or r.get("terminal") or r.get("browser"))


class SnapshotManager:
    """Keeps one versioned auto-snapshot per work/browsing episode up to
    date as episodes change, and records manual snapshots on request."""

    def __init__(self, state_store, timeline):
        self.state = state_store
        self.timeline = timeline

    def _history(self, ep):
        return self.timeline.events_between(ep.start - CONTEXT_LOOKBACK, ep.end)

    def sync(self, episodes, changed_ids=None):
        changed = set(changed_ids) if changed_ids is not None else None
        saved = 0
        for ep in episodes:
            if changed is not None and ep.episode_id not in changed:
                continue
            if ep.kind not in ("work", "browsing"):
                continue
            snap = build_snapshot(ep, self._history(ep))
            if not has_restorable(snap):
                continue
            _, created = self.state.save_snapshot(snap["snapshot_id"], ep.episode_id, snap["project"], "auto",
                                                  snap, content_hash(snap), SCHEMA_VERSION)
            saved += created
        return saved

    def capture(self, ep):
        """Manual snapshot ("save this workspace") — its own id, never
        overwritten by later automatic updates."""
        stamp = datetime.now().strftime("%Y%m%d%H%M%S")
        snap = build_snapshot(ep, self._history(ep), source="manual", snapshot_id=f"ws_manual_{stamp}_{ep.episode_id[3:9]}")
        version, _ = self.state.save_snapshot(snap["snapshot_id"], ep.episode_id, snap["project"], "manual",
                                              snap, content_hash(snap), SCHEMA_VERSION)
        snap["version"] = version
        return snap

    def list(self, live_episode_ids=None, limit=100):
        snaps = self.state.list_snapshots(limit=limit * 3)
        out = []
        for s in snaps:
            current = live_episode_ids is None or s.get("episode_id") in live_episode_ids
            if s.get("source") == "auto" and not current:
                continue  # superseded by re-segmentation; the data is kept, just not listed
            s["episode_exists"] = current
            out.append(s)
        return out[:limit]

    def for_episode(self, episode_id):
        return self.state.get_snapshot(f"ws_{episode_id}")
