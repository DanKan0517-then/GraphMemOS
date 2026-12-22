# Real connectors (live capture)

These are real, not scripted: each one reports your actual terminal
commands, VS Code file activity, or Chrome tabs to the local
GraphMemOS API (`POST /live/ingest`). The dashboard's **Live capture**
section reads from this stream, separate from the scripted
`/run-demo-session` pipeline.

The API must be running first (default `http://127.0.0.1:8765`):

```bash
cd GraphMemOS
./scripts/start.sh          # = source .venv/bin/activate; PYTHONPATH=$(pwd) python -m api
```

Every connector sends to `GRAPHMEMOS_API_URL` (environment → `graphmemos.env` →
`http://127.0.0.1:8765`). The Python watchers below share `integrations/_client.py`, which
also sends heartbeats and permission errors to `/connectors/heartbeat`, so the dashboard's
Connectors page shows real health. Connectors that know a stable identity for an event
(commit SHA, GitHub event id, shell history entry) send it as `source_id`, so re-sending after
a restart is deduplicated. Upgrading from port 8000? See [../MIGRATION.md](../MIGRATION.md).

## Terminal (zsh)

Add to `~/.zshrc`:

```bash
source "/path/to/GraphMemOS/integrations/terminal_hook.zsh"
```

Open a new terminal (or `source ~/.zshrc`). Every command you run now
posts a `terminal` event with its working directory, git repo and exit
code. Disable temporarily with `export GRAPHMEMOS_TERMINAL_DISABLE=1`;
never report matching commands with e.g.
`export GRAPHMEMOS_TERMINAL_IGNORE='^(pass|op) '`.

## VS Code

No build step — it's plain JS.

1. In VS Code: **File > Open Folder** →
   `GraphMemOS/integrations/vscode-extension`
2. Press **F5** (or Run > Start Debugging). This opens an "Extension
   Development Host" window with the connector active.
3. Open/save files in that new window — each one posts a `vscode`
   event. Saves include the real `git diff` for the file (when it's
   inside a git repo), so the event captures *what* changed, not just
   that it did. Creates/deletes/renames are captured too.

This runs the extension in a *separate* VS Code window, since VS Code
doesn't let an unpacked extension attach to your existing window. To
use it in your main window long-term, package it
(`npx vsce package` inside `vscode-extension/`, needs Node installed)
and install the generated `.vsix` via **Extensions > Install from
VSIX**.

## Filesystem / file manager (Finder)

Real folder-level activity too — new folders, drag-and-drop, renames —
not just what VS Code sees, since Finder operations don't go through
VS Code's APIs at all.

```bash
cd GraphMemOS
source .venv/bin/activate
python3 integrations/filesystem_watch.py ~/Desktop ~/Downloads
```

Pass any folders you want watched (defaults to the current directory
if none given). To watch the **whole disk**, including external drives:

```bash
python3 integrations/filesystem_watch.py --all
python3 integrations/filesystem_watch.py --all --exclude '*/Movies/*' --exclude '/Volumes/Backup/*'
```

Whole-disk mode ignores what macOS and apps write by themselves: system
folders, `~/Library` (except iCloud Drive), caches, hidden config folders,
app bundles, and `node_modules`/`.git`/`.venv`/build folders. Repeats of
the same file within 2 s are merged, and output is capped at 40 events per
10 s. The Connectors page shows how many events were dropped. Grant
Terminal access to Desktop/Documents/Downloads/iCloud Drive (System
Settings → Privacy & Security → Files and Folders, or Full Disk Access) or
macOS will hide those folders' changes. Leave it running in its own terminal tab; Ctrl+C to
stop. Every create/modify/delete/rename of a file *or folder* under
those paths posts a `filesystem` event — modifies include the real
`git diff` when the file is in a git repo. GraphMemOS's own source
tree is always excluded, so editing this project doesn't get
misreported as your own activity if it happens to live under a
watched folder.

## Git (local commits)

Watches real repos for new commits — separate from what's already in
`connectors/git_connector.py` for the demo, this is for your actual
projects, live.

```bash
cd GraphMemOS
source .venv/bin/activate
python3 integrations/git_watch.py ~/code/some-repo ~/code/another-repo
```

Only commits made *after* the script starts are reported — existing
history isn't backfilled. Posts a `git` event per new commit, with the
real commit message and changed files.

## GitHub (account activity)

Uses the `gh` CLI (already authenticated on this machine) to poll your
real GitHub activity — pushes, PRs, issues, reviews, stars, forks —
across all your repos, not just ones checked out locally.

```bash
cd GraphMemOS
source .venv/bin/activate
python3 integrations/github_watch.py
```

Polls every 60s. Only events from after the script starts are
reported. Posts a `github` event per activity item.

## Active window (macOS)

The richest cheap signal for "what was I actually doing" — tracks
which app and window has focus, so segmentation can tell apart, say,
10 minutes heads-down in VS Code from a detour into Slack, even for
activity the other connectors never see.

```bash
cd GraphMemOS
source .venv/bin/activate
python3 integrations/active_window.py
```

First run may prompt macOS to let it control "System Events" — approve
it in **System Settings > Privacy & Security > Automation**. Posts a
`system` event every time the focused app/window changes.

## Calendar (macOS)

Real meeting context — posts a `calendar` event the moment a meeting
starts, so "what was I doing at 2pm" can answer with the meeting
title, not just file edits.

```bash
cd GraphMemOS
source .venv/bin/activate
python3 integrations/calendar_watch.py
```

First run may prompt macOS to let it control "Calendar" — approve it
in **System Settings > Privacy & Security > Automation**. Polls every
60s; the very first Calendar query can be slow, that's normal.

## Chrome and/or Brave

Same extension works in both — Brave is Chromium-based, and the
extension detects which one loaded it (via Brave's own
`navigator.brave.isBrave()`) so activity is attributed correctly.
Load it into each browser you actually use; loading it into one
doesn't cover the other since they keep separate extension installs.

1. Go to `chrome://extensions` (Chrome) or `brave://extensions` (Brave)
2. Enable **Developer mode** (top right)
3. **Load unpacked** → select `GraphMemOS/integrations/chrome-extension`
4. Browse normally — each completed page load in any tab posts a
   `chrome` or `brave` event, whichever browser it is. Incognito/private
   tabs are never reported.
5. If your API isn't on `http://127.0.0.1:8765`, set the URL on the
   extension's **Details → Extension options** page ("Test connection"
   checks it). After upgrading from the port-8000 version, click
   **Reload** on the extension (new `storage`/`alarms` permissions).

## Using the captured data

In the dashboard (`http://127.0.0.1:8765/app`), **Live Capture** streams
new events as they arrive (`/live/stream`), **Episodes** shows them grouped
by the Memory Formation Engine (updated automatically in the background),
and **Connectors** shows each connector's health. The scripted demo is
separate (Settings → Demo sandbox) and never mixes into live history.

## Speech recognizer (for Brave / on-device voice)

```bash
integrations/speech/build.sh
```

This builds `GraphMemOSSpeech.app`, a small helper that transcribes voice clips with the macOS
Speech framework (on-device when supported). On first use, approve **GraphMemOS Speech** in the
Speech Recognition prompt (System Settings → Privacy & Security → Speech Recognition).

## "Hi Gem" on Windows (tray agent)

`voice-agent-windows/hi-gem.ps1` is the Windows twin of `voice-agent/` (the Mac menu-bar agent).
It compiles `HiGem.cs` with Windows PowerShell 5.1 on first run (no SDK needed), listens for
"Hi Gem" with Windows' on-device speech recognizer and talks to GraphMemOS on `127.0.0.1:8765`,
so it works with the Docker install. `-Install` starts it now and at sign-in, `-Uninstall`
removes it, `-Check` tests the microphone, recognizer and API, `-SelfTest` runs the wake-word
tests. Details and privacy: [DOCKER.md](../DOCKER.md#hi-gem-on-windows).
