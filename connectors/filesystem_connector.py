"""
Filesystem connector (Section 4.2): Python watchdog.
Watches a real directory and emits created/modified/deleted/renamed
events. In the full system these are filtered by the Memory Formation
Engine so routine saves don't each become a memory.
"""
import time
from watchdog.observers import Observer
from watchdog.events import FileSystemEventHandler
from collector.event_schema import Event
from collector.event_bus import EventBus


class _Handler(FileSystemEventHandler):
    def __init__(self, project_name, bus: EventBus):
        self.project_name = project_name
        self.bus = bus

    def _ignored(self, path: str) -> bool:
        # VCS internals aren't semantic developer activity — a real
        # deployment excludes .git, node_modules, __pycache__, etc.
        return "/.git/" in path or path.rstrip("/").endswith("/.git")

    def _emit(self, event_type, src_path, summary):
        if self._ignored(src_path):
            return
        self.bus.publish(Event(
            connector="filesystem",
            event_type=event_type,
            project=self.project_name,
            file_path=src_path,
            summary=summary,
        ))

    def on_created(self, event):
        if not event.is_directory:
            self._emit("created", event.src_path, f"Created {event.src_path}")

    def on_modified(self, event):
        if not event.is_directory:
            self._emit("modified", event.src_path, f"Changed {event.src_path}")

    def on_deleted(self, event):
        if not event.is_directory:
            self._emit("deleted", event.src_path, f"Deleted {event.src_path}")

    def on_moved(self, event):
        if not event.is_directory:
            self._emit("renamed", event.dest_path,
                        f"Renamed {event.src_path} -> {event.dest_path}")


class FilesystemConnector:
    def __init__(self, watch_path: str, project_name: str, bus: EventBus):
        self.observer = Observer()
        self.handler = _Handler(project_name, bus)
        self.watch_path = watch_path
        self.observer.schedule(self.handler, watch_path, recursive=True)

    def start(self):
        self.observer.start()

    def stop(self):
        self.observer.stop()
        self.observer.join()
