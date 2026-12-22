# GraphMemOS — a voice-controlled desktop agent with episodic memory

Say **"Hi Gem"** and tell it what to do. GraphMemOS is an AI agent that runs on your Mac,
remembers what you've worked on, and acts on it. It captures your real activity (terminal,
VS Code, filesystem/Finder, Git, GitHub, the focused macOS app, Calendar, Chrome and Brave),
groups it into explainable **work episodes**, and uses that memory to answer questions,
open apps and projects, operate the screen, and restore previous workspaces. You can drive
it by voice or text.

## How Gem works (the agent)

```
"Hi Gem, open Chrome, pick the Alex profile and search what a car is"
        │  on-device speech recognition (wake word, nothing leaves the Mac)
        ▼
  intent router ── rules first (deterministic, offline) ──▶ single validated action
        │ can't place it / multi-step request
        ▼
  LLM fallback (Groq) ──▶ plan → act (tool call) → observe (look at the screen / tool result) → repeat
                               │
                               ▼
              12 tools, every one routed through validated controllers
```

- **Rules first, LLM second.** Every utterance first goes through a deterministic intent router
  (`assistant/intent_router.py`). Simple commands ("open VS Code", "what did I work on yesterday?")
  never touch an LLM. Only requests the rules can't fully handle go to the LLM.
- **Plan-act-observe loop.** For multi-step or loosely phrased requests, the desktop agent
  (`assistant/agent.py`) plans the steps, calls one tool at a time, reads the result, and decides
  what to do next. It uses `look` to see what's on screen before clicking, and retries once with a
  better label if a step fails. It's capped at 10 tool calls and 45 seconds per request.
- **Tools:** `open_app`, `open_url`, `web_search`, `look`, `click`, `type_text`, `press_keys`,
  `new_file`, `create_folder`, `open_project`, `ask_memory`, `finish`.
- **Memory as a tool.** `ask_memory` and `open_project` query the episodic memory, so the agent can
  handle requests like "open the project I was coding yesterday" or "what was the last error in my
  terminal?" with answers grounded in captured events.
- **Safe by design.** The model never produces commands to run. It only picks a tool and arguments,
  and the controller decides whether that's allowed: allowlisted keys, no clicks on Delete, Pay or
  Send, nothing in Terminal or System Settings, and only real installed apps. The final reply
  only claims what the tools actually reported as done.

**Stack:** Python, FastAPI, Groq (LLM tool calling + optional Whisper), NetworkX, SQLite,
Swift (on-device speech + menu-bar voice agent), JavaScript (dashboard, VS Code and browser extensions).

## Architecture

```
connectors (integrations/) ──POST /live/ingest──▶ timeline (SQLite)
                                                    │  background, incremental
                                                    ▼
                         Memory Formation Engine v2 → episodes + workspace snapshots
                                                    │
     dashboard / voice ──▶ intent router ──▶ memory Q&A · app control · restoration
                                 └─▶ desktop agent (LLM plan-act-observe over 12 tools)
```

- Backend: FastAPI on **http://127.0.0.1:8765** (was 8000 — see [MIGRATION.md](MIGRATION.md))
- Dashboard: **http://127.0.0.1:8765/app** (classic one-page dashboard at `/classic`)
- Everything runs locally. The only optional external service is Groq, which phrases answers
  and offers a Whisper speech fallback. It's used only with `GROQ_API_KEY` set **and** consent
  given in Settings.

---

## Install with Docker (macOS and Windows)

```bash
git clone https://github.com/<you>/GraphMemOS.git && cd GraphMemOS
cp .env.example .env            # set GRAPHMEMOS_WORKSPACE to your projects folder
docker compose up -d --build    # → http://localhost:8765/app
```

Then install the VS Code / browser extensions and the terminal hook. See **[DOCKER.md](DOCKER.md)**,
including which features need the native macOS install below (app control can't run inside a
container). On Windows, "Hi Gem" runs as a tray agent next to the container, see
[DOCKER.md](DOCKER.md#hi-gem-on-windows).

## Quick start (native macOS)

```bash
cd GraphMemOS
python3 -m venv .venv && source .venv/bin/activate     # first time only
pip install -r requirements.txt                         # first time only
./scripts/start.sh                                      # or: PYTHONPATH=$(pwd) python -m api
open http://127.0.0.1:8765/app
python3 scripts/verify_port.py                          # checks backend + every connector's URL
```

### Run everything automatically (recommended)

```bash
./scripts/install_autostart.sh      # undo: ./scripts/uninstall_autostart.sh
```

This installs a LaunchAgent (`com.graphmemos.agent`) that starts the API at login and restarts it
if it stops. The API then starts and supervises the filesystem (whole disk), git (repos found
automatically), GitHub, active-window and Calendar watchers, so you don't need terminal tabs.
The script also installs the VS Code extension into your normal VS Code and creates
`~/Applications/GraphMemOS.app`, which opens the dashboard. On the **Connectors** page you can
start, stop or restart any watcher, toggle auto-start, and read its log (`data/logs/<name>.log`).
A watcher you start by hand in a terminal is detected, and no duplicate is launched.

Under the LaunchAgent, macOS permission prompts name **Python** rather than Terminal. Approve the
Automation prompts for System Events and Calendar. To capture Desktop, Documents, Downloads and
iCloud Drive, add Python to **Full Disk Access**. In the file picker press ⌘⇧G and paste the
`Python.app` path shown by
`ps -o command= -p $(pgrep -f integrations/filesystem_watch.py)`. Homebrew Python upgrades change
that path, so re-add it after upgrading.

### “Hi Gem” — talk from anywhere

`install_autostart.sh` also starts **GraphMemOS Voice** (`integrations/voice-agent`), a menu-bar
agent that runs at login. Say **“Hi Gem”** (or “Hey Gem”) anywhere, with no browser needed.
It chimes, a floating panel at the top of the screen shows what it heard, the command goes
through the same assistant as the dashboard, and the reply is spoken. You can say it in one go
(“Hi Gem, open VS Code”) or pause after “Hi Gem”. The menu-bar icon shows its state; its
menu has Listen Now, Stop Speaking, Pause/Resume, and Quit.

Privacy: recognition is **on-device only**. The agent refuses to listen continuously on Macs
that can't recognize speech locally. Audio is never stored, speech without the wake phrase is
discarded, and only the words after “Hi Gem” are sent, to `127.0.0.1`. macOS shows its orange
microphone indicator while it listens. Pause from the menu bar or with Settings → Voice →
*Listen for “Hi Gem”*, which releases the microphone. To skip installing it, use
`install_autostart.sh --no-voice`. Rebuild with `integrations/voice-agent/build.sh`. A rebuild may
make macOS ask for the microphone and speech permissions again.

On Windows, the same agent runs in the system tray (`integrations/voice-agent-windows`, Windows'
on-device recognizer, no build step). See [DOCKER.md](DOCKER.md#hi-gem-on-windows).

### Or start connectors by hand

Start whichever connectors you want ([integrations/README.md](integrations/README.md)):

| Connector | Start | macOS permission |
|---|---|---|
| Terminal (zsh) | add `source /path/to/GraphMemOS/integrations/terminal_hook.zsh` to `~/.zshrc` | — |
| VS Code | open `integrations/vscode-extension` in VS Code → F5, or package with `npx vsce package` | — |
| Chrome / Brave | `chrome://extensions` / `brave://extensions` → Developer mode → Load unpacked → `integrations/chrome-extension` | — |
| Filesystem / Finder | `python3 integrations/filesystem_watch.py ~/Desktop ~/code` | — |
| Git | `python3 integrations/git_watch.py ~/code/repo …` | — |
| GitHub | `gh auth login`, then `python3 integrations/github_watch.py` | — |
| Active window | `python3 integrations/active_window.py` | Automation → System Events |
| Calendar | `python3 integrations/calendar_watch.py` | Automation → Calendar |

Run the Python connectors with the venv active and `PYTHONPATH=$(pwd)`. The **Connectors** page
shows each one's real state (connected / error / disconnected / never seen / paused), its last
event, last error and setup command. Watchers send heartbeats; the terminal hook can't, so it
shows *idle* between commands.

---

## Configuration (one source)

Resolution order for every setting: **environment variable → `graphmemos.env` → default**.
Copy [`graphmemos.env.example`](graphmemos.env.example) to `graphmemos.env` to change values.
The backend, every Python connector, the zsh hook and the VS Code extension all read the same
file.

| Variable | Default | Purpose |
|---|---|---|
| `GRAPHMEMOS_API_URL` | `http://127.0.0.1:8765` | where connectors and the dashboard send requests |
| `GRAPHMEMOS_HOST` / `GRAPHMEMOS_PORT` | `127.0.0.1` / `8765` | where the backend binds |
| `GRAPHMEMOS_DATA_DIR` | `<repo>/data` | SQLite files |
| `GRAPHMEMOS_STT` | `auto` | server speech engine: `auto`, `local`, `groq`, `off` |
| `GRAPHMEMOS_DRY_RUN_ACTIONS` | `0` | `1` = app control logs instead of launching (used by tests) |
| `GRAPHMEMOS_ALLOWED_ROOTS` | your home folder and `/Volumes` | extra folders app control may open (`:`-separated) |
| `GROQ_API_KEY` | unset | enables optional Groq answer phrasing and Whisper |

Browser extensions can't read files: set their URL on the extension's **Options** page
(defaults to `http://127.0.0.1:8765`). The dashboard accepts `?api=<url>` or a URL saved
under Settings → Connection.

---

## Voice and text assistant

Click **Talk** in the top bar (or press ⌘⇧L), use the dock (⌘J), or open the immersive
**Voice Assistant** page. Typed and spoken input go through the same pipeline
(`/assistant/message`). A spoken question gets exactly the answer the typed question would,
and `/live/ask` uses the same reasoning engine.

**What it understands**

| You say | What happens |
|---|---|
| "Open VS Code", "Open Chrome / Brave / my terminal" | `open -b <bundle id>` (activates an existing instance, never a duplicate), then verified with `lsappinfo` before it says "VS Code is open." |
| "Switch to the browser", "Bring VS Code to the foreground" | activates the app and verifies it's frontmost ("the browser" = the one you used last) |
| "Open my GraphMemOS project in VS Code", "Open the project I was coding yesterday" | resolves the project from captured episodes, validates the recorded folder, opens it |
| "What was I working on yesterday?", "Summarize what I did this morning", "Which files did I modify in my last coding session?", "What was the last GitHub issue I worked on?", "Which project was I working on before opening Chrome?", "Explain the last error in my terminal", "What did I change in the authentication module?" | grounded answers from captured episodes and events, with citations and evidence; if nothing was captured, it says so |
| "Summarize that session", "Which files did I change in it?" | follow-ups scoped to the episodes cited in the previous answer (context persists across restarts) |
| "Restore the workspace I was using before my last break", "Restore my previous coding workspace" | shows a restoration plan and waits for **"yes"** or the Restore button; "cancel" aborts |
| "Search for jwt" | keyword search over captured events |
| "Open Chrome, pick the Alex profile and search what a car is", "Close this tab and go back" | multi-step: the desktop agent plans it, then looks, clicks, types and verifies step by step |
| "Delete my files", "shut down", "run …" | refused: actions are allowlisted |

**Speech recognition**

- **Chrome / Edge / Safari:** the browser's Web Speech API, with live transcription while you
  speak. Chrome sends audio to Google's recognizer; Safari uses Apple's.
- **Brave / Firefox** (no Web Speech API), or Settings → Voice → *On-device macOS recognizer*:
  the browser records a clip, and the backend transcribes it with `GraphMemOSSpeech.app`
  (macOS Speech framework, on-device when supported). Build it once:
  ```bash
  integrations/speech/build.sh        # needs Xcode Command Line Tools + ffmpeg
  ```
  On first use macOS asks whether **GraphMemOS Speech** may use Speech Recognition; allow it.
  Without live transcription it shows "Recording…" and stops automatically after a pause.
- **Groq Whisper** (optional, cloud): only with `GROQ_API_KEY` and the Settings consent toggle.

Spoken replies use the browser's `speechSynthesis` (local macOS voices). Stop them with the
Stop-speaking button, Esc, or by saying "stop". The microphone opens only when you press
Talk, and every audio track is stopped when listening ends. Audio is never stored: server
transcription works in a temp folder that is deleted immediately.

---

## Episodes (Memory Formation Engine v2)

The v1 engine compared each event only with the previous one. On real data it produced 297
episodes from 1,738 events, 173 of them single app switches. v2 keeps the Section 4.3 score
(temporal, semantic, project, file, git) but scores each event against every **open episode**:

- short breaks and quick detours stay inside a session; a screen lock is noted as a break;
- concurrent projects stay apart (a project conflict is penalised);
- focus switches and browser tabs are weak, context-only evidence: they attach to the work they
  accompany, and isolated ones are excluded with a reason;
- hard boundaries: inactivity (45 min, configurable), a commit followed by unrelated files,
  a branch switch, an explicit **Start new task**, and calendar meeting start/end;
- follow-up work on the same files, issue or branch is **linked**, not merged.

Each episode has a stable id, title, project, objective (with its source, or none),
applications, files, commits, GitHub items, browser research, findings, outcome, confidence,
`provisional`/`finalized` status, and **why it started and ended**. Each event carries the
reason it joined. Formation is incremental (only the affected tail of the timeline is
re-segmented), runs on a background thread so ingestion never waits, and is deterministic, so
reprocessing and duplicate ingestion don't create duplicate episodes.

**Measured on labeled fixtures** (`python3 evaluation/segmentation_benchmark.py`; 14 scenarios
including the 12 required ones; synthetic, in memory, never touching live data):

| | predicted / true episodes | incorrect merges | fragmentation | boundary accuracy | pairwise F1 |
|---|---|---|---|---|---|
| v1 (pairwise) | 56 / 19 | 1 | 34 | 46% | 0.63 |
| v2 | 19 / 19 | 0 | 0 | 100% | 1.00 |

These fixtures were written alongside v2, so they demonstrate the documented criteria rather
than real-world accuracy. On the real capture history v2 produces 55 episodes, and every one
of the 1,738 events is either in an episode or excluded with a stated reason.

---

## Workspace restoration

Each work episode gets a versioned **snapshot** stored in `data/live_episodes.db`, so it
survives restarts. A snapshot records the VS Code folder and recent files (with cursor
lines), the terminal directory, the browser tabs visited during the episode that were still
open at its end, and the git branch. Snapshots are built only from captured events.
**Workspace Restore** (or "restore …") shows a plan that validates every path now, marks
missing ones, and **never substitutes another folder**. Nothing runs until you confirm, and
each step reports its verified result. The git branch is shown with a copyable command and is
never checked out for you, because a checkout could discard uncommitted work.

Limitations: unsaved editor buffers, scroll positions, terminal scrollback and tab history
aren't captured, so they can't be restored. Reopened tabs open in the existing browser window,
and tabs that are already open may appear twice.

---

## Privacy and safety

- App control is an allowlist (VS Code, Chrome, Brave, Terminal, Finder) driven by validated
  ids and paths under your home folder; nothing ever runs a shell command, and LLM output can
  only *label* an intent.
- The API accepts browser requests only from localhost and extension origins. Other websites
  get 403, so a page you visit can't read your memory or trigger actions.
- Secrets are scrubbed before storage (API keys, tokens, GitHub/Groq/AWS/Slack token shapes,
  `export X_TOKEN=…`, private keys, `user:pass@` in URLs, token query parameters).
- Settings → Privacy: pause any connector, exclude URLs, paths, apps or command patterns
  (dropped at ingest), turn external LLM use off, and delete captured data by connector or time
  range, optionally including snapshots and conversations. Incognito tabs are never reported.

---

## Tests

```bash
source .venv/bin/activate && PYTHONPATH=$(pwd) pytest -q          # 118 tests
python3 evaluation/segmentation_benchmark.py                       # v1 vs v2 metrics
python3 evaluation/eval_harness.py                                 # original retrieval smoke test
python3 scripts/verify_port.py                                     # live port/connector URL check
```

Tests use a temporary data folder and dry-run app control, so they never touch your history
or launch apps. They cover segmentation (every scenario, determinism, explainability,
incremental vs full rebuild, restart, v1→v2 DB migration), intent routing, app-control safety
and verification, snapshot persistence and restoration plans, API scenarios (voice and text
parity, follow-ups, restore confirmation, pause/exclusions, secret scrubbing, origin
rejection, privacy delete), port configuration (including a repo-wide scan for leftover
`:8000`), the real zsh hook, and the VS Code extension (real `extension.js` with a stubbed
`vscode` module).

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Dashboard says "API offline" | start the backend; run `scripts/verify_port.py`; check Settings → Connection |
| A connector stays *not seen* / *disconnected* | start it (command on the Connectors page); check that it prints `posting … to http://127.0.0.1:8765` |
| Connector shows *error* with `-1743` | allow your terminal in System Settings → Privacy & Security → Automation |
| Terminal commands don't appear | `echo $GRAPHMEMOS_API_URL` in a new shell; an old `GRAPHMEMOS_API=…:8000` export overrides the default |
| Voice: "Microphone access is blocked" | allow the mic for `127.0.0.1` in the browser, and for the browser in System Settings → Privacy & Security → Microphone |
| Brave: voice doesn't work | build `integrations/speech/build.sh`, then approve the Speech Recognition prompt for "GraphMemOS Speech" |
| "VS Code isn't installed" | app detection checks `/Applications` and Spotlight; install the app or move it there |
| Old episodes look different | v2 re-segments the stored timeline once on first start; raw events are untouched |

---
<img width="1512" height="818" alt="Screenshot 2026-10-21 at 10 57 51 AM" src="https://github.com/user-attachments/assets/5e77f4e4-e360-4a43-bf6e-a35a5ac6cbfa" />
<img width="1512" height="828" alt="Screenshot 2026-10-21 at 10 57 35 AM" src="https://github.com/user-attachments/assets/9366f79e-f8fd-4057-949f-fb6fbcf4ab9b" />
<img width="1512" height="828" alt="Screenshot 2026-10-21 at 10 57 43 AM" src="https://github.com/user-attachments/assets/9121b4c3-0023-4fdc-a6e6-84afbf5ed615" />


## Layout

```
api/            main.py (FastAPI), __main__.py (python -m api), web/ (dashboard), dashboard.html (classic)
assistant/      intent_router.py, resolver.py, service.py, agent.py — voice/text assistant + desktop agent
control/        app_control.py, ui_control.py               — allowlisted, verified app and on-screen control
core/           config.py                                   — single configuration source
memory/         episode_segmentation.py (engine v2), episode_service.py (incremental, background)
retrieval/      reasoning_engine.py, timeparse.py, vector_search.py
storage/        timeline_store.py, episode_store.py, state_store.py (settings, health, snapshots, conversations)
workspace/      snapshots.py, restore.py
voice/          stt.py                                      — server-side speech-to-text
integrations/   connectors + speech/ (on-device recognizer helper)
evaluation/     segmentation_fixtures.py, segmentation_benchmark.py, eval_harness.py
demo/           simulate_session.py                         — scripted demo (in-memory only)
tests/          pytest suite
```
