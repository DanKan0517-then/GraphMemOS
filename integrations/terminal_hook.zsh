# GraphMemOS terminal connector.
#
# Sends each command you run to the local GraphMemOS API as a real
# "terminal" event, so it shows up in the live capture pipeline
# alongside real VS Code and Chrome activity.
#
# Install: add this line to your ~/.zshrc
#   source "/path/to/GraphMemOS/integrations/terminal_hook.zsh"
# then open a new terminal (or `source ~/.zshrc`).
#
# Configuration (first hit wins):
#   1. GRAPHMEMOS_API_URL in your environment
#   2. GRAPHMEMOS_API_URL in <repo>/graphmemos.env
#   3. GRAPHMEMOS_API (pre-8765 name, still honoured)
#   4. http://127.0.0.1:8765
#
# Disable temporarily with:  export GRAPHMEMOS_TERMINAL_DISABLE=1
# Never report matching commands: export GRAPHMEMOS_TERMINAL_IGNORE='^(pass|op|vault) '

_graphmemos_repo_root="${${(%):-%x}:A:h:h}"

if [[ -z "$GRAPHMEMOS_API_URL" && -r "$_graphmemos_repo_root/graphmemos.env" ]]; then
  GRAPHMEMOS_API_URL="$(sed -n 's/^[[:space:]]*\(export[[:space:]]\{1,\}\)\{0,1\}GRAPHMEMOS_API_URL[[:space:]]*=[[:space:]]*["'\'']\{0,1\}\([^"'\'']*\)["'\'']\{0,1\}[[:space:]]*$/\2/p' "$_graphmemos_repo_root/graphmemos.env" | tail -n 1)"
fi
: "${GRAPHMEMOS_API_URL:=${GRAPHMEMOS_API:-http://127.0.0.1:8765}}"

if [[ "$GRAPHMEMOS_API_URL" == *:8000 || "$GRAPHMEMOS_API_URL" == *:8000/ ]]; then
  print -u2 "[graphmemos] terminal hook is posting to legacy port 8000 ($GRAPHMEMOS_API_URL); the default is now 8765."
fi

_graphmemos_last_histno=""
# The first prompt of a new shell runs precmd before you've typed anything,
# and `fc -l -1` then returns the last entry of the *shared history file* —
# an old command from another session. Prime on that first call, never post it.
_graphmemos_primed=""
# pid + shell start time: unique per shell session even after pid reuse,
# so (session, history number) is a stable identity for each command.
_graphmemos_session_id="$$-$(date +%s)"

_graphmemos_precmd() {
  local exit_code=$?
  # `#` (repeat) in the trimming patterns below needs extendedglob; scoped
  # to this function so the user's shell options are untouched.
  setopt localoptions extendedglob
  [[ -n "$GRAPHMEMOS_TERMINAL_DISABLE" ]] && return
  command -v curl >/dev/null 2>&1 || return

  # Dedupe on the history event number, not the command text: pressing
  # Enter on an empty prompt re-fires precmd for the same history entry,
  # but genuinely re-running `pytest` after a fix is a new entry.
  local histline histno cmd
  histline="$(fc -l -1 2>/dev/null)" || return
  histno="${${histline##[[:space:]]#}%%[[:space:]]*}"
  if [[ -z "$_graphmemos_primed" ]]; then
    _graphmemos_primed=1
    _graphmemos_last_histno="$histno"
    return
  fi
  [[ -z "$histno" || "$histno" == "$_graphmemos_last_histno" ]] && return
  _graphmemos_last_histno="$histno"

  cmd="$(fc -ln -1 2>/dev/null)"
  cmd="${cmd##[[:space:]]#}"
  cmd="${cmd%%[[:space:]]#}"
  [[ -z "$cmd" ]] && return
  if [[ -n "$GRAPHMEMOS_TERMINAL_IGNORE" ]] && [[ "$cmd" =~ $GRAPHMEMOS_TERMINAL_IGNORE ]]; then
    return
  fi

  local project repo_root
  repo_root="$(git -C "$PWD" rev-parse --show-toplevel 2>/dev/null)"
  if [[ -n "$repo_root" ]]; then
    project="$(basename "$repo_root")"
  else
    project="$(basename "$PWD")"
  fi

  local payload
  payload=$(GRAPHMEMOS_CMD="$cmd" GRAPHMEMOS_PROJECT="$project" GRAPHMEMOS_CWD="$PWD" \
    GRAPHMEMOS_EXIT="$exit_code" GRAPHMEMOS_REPO="$repo_root" GRAPHMEMOS_SESSION="$_graphmemos_session_id:$histno" python3 -c '
import json, os
meta = {
    "cwd": os.environ.get("GRAPHMEMOS_CWD", ""),
    "exit_code": os.environ.get("GRAPHMEMOS_EXIT", ""),
    "shell_pid_histno": os.environ.get("GRAPHMEMOS_SESSION", ""),
}
if os.environ.get("GRAPHMEMOS_REPO"):
    meta["repo_root"] = os.environ["GRAPHMEMOS_REPO"]
print(json.dumps({
    "connector": "terminal",
    "event_type": "command_run",
    "project": os.environ.get("GRAPHMEMOS_PROJECT", ""),
    "summary": os.environ.get("GRAPHMEMOS_CMD", ""),
    "source_id": os.environ.get("GRAPHMEMOS_SESSION", ""),
    "metadata": meta,
}))
' 2>/dev/null)

  [[ -z "$payload" ]] && return

  ( curl -s -m 1 -X POST "$GRAPHMEMOS_API_URL/live/ingest" \
      -H "Content-Type: application/json" \
      -d "$payload" >/dev/null 2>&1 & ) 2>/dev/null
}

autoload -Uz add-zsh-hook 2>/dev/null
if typeset -f add-zsh-hook >/dev/null; then
  add-zsh-hook precmd _graphmemos_precmd
else
  precmd_functions+=(_graphmemos_precmd)
fi
