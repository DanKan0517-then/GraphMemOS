"""
Labeled synthetic connector streams for evaluating episode segmentation.

Every event is shaped exactly like what the real connectors in
integrations/ post to /live/ingest (same connector names, event types,
metadata keys), but these are built in memory only — they never touch
data/live_*.db, so they can't leak into personal history.

Each event carries a ground-truth `label` (which episode it should end
up in) or None for events where any placement — including exclusion as
noise — is acceptable (app switches to a lock screen, isolated noise).
"""
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import List, Optional

from collector.event_schema import Event

BASE = datetime(2026, 3, 2, 9, 0, 0)  # a fixed Monday morning, far from "now"


@dataclass
class Scenario:
    name: str
    description: str
    events: List[Event]
    labels: dict                      # event_id -> label or None
    expect_related: list = field(default_factory=list)  # (later_label, earlier_label, relation)
    expect_kinds: dict = field(default_factory=dict)    # label -> episode kind


class _Builder:
    def __init__(self, name, base=BASE):
        self.name = name
        self.base = base
        self.events = []
        self.labels = {}
        self.n = 0

    def add(self, minutes, connector, event_type, label, project="", file_path=None, summary="",
            metadata=None, event_id=None):
        self.n += 1
        e = Event(
            event_id=event_id or f"{self.name}-{self.n:03d}",
            timestamp=self.base + timedelta(minutes=minutes),
            connector=connector, event_type=event_type, project=project,
            file_path=file_path, summary=summary, metadata=dict(metadata or {}),
        )
        self.events.append(e)
        self.labels[e.event_id] = label
        return e

    # connector-shaped helpers ---------------------------------------
    def vscode_save(self, m, label, project, rel, abs_root="/Users/dev/code", lines="10-14"):
        return self.add(m, "vscode", "file_changed", label, project, rel, f"Changed {rel} (+3/-1)",
                        {"abs_path": f"{abs_root}/{project}/{rel}", "line": 12, "lines": lines,
                         "workspace_folder": f"{abs_root}/{project}", "diff": f"@@ -10,4 +10,5 @@\n+change in {rel}"})

    def vscode_open(self, m, label, project, rel, abs_root="/Users/dev/code"):
        return self.add(m, "vscode", "file_opened", label, project, rel, f"Opened {rel}",
                        {"abs_path": f"{abs_root}/{project}/{rel}", "line": 1,
                         "workspace_folder": f"{abs_root}/{project}"})

    def term(self, m, label, project, cmd, exit_code=0, cwd=None):
        return self.add(m, "terminal", "command_run", label, project, None, cmd,
                        {"cwd": cwd or f"/Users/dev/code/{project}", "exit_code": str(exit_code),
                         "repo_root": f"/Users/dev/code/{project}"})

    def commit(self, m, label, project, msg, files, sha, branch="main"):
        return self.add(m, "git", "commit_created", label, project, files[0], f"Git commit: {msg}",
                        {"sha": sha, "changed_files": files, "branch": branch,
                         "repo_root": f"/Users/dev/code/{project}"})

    def tab(self, m, label, url, title, project="", browser="chrome", tab_id=1, inferred=True):
        md = {"url": url, "title": title, "tab_id": tab_id}
        if project and inferred:
            md["project_source"] = "inferred"
        return self.add(m, browser, "tab_opened", label, project, None, f"Opened tab: {title}", md)

    def focus(self, m, label, app, title="", project=""):
        md = {"app": app, "window_title": title}
        if project:
            md["project_source"] = "inferred"
        return self.add(m, "system", "app_focused", label, project, None,
                        f"Switched to {app}" + (f": {title}" if title else ""), md)

    def meeting(self, m, label, title, minutes_long):
        start = self.base + timedelta(minutes=m)
        end = start + timedelta(minutes=minutes_long)
        return self.add(m, "calendar", "meeting_started", label, "", None, f"Meeting: {title} (Work)",
                        {"calendar": "Work", "title": title, "start": start.isoformat(), "end": end.isoformat()})

    def github(self, m, label, project, event_type, number, title, action="Opened", kind="issue"):
        noun = "PR" if kind == "pull_request" else "issue"
        return self.add(m, "github", event_type, label, project, None,
                        f"{action} {noun} #{number} in {project}: {title}",
                        {"repo": f"dev/{project}", "number": number, "title": title, "kind": kind,
                         "url": f"https://github.com/dev/{project}/issues/{number}"})

    def build(self, description, **kw):
        return Scenario(self.name, description, self.events, self.labels, **kw)


def scenario_continuous_coding():
    b = _Builder("s01")
    b.focus(0, "A", "Code", "auth.py — payments-api", "")
    b.vscode_open(1, "A", "payments-api", "auth.py")
    b.vscode_save(4, "A", "payments-api", "auth.py")
    b.term(6, "A", "payments-api", "pytest tests/test_auth.py", exit_code=1)
    b.vscode_save(9, "A", "payments-api", "auth.py")
    b.vscode_save(12, "A", "payments-api", "tokens.py")
    b.term(14, "A", "payments-api", "pytest tests/test_auth.py", exit_code=0)
    b.commit(16, "A", "payments-api", "Fix token expiry check", ["auth.py", "tokens.py"], "a1b2c3d4")
    return b.build("one coding session across VS Code, terminal and git")


def scenario_browser_research():
    b = _Builder("s02")
    b.vscode_open(0, "A", "payments-api", "auth.py")
    b.vscode_save(3, "A", "payments-api", "auth.py")
    b.focus(4, "A", "Google Chrome", "", "payments-api")
    b.tab(4.5, "A", "https://fastapi.tiangolo.com/tutorial/security/oauth2-jwt/", "OAuth2 with JWT - FastAPI", "payments-api")
    b.tab(7, "A", "https://stackoverflow.com/questions/1/jwt-expiry", "python - JWT token expiry - Stack Overflow", "payments-api")
    b.tab(13, "A", "https://pyjwt.readthedocs.io/en/stable/usage.html", "Usage Examples — PyJWT", "payments-api")
    b.focus(16, "A", "Code", "auth.py — payments-api")
    b.vscode_save(17, "A", "payments-api", "auth.py")
    b.term(19, "A", "payments-api", "pytest", exit_code=0)
    return b.build("documentation research in the browser during the same coding task")


def scenario_repo_switch():
    b = _Builder("s03")
    b.vscode_save(0, "A", "payments-api", "auth.py")
    b.term(3, "A", "payments-api", "pytest", exit_code=0)
    b.vscode_save(6, "A", "payments-api", "models.py")
    b.commit(9, "A", "payments-api", "Add refresh token model", ["models.py"], "b1")
    b.focus(11, "B", "Code", "index.tsx — marketing-site")
    b.vscode_open(12, "B", "marketing-site", "index.tsx")
    b.vscode_save(15, "B", "marketing-site", "index.tsx")
    b.term(17, "B", "marketing-site", "npm run build", exit_code=0)
    b.vscode_save(20, "B", "marketing-site", "hero.css")
    return b.build("switching from one repository to another")


def scenario_meeting_during_work():
    b = _Builder("s04")
    b.vscode_save(0, "A", "payments-api", "auth.py")
    b.term(4, "A", "payments-api", "pytest", exit_code=1)
    b.vscode_save(8, "A", "payments-api", "auth.py")
    b.meeting(20, "M", "Quarterly planning", 30)
    b.focus(21, "M", "zoom.us", "Zoom Meeting")
    b.tab(25, "M", "https://docs.google.com/presentation/d/xyz", "Q3 planning deck - Google Slides")
    b.focus(40, "M", "zoom.us", "Zoom Meeting")
    b.vscode_save(52, "A", "payments-api", "auth.py")
    b.term(54, "A", "payments-api", "pytest", exit_code=0)
    return b.build("an unrelated meeting in the middle of a coding session",
                   expect_kinds={"M": "meeting", "A": "work"})


def scenario_short_break():
    b = _Builder("s05")
    b.vscode_save(0, "A", "payments-api", "auth.py")
    b.term(5, "A", "payments-api", "pytest", exit_code=1)
    b.vscode_save(10, "A", "payments-api", "auth.py")
    b.focus(11, None, "loginwindow", "")
    b.focus(18, "A", "Code", "auth.py — payments-api")
    b.vscode_save(19, "A", "payments-api", "auth.py")
    b.term(21, "A", "payments-api", "pytest", exit_code=0)
    return b.build("a 7-minute screen-lock break inside one task")


def scenario_long_inactivity():
    b = _Builder("s06")
    b.vscode_save(0, "A", "payments-api", "auth.py")
    b.term(4, "A", "payments-api", "pytest", exit_code=0)
    b.vscode_save(9, "A", "payments-api", "auth.py")
    b.vscode_save(130, "B", "payments-api", "billing.py")
    b.term(133, "B", "payments-api", "pytest tests/test_billing.py", exit_code=0)
    return b.build("two stretches of work separated by two hours of inactivity")


def scenario_duplicates_out_of_order():
    b = _Builder("s07")
    e1 = b.vscode_save(0, "A", "payments-api", "auth.py")
    b.term(3, "A", "payments-api", "pytest", exit_code=1)
    b.vscode_save(6, "A", "payments-api", "auth.py")
    c = b.commit(8, "A", "payments-api", "Fix auth", ["auth.py"], "c0ffee12")
    # the same commit re-posted by a restarted watcher (same stable id)
    dup = Event(event_id=c.event_id, timestamp=c.timestamp, connector=c.connector, event_type=c.event_type,
                project=c.project, file_path=c.file_path, summary=c.summary, metadata=dict(c.metadata))
    b.events.append(dup)
    # a flaky double-fire 1s later with a fresh id (dropping it is correct)
    b.add(8 + 1 / 60, "git", "commit_created", None, "payments-api", "auth.py", c.summary, dict(c.metadata))
    # an earlier event delivered last
    late = b.vscode_open(-2, "A", "payments-api", "auth.py")
    b.events.reverse()  # arrive out of order
    return b.build("duplicate and out-of-order delivery of one session")


def scenario_concurrent_projects():
    b = _Builder("s08")
    for i in range(8):
        m = i * 4
        b.vscode_save(m, "X", "payments-api", "auth.py" if i % 2 else "tokens.py")
        b.term(m + 2, "Y", "infra-scripts", f"terraform plan -target=module.db{i}", exit_code=0)
    return b.build("two projects worked on in alternation within one half-hour")


def scenario_app_restart():
    b = _Builder("s09")
    b.vscode_open(0, "A", "payments-api", "auth.py")
    b.vscode_save(5, "A", "payments-api", "auth.py")
    b.term(9, "A", "payments-api", "pytest", exit_code=1)
    b.focus(12, "A", "Finder", "")
    b.focus(16, "A", "Code", "Welcome — payments-api")
    b.vscode_open(16.5, "A", "payments-api", "auth.py")
    b.vscode_save(20, "A", "payments-api", "auth.py")
    b.term(23, "A", "payments-api", "pytest", exit_code=0)
    return b.build("VS Code restarted mid-session (4-minute gap, re-opened files)")


def scenario_follow_up():
    b = _Builder("s10")
    b.vscode_save(0, "A", "payments-api", "auth.py")
    b.term(5, "A", "payments-api", "pytest", exit_code=0)
    b.commit(8, "A", "payments-api", "Add login rate limiting", ["auth.py", "limits.py"], "d1", branch="feature/rate-limit")
    b.vscode_save(60 * 22, "B", "payments-api", "limits.py")
    b.term(60 * 22 + 3, "B", "payments-api", "pytest tests/test_limits.py", exit_code=0)
    b.commit(60 * 22 + 6, "B", "payments-api", "Tune rate limit window", ["limits.py"], "d2", branch="feature/rate-limit")
    return b.build("next-day follow-up on the same files: linked, not merged",
                   expect_related=[("B", "A", "follow_up_of")])


def scenario_multiple_issues():
    b = _Builder("s11")
    b.github(0, "A", "payments-api", "issues", 41, "Tokens never expire")
    b.vscode_save(3, "A", "payments-api", "auth.py")
    b.github(6, "A", "payments-api", "issue_comment", 42, "Refresh endpoint returns 500", action="Commented on")
    b.vscode_save(9, "A", "payments-api", "refresh.py")
    b.term(12, "A", "payments-api", "pytest", exit_code=0)
    b.commit(14, "A", "payments-api", "Expire tokens and fix refresh (#41, #42)", ["auth.py", "refresh.py"], "e1")
    b.github(16, "A", "payments-api", "push", 0, "", action="Pushed")
    return b.build("one session touching two related GitHub issues")


def scenario_missing_metadata():
    b = _Builder("s12")
    b.vscode_save(0, "A", "payments-api", "auth.py")
    b.add(1, "terminal", "command_run", "A", "", None, "", {})                 # empty everything
    b.add(2, "system", "app_focused", "A", "", None, "", {})                   # no app name
    b.add(3, "chrome", "tab_opened", "A", "", None, "Opened tab: ", {"tab_id": None})
    b.add(4, "vscode", "file_changed", "A", "payments-api", None, "Changed (unknown)", {})
    b.add(5, "filesystem", "file_modified", "A", "", "notes.txt", "Changed notes.txt", {"weird": [1, 2]})
    b.vscode_save(7, "A", "payments-api", "auth.py")
    return b.build("events with missing or malformed metadata mixed into a session")


def scenario_commit_closes_task():
    b = _Builder("s13")
    b.vscode_save(0, "A", "payments-api", "auth.py")
    b.term(3, "A", "payments-api", "pytest", exit_code=0)
    b.commit(5, "A", "payments-api", "Fix auth", ["auth.py"], "f1")
    b.vscode_save(20, "B", "payments-api", "README.md")
    b.vscode_save(24, "B", "payments-api", "docs/setup.md")
    return b.build("a commit closes a task; 15 min later unrelated files in the same repo")


def scenario_noise_only():
    b = _Builder("s14")
    b.focus(0, None, "WhatsApp", "")
    b.focus(300, None, "Spotify", "")
    b.focus(600, None, "Dock", "")
    return b.build("isolated app switches hours apart — no task at all")


SCENARIOS = [
    scenario_continuous_coding, scenario_browser_research, scenario_repo_switch,
    scenario_meeting_during_work, scenario_short_break, scenario_long_inactivity,
    scenario_duplicates_out_of_order, scenario_concurrent_projects, scenario_app_restart,
    scenario_follow_up, scenario_multiple_issues, scenario_missing_metadata,
    scenario_commit_closes_task, scenario_noise_only,
]


def all_scenarios():
    return [fn() for fn in SCENARIOS]


# ---------------------------------------------------------------------------
# Metrics
# ---------------------------------------------------------------------------

def evaluate(scenario: Scenario, episodes) -> dict:
    """Segmentation quality against ground truth.

    - incorrect_merges: predicted episodes holding events of >1 true
      episode (counted per extra label merged in)
    - fragmentation: extra predicted episodes a true episode is split
      across (0 = each true episode is one predicted episode)
    - duplicate_episodes: predicted episodes with identical event sets,
      plus events assigned to more than one episode
    - coverage: share of labeled events that ended up in an episode
    - boundary_accuracy: share of true episodes whose first and last
      event are exactly the first/last event of their predicted episode
    - pairwise precision/recall/F1 over "same episode" event pairs
    """
    labels = scenario.labels
    assign = {}
    dup_events = 0
    sets = []
    for ep in episodes:
        ids = {e.event_id for e in ep.events}
        sets.append(frozenset(ids))
        for i in ids:
            if i in assign and assign[i] != ep.episode_id:
                dup_events += 1
            assign[i] = ep.episode_id
    duplicate_eps = len(sets) - len(set(sets))

    labeled = {i: l for i, l in labels.items() if l is not None}
    covered = sum(1 for i in labeled if i in assign)

    by_pred = {}
    for i, l in labeled.items():
        if i in assign:
            by_pred.setdefault(assign[i], set()).add(l)
    incorrect_merges = sum(len(ls) - 1 for ls in by_pred.values())

    by_label = {}
    for i, l in labeled.items():
        if i in assign:
            by_label.setdefault(l, set()).add(assign[i])
    fragmentation = sum(len(ps) - 1 for ps in by_label.values())

    ep_by_id = {ep.episode_id: ep for ep in episodes}
    events_by_id = {}
    for e in scenario.events:
        events_by_id.setdefault(e.event_id, e)
    boundary_ok = 0
    for label in set(labeled.values()):
        ids = [i for i, l in labeled.items() if l == label]
        evs = sorted((events_by_id[i] for i in ids), key=lambda e: (e.timestamp, e.event_id))
        preds = by_label.get(label, set())
        if len(preds) != 1:
            continue
        ep = ep_by_id[next(iter(preds))]
        labeled_in_ep = [e for e in ep.events if labeled.get(e.event_id) is not None]
        if labeled_in_ep and labeled_in_ep[0].event_id == evs[0].event_id \
                and labeled_in_ep[-1].event_id == evs[-1].event_id:
            boundary_ok += 1
    n_labels = len(set(labeled.values()))

    ids = sorted(labeled)
    tp = fp = fn = 0
    for a_i in range(len(ids)):
        for b_i in range(a_i + 1, len(ids)):
            a, b = ids[a_i], ids[b_i]
            truth = labeled[a] == labeled[b]
            pred = a in assign and b in assign and assign[a] == assign[b]
            tp += truth and pred
            fp += (not truth) and pred
            fn += truth and not pred
    precision = tp / (tp + fp) if tp + fp else 1.0
    recall = tp / (tp + fn) if tp + fn else 1.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0

    return {
        "scenario": scenario.name,
        "true_episodes": n_labels,
        "predicted_episodes": len(episodes),
        "incorrect_merges": incorrect_merges,
        "fragmentation": fragmentation,
        "duplicate_episodes": duplicate_eps + dup_events,
        "coverage": round(covered / len(labeled), 3) if labeled else 1.0,
        "boundary_accuracy": round(boundary_ok / n_labels, 3) if n_labels else 1.0,
        "pair_precision": round(precision, 3),
        "pair_recall": round(recall, 3),
        "pair_f1": round(f1, 3),
    }


def label_to_episode(scenario: Scenario, episodes):
    """Majority predicted episode for each true label."""
    out = {}
    for label in {l for l in scenario.labels.values() if l}:
        counts = {}
        for ep in episodes:
            n = sum(1 for e in ep.events if scenario.labels.get(e.event_id) == label)
            if n:
                counts[ep.episode_id] = n
        if counts:
            best = max(counts, key=counts.get)
            out[label] = next(ep for ep in episodes if ep.episode_id == best)
    return out
