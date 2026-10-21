"""
GraphMemOS filesystem connector (live).

Watches one or more real directories — including folder-level activity
from Finder (new folders, drag-and-drop moves, renames), not just file
edits — and POSTs each change to the local GraphMemOS API's
/live/ingest endpoint. This is what connectors/filesystem_connector.py
does for the scripted demo, pointed at real folders instead, and
extended to report directories too.

Usage:
    python3 integrations/filesystem_watch.py ~/Desktop ~/Downloads
    python3 integrations/filesystem_watch.py .          # current directory
    python3 integrations/filesystem_watch.py --all      # the whole disk (/)
    python3 integrations/filesystem_watch.py --all --exclude '*/Movies/*'

Whole-disk mode: macOS writes to its own files constantly (logs, caches,
Spotlight, app state). Those paths are filtered out (SYSTEM_PREFIXES,
HOME_NOISE, hidden config folders, dependency/build folders) so what's
left is files *you* create, edit, move and delete — anywhere, including
external drives under /Volumes. Repeats of the same path within
DEBOUNCE_SECONDS are coalesced and output is capped at
MAX_EVENTS_PER_WINDOW per WINDOW_SECONDS; anything dropped is counted and
reported in the connector's heartbeat. Events are posted from a background
queue so a burst (unzipping an archive, `git checkout`) never stalls the
watcher.

Protected folders (Desktop, Documents, Downloads, iCloud Drive) may need
Terminal to be granted access: System Settings > Privacy & Security >
Files and Folders (or Full Disk Access).

Stop with Ctrl+C.
"""
import argparse
import fnmatch
import os
import queue
import re
import subprocess
import sys
import threading
import time

from watchdog.observers import Observer
from watchdog.events import FileSystemEventHandler

from _client import API_URL, Heartbeat, post_event
from core import config  # noqa: E402  (importable once _client has set up sys.path)

IGNORED_DIR_NAMES = {
    ".git", "node_modules", "__pycache__", ".venv", "venv", ".DS_Store", ".Trash", "Caches", "Cache",
    "site-packages", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".tox", ".next", ".nuxt", ".gradle",
    ".m2", "DerivedData", ".cache", ".npm", ".yarn", ".pnpm-store", ".cargo", ".rustup", "target",
    ".Spotlight-V100", ".fseventsd", ".DocumentRevisions-V100", ".TemporaryItems", ".MobileBackups",
}
# OS-owned trees: constant background writes, never "what you were doing".
SYSTEM_PREFIXES = (
    "/System", "/Library", "/private", "/usr", "/bin", "/sbin", "/dev", "/cores", "/var", "/tmp", "/etc",
    "/opt/homebrew/var", "/opt/homebrew/Cellar", "/opt/homebrew/Caskroom", "/opt/homebrew/lib",
    "/Applications/.", "/.vol", "/.Spotlight-V100", "/.fseventsd", "/nix",
)
_HOME = os.path.expanduser("~")
HOME_NOISE = tuple(os.path.join(_HOME, p) for p in (
    "Library", "Pictures/Photos Library.photoslibrary", "Music/Music", "Music/iTunes",
    "Movies/TV", "Applications/Chrome Apps.localized",
))
# iCloud Drive lives inside ~/Library but holds your real documents.
ALLOW_PREFIXES = (os.path.join(_HOME, "Library", "Mobile Documents", "com~apple~CloudDocs"),)
# Hidden folders are config/state churn, except these which hold real work.
HIDDEN_ALLOW = {".github", ".vscode", ".devcontainer"}

DEBOUNCE_SECONDS = 2.0
WINDOW_SECONDS = 10.0
MAX_EVENTS_PER_WINDOW = 40
# Editor/Office lock and temp files — pure noise for "what was I doing".
IGNORED_FILE_PREFIXES = ("~$", ".~lock", ".#")
IGNORED_FILE_SUFFIXES = (".swp", ".swx", ".tmp", ".crdownload", ".part", "~")

# GraphMemOS's own source tree — excluded so editing this project (e.g. via
# an editor/agent working on it) isn't misreported as the user's own real
# filesystem activity when it happens to live under a watched folder.
_PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


EXTRA_EXCLUDES = []   # --exclude glob patterns


def _under(path, prefixes):
    return any(path == p or path.startswith(p.rstrip("/") + "/") for p in prefixes)


def _ignored(path: str) -> bool:
    norm = os.path.normpath(path)
    if norm == _PROJECT_ROOT or norm.startswith(_PROJECT_ROOT + os.sep):
        return True
    if (_under(norm, SYSTEM_PREFIXES) or _under(norm, HOME_NOISE)) and not _under(norm, ALLOW_PREFIXES):
        return True
    parts = norm.split(os.sep)
    if set(parts) & IGNORED_DIR_NAMES:
        return True
    # hidden folders/files anywhere in the path (config churn), with a small allowlist
    if any(p.startswith(".") and p not in HIDDEN_ALLOW for p in parts[1:]):
        return True
    if any(p.endswith((".app", ".photoslibrary", ".noindex")) for p in parts[:-1]):
        return True  # inside app bundles / libraries: internal state, not your files
    if any(fnmatch.fnmatch(norm, pat) for pat in EXTRA_EXCLUDES):
        return True
    name = os.path.basename(norm)
    return name.startswith(IGNORED_FILE_PREFIXES) or name.endswith(IGNORED_FILE_SUFFIXES)


class Throttle:
    """Coalesces repeats of the same path and caps overall throughput."""

    def __init__(self):
        self.last = {}
        self.window_start = time.monotonic()
        self.window_count = 0
        self.dropped = 0
        self.lock = threading.Lock()

    def allow(self, key):
        now = time.monotonic()
        with self.lock:
            prev = self.last.get(key)
            if prev is not None and now - prev < DEBOUNCE_SECONDS:
                self.last[key] = now
                return False
            self.last[key] = now
            if len(self.last) > 20000:
                self.last = {k: v for k, v in self.last.items() if now - v < DEBOUNCE_SECONDS}
            if now - self.window_start > WINDOW_SECONDS:
                self.window_start, self.window_count = now, 0
            if self.window_count >= MAX_EVENTS_PER_WINDOW:
                self.dropped += 1
                return False
            self.window_count += 1
            return True


THROTTLE = Throttle()
OUTBOX = queue.Queue(maxsize=5000)


def _sender():
    while True:
        payload = OUTBOX.get()
        post_event(payload, timeout=2)


def _git_root(path):
    """Nearest enclosing git repo, so a file under ~/Desktop/myrepo is
    attributed to project "myrepo" rather than to the watched "Desktop"."""
    current = path if os.path.isdir(path) else os.path.dirname(path)
    while current and current != os.path.dirname(current):
        if os.path.isdir(os.path.join(current, ".git")):
            return current
        current = os.path.dirname(current)
    return None


_HUNK_HEADER = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@", re.MULTILINE)


def _diff_line_range(diff_text):
    """Real line numbers from the diff's own hunk headers — "what did I
    change" needs to answer with actual lines, not a guess."""
    hunks = _HUNK_HEADER.findall(diff_text)
    if not hunks:
        return None
    starts_ends = [(int(start), int(start) + max(int(length or 1) - 1, 0)) for start, length in hunks]
    return f"{min(s for s, _ in starts_ends)}-{max(e for _, e in starts_ends)}"


def _git_diff(path):
    """Real working-tree diff for a file inside a git repo, if any — the
    point is reconstructing WHAT changed, not just that a save happened."""
    try:
        result = subprocess.run(
            ["git", "-C", os.path.dirname(path), "diff", "--", path],
            capture_output=True, text=True, timeout=2,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if result.returncode != 0 or not result.stdout:
        return None
    added = sum(1 for l in result.stdout.splitlines() if l.startswith("+") and not l.startswith("+++"))
    removed = sum(1 for l in result.stdout.splitlines() if l.startswith("-") and not l.startswith("---"))
    return result.stdout[:4000], added, removed, _diff_line_range(result.stdout)



class LiveHandler(FileSystemEventHandler):
    def __init__(self, project_name: str):
        self.project_name = project_name

    def _emit(self, event_type, path, summary, metadata=None):
        if _ignored(path) or not THROTTLE.allow((event_type, path)):
            return
        print(f"[filesystem] {event_type:14s} {path}")
        repo_root = _git_root(path)
        metadata = dict(metadata or {})
        metadata["abs_path"] = os.path.abspath(path)
        metadata["watched_root"] = self.project_name
        if repo_root:
            metadata["repo_root"] = repo_root
        payload = {
            "connector": "filesystem",
            "event_type": event_type,
            "project": os.path.basename(repo_root) if repo_root else self.project_name,
            "file_path": path,
            "summary": summary,
            "metadata": metadata,
        }
        try:
            OUTBOX.put_nowait(payload)
        except queue.Full:
            THROTTLE.dropped += 1

    def on_created(self, event):
        kind = "folder" if event.is_directory else "file"
        self._emit(f"{kind}_created", event.src_path, f"Created {event.src_path}")

    def on_modified(self, event):
        if event.is_directory:
            return  # directory "modified" fires on every child change — too noisy
        if _ignored(event.src_path):
            return  # check before running git on it
        diff = _git_diff(event.src_path)
        if diff:
            text, added, removed, lines = diff
            self._emit(
                "file_modified", event.src_path,
                f"Changed {event.src_path} (+{added}/-{removed})",
                metadata={"diff": text, "lines": lines},
            )
        else:
            self._emit("file_modified", event.src_path, f"Changed {event.src_path}")

    def on_deleted(self, event):
        kind = "folder" if event.is_directory else "file"
        self._emit(f"{kind}_deleted", event.src_path, f"Deleted {event.src_path}")

    def on_moved(self, event):
        kind = "folder" if event.is_directory else "file"
        self._emit(
            f"{kind}_renamed", event.dest_path,
            f"Renamed {event.src_path} -> {event.dest_path}",
        )


def main():
    parser = argparse.ArgumentParser(description="Watch folders (or the whole disk) for real file activity.")
    parser.add_argument("paths", nargs="*", help="folders to watch (default: current directory)")
    parser.add_argument("--all", action="store_true", help="watch the whole disk (/), filtering OS noise")
    parser.add_argument("--exclude", action="append", default=[], metavar="GLOB",
                        help="extra glob to ignore, e.g. '*/Movies/*' (repeatable)")
    args = parser.parse_args()
    EXTRA_EXCLUDES.extend(os.path.expanduser(p) for p in args.exclude)

    paths = ["/"] if args.all else ([os.path.abspath(os.path.expanduser(p)) for p in args.paths] or [os.getcwd()])
    # Docker Desktop doesn't forward file-change events from the host into a
    # mounted folder reliably (never on Windows), so poll there instead.
    if config.flag("GRAPHMEMOS_FS_POLLING"):
        from watchdog.observers.polling import PollingObserver
        # each poll re-scans the tree, so mount a projects folder, not a whole disk
        observer = PollingObserver(timeout=float(config.get("GRAPHMEMOS_FS_POLL_SECONDS", "10")))
    else:
        observer = Observer()
    for path in paths:
        if not os.path.isdir(path):
            print(f"skipping {path}: not a directory")
            continue
        # no meaningful project name for "/" — events inside a git repo are
        # attributed to that repo; everything else stays project-less
        project_name = "" if path == "/" else (os.path.basename(path.rstrip("/")) or path)
        observer.schedule(LiveHandler(project_name), path, recursive=True)
        print(f"watching {path}  (project={project_name or '-'})")
    if args.all:
        print("whole-disk mode: ignoring system folders, ~/Library, caches, hidden config folders, "
              "app bundles and dependency/build folders")
    threading.Thread(target=_sender, daemon=True).start()

    if not observer.emitters:
        print("no valid directories to watch")
        return

    observer.start()
    print(f"posting real filesystem events to {API_URL}/live/ingest — Ctrl+C to stop")
    heartbeat = Heartbeat("filesystem", {"watched": paths, "mode": "all" if args.all else "folders"})
    heartbeat.report("ok", force=True)
    try:
        while True:
            time.sleep(1)
            if observer.is_alive():
                heartbeat.report("ok", dropped_by_rate_limit=THROTTLE.dropped, queued=OUTBOX.qsize())
            else:
                heartbeat.report("error", error="watchdog observer thread stopped")
    except KeyboardInterrupt:
        observer.stop()
        heartbeat.stopped()
    observer.join()


if __name__ == "__main__":
    main()
