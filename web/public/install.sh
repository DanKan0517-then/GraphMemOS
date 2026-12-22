#!/bin/sh
# GraphMemOS one-line installer.
#   curl -fsSL https://<this site>/install.sh | sh
#
# macOS: native install (memory, dashboard, connectors, "Hi Gem" voice agent).
#        Installs Xcode Command Line Tools if missing, clones GraphMemOS into
#        ~/GraphMemOS, creates a Python venv, installs requirements and sets up
#        auto-start at login.
# Linux: runs the published Docker image (needs Docker).
#
# Options (pass after `sh -s --`):  --docker   use Docker on macOS too
#                                   --no-voice skip the "Hi Gem" agent (macOS)
set -eu

REPO_URL="https://github.com/DanKan0517-then/GraphMemOS.git"
COMPOSE_URL="https://raw.githubusercontent.com/DanKan0517-then/GraphMemOS/main/docker-compose.hub.yml"
DIR="${GRAPHMEMOS_DIR:-$HOME/GraphMemOS}"
PORT=8765
USE_DOCKER=0; NO_VOICE=""
for a in "$@"; do
  case "$a" in
    --docker) USE_DOCKER=1 ;;
    --no-voice) NO_VOICE="--no-voice" ;;
  esac
done

say()  { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31mx\033[0m %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

wait_for_api() {
  i=0
  while [ $i -lt 60 ]; do
    curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && return 0
    i=$((i+1)); sleep 2
  done
  return 1
}

open_dashboard() {
  url="http://127.0.0.1:$PORT/app"
  if have open; then open "$url"; elif have xdg-open; then xdg-open "$url" >/dev/null 2>&1 || true; fi
  say "GraphMemOS is running: $url"
}

docker_install() {
  have docker || die "Docker is required. Install Docker Desktop (https://www.docker.com/products/docker-desktop/) or Docker Engine, then run this again."
  docker info >/dev/null 2>&1 || die "Docker is installed but not running. Start Docker, then run this again."
  mkdir -p "$DIR"; cd "$DIR"
  say "Downloading docker-compose.hub.yml into $DIR"
  curl -fsSL "$COMPOSE_URL" -o docker-compose.hub.yml
  if [ ! -f .env ]; then
    tz="${TZ:-}"
    [ -z "$tz" ] && [ -L /etc/localtime ] && tz=$(readlink /etc/localtime | sed 's#.*/zoneinfo/##')
    [ -z "$tz" ] && tz=UTC
    ws="$HOME/code"; [ -d "$ws" ] || ws="$HOME"
    printf 'GRAPHMEMOS_WORKSPACE=%s\nTZ=%s\nGRAPHMEMOS_PORT=%s\nGROQ_API_KEY=\n' "$ws" "$tz" "$PORT" > .env
    say "Wrote $DIR/.env (projects folder: $ws, time zone: $tz). Edit it any time."
  fi
  say "Pulling and starting the GraphMemOS container"
  docker compose -f docker-compose.hub.yml up -d
  wait_for_api || warn "The API hasn't answered yet. Check: docker logs graphmemos"
  open_dashboard
  echo "Stop it with: cd $DIR && docker compose -f docker-compose.hub.yml down"
}

mac_native_install() {
  if ! xcode-select -p >/dev/null 2>&1; then
    say "Installing Xcode Command Line Tools (git, python3, swift). Click Install in the dialog."
    xcode-select --install >/dev/null 2>&1 || true
    until xcode-select -p >/dev/null 2>&1; do sleep 10; done
  fi
  have git || die "git not found after installing Command Line Tools."
  have python3 || die "python3 not found. Install it from https://www.python.org/downloads/ and run this again."
  python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)' \
    || die "Python 3.10 or newer is needed (found $(python3 -V 2>&1)). Install it from https://www.python.org/downloads/."

  if [ -d "$DIR/.git" ]; then
    say "Updating $DIR"
    git -C "$DIR" pull --ff-only || warn "Couldn't update $DIR; using what is there."
  elif [ -e "$DIR" ]; then
    die "$DIR exists and isn't a GraphMemOS checkout. Move it, or set GRAPHMEMOS_DIR=/another/path."
  else
    say "Downloading GraphMemOS into $DIR"
    git clone --depth 1 "$REPO_URL" "$DIR"
  fi
  cd "$DIR"

  say "Creating the Python environment and installing requirements"
  [ -d .venv ] || python3 -m venv .venv
  .venv/bin/python -m pip install --quiet --upgrade pip
  .venv/bin/python -m pip install --quiet -r requirements.txt

  say "Setting up auto-start, connectors and the VS Code extension"
  zsh ./scripts/install_autostart.sh $NO_VOICE

  wait_for_api || warn "The API hasn't answered yet. See $DIR/data/logs/backend.log"
  open_dashboard
  cat <<MSG

Next steps:
  • Approve the macOS prompts (Automation, Microphone, Speech Recognition).
  • Terminal history: add this line to ~/.zshrc
      source "$DIR/integrations/terminal_hook.zsh"
  • Chrome/Brave/Edge: open chrome://extensions, turn on Developer mode,
    click "Load unpacked" and pick $DIR/integrations/chrome-extension
  • Uninstall: zsh "$DIR/scripts/uninstall_autostart.sh" && rm -rf "$DIR"
MSG
}

case "$(uname -s)" in
  Darwin) if [ $USE_DOCKER = 1 ]; then docker_install; else mac_native_install; fi ;;
  Linux)  docker_install ;;
  *)      die "Unsupported system. On Windows, run in PowerShell:  irm <this site>/install.ps1 | iex" ;;
esac
