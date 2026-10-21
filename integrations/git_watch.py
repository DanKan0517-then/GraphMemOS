"""
GraphMemOS git connector (live).

Polls real local git repositories for new commits and posts each one
to the local GraphMemOS API's /live/ingest endpoint. Only commits made
after this script starts are reported — existing history isn't
backfilled.

Usage:
    python3 integrations/git_watch.py ~/code/some-repo ~/code/another-repo
    python3 integrations/git_watch.py --discover      # every repo under your home folder

--discover finds repos under ~ (and /Volumes) up to DISCOVER_DEPTH levels
deep, skipping ~/Library, hidden folders and dependency folders, and
rescans every RESCAN_SECONDS so a repo you clone later is picked up
without restarting.

Stop with Ctrl+C.
"""
import argparse
import os
import time

import git

from _client import API_URL, Heartbeat, post_event

POLL_SECONDS = 5
RESCAN_SECONDS = 300
DISCOVER_DEPTH = 5
SKIP_DIRS = {"Library", "node_modules", ".Trash", "Applications", "Pictures", "Music", "Movies",
             "site-packages", "venv", ".venv", "__pycache__", "build", "dist", "target",
             "_sandbox_repo"}  # the scripted demo commits there — never live activity


def discover_repos(roots=None, depth=DISCOVER_DEPTH):
    """Git repos under the given roots (default: home), without descending
    into a repo once found (submodules/vendored repos stay out)."""
    roots = roots or [os.path.expanduser("~")]
    found = []
    for root in roots:
        base_depth = root.rstrip("/").count("/")
        for dirpath, dirnames, _ in os.walk(root):
            if ".git" in dirnames:
                found.append(dirpath)
                dirnames[:] = []
                continue
            if dirpath.count("/") - base_depth >= depth:
                dirnames[:] = []
                continue
            dirnames[:] = [d for d in dirnames if not d.startswith(".") and d not in SKIP_DIRS]
    return sorted(found)


def _head_sha(repo):
    try:
        return repo.head.commit.hexsha
    except ValueError:
        return None  # repo has no commits yet


def _current_branch(repo):
    try:
        return repo.active_branch.name
    except TypeError:
        return "DETACHED_HEAD"


def check(repo_path, project_name, baselines, branches):
    repo = git.Repo(repo_path)

    # Branch checkouts are real activity too, and Workspace Restoration
    # needs to know which branch you were on — report it independent of
    # whether a commit happened, so a plain `git checkout` still shows up.
    branch = _current_branch(repo)
    if branches.get(repo_path) not in (None, branch):
        print(f"[git] {project_name}: checked out {branch}")
        post_event({
            "connector": "git",
            "event_type": "branch_switched",
            "project": project_name,
            "summary": f"Checked out branch {branch}",
            "metadata": {"branch": branch, "repo_root": repo_path},
        })
    branches[repo_path] = branch

    head = _head_sha(repo)
    if head is None:
        return

    baseline = baselines.get(repo_path)
    if baseline is None:
        baselines[repo_path] = head  # first sight of this repo: don't backfill
        return
    if baseline == head:
        return

    commits = list(repo.iter_commits(f"{baseline}..{head}"))
    commits.reverse()  # oldest first
    for commit in commits:
        changed_files = list(commit.stats.files.keys())
        print(f"[git] {project_name}: {commit.hexsha[:8]} {commit.summary}")
        post_event({
            "connector": "git",
            "event_type": "commit_created",
            "project": project_name,
            "file_path": changed_files[0] if changed_files else None,
            "summary": f"Git commit: {commit.message.strip()}",
            # The SHA is a natural stable identity: a restarted watcher that
            # re-reports a commit is deduplicated server-side.
            "source_id": commit.hexsha,
            # Commit time, not "when the watcher noticed it".
            "timestamp": commit.committed_datetime.astimezone().replace(tzinfo=None).isoformat(),
            "metadata": {
                "sha": commit.hexsha[:8],
                "changed_files": changed_files,
                "author": str(commit.author),
                "branch": branch,
                "repo_root": repo_path,
            },
        })
    baselines[repo_path] = head


def _valid(paths):
    out = []
    for p in paths:
        try:
            git.Repo(p)
            out.append(p)
        except (git.InvalidGitRepositoryError, git.NoSuchPathError):
            print(f"skipping {p}: not a git repo")
    return out


def main():
    parser = argparse.ArgumentParser(description="Watch git repos for new commits and branch switches.")
    parser.add_argument("paths", nargs="*")
    parser.add_argument("--discover", action="store_true", help="find repos under your home folder automatically")
    parser.add_argument("--root", action="append", default=[], metavar="DIR",
                        help="with --discover: search here instead of your home folder (repeatable)")
    args = parser.parse_args()
    explicit = [os.path.abspath(os.path.expanduser(p)) for p in args.paths]
    if not explicit and not args.discover:
        explicit = [os.getcwd()]

    def current_repos():
        roots = [os.path.abspath(os.path.expanduser(r)) for r in args.root] or None
        return sorted(set(_valid(explicit) + (discover_repos(roots) if args.discover else [])))

    baselines = {}
    branches = {}
    valid = []

    def adopt(repos):
        for p in repos:
            if p in valid:
                continue
            try:
                check(p, os.path.basename(p.rstrip("/")) or p, baselines, branches)  # baseline, no backfill
            except (git.GitError, OSError, ValueError) as exc:
                print(f"skipping {p}: {exc}")
                continue
            valid.append(p)
            print(f"watching {p}  (branch={branches.get(p)})")

    adopt(current_repos())
    if not valid and not args.discover:
        print("no valid git repos to watch")
        return

    print(f"posting new commits to {API_URL}/live/ingest every {POLL_SECONDS}s — Ctrl+C to stop")
    heartbeat = Heartbeat("git", {"repos": len(valid), "discover": args.discover})
    heartbeat.report("ok", force=True)
    last_scan = time.monotonic()
    try:
        while True:
            time.sleep(POLL_SECONDS)
            if args.discover and time.monotonic() - last_scan > RESCAN_SECONDS:
                adopt(current_repos())
                heartbeat.details["repos"] = len(valid)
                last_scan = time.monotonic()
            errors = []
            for p in valid:
                project_name = os.path.basename(p.rstrip("/")) or p
                try:
                    check(p, project_name, baselines, branches)
                except (git.GitError, OSError, ValueError) as exc:
                    errors.append(f"{p}: {exc}")
            if errors:
                heartbeat.report("error", error="; ".join(errors)[:500])
            else:
                heartbeat.report("ok")
    except KeyboardInterrupt:
        heartbeat.stopped()


if __name__ == "__main__":
    main()
