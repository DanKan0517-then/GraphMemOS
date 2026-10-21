"""
Shared event schema — every connector (VS Code, Chrome, Git, Filesystem)
normalises its raw signal into this shape before it hits the event bus.
Matches Section 4.2 of the Review I report.
"""
from dataclasses import dataclass, field, asdict
from datetime import datetime
from typing import Optional
import hashlib
import uuid


def stable_event_id(connector: str, source_id: str) -> str:
    """Deterministic identity for events whose source has one (a commit
    SHA, a GitHub event id, a shell history entry). Re-ingesting the same
    source event — after a watcher restart, a retry — yields the same id,
    so the timeline's primary key makes ingestion idempotent."""
    digest = hashlib.sha1(f"{connector}|{source_id}".encode("utf-8")).hexdigest()
    return f"s{digest[:15]}"


def random_event_id() -> str:
    return uuid.uuid4().hex[:12]


@dataclass
class Event:
    event_id: str = field(default_factory=random_event_id)
    timestamp: datetime = field(default_factory=datetime.now)
    connector: str = ""          # "vscode" | "chrome" | "git" | "filesystem"
    event_type: str = ""         # e.g. "file_opened", "commit_created"
    project: str = ""            # project/repo name, used for Project Similarity
    file_path: Optional[str] = None
    summary: str = ""            # short semantic description, used for embeddings
    metadata: dict = field(default_factory=dict)

    def to_dict(self):
        d = asdict(self)
        d["timestamp"] = self.timestamp.isoformat()
        return d
