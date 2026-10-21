"""
Event bus + normalizer (Section 4.2).
Connectors publish raw Events here. The normalizer de-duplicates and
strips obvious secrets/PII before anything reaches persistence — this
is the "on-device PII filter" from the ethics section (6.4).
"""
import os
import re
from typing import Callable, List
from .event_schema import Event

SECRET_PATTERNS = [
    re.compile(r"(?i)api[_-]?key\s*[:=]\s*\S+"),
    re.compile(r"(?i)password\s*[:=]\s*\S+"),
    re.compile(r"(?i)secret\s*[:=]\s*\S+"),
    re.compile(r"(?i)\b(token|access_token|auth)\s*[:=]\s*\S+"),
    re.compile(r"(?i)\bexport\s+\w*(KEY|TOKEN|SECRET|PASSWORD|PASS)\w*\s*=\s*\S+"),
    re.compile(r"(?i)authorization:\s*(bearer|basic)\s+\S+"),
    re.compile(r"AKIA[0-9A-Z]{16}"),           # AWS access key shape
    re.compile(r"sk-[a-zA-Z0-9_\-]{20,}"),     # generic API-token shape
    re.compile(r"gh[pousr]_[A-Za-z0-9]{30,}"), # GitHub tokens
    re.compile(r"gsk_[A-Za-z0-9]{20,}"),       # Groq keys
    re.compile(r"xox[baprs]-[A-Za-z0-9\-]{10,}"),  # Slack tokens
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)"),
    re.compile(r"(?<=://)[^/\s:@]+:[^/\s@]+(?=@)"),  # user:password@ in URLs
    re.compile(r"(?i)(?<=[?&])(access_token|token|key|api_key|sig|signature|code)=[^&\s#]+"),
]


def scrub(text: str) -> str:
    """Redact obvious secrets before an event is ever persisted."""
    for pattern in SECRET_PATTERNS:
        text = pattern.sub("[REDACTED]", text)
    return text


DEDUPE_WINDOW_SECONDS = 2
MAX_BUFFERED_EVENTS = 5000


class EventBus:
    def __init__(self):
        self._events: List[Event] = []
        self._last_seen = {}  # signature -> timestamp of last accepted event
        self._subscribers: List[Callable[[Event], None]] = []

    def subscribe(self, fn: Callable[[Event], None]):
        self._subscribers.append(fn)

    def publish(self, event: Event, dedupe=True):
        # normalisation: every connector reports file paths differently
        # (VS Code gives a bare relative name, filesystem/Git give an
        # absolute path) — collapse both to the basename so File
        # Relationship scoring (Section 4.3) actually matches across
        # connectors instead of silently missing real links.
        if event.file_path:
            # keep the full path for Workspace Restoration before collapsing
            if os.path.isabs(event.file_path) and not event.metadata.get("abs_path"):
                event.metadata["abs_path"] = event.file_path
            event.file_path = os.path.basename(event.file_path)

        # de-duplication: same connector+type+file+summary firing again
        # within a couple seconds (e.g. a flaky double-fire from a
        # watcher). A wider/permanent window would silently swallow real
        # repeats — rerunning `pytest` after a fix, reopening a file — so
        # only near-instant repeats are treated as noise.
        sig = (event.connector, event.event_type, event.file_path, event.summary)
        last = self._last_seen.get(sig)
        if dedupe and last is not None and abs((event.timestamp - last).total_seconds()) < DEDUPE_WINDOW_SECONDS:
            return None
        self._last_seen[sig] = event.timestamp

        event.summary = scrub(event.summary)
        for key in list(event.metadata.keys()):
            if isinstance(event.metadata[key], str):
                event.metadata[key] = scrub(event.metadata[key])

        self._events.append(event)
        if len(self._events) > MAX_BUFFERED_EVENTS:
            # The durable record is the subscriber (TimelineStore); this
            # in-memory list only serves the scripted demo's all_events().
            del self._events[: len(self._events) - MAX_BUFFERED_EVENTS]
        if len(self._last_seen) > MAX_BUFFERED_EVENTS:
            cutoff = event.timestamp
            self._last_seen = {k: v for k, v in self._last_seen.items()
                               if (cutoff - v).total_seconds() < DEDUPE_WINDOW_SECONDS}
        accepted = True
        for sub in self._subscribers:
            if sub(event) is False:
                accepted = False  # e.g. TimelineStore saw this event_id already
        return event if accepted else None

    def all_events(self) -> List[Event]:
        return sorted(self._events, key=lambda e: e.timestamp)
