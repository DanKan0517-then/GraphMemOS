import os
from datetime import timedelta

from collector.event_schema import Event
from control.app_control import AppController, DryRunExecutor
from evaluation.segmentation_fixtures import BASE
from memory.episode_segmentation import MemoryFormationEngine
from storage.state_store import StateStore
from storage.timeline_store import TimelineStore
from workspace import restore
from workspace.snapshots import SnapshotManager, build_snapshot


def _events(root):
    proj = root / "payments-api"
    proj.mkdir()
    (proj / ".git").mkdir()
    (proj / "auth.py").write_text("x")
    mk = lambda m, **kw: Event(timestamp=BASE + timedelta(minutes=m), **kw)
    return [
        mk(0, connector="vscode", event_type="file_changed", project="payments-api", file_path="auth.py",
           summary="Changed auth.py", metadata={"abs_path": str(proj / "auth.py"), "line": 12, "workspace_folder": str(proj)}),
        mk(2, connector="terminal", event_type="command_run", project="payments-api", summary="pytest",
           metadata={"cwd": str(proj), "exit_code": "0"}),
        mk(3, connector="chrome", event_type="tab_opened", project="payments-api", summary="Opened tab: JWT docs",
           metadata={"url": "https://pyjwt.readthedocs.io/", "tab_id": 7, "project_source": "inferred"}),
        mk(4, connector="git", event_type="commit_created", project="payments-api", file_path="auth.py",
           summary="Git commit: Fix auth", metadata={"sha": "abc", "branch": "feature/x", "changed_files": ["auth.py"]}),
    ], proj


def test_snapshot_content_and_restore_plan(tmp_path):
    events, proj = _events(tmp_path)
    ep = MemoryFormationEngine().segment(events)[0]
    snap = build_snapshot(ep, events)
    r = snap["resources"]
    assert r["vscode"]["folder"] == str(proj)
    assert r["vscode"]["files"][0]["line"] == 12
    assert r["terminal"]["cwd"] == str(proj)
    assert r["browser"]["chrome"][0]["url"] == "https://pyjwt.readthedocs.io/"
    assert r["git"]["branch"] == "feature/x"

    ctl = AppController(executor=DryRunExecutor())
    import control.app_control as ac
    orig = ac.allowed_roots
    ac.allowed_roots = lambda: [str(tmp_path.resolve())]
    try:
        p = restore.plan(snap, ctl)
        status = {s["step_id"]: s["status"] for s in p["steps"]}
        assert status["vscode_folder"] == "ready" and status["terminal"] == "ready"
        assert status["git_branch"] == "info"
        os.remove(proj / "auth.py")                    # file vanished since capture
        p = restore.plan(snap, ctl)
        assert {s["step_id"]: s["status"] for s in p["steps"]}["vscode_file_0"] == "missing"
        out = restore.execute(snap, [s["step_id"] for s in p["steps"]], ctl)
        by = {r["step_id"]: r for r in out["results"]}
        assert by["vscode_file_0"]["status"] == "skipped"   # missing never executed
        assert by["vscode_folder"]["status"] == "dry_run"   # dry run never reported as success
        assert "git_branch" not in by                       # branch never checked out
        assert out["status"] == "dry_run"
    finally:
        ac.allowed_roots = orig


def test_missing_folder_is_not_substituted(tmp_path):
    events, proj = _events(tmp_path)
    ep = MemoryFormationEngine().segment(events)[0]
    snap = build_snapshot(ep, events)
    snap["resources"]["vscode"]["folder"] = str(tmp_path / "gone")
    p = restore.plan(snap, AppController(executor=DryRunExecutor()))
    step = next(s for s in p["steps"] if s["step_id"] == "vscode_folder")
    assert step["status"] == "missing" and step["target"] == str(tmp_path / "gone")


def test_snapshots_persist_and_version_across_restart(tmp_path):
    events, proj = _events(tmp_path)
    db = str(tmp_path / "state.db")
    tl = TimelineStore(str(tmp_path / "tl.db"))
    tl.insert_many(events)
    eps = MemoryFormationEngine().segment(events)
    mgr = SnapshotManager(StateStore(db), tl)
    assert mgr.sync(eps) == 1
    assert mgr.sync(eps) == 0                       # unchanged content: no new version
    manual = mgr.capture(eps[0])
    # "restart": new store objects over the same file
    mgr2 = SnapshotManager(StateStore(db), TimelineStore(str(tmp_path / "tl.db")))
    snaps = mgr2.list({eps[0].episode_id})
    assert {s["source"] for s in snaps} == {"auto", "manual"}
    assert mgr2.for_episode(eps[0].episode_id)["resources"]["vscode"]["folder"] == str(proj)
    assert StateStore(db).get_snapshot(manual["snapshot_id"])["version"] == 1
