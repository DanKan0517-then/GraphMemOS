#!/bin/sh
# Start the GraphMemOS API on the configured port (default 127.0.0.1:8765).
set -eu
cd "$(dirname "$0")/.."
[ -d .venv ] || python3 -m venv .venv
. .venv/bin/activate
export PYTHONPATH="$(pwd)"
exec python -m api "$@"
