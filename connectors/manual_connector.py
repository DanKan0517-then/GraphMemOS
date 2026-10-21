"""
VS Code and Chrome connectors need a real running IDE/browser with an
extension installed (Section 4.2) — not available headless in this
environment. This connector emits events through the IDENTICAL schema
those extensions would use, so the rest of the pipeline (bus, engine,
graph, vector store) is exercised exactly as it would be with the real
extensions installed. Swapping this for the real VS Code/Chrome
extension is a connector-layer change only; nothing downstream changes.
"""
from collector.event_schema import Event
from collector.event_bus import EventBus


class ManualConnector:
    """Use this to emit vscode/chrome-shaped events, e.g. from a scripted
    session log, until the real extensions are wired up (Phase 1)."""

    def __init__(self, bus: EventBus):
        self.bus = bus

    def vscode_file_opened(self, project, file_path, timestamp=None):
        e = self._emit("vscode", "file_opened", project, file_path,
                        f"Opened {file_path}", timestamp)
        return e

    def vscode_file_changed(self, project, file_path, timestamp=None):
        return self._emit("vscode", "file_changed", project, file_path,
                           f"Changed {file_path}", timestamp)

    def vscode_test_run(self, project, passed: bool, timestamp=None):
        status = "passed" if passed else "failed"
        return self._emit("vscode", "test_run", project, None,
                           f"Tests {status}", timestamp,
                           metadata={"passed": passed})

    def chrome_tab_opened(self, project, url, title, timestamp=None):
        return self._emit("chrome", "tab_opened", project, None,
                           f"Opened tab: {title}", timestamp,
                           metadata={"url": url, "title": title})

    def _emit(self, connector, event_type, project, file_path, summary,
              timestamp, metadata=None):
        event = Event(connector=connector, event_type=event_type,
                       project=project, file_path=file_path,
                       summary=summary, metadata=metadata or {})
        if timestamp:
            event.timestamp = timestamp
        return self.bus.publish(event)
