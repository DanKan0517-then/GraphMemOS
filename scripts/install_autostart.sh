#!/bin/zsh
# Makes GraphMemOS start by itself:
#   1. a LaunchAgent runs the API at login and keeps it running; the API
#      then starts and supervises the filesystem, git, GitHub, active-window
#      and Calendar watchers (no terminal tabs)
#   2. installs the VS Code extension into your normal VS Code
#   3. creates ~/Applications/GraphMemOS.app, which opens the dashboard
#   4. runs GraphMemOS Voice, the menu-bar "Hi Gem" agent, at login
#
# Undo with scripts/uninstall_autostart.sh.
# Options: --no-groq    don't copy GROQ_API_KEY into the LaunchAgent
#          --no-voice   don't install the "Hi Gem" wake-word agent
set -eu
REPO="${0:A:h:h}"

# (Re)load a LaunchAgent. bootout is asynchronous, and bootstrapping while the
# old instance is still unloading fails with "Input/output error" — wait, retry.
reload_agent() {
  local label="$1" plist="$2" i
  launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
  for i in {1..20}; do
    launchctl print "gui/$(id -u)/$label" >/dev/null 2>&1 || break
    sleep 0.5
  done
  for i in {1..5}; do
    launchctl bootstrap "gui/$(id -u)" "$plist" 2>/dev/null && return 0
    sleep 1
  done
  launchctl bootstrap "gui/$(id -u)" "$plist"
}
LABEL="com.graphmemos.agent"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
PY="$REPO/.venv/bin/python"
LOGS="$REPO/data/logs"
mkdir -p "$LOGS" "$HOME/Library/LaunchAgents"

[[ -x "$PY" ]] || { echo "missing $PY — create the venv first (python3 -m venv .venv && .venv/bin/pip install -r requirements.txt)"; exit 1; }

GROQ_XML=""
if [[ " $* " != *" --no-groq "* && -n "${GROQ_API_KEY:-}" ]]; then
  # launchd doesn't read your shell profile, so the key has to be given to it
  # explicitly. The plist is made readable only by you (chmod 600).
  GROQ_XML="<key>GROQ_API_KEY</key><string>${GROQ_API_KEY}</string>"
  echo "• GROQ_API_KEY copied into the LaunchAgent (file mode 600). Use --no-groq to skip."
fi

cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$PY</string><string>-m</string><string>api</string></array>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PYTHONPATH</key><string>$REPO</string>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>PYTHONUNBUFFERED</key><string>1</string>
    $GROQ_XML
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$LOGS/backend.log</string>
  <key>StandardErrorPath</key><string>$LOGS/backend.log</string>
</dict>
</plist>
PLIST
chmod 600 "$PLIST"

# free the port if a manually started backend is running
PORT=$(PYTHONPATH="$REPO" "$PY" -c 'from core import config; print(config.port())')
for pid in $(lsof -tiTCP:$PORT -sTCP:LISTEN 2>/dev/null); do
  if ps -o command= -p $pid | grep -q -- "-m api\|api.main"; then kill $pid; fi
done
# stop watchers started by hand in terminals; the API will run them now
pkill -f "integrations/(filesystem_watch|git_watch|github_watch|active_window|calendar_watch).py" 2>/dev/null || true

reload_agent "$LABEL" "$PLIST"
echo "• LaunchAgent $LABEL loaded (starts at every login, restarts if it stops)"

for i in {1..30}; do
  curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && break
  sleep 0.5
done
curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null && echo "• API is up on http://127.0.0.1:$PORT" || echo "! API didn't answer yet — see $LOGS/backend.log"

if "$PY" "$REPO/scripts/build_vscode_extension.py" --install >/dev/null 2>&1; then
  echo "• VS Code extension installed (reload open VS Code windows once: ⌘⇧P → Developer: Reload Window)"
else
  echo "! VS Code extension not installed automatically — see scripts/build_vscode_extension.py"
fi

if [[ " $* " != *" --no-voice "* ]]; then
  VLABEL="com.graphmemos.voice"
  VPLIST="$HOME/Library/LaunchAgents/$VLABEL.plist"
  VAPP="$REPO/integrations/voice-agent/GraphMemOSVoice.app"
  [[ -x "$VAPP/Contents/MacOS/graphmemos-voice" ]] || "$REPO/integrations/voice-agent/build.sh" >/dev/null
  cat > "$VPLIST" <<VPL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$VLABEL</string>
  <key>ProgramArguments</key><array><string>$VAPP/Contents/MacOS/graphmemos-voice</string></array>
  <key>EnvironmentVariables</key><dict><key>GRAPHMEMOS_API_URL</key><string>http://127.0.0.1:$PORT</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$LOGS/voice-agent.log</string>
  <key>StandardErrorPath</key><string>$LOGS/voice-agent.log</string>
</dict>
</plist>
VPL
  reload_agent "$VLABEL" "$VPLIST"
  echo "• GraphMemOS Voice running (menu-bar waveform icon). Approve the Microphone and Speech Recognition prompts, then say “Hi Gem”."
fi

APP="$HOME/Applications/GraphMemOS.app"
mkdir -p "$APP/Contents/MacOS"
cat > "$APP/Contents/Info.plist" <<INFO
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.graphmemos.launcher</string>
  <key>CFBundleName</key><string>GraphMemOS</string>
  <key>CFBundleExecutable</key><string>GraphMemOS</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.2</string>
</dict></plist>
INFO
cat > "$APP/Contents/MacOS/GraphMemOS" <<LAUNCH
#!/bin/sh
# Make sure the background service is running, then open the dashboard.
launchctl kickstart "gui/\$(id -u)/$LABEL" >/dev/null 2>&1 || launchctl bootstrap "gui/\$(id -u)" "$PLIST" >/dev/null 2>&1
i=0; while [ \$i -lt 40 ] && ! curl -fsS http://127.0.0.1:$PORT/health >/dev/null 2>&1; do sleep 0.25; i=\$((i+1)); done
open "http://127.0.0.1:$PORT/app"
LAUNCH
chmod +x "$APP/Contents/MacOS/GraphMemOS"
echo "• Launcher created: $APP (Spotlight: \"GraphMemOS\")"
echo
echo "Done. The background watchers start a few seconds after the API — see the Connectors page."
