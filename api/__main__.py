"""`python -m api` — start the GraphMemOS API on the configured address
(GRAPHMEMOS_HOST / GRAPHMEMOS_PORT, default 127.0.0.1:8765)."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import uvicorn  # noqa: E402

from core import config  # noqa: E402


def main():
    host, port = config.host(), config.port()
    warning = config.legacy_url_warning(config.api_url())
    if warning:
        print(f"[graphmemos] WARNING: {warning}", file=sys.stderr)
    if config.in_container() and os.environ.get("TZ", "UTC") in ("", "UTC", "Etc/UTC"):
        print("[graphmemos] WARNING: the container runs on UTC, so times and 'today' won't match your clock. "
              "Set TZ in .env (e.g. TZ=Asia/Kolkata) and run `docker compose up -d`.", file=sys.stderr)
    print(f"[graphmemos] starting on http://{host}:{port}  (dashboard: http://{host}:{port}/app)")
    uvicorn.run("api.main:app", host=host, port=port, reload="--reload" in sys.argv,
                log_level=os.environ.get("GRAPHMEMOS_LOG_LEVEL", "info").lower())


if __name__ == "__main__":
    main()
