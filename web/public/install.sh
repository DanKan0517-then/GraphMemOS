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
RAW="https://raw.githubusercontent.com/DanKan0517-then/GraphMemOS/main"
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
has_tty() { (: </dev/tty) 2>/dev/null; }

# Optional Groq key: smarter answers, the multi-step desktop agent and the
# Whisper speech fallback. Free at https://console.groq.com/keys. Without it
# GraphMemOS still works, with rule-based answers and on-device speech.
ask_groq_key() {
  [ -n "${GROQ_API_KEY:-}" ] && return 0
  has_tty || return 0
  printf '\n\033[1mOptional: Groq API key\033[0m (free at https://console.groq.com/keys)\n'
  printf 'It turns on AI answers, multi-step commands and Whisper speech. Press Enter to skip.\n'
  printf 'Key: '
  stty -echo </dev/tty 2>/dev/null || true
  IFS= read -r GROQ_API_KEY </dev/tty || GROQ_API_KEY=""
  stty echo </dev/tty 2>/dev/null || true
  printf '\n'
  GROQ_API_KEY=$(printf '%s' "$GROQ_API_KEY" | tr -d '[:space:]')
  if [ -n "$GROQ_API_KEY" ]; then say "Groq key saved for GraphMemOS only (it stays on this computer)."
  else say "Skipped. You can add a key later by running this installer again."; fi
  export GROQ_API_KEY
}

# Adds the zsh terminal hook to ~/.zshrc once (marked, easy to remove).
add_zsh_hook() {
  hook="$DIR/integrations/terminal_hook.zsh"
  rc="$HOME/.zshrc"
  case "${SHELL:-}" in *zsh) ;; *) [ -f "$rc" ] || { warn "Terminal connector needs zsh (your shell: ${SHELL:-unknown}). Skipped."; return 0; } ;; esac
  if grep -qs "graphmemos/terminal_hook\|GraphMemOS terminal connector" "$rc" 2>/dev/null || grep -qsF "$hook" "$rc" 2>/dev/null; then
    say "Terminal connector already in ~/.zshrc"
  else
    printf '\n# GraphMemOS terminal connector (remove these two lines to stop)\n[ -r "%s" ] && source "%s"\n' "$hook" "$hook" >> "$rc"
    say "Terminal connector added to ~/.zshrc (active in new terminal windows)"
  fi
}

# Installs the VS Code connector if VS Code's `code` command is available.
install_vscode_ext() {
  vsix="$1"
  code_bin=""
  for c in code "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" /usr/local/bin/code /opt/homebrew/bin/code /usr/bin/code /snap/bin/code; do
    if [ -x "$c" ] || have "$c"; then code_bin="$c"; break; fi
  done
  if [ -z "$code_bin" ]; then warn "VS Code not found. Skipped the VS Code connector."; return 0; fi
  if "$code_bin" --install-extension "$vsix" --force >/dev/null 2>&1; then
    say "VS Code connector installed (reload open VS Code windows once)"
  else warn "Couldn't install the VS Code connector. Install $vsix via Extensions > ... > Install from VSIX"; fi
}

# Chrome, Edge and Brave don't allow installers to add an unpacked
# extension, so show the folder and the 3 clicks needed.
browser_ext_help() {
  ext="$DIR/integrations/chrome-extension"
  cat <<MSG

Browser connector (one manual step, browsers don't allow installing it automatically):
  1. Open chrome://extensions  (Brave: brave://extensions, Edge: edge://extensions)
  2. Turn on "Developer mode" (top right)
  3. Click "Load unpacked" and choose:  $ext
MSG
  if have open; then open -R "$ext/manifest.json" 2>/dev/null || true; fi
}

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
  ask_groq_key
  say "Downloading docker-compose.hub.yml into $DIR"
  curl -fsSL "$COMPOSE_URL" -o docker-compose.hub.yml
  if [ ! -f .env ]; then
    tz="${TZ:-}"
    [ -z "$tz" ] && [ -L /etc/localtime ] && tz=$(readlink /etc/localtime | sed 's#.*/zoneinfo/##')
    [ -z "$tz" ] && tz=UTC
    ws=""
    for d in code Code projects Projects dev Developer src repos Documents/GitHub; do
      [ -d "$HOME/$d" ] && { ws="$HOME/$d"; break; }
    done
    if has_tty; then
      printf 'Folder that holds your code projects [%s]: ' "${ws:-none found}"
      IFS= read -r ans </dev/tty || ans=""
      [ -n "$ans" ] && ws=$(eval echo "$ans")
    fi
    if [ -z "$ws" ] || [ ! -d "$ws" ]; then
      ws="$DIR/projects"; mkdir -p "$ws"
      warn "No projects folder set. Git and file activity will only be seen in $ws until you set GRAPHMEMOS_WORKSPACE in $DIR/.env"
    fi
    printf 'GRAPHMEMOS_WORKSPACE=%s\nTZ=%s\nGRAPHMEMOS_PORT=%s\nGROQ_API_KEY=\n' "$ws" "$tz" "$PORT" > .env
    say "Wrote $DIR/.env (projects folder: $ws, time zone: $tz). Edit it any time."
  fi
  if [ -n "${GROQ_API_KEY:-}" ]; then
    grep -v '^GROQ_API_KEY=' .env > .env.tmp || true
    printf 'GROQ_API_KEY=%s\n' "$GROQ_API_KEY" >> .env.tmp
    mv .env.tmp .env
  fi
  chmod 600 .env
  say "Pulling and starting the GraphMemOS container"
  docker compose -f docker-compose.hub.yml up -d

  say "Downloading the connectors that run outside the container"
  mkdir -p integrations/chrome-extension
  for f in manifest.json background.js options.html options.js; do
    curl -fsSL "$RAW/integrations/chrome-extension/$f" -o "integrations/chrome-extension/$f"
  done
  curl -fsSL "$RAW/integrations/terminal_hook.zsh" -o integrations/terminal_hook.zsh
  curl -fsSL "$RAW/integrations/vscode-extension/graphmemos-connector-0.2.0.vsix" -o integrations/graphmemos-connector.vsix
  install_vscode_ext "$DIR/integrations/graphmemos-connector.vsix"
  add_zsh_hook
  wait_for_api || warn "The API hasn't answered yet. Check: docker logs graphmemos"
  open_dashboard
  browser_ext_help
  echo
  echo "Git and file activity is watched in: $(sed -n 's/^GRAPHMEMOS_WORKSPACE=//p' .env)"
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
  ask_groq_key

  say "Creating the Python environment and installing requirements"
  [ -d .venv ] || python3 -m venv .venv
  .venv/bin/python -m pip install --quiet --upgrade pip
  .venv/bin/python -m pip install --quiet -r requirements.txt

  say "Building the on-device speech recognizer (no key needed)"
  sh integrations/speech/build.sh >/dev/null 2>&1 || warn "Couldn't build the speech recognizer; see integrations/speech/build.sh"
  if ! have ffmpeg && ! [ -x /opt/homebrew/bin/ffmpeg ] && ! [ -x /usr/local/bin/ffmpeg ]; then
    if have brew; then say "Installing ffmpeg (used for voice input)"; brew install ffmpeg >/dev/null || warn "ffmpeg install failed"
    else warn "ffmpeg not found. Voice in Brave needs it: install Homebrew (https://brew.sh), then run  brew install ffmpeg"; fi
  fi

  say "Setting up auto-start, connectors and the VS Code extension"
  zsh ./scripts/install_autostart.sh $NO_VOICE

  add_zsh_hook
  have gh && gh auth status >/dev/null 2>&1 || warn "GitHub connector: install the GitHub CLI and run  gh auth login  to record GitHub activity (optional)."

  wait_for_api || warn "The API hasn't answered yet. See $DIR/data/logs/backend.log"
  open_dashboard
  browser_ext_help
  cat <<MSG

Also:
  • Approve the macOS prompts (Automation for System Events and Calendar,
    Microphone, Speech Recognition).
  • To record Desktop, Documents and Downloads, give Python "Files and Folders"
    access in System Settings > Privacy & Security.
  • Uninstall: zsh "$DIR/scripts/uninstall_autostart.sh" && rm -rf "$DIR"
    and remove the two GraphMemOS lines from ~/.zshrc
MSG
}

case "$(uname -s)" in
  Darwin) if [ $USE_DOCKER = 1 ]; then docker_install; else mac_native_install; fi ;;
  Linux)  docker_install ;;
  *)      die "Unsupported system. On Windows, run in PowerShell:  irm <this site>/install.ps1 | iex" ;;
esac
