"""
GraphMemOS calendar connector (live, macOS only).

Polls macOS Calendar.app for events currently in progress and posts a
`calendar` event to /live/ingest the moment each one starts — real
meeting context so "what was I doing at 2pm" can answer "in the
architecture review", not just list file edits.

First run: macOS will prompt to let this control "Calendar" — approve
it in System Settings > Privacy & Security > Automation. Calendar
scripting can be slow on the very first query; that's normal.

Usage:
    python3 integrations/calendar_watch.py

Stop with Ctrl+C.
"""
import subprocess
import time

from _client import API_URL, Heartbeat, post_event

POLL_SECONDS = 60

APPLESCRIPT = """
tell application "Calendar"
    set nowDate to current date
    set outputList to {}
    repeat with cal in calendars
        try
            set evts to (every event of cal whose start date is less than or equal to nowDate and end date is greater than or equal to nowDate)
            repeat with evt in evts
                set startText to ((start date of evt) as «class isot» as string)
                set endText to ((end date of evt) as «class isot» as string)
                set end of outputList to ((summary of evt) & (ASCII character 1) & (name of cal) & (ASCII character 1) & startText & (ASCII character 1) & endText)
            end repeat
        end try
    end repeat
    set AppleScript's text item delimiters to (ASCII character 2)
    set outputText to outputList as text
    set AppleScript's text item delimiters to ""
    return outputText
end tell
"""



def _current_events(heartbeat):
    try:
        result = subprocess.run(["osascript", "-e", APPLESCRIPT], capture_output=True, text=True, timeout=20)
    except subprocess.TimeoutExpired:
        # Likely macOS's Automation permission dialog waiting on a click —
        # approve it in System Settings > Privacy & Security > Automation.
        heartbeat.report("error", error="Calendar query timed out — approve the Automation prompt for Calendar",
                         setup_required=True)
        return set()
    if result.returncode != 0:
        err = result.stderr.strip()
        heartbeat.report("error", error=err or "osascript failed",
                         setup_required="-1743" in err or "not allowed" in err.lower())
        return set()
    heartbeat.report("ok")
    text = result.stdout.strip("\n")
    if not text:
        return set()
    events = set()
    for record in text.split("\x02"):
        fields = record.split("\x01")
        if len(fields) < 2:
            continue
        summary, cal_name = fields[0].strip(), fields[1].strip()
        start = fields[2].strip() if len(fields) > 2 else ""
        end = fields[3].strip() if len(fields) > 3 else ""
        events.add((summary, cal_name, start, end))
    return events


def main():
    print("watching Calendar (macOS) for meetings in progress — first run may prompt for Automation permission")
    print(f"posting meetings to {API_URL}/live/ingest every {POLL_SECONDS}s")
    heartbeat = Heartbeat("calendar", {"poll_seconds": POLL_SECONDS})
    heartbeat.report("starting", force=True)
    seen_active = set()
    try:
        while True:
            active = _current_events(heartbeat)
            for summary, cal_name, start, end in active - seen_active:
                text = f"Meeting: {summary} ({cal_name})"
                print(f"[calendar] {text}")
                # project stays empty: a calendar name ("Work", "Home") isn't
                # a project, and segmentation treats meetings as their own
                # bounded episodes using start/end below.
                post_event({
                    "connector": "calendar",
                    "event_type": "meeting_started",
                    "project": "",
                    "summary": text,
                    # source_id makes re-posting the same meeting (e.g. after a
                    # watcher restart mid-meeting) idempotent server-side.
                    "source_id": f"{cal_name}|{summary}|{start}",
                    "metadata": {"calendar": cal_name, "title": summary, "start": start, "end": end},
                })
            seen_active = active
            time.sleep(POLL_SECONDS)
    except KeyboardInterrupt:
        heartbeat.stopped()


if __name__ == "__main__":
    main()
