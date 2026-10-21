"""
Runs the Python connectors (filesystem, git, GitHub, active window,
calendar) as supervised background processes of the API, so nothing has
to be started by hand in a terminal tab.

  - autostart: connectors listed in settings["autostart_connectors"] start
    with the API and are restarted with backoff if they exit
  - start / stop / restart from the dashboard (Connectors page)
  - output goes to data/logs/<connector>.log (tail via the API)
  - a watcher already running from a terminal is detected (pgrep) and left
    alone instead of starting a duplicate that would double-post events;
    "take over" stops that copy and starts a managed one
  - pid files let a restarted API re-adopt watchers it started before, so a
    crash of the API doesn't leave orphans behind or spawn duplicates

The terminal hook and the VS Code / browser extensions aren't processes
GraphMemOS can launch — they run inside your shell, editor and browser.
"""
import logging
import os
import signal
import subprocess
import sys
import threading
import time
from datetime import datetime

from core import config

log = logging.getLogger("graphmemos.connectors")

INTEGRATIONS = os.path.join(config.REPO_ROOT, "integrations")

MANAGED = {
    "filesystem": {"script": "filesystem_watch.py", "args": ["--all"]},
    "git": {"script": "git_watch.py", "args": ["--discover"]},
    "github": {"script": "github_watch.py", "args": []},
    "system": {"script": "active_window.py", "args": []},
    "calendar": {"script": "calendar_watch.py", "args": []},
}
if config.in_container():
    # Inside Docker only the watchers that work on a mounted folder make
    # sense; active window / calendar need the host OS and run natively.
    _WS = config.workspace_dir()
    MANAGED = {
        "filesystem": {"script": "filesystem_watch.py", "args": [_WS]},
        "git": {"script": "git_watch.py", "args": ["--discover", "--root", _WS]},
    }
MAX_BACKOFF = 300


class _Proc:
    def __init__(self):
        self.popen = None
        self.pid = None
        self.started_at = None
        self.restarts = 0
        self.last_exit = None
        self.last_exit_at = None
        self.next_try = 0.0
        self.backoff = 5.0
        self.stopped_by_user = False


class ConnectorManager:
    def __init__(self, get_settings, data_dir, python=None, managed=None, pgrep=None):
        self.get_settings = get_settings
        self.python = python or sys.executable
        self.managed = managed or MANAGED
        self.log_dir = os.path.join(data_dir, "logs")
        self.pid_dir = os.path.join(data_dir, "run")
        os.makedirs(self.log_dir, exist_ok=True)
        os.makedirs(self.pid_dir, exist_ok=True)
        self.procs = {name: _Proc() for name in self.managed}
        self.lock = threading.RLock()
        self._stop = threading.Event()
        self._thread = None
        self._pgrep = pgrep or self._pgrep_default

    # ---- helpers ----------------------------------------------------------

    def _script(self, name):
        return os.path.join(INTEGRATIONS, self.managed[name]["script"])

    def _args(self, name):
        override = (self.get_settings().get("connector_args") or {}).get(name)
        return list(override) if isinstance(override, list) else list(self.managed[name]["args"])

    def log_path(self, name):
        return os.path.join(self.log_dir, f"{name}.log")

    def _pid_file(self, name):
        return os.path.join(self.pid_dir, f"{name}.pid")

    @staticmethod
    def _alive(pid):
        if not pid:
            return False
        try:
            os.kill(pid, 0)
            return True
        except ProcessLookupError:
            return False
        except PermissionError:
            return True

    def _pgrep_default(self, name):
        try:
            out = subprocess.run(["pgrep", "-f", f"integrations/{self.managed[name]['script']}"],
                                 capture_output=True, text=True, timeout=3)
        except (OSError, subprocess.TimeoutExpired):
            return []
        return [int(x) for x in out.stdout.split() if x.strip().isdigit() and int(x) != os.getpid()]

    def autostart_list(self):
        val = self.get_settings().get("autostart_connectors")
        return list(self.managed) if val is None else [n for n in val if n in self.managed]

    def _own_pid(self, name):
        p = self.procs[name]
        if p.popen is not None and p.popen.poll() is None:
            return p.popen.pid
        if p.pid and self._alive(p.pid):
            return p.pid
        return None

    def _external_pids(self, name):
        own = self._own_pid(name)
        return [pid for pid in self._pgrep(name) if pid != own]

    # ---- lifecycle ----------------------------------------------------------

    def _adopt(self, name):
        """Re-attach to a watcher a previous API process started."""
        try:
            pid = int(open(self._pid_file(name)).read().strip())
        except (OSError, ValueError):
            return False
        if self._alive(pid) and pid in self._pgrep(name):
            p = self.procs[name]
            p.pid = pid
            p.started_at = datetime.fromtimestamp(os.path.getmtime(self._pid_file(name))).isoformat()
            log.info("re-adopted %s watcher (pid %s)", name, pid)
            return True
        try:
            os.remove(self._pid_file(name))
        except OSError:
            pass
        return False

    def start(self, name, take_over=False):
        if name not in self.managed:
            raise KeyError(name)
        with self.lock:
            p = self.procs[name]
            if self._own_pid(name):
                return self.status(name)
            external = self._external_pids(name)
            if external and not take_over:
                return self.status(name) | {"message": "already running in a terminal — not starting a duplicate"}
            for pid in external:
                try:
                    os.kill(pid, signal.SIGTERM)
                except OSError:
                    pass
            env = dict(os.environ)
            env["PYTHONPATH"] = config.REPO_ROOT
            env["GRAPHMEMOS_API_URL"] = config.api_url()
            env["PYTHONUNBUFFERED"] = "1"
            env["PATH"] = os.pathsep.join([env.get("PATH", ""), "/opt/homebrew/bin", "/usr/local/bin"])
            logf = open(self.log_path(name), "a", buffering=1)
            logf.write(f"\n--- started {datetime.now().isoformat(timespec='seconds')} by GraphMemOS ---\n")
            p.popen = subprocess.Popen([self.python, self._script(name), *self._args(name)],
                                       cwd=config.REPO_ROOT, env=env, stdout=logf, stderr=subprocess.STDOUT,
                                       stdin=subprocess.DEVNULL, start_new_session=True)
            logf.close()
            p.pid = p.popen.pid
            p.started_at = datetime.now().isoformat()
            p.stopped_by_user = False
            with open(self._pid_file(name), "w") as f:
                f.write(str(p.pid))
            log.info("started %s watcher (pid %s)", name, p.pid)
            return self.status(name)

    def stop(self, name, user=True):
        with self.lock:
            p = self.procs[name]
            pid = self._own_pid(name)
            p.stopped_by_user = user
            if pid:
                try:
                    os.killpg(os.getpgid(pid), signal.SIGTERM)
                except OSError:
                    try:
                        os.kill(pid, signal.SIGTERM)
                    except OSError:
                        pass
                deadline = time.time() + 5
                while time.time() < deadline and self._alive(pid):
                    if p.popen is not None:
                        p.popen.poll()
                    time.sleep(0.1)
                if self._alive(pid):
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except OSError:
                        pass
            p.popen = None
            p.pid = None
            try:
                os.remove(self._pid_file(name))
            except OSError:
                pass
            return self.status(name)

    def restart(self, name):
        self.stop(name, user=False)
        return self.start(name, take_over=True)

    def start_all(self):
        for name in self.managed:
            self._adopt(name)
        for name in self.autostart_list():
            try:
                self.start(name)
            except Exception:
                log.exception("could not start %s", name)

    def supervise(self, interval=5.0):
        if self._thread and self._thread.is_alive():
            return

        def loop():
            while not self._stop.wait(interval):
                self.check()

        self._thread = threading.Thread(target=loop, name="connector-supervisor", daemon=True)
        self._thread.start()

    def check(self):
        """Restart autostart connectors that exited, with exponential backoff."""
        auto = set(self.autostart_list())
        now = time.monotonic()
        with self.lock:
            for name, p in self.procs.items():
                if p.popen is not None and p.popen.poll() is not None:
                    p.last_exit = p.popen.returncode
                    p.last_exit_at = datetime.now().isoformat()
                    p.popen = None
                    p.pid = None
                    p.next_try = now + p.backoff
                    log.warning("%s watcher exited with %s; retry in %.0fs", name, p.last_exit, p.backoff)
                    p.backoff = min(MAX_BACKOFF, p.backoff * 2)
                elif p.pid and p.popen is None and not self._alive(p.pid):
                    p.pid = None  # adopted process went away
                if name in auto and not p.stopped_by_user and not self._own_pid(name) and now >= p.next_try:
                    if self._external_pids(name):
                        continue
                    if p.last_exit is not None:
                        p.restarts += 1
                    self.start(name)
                if self._own_pid(name) and p.started_at:
                    started = datetime.fromisoformat(p.started_at)
                    if (datetime.now() - started).total_seconds() > 120:
                        p.backoff = 5.0  # stayed up: reset backoff

    def shutdown(self):
        self._stop.set()
        for name in self.managed:
            if self.procs[name].popen is not None or self.procs[name].pid:
                self.stop(name, user=False)

    # ---- status -----------------------------------------------------------------

    def status(self, name):
        p = self.procs[name]
        pid = self._own_pid(name)
        external = [] if pid else self._external_pids(name)
        return {
            "connector": name, "managed": True, "running": bool(pid), "pid": pid,
            "external_pids": external, "running_externally": bool(external),
            "autostart": name in self.autostart_list(), "stopped_by_user": p.stopped_by_user,
            "started_at": p.started_at if pid else None, "restarts": p.restarts,
            "last_exit": p.last_exit, "last_exit_at": p.last_exit_at,
            "command": " ".join(["python3", f"integrations/{self.managed[name]['script']}", *self._args(name)]),
            "log_path": self.log_path(name),
        }

    def statuses(self):
        return {name: self.status(name) for name in self.managed}

    def tail(self, name, lines=80):
        try:
            with open(self.log_path(name), "rb") as f:
                f.seek(0, os.SEEK_END)
                size = f.tell()
                f.seek(max(0, size - 64 * 1024))
                data = f.read().decode("utf-8", errors="replace")
        except OSError:
            return ""
        return "\n".join(data.splitlines()[-lines:])
