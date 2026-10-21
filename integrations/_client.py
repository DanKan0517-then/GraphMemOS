"""
Shared HTTP client for the Python connectors in integrations/.

One place resolves the API URL (via core/config.py: GRAPHMEMOS_API_URL
env var -> graphmemos.env -> http://127.0.0.1:8765), posts events to
/live/ingest, and reports connector health to /connectors/heartbeat so
the dashboard shows real connector state ("permission missing", "gh not
logged in") rather than assuming a running backend means every
connector works.

Every call is best-effort with a short timeout: a connector must never
hang or crash because the API is down.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from core import config  # noqa: E402

API_URL = config.api_url()
HEARTBEAT_EVERY_SECONDS = 30

_warning = config.legacy_url_warning(API_URL)
if _warning:
    print(f"[graphmemos] WARNING: {_warning}", file=sys.stderr)


def _request(path, payload, timeout=2):
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        f"{API_URL}{path}",
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            return json.loads(raw) if raw else {}
    except (urllib.error.URLError, OSError, ValueError):
        return None  # API not running locally — skip silently


_PATH_MAP = config.path_map()


def _host_paths(value):
    """Rewrite container paths (/workspace/…) to the host's real paths."""
    if isinstance(value, str):
        return config.to_host_path(value, _PATH_MAP)
    if isinstance(value, list):
        return [_host_paths(v) for v in value]
    if isinstance(value, dict):
        return {k: _host_paths(v) for k, v in value.items()}
    return value


def post_event(payload, timeout=2):
    """POST one event to /live/ingest. Returns the API's JSON reply, or
    None when the API is unreachable."""
    if _PATH_MAP:
        payload = _host_paths(payload)
    return _request("/live/ingest", payload, timeout=timeout)


class Heartbeat:
    """Rate-limited health reporting for one connector."""

    def __init__(self, connector, details=None):
        self.connector = connector
        self.details = details or {}
        self._last_sent = 0.0
        self._last_status = None

    def report(self, status="ok", error=None, setup_required=False, force=False, **details):
        now = time.time()
        changed = status != self._last_status
        if not (force or changed or now - self._last_sent >= HEARTBEAT_EVERY_SECONDS):
            return
        self._last_sent = now
        self._last_status = status
        _request("/connectors/heartbeat", {
            "connector": self.connector,
            "status": status,
            "error": error,
            "setup_required": setup_required,
            "details": {**self.details, **details, "pid": os.getpid()},
        })

    def stopped(self):
        self.report(status="stopped", force=True)
