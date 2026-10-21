# GraphMemOS backend — API, dashboard, memory/episodes, assistant.
#
# The container has no access to your desktop, so it runs only the parts
# that don't need it. Connectors that live in your editor, browser and shell
# (VS Code / Chrome extensions, terminal hook) post to it from the host; the
# file and Git watchers run inside it over a mounted projects folder.
# See DOCKER.md.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    GRAPHMEMOS_CONTAINER=1 \
    GRAPHMEMOS_HOST=0.0.0.0 \
    GRAPHMEMOS_PORT=8765 \
    GRAPHMEMOS_API_URL=http://127.0.0.1:8765 \
    GRAPHMEMOS_DATA_DIR=/data \
    GRAPHMEMOS_WORKSPACE_MOUNT=/workspace \
    GRAPHMEMOS_FS_POLLING=1

# git for the Git watcher (GitPython), procps for duplicate-watcher detection,
# tzdata so TZ works (GraphMemOS reasons in local time: "today", "this morning")
RUN apt-get update \
    && apt-get install -y --no-install-recommends git procps tzdata \
    && rm -rf /var/lib/apt/lists/* \
    # mounted repos are owned by the host user, not the container user
    && git config --system --add safe.directory '*'

WORKDIR /app
COPY requirements.txt .
RUN grep -vE '^(pytest|httpx)' requirements.txt > /tmp/requirements.txt \
    && pip install -r /tmp/requirements.txt

COPY . .
RUN useradd --create-home --uid 1000 graphmemos \
    && mkdir -p /data /workspace \
    && chown -R graphmemos /data
USER graphmemos

EXPOSE 8765
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8765/health', timeout=4)"

CMD ["python", "-m", "api"]
