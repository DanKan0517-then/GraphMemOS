# Running GraphMemOS with Docker (macOS and Windows)

GraphMemOS runs its backend (memory, episodes, dashboard, assistant) in a
container. The things that record your activity live where that activity
happens: in your editor, browser and terminal. They send events to the
container over `http://127.0.0.1:8765`.

Every installation starts empty. Your captured memory lives only in a Docker
volume on your own computer and is never part of the image or the repository.

## What works where

| Feature | Docker on macOS | Docker on Windows |
|---|---|---|
| Dashboard, timeline, episodes, workspace snapshots | ✅ | ✅ |
| Ask questions about your activity (text, or voice with the **Talk** button in Chrome/Edge) | ✅ | ✅ |
| Pause / resume recording | ✅ | ✅ |
| VS Code connector (extension) | ✅ | ✅ |
| Chrome / Edge / Brave connector (extension) | ✅ | ✅ |
| Git and file watchers (run inside the container over your projects folder) | ✅ | ✅ |
| Terminal connector | ✅ zsh or PowerShell | ✅ PowerShell |
| Active-window connector (optional, needs Python on the host) | ✅ | ✅ |
| Web searches from the assistant | ✅ opens in your browser tab | ✅ opens in your browser tab |
| "Hi Gem" wake word (answers, recording pause, memory questions) | ⚠️ native install only (see below) | ✅ tray agent, see below |
| Opening/clicking/typing in apps, workspace restore | ⚠️ native install only (see below) | ❌ not available yet |

Opening apps, clicking and typing need direct access to your desktop, which a
container doesn't have. On Windows, "Hi Gem" runs as a small tray agent next
to the container (see [“Hi Gem” on Windows](#hi-gem-on-windows)), so you can
ask about your activity by voice, but "Hi Gem, open VS Code" can't open apps yet. On macOS you get them
with the native install (`./scripts/install_autostart.sh`, see
[README.md](README.md)). The two setups are alternatives: run one or the other,
not both on the same port.

## 1. Install

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/) and
[Git](https://git-scm.com/downloads).

```bash
git clone https://github.com/<you>/GraphMemOS.git
cd GraphMemOS
cp .env.example .env          # Windows PowerShell:  Copy-Item .env.example .env
```

Edit `.env` and set your projects folder (the one holding your code repos) and
your time zone:

```ini
GRAPHMEMOS_WORKSPACE=/Users/you/code        # macOS
GRAPHMEMOS_WORKSPACE=C:\Users\you\code      # Windows
TZ=Asia/Kolkata                             # your IANA time zone
GROQ_API_KEY=                               # optional, for LLM answers
```

`TZ` matters: containers run on UTC, and GraphMemOS answers "what did I do
this morning?" in local time.

Start it:

```bash
docker compose up -d --build
```

Open **http://localhost:8765/app**. The first build takes a few minutes; later
starts take seconds. GraphMemOS restarts with Docker Desktop, so it's there
after a reboot.

## 2. Connect your tools

### VS Code (macOS and Windows)

```bash
code --install-extension integrations/vscode-extension/graphmemos-connector-0.2.0.vsix
```

Reload VS Code. File opens, saves (with diffs) and the active workspace are
recorded.

### Chrome, Edge or Brave

1. Open `chrome://extensions` (Edge: `edge://extensions`, Brave: `brave://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose the `integrations/chrome-extension` folder.

### Terminal

**Windows (PowerShell / Windows Terminal).** Open your profile with
`notepad $PROFILE` (create it if asked) and add:

```powershell
. "C:\path\to\GraphMemOS\integrations\terminal_hook.ps1"
```

**macOS (zsh).** Add to `~/.zshrc`:

```bash
source /path/to/GraphMemOS/integrations/terminal_hook.zsh
```

Open a new terminal. Each command, its folder, project and exit status are
recorded. Set `GRAPHMEMOS_TERMINAL_IGNORE` to a regex to skip commands, or
`GRAPHMEMOS_TERMINAL_DISABLE=1` to stop recording.

### Active window (optional)

This records which app and window you're in. It needs Python 3.9+ on the host
(no extra packages):

```bash
python integrations/active_window.py          # Windows: py integrations\active_window.py
```

On Windows, to start it at login, run `shell:startup` from Win+R and add a
shortcut to `pythonw.exe "C:\path\to\GraphMemOS\integrations\active_window.py"`.
On macOS, approve the Automation prompt for System Events.

## Your data

- It's stored in the Docker volume `graphmemos_graphmemos-data`, not in the
  project folder, and is kept across restarts and upgrades.
- **Pause recording** from the dashboard or home page. Nothing is stored until
  you resume.
- **Exclusions and per-connector pauses** are under Settings in the dashboard.
- **Back up:**
  ```bash
  docker run --rm -v graphmemos_graphmemos-data:/data -v "$PWD":/backup alpine tar czf /backup/graphmemos-backup.tgz -C /data .
  ```
- **Delete everything:** `docker compose down -v`
- The port is published on `127.0.0.1` only. The API has no login, so it must
  not be exposed to your network. Don't change the port mapping to `0.0.0.0`.
- The only external service is Groq. It's used only when `GROQ_API_KEY` is set,
  and you can turn it off in Settings. With it on, the questions you ask and the
  matching activity are sent to Groq to phrase answers.

## Update

```bash
git pull
docker compose up -d --build
```

## Troubleshooting

- **Port 8765 is in use:** set `GRAPHMEMOS_PORT=8766` in `.env`, run
  `docker compose up -d`, then point the extensions at the new URL. In VS Code
  that's the *GraphMemOS: Api Url* setting; in the browser, the extension's
  Options page. For the terminal hooks, set `GRAPHMEMOS_API_URL`.
- **No file or Git events:** check that `GRAPHMEMOS_WORKSPACE` points to a
  folder that exists, then run `docker compose up -d` again. The Connectors page
  shows each watcher's state and log.
- **High CPU:** the file watcher re-scans the projects folder every 10 s.
  Point `GRAPHMEMOS_WORKSPACE` at a smaller folder or raise
  `GRAPHMEMOS_FS_POLL_SECONDS`.
- **Logs:** `docker compose logs -f`

## “Hi Gem” on Windows

The wake word runs on Windows itself, not in the container: a container can't
use your microphone. `integrations/voice-agent-windows/hi-gem.ps1` is a tray
agent that uses Windows' built-in on-device speech recognizer, so nothing is
installed and no audio leaves the computer while it waits for “Hi Gem”. The
one-line Windows installer asks whether to turn it on. To do it by hand:

```powershell
powershell -ExecutionPolicy Bypass -File integrations\voice-agent-windows\hi-gem.ps1 -Check     # microphone, recognizer, API
powershell -ExecutionPolicy Bypass -File integrations\voice-agent-windows\hi-gem.ps1 -Install   # start now and at sign-in
powershell -ExecutionPolicy Bypass -File integrations\voice-agent-windows\hi-gem.ps1 -Uninstall
```

Say “Hi Gem” (or “Hey Gem”), then your command, in one go or after the chime.
A small panel at the bottom right shows what it heard and the answer, which is
also spoken. The tray icon is green while it listens for “Hi Gem” and red while
it takes a command; Windows also shows its microphone icon in the taskbar.
Right-click it to listen without the wake word, cancel, pause listening (this
releases the microphone), pause GraphMemOS recording, or quit. Settings →
Voice → *Listen for “Hi Gem”* in the dashboard turns it off too.

- Only the words after “Hi Gem” are sent, to GraphMemOS on `127.0.0.1`.
  Speech without the wake phrase is discarded and never logged.
- If you added a Groq key and allowed external processing in Settings, the
  command's audio (only the command, never the waiting audio) goes through
  GraphMemOS to Groq Whisper for a sharper transcript. Otherwise everything
  stays on Windows' recognizer.
- It needs Windows' English speech recognizer, which English Windows
  installs already have. If `-Check` says there is none, add English (United
  States) with its speech option in Settings → Time & language → Language & region.
- If it wakes up by mistake, set `GRAPHMEMOS_WAKE_CONFIDENCE` (default 0.55)
  higher, for example `setx GRAPHMEMOS_WAKE_CONFIDENCE 0.7`, then restart it.
- Log: `%LOCALAPPDATA%\GraphMemOS\logs\voice-agent.log`.
