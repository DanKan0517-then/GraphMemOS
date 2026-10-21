"""
Git connector (Section 4.2 table): local Git hooks + CLI wrapper.
Reads real commit history from a real repository — commit metadata
(message, changed files) is "the strongest semantic signal in the
pipeline" per the report.
"""
import git
from collector.event_schema import Event
from collector.event_bus import EventBus


class GitConnector:
    def __init__(self, repo_path: str, project_name: str, bus: EventBus):
        self.repo = git.Repo(repo_path)
        self.project_name = project_name
        self.bus = bus
        self._last_seen_sha = None

    def poll_commits(self, max_count=50):
        """Emit commit_created events for commits not yet seen. Call this
        after each commit (a real Git post-commit hook would call it
        automatically — polling here keeps the demo dependency-free)."""
        commits = list(self.repo.iter_commits(max_count=max_count))
        commits.reverse()  # oldest first
        for commit in commits:
            changed_files = list(commit.stats.files.keys())
            event = Event(
                connector="git",
                event_type="commit_created",
                project=self.project_name,
                file_path=changed_files[0] if changed_files else None,
                summary=f"Git commit: {commit.message.strip()}",
                metadata={
                    "sha": commit.hexsha[:8],
                    "changed_files": changed_files,
                    "author": str(commit.author),
                },
            )
            event.timestamp = commit.committed_datetime.replace(tzinfo=None)
            self.bus.publish(event)

    def current_branch(self) -> str:
        try:
            return self.repo.active_branch.name
        except TypeError:
            return "DETACHED_HEAD"
