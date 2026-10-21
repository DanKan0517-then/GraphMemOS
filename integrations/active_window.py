"""
GraphMemOS active-window connector (live, macOS and Windows).

Polls which app (and window title) has focus and posts a `system`
event to /live/ingest whenever it changes. This is the richest cheap
signal for reconstructing "what was I doing" — e.g. telling apart
"10 minutes heads-down in VS Code" from "switched to Slack for a bit"
even on files/tabs the other connectors never saw.

macOS: first run will prompt to let this control "System Events" —
approve it in System Settings > Privacy & Security > Automation.
Windows: no permission needed (uses the Win32 foreground-window API).

Usage:
    python3 integrations/active_window.py

Stop with Ctrl+C.
"""
import os
import subprocess
import sys
import time

from _client import API_URL, Heartbeat, post_event

POLL_SECONDS = 3

APPLESCRIPT = """
tell application "System Events"
    set frontApp to name of first application process whose frontmost is true
end tell
set windowTitle to ""
try
    tell application "System Events"
        tell process frontApp
            set windowTitle to name of front window
        end tell
    end tell
end try
return frontApp & (ASCII character 1) & windowTitle
"""


def _frontmost(heartbeat):
    try:
        result = subprocess.run(["osascript", "-e", APPLESCRIPT], capture_output=True, text=True, timeout=10)
    except subprocess.TimeoutExpired:
        # Likely macOS's Automation permission dialog waiting on a click —
        # approve it in System Settings > Privacy & Security > Automation.
        heartbeat.report("error", error="osascript timed out — approve the Automation prompt for System Events",
                         setup_required=True)
        return None, None
    if result.returncode != 0:
        err = result.stderr.strip()
        needs_permission = "-1743" in err or "not allowed" in err.lower()
        heartbeat.report("error", error=err or "osascript failed", setup_required=needs_permission)
        return None, None
    heartbeat.report("ok")
    app, _, title = result.stdout.strip().partition("\x01")
    return app or None, title


# Windows executables → the names the backend (and the macOS connector) use,
# so e.g. VS Code workspace detection from the window title works the same.
WINDOWS_APP_NAMES = {
    "code": "Code", "cursor": "Cursor", "chrome": "Google Chrome", "msedge": "Microsoft Edge",
    "brave": "Brave Browser", "firefox": "Firefox", "explorer": "File Explorer", "windowsterminal": "Windows Terminal",
    "powershell": "PowerShell", "pwsh": "PowerShell", "cmd": "Command Prompt", "slack": "Slack",
    "ms-teams": "Microsoft Teams", "teams": "Microsoft Teams", "outlook": "Outlook", "winword": "Word",
    "excel": "Excel", "notepad": "Notepad", "spotify": "Spotify", "zoom": "Zoom", "discord": "Discord",
}


def _frontmost_windows(heartbeat):
    import ctypes
    from ctypes import wintypes

    user32, kernel32 = ctypes.windll.user32, ctypes.windll.kernel32
    hwnd = user32.GetForegroundWindow()
    if not hwnd:
        return None, None   # e.g. the desktop or a UAC prompt has focus
    length = user32.GetWindowTextLengthW(hwnd)
    title = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, title, length + 1)
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    app = None
    handle = kernel32.OpenProcess(0x1000, False, pid.value)   # PROCESS_QUERY_LIMITED_INFORMATION
    if handle:
        try:
            size = wintypes.DWORD(1024)
            path = ctypes.create_unicode_buffer(1024)
            if kernel32.QueryFullProcessImageNameW(handle, 0, path, ctypes.byref(size)):
                app = os.path.splitext(os.path.basename(path.value))[0]
        finally:
            kernel32.CloseHandle(handle)
    heartbeat.report("ok")
    if not app:
        return None, None
    return WINDOWS_APP_NAMES.get(app.lower(), app), title.value


def main():
    if sys.platform == "win32":
        global _frontmost
        _frontmost = _frontmost_windows
        print("watching active window (Windows)")
    elif sys.platform == "darwin":
        print("watching active window (macOS) — first run may prompt for Automation permission")
    else:
        print("the active-window connector supports macOS and Windows only", file=sys.stderr)
        return
    print(f"posting focus changes to {API_URL}/live/ingest")
    heartbeat = Heartbeat("system", {"poll_seconds": POLL_SECONDS})
    heartbeat.report("starting", force=True)
    last = (None, None)
    try:
        while True:
            app, title = _frontmost(heartbeat)
            if app and (app, title) != last:
                summary = f"Switched to {app}" + (f": {title}" if title else "")
                print(f"[system] {summary}")
                # project is left empty on purpose: the app name isn't a
                # project. The API infers one (VS Code window titles carry
                # the workspace name; otherwise the recently active project).
                post_event({
                    "connector": "system",
                    "event_type": "app_focused",
                    "project": "",
                    "summary": summary,
                    "metadata": {"app": app, "window_title": title},
                })
                last = (app, title)
            time.sleep(POLL_SECONDS)
    except KeyboardInterrupt:
        heartbeat.stopped()


if __name__ == "__main__":
    main()
