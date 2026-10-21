"""
GraphMemOS GitHub connector (live).

Polls your real GitHub account activity — pushes, PRs, issues, stars,
reviews, etc. — via the already-authenticated `gh` CLI, and posts each
new event to the local GraphMemOS API's /live/ingest endpoint. Only
events from after this script starts are reported.

Requires: `gh auth status` already logged in (this machine already is).

Usage:
    python3 integrations/github_watch.py

Stop with Ctrl+C.
"""
import json
import subprocess
import sys
import time
from datetime import datetime

from _client import API_URL, Heartbeat, post_event

POLL_SECONDS = 60



LAST_GH_ERROR = {"text": None}


def _gh_json(*args):
    try:
        result = subprocess.run(["gh", *args], capture_output=True, text=True, timeout=30)
    except FileNotFoundError:
        LAST_GH_ERROR["text"] = "gh CLI not installed (brew install gh)"
        return None
    except subprocess.TimeoutExpired:
        LAST_GH_ERROR["text"] = f"gh {' '.join(args)} timed out"
        return None
    if result.returncode != 0:
        LAST_GH_ERROR["text"] = result.stderr.strip() or f"gh exited {result.returncode}"
        print(f"gh {' '.join(args)} failed: {LAST_GH_ERROR['text']}", file=sys.stderr)
        return None
    LAST_GH_ERROR["text"] = None
    try:
        return json.loads(result.stdout)
    except ValueError:
        LAST_GH_ERROR["text"] = "gh returned non-JSON output"
        return None


def _local_iso(github_ts):
    """GitHub's created_at (UTC, ...Z) as naive local time, matching how
    every other connector's timestamps are stored."""
    try:
        return datetime.fromisoformat(github_ts.replace("Z", "+00:00")).astimezone().replace(tzinfo=None).isoformat()
    except (AttributeError, ValueError):
        return None


def _summarize(event):
    etype = event["type"]
    payload = event.get("payload", {})
    repo_full = event.get("repo", {}).get("name", "unknown/repo")
    repo = repo_full.split("/")[-1]

    if etype == "PushEvent":
        commits = payload.get("commits") or []
        count = payload.get("size") or payload.get("distinct_size") or len(commits)
        branch = (payload.get("ref") or "").rsplit("/", 1)[-1]
        head_short = (payload.get("head") or "")[:8]
        if commits:
            detail = commits[-1]["message"].splitlines()[0]
        elif count:
            detail = head_short
        else:
            # GitHub's events API doesn't always include a commit count or
            # list — report the resulting SHA instead of guessing "0 commits".
            return "push", f"Pushed to {repo}@{branch} ({head_short})"
        return "push", f"Pushed {count} commit(s) to {repo}@{branch}: {detail}"
    if etype == "PullRequestEvent":
        pr = payload.get("pull_request", {})
        action = payload.get("action", "updated")
        return "pull_request", f"{action.capitalize()} PR #{payload.get('number')} in {repo}: {pr.get('title', '')}"
    if etype == "PullRequestReviewEvent":
        review = payload.get("review", {})
        return "pull_request_review", f"Reviewed PR #{payload.get('pull_request', {}).get('number')} in {repo}: {review.get('state', '')}"
    if etype == "IssuesEvent":
        issue = payload.get("issue", {})
        action = payload.get("action", "updated")
        return "issues", f"{action.capitalize()} issue #{issue.get('number')} in {repo}: {issue.get('title', '')}"
    if etype == "IssueCommentEvent":
        issue = payload.get("issue", {})
        return "issue_comment", f"Commented on #{issue.get('number')} in {repo}: {issue.get('title', '')}".rstrip(": ")
    if etype == "CreateEvent":
        return "create", f"Created {payload.get('ref_type')} {payload.get('ref') or ''} in {repo}".strip()
    if etype == "DeleteEvent":
        return "delete", f"Deleted {payload.get('ref_type')} {payload.get('ref') or ''} in {repo}".strip()
    if etype == "WatchEvent":
        return "watch", f"Starred {repo}"
    if etype == "ForkEvent":
        return "fork", f"Forked {repo}"
    if etype == "ReleaseEvent":
        release = payload.get("release", {})
        return "release", f"Released {release.get('tag_name', '')} in {repo}"
    return etype.lower(), f"{etype} in {repo}"


def poll(login, seen_max_id):
    events = _gh_json("api", f"/users/{login}/events") or []
    # GitHub returns newest-first; ids are monotonically increasing strings.
    new_events = [e for e in events if int(e["id"]) > seen_max_id]
    new_events.sort(key=lambda e: int(e["id"]))  # oldest first

    for event in new_events:
        event_type, summary = _summarize(event)
        repo_full = event.get("repo", {}).get("name", "")
        payload = event.get("payload", {})
        item = payload.get("issue") or payload.get("pull_request") or {}
        print(f"[github] {summary}")
        metadata = {"repo": repo_full, "url": item.get("html_url") or (f"https://github.com/{repo_full}" if repo_full else None)}
        if item.get("number"):
            metadata["number"] = item["number"]
            metadata["title"] = item.get("title", "")
            metadata["kind"] = "pull_request" if "pull_request" in payload or item.get("pull_request") else "issue"
        if payload.get("ref"):
            metadata["ref"] = payload["ref"]
        post_event({
            "connector": "github",
            "event_type": event_type,
            "project": repo_full.split("/")[-1] if repo_full else "github",
            "summary": summary,
            "source_id": str(event["id"]),
            "timestamp": _local_iso(event.get("created_at")),
            "metadata": metadata,
        })

    if new_events:
        seen_max_id = max(int(e["id"]) for e in new_events)
    return seen_max_id


def main():
    heartbeat = Heartbeat("github", {"poll_seconds": POLL_SECONDS})
    user = _gh_json("api", "user")
    if not user:
        print("could not resolve GitHub login — is `gh auth status` logged in?")
        heartbeat.report("error", error=LAST_GH_ERROR["text"] or "gh auth status: not logged in",
                         setup_required=True, force=True)
        return
    login = user["login"]

    # Baseline: don't backfill existing history, only report events from here on.
    events = _gh_json("api", f"/users/{login}/events") or []
    seen_max_id = max((int(e["id"]) for e in events), default=0)

    print(f"watching GitHub activity for @{login}")
    print(f"posting new events to {API_URL}/live/ingest every {POLL_SECONDS}s — Ctrl+C to stop")
    heartbeat.details["login"] = login
    heartbeat.report("ok", force=True)
    try:
        while True:
            time.sleep(POLL_SECONDS)
            seen_max_id = poll(login, seen_max_id)
            if LAST_GH_ERROR["text"]:
                heartbeat.report("error", error=LAST_GH_ERROR["text"])
            else:
                heartbeat.report("ok")
    except KeyboardInterrupt:
        heartbeat.stopped()


if __name__ == "__main__":
    main()
