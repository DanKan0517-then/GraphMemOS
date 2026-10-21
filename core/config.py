"""
Centralized configuration — the single source of truth for where the
GraphMemOS API lives and where it keeps its data.

Resolution order for every key (first hit wins):
  1. process environment            (e.g. `export GRAPHMEMOS_API_URL=...`)
  2. <repo>/graphmemos.env          (KEY=VALUE lines, shared with the
                                     zsh hook and the VS Code extension)
  3. built-in default

The backend binds to GRAPHMEMOS_HOST:GRAPHMEMOS_PORT (default
127.0.0.1:8765); every connector posts to GRAPHMEMOS_API_URL (default
derived from host/port). The default moved off 8000 because that port
is commonly taken by other local dev servers — on the author's machine
an unrelated `uvicorn app:app` already holds it.

`GRAPHMEMOS_API` is the pre-8765 variable name; it's still honoured so
existing shells keep working, but a value still pointing at :8000 is
reported loudly instead of being followed silently.
"""
import os
import sys
from urllib.parse import urlparse

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV_FILE = os.path.join(REPO_ROOT, "graphmemos.env")

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765
LEGACY_PORT = 8000


def _read_env_file(path=ENV_FILE):
    values = {}
    try:
        with open(path, encoding="utf-8") as f:
            for raw in f:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                if line.startswith("export "):
                    line = line[len("export "):]
                key, _, value = line.partition("=")
                values[key.strip()] = value.strip().strip('"').strip("'")
    except OSError:
        pass
    return values


def get(key, default=None):
    if os.environ.get(key):
        return os.environ[key]
    file_values = _read_env_file()
    if file_values.get(key):
        return file_values[key]
    return default


def host():
    return get("GRAPHMEMOS_HOST", DEFAULT_HOST)


def port():
    raw = get("GRAPHMEMOS_PORT")
    if raw:
        try:
            return int(raw)
        except ValueError:
            print(f"[graphmemos] ignoring invalid GRAPHMEMOS_PORT={raw!r}", file=sys.stderr)
    explicit = get("GRAPHMEMOS_API_URL")
    if explicit:
        parsed = urlparse(explicit)
        if parsed.port:
            return parsed.port
    return DEFAULT_PORT


def legacy_url_warning(url):
    """A message if `url` still targets the pre-migration port, else None."""
    try:
        if urlparse(url).port == LEGACY_PORT:
            return (f"GraphMemOS API URL {url} still uses legacy port {LEGACY_PORT}; "
                    f"the default is now {DEFAULT_PORT}. Update GRAPHMEMOS_API_URL "
                    f"(or graphmemos.env) unless you really run the API on {LEGACY_PORT}.")
    except ValueError:
        return None
    return None


def api_url():
    url = get("GRAPHMEMOS_API_URL")
    if not url:
        legacy = get("GRAPHMEMOS_API")
        if legacy:
            url = legacy
    if not url:
        url = f"http://{host()}:{port()}"
    return url.rstrip("/")


def data_dir():
    path = get("GRAPHMEMOS_DATA_DIR", os.path.join(REPO_ROOT, "data"))
    os.makedirs(path, exist_ok=True)
    return path


def flag(key, default=False):
    raw = get(key)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def in_container():
    """True inside the Docker image (set by the Dockerfile). There the API
    has no access to the host's apps, windows, microphone or screen."""
    return flag("GRAPHMEMOS_CONTAINER")


def workspace_dir():
    """Where the host's projects folder is mounted inside the container."""
    return get("GRAPHMEMOS_WORKSPACE_MOUNT", "/workspace")


def path_map():
    """(container_prefix, host_prefix) from GRAPHMEMOS_PATH_MAP="/workspace=C:\\Users\\me\\code",
    or None. Connectors running in the container report host paths with it,
    so the dashboard and VS Code restore show real paths."""
    raw = get("GRAPHMEMOS_PATH_MAP")
    if not raw or "=" not in raw:
        return None
    inner, outer = raw.split("=", 1)
    inner, outer = inner.strip().rstrip("/"), outer.strip().rstrip("/\\")
    return (inner, outer) if inner and outer else None


def to_host_path(path, mapping=None):
    mapping = mapping if mapping is not None else path_map()
    if not mapping or not isinstance(path, str):
        return path
    inner, outer = mapping
    if path != inner and not path.startswith(inner + "/"):
        return path
    rest = path[len(inner):]
    if "\\" in outer or (len(outer) > 1 and outer[1] == ":"):   # Windows host path
        rest = rest.replace("/", "\\")
    return outer + rest


def summary():
    return {
        "api_url": api_url(),
        "host": host(),
        "port": port(),
        "data_dir": data_dir(),
        "env_file": ENV_FILE if os.path.exists(ENV_FILE) else None,
        "legacy_warning": legacy_url_warning(api_url()),
    }
