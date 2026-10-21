"""End-to-end through the FastAPI app with an isolated data dir and
dry-run app control (see conftest.py)."""
from datetime import datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from api import main as m


@pytest.fixture()
def client(tmp_path):
    m.live_reset()  # also replaces the event bus, whose 2s duplicate filter is process-wide
    m._settings_cache["value"] = None
    m._state_store.update_settings({"capture_paused": False, "capture_paused_at": None, "capture_pauses": [], "paused_connectors": [], "exclusions": {"url_patterns": [], "path_patterns": [], "apps": [], "command_patterns": []}})
    with TestClient(m.app) as c:
        yield c


def ingest(c, minutes_ago, **kw):
    ts = (datetime.now() - timedelta(minutes=minutes_ago)).isoformat()
    return c.post("/live/ingest", json={"timestamp": ts, **kw}).json()


def seed(c, tmp_path):
    proj = tmp_path / "graphmemos-proj"
    proj.mkdir(exist_ok=True)
    (proj / "auth.py").write_text("x")
    ingest(c, 30, connector="vscode", event_type="file_changed", project="GraphMemOS", file_path="auth.py",
           summary="Changed auth.py", metadata={"abs_path": str(proj / "auth.py"), "workspace_folder": str(proj), "line": 3})
    ingest(c, 28, connector="terminal", event_type="command_run", project="GraphMemOS", summary="pytest",
           metadata={"cwd": str(proj), "exit_code": "1"})
    ingest(c, 25, connector="git", event_type="commit_created", project="GraphMemOS", summary="Git commit: Fix auth",
           source_id="sha1", metadata={"sha": "sha1", "changed_files": ["auth.py"], "branch": "main"})
    m._episode_service.update()


def test_health_and_config(client):
    h = client.get("/health").json()
    assert h["status"] == "ok" and h["port"] == 8765
    assert client.get("/config").json()["dry_run_actions"] is True


def test_ingest_idempotent_and_live_separate_from_demo(client):
    a = ingest(client, 1, connector="git", event_type="commit_created", project="p", summary="c", source_id="x1")
    b = ingest(client, 1, connector="git", event_type="commit_created", project="p", summary="c", source_id="x1")
    assert a["stored"] and b["duplicate"]
    client.post("/run-demo-session")
    live = client.get("/live/events").json()["events"]
    assert len(live) == 1 and all(e["project"] != "GraphMemOS-demo" for e in live)


def test_unknown_connector_and_foreign_origin_rejected(client):
    assert "error" in client.post("/live/ingest", json={"connector": "evil", "event_type": "x"}).json()
    r = client.post("/assistant/message", json={"text": "open vs code"}, headers={"Origin": "https://evil.example"})
    assert r.status_code == 403


def test_pause_and_exclusions(client):
    client.post("/connectors/terminal/pause")
    assert ingest(client, 1, connector="terminal", event_type="command_run", summary="ls")["reason"] == "paused"
    client.post("/connectors/terminal/resume")
    client.patch("/settings", json={"exclusions": {"url_patterns": ["*bank*"], "path_patterns": [], "apps": [], "command_patterns": []}})
    r = ingest(client, 1, connector="chrome", event_type="tab_opened", summary="Opened tab: Bank", metadata={"url": "https://mybank.com"})
    assert r["reason"] == "excluded"


def test_secrets_are_scrubbed(client):
    ingest(client, 1, connector="terminal", event_type="command_run", summary="export GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789")
    e = client.get("/live/events").json()["events"][0]
    assert "ghp_" not in e["summary"]


def test_connector_health_reflects_heartbeats(client):
    client.post("/connectors/heartbeat", json={"connector": "system", "status": "error", "error": "-1743 not allowed", "setup_required": True})
    c = {x["connector"]: x for x in client.get("/connectors").json()["connectors"]}
    assert c["system"]["state"] == "error" and c["system"]["setup_required"]
    assert c["calendar"]["state"] == "not_seen"


def test_voice_app_command(client):
    pre = client.post("/assistant/route", json={"text": "Open VS Code."}).json()
    assert pre["intent"]["name"] == "app.open" and pre["progress_speech"] == "Opening VS Code."
    r = client.post("/assistant/message", json={"text": "Open VS Code.", "source": "voice"}).json()
    assert r["intent"]["name"] == "app.open" and r["source"] == "voice"
    assert r["status"] == "dry_run" and "nothing was launched" in r["reply"]  # never claims success in dry run


def test_voice_and_text_questions_get_same_answer(client, tmp_path):
    seed(client, tmp_path)
    q = "What was I working on today?"
    v = client.post("/assistant/message", json={"text": q, "source": "voice"}).json()
    t = client.post("/assistant/message", json={"text": q, "source": "text"}).json()
    direct = client.post("/live/ask", json={"question": q}).json()
    assert v["reply"] == t["reply"] == direct["answer"]
    assert v["status"] == "answered" and v["citations"]


def test_follow_up_and_restore_flow(client, tmp_path):
    import control.app_control as ac
    orig = ac.allowed_roots
    ac.allowed_roots = lambda: [str(tmp_path.resolve())]
    try:
        seed(client, tmp_path)
        r1 = client.post("/assistant/message", json={"text": "What was I working on today?"}).json()
        cid = r1["conversation_id"]
        r2 = client.post("/assistant/message", json={"text": "Summarize that session", "conversation_id": cid}).json()
        assert r2["status"] == "answered" and r2["citations"][0]["episode_id"] == r1["citations"][0]["episode_id"]
        plan = client.post("/assistant/message", json={"text": "Restore my previous coding workspace", "conversation_id": cid}).json()
        assert plan["status"] == "needs_confirmation"
        assert any(s["step_id"] == "vscode_folder" and s["status"] == "ready" for s in plan["plan"]["steps"])
        done = client.post("/assistant/message", json={"text": "yes", "conversation_id": cid}).json()
        assert done["status"] == "dry_run"
        again = client.post("/assistant/message", json={"text": "yes", "conversation_id": cid}).json()
        assert again["status"] == "clarify"  # pending plan consumed
        nope = client.post("/assistant/message", json={"text": "open my payroll project", "conversation_id": cid}).json()
        assert nope["status"] == "no_data"  # unknown project is not substituted
    finally:
        ac.allowed_roots = orig


def test_unsupported_and_no_data(client):
    r = client.post("/assistant/message", json={"text": "delete my home folder"}).json()
    assert r["status"] == "unsupported"
    r = client.post("/assistant/message", json={"text": "What did I do last week?"}).json()
    assert r["status"] == "no_data"


def test_episode_detail_and_snapshot_api(client, tmp_path):
    seed(client, tmp_path)
    eps = client.get("/memory/episodes").json()["episodes"]
    d = client.get(f"/memory/episodes/{eps[0]['episode_id']}").json()
    assert d["explanation"]["start_reason"] and all(e["assignment"]["reason"] for e in d["events"])
    snaps = client.get("/workspace/snapshots").json()["snapshots"]
    assert snaps and snaps[0]["resources"]["vscode"]["folder"].endswith("graphmemos-proj")
    p = client.post("/workspace/restore/plan", json={"snapshot_id": snaps[0]["snapshot_id"]}).json()
    assert p["requires_confirmation"]


def test_privacy_delete(client, tmp_path):
    seed(client, tmp_path)
    r = client.post("/privacy/delete", json={"connector": "terminal"}).json()
    assert r["deleted_events"] == 1
    assert all(e["connector"] != "terminal" for e in client.get("/live/events").json()["events"])


def test_transcribe_rejects_empty_audio(client):
    r = client.post("/voice/transcribe", content=b"", headers={"Content-Type": "audio/webm"})
    assert r.status_code == 422 and r.json()["code"] == "empty"


def test_own_dashboard_tabs_are_not_recorded(client):
    r = ingest(client, 1, connector="brave", event_type="tab_opened", summary="Opened tab: Overview · GraphMemOS",
               metadata={"url": "http://127.0.0.1:8765/app#/overview"})
    assert r["stored"] is False and r["reason"] == "excluded"


def test_pause_stops_all_recording_until_resume(client):
    first = ingest(client, 1, connector="terminal", event_type="command", summary="ls before pause")
    assert first.get("stored") is not False

    st = client.post("/capture/pause").json()
    assert st["paused"] and st["paused_at"]
    for conn in ("terminal", "vscode", "chrome", "system"):
        r = ingest(client, 0, connector=conn, event_type="x", summary=f"{conn} while paused", source_id=f"p-{conn}")
        assert r == {"stored": False, "reason": "capture_paused"}
    assert client.get("/capture/status").json()["dropped_while_paused"] == 4
    assert client.post("/connectors/heartbeat", json={"connector": "terminal", "status": "ok"}).json()["paused"] is True
    assert all(c["state"] == "paused" for c in client.get("/connectors").json()["connectors"])
    # pausing twice keeps the original start time
    assert client.post("/capture/pause").json()["paused_at"] == st["paused_at"]

    assert client.post("/capture/resume").json() == {"paused": False, "paused_at": None, "dropped_while_paused": 0}
    after = ingest(client, 0, connector="terminal", event_type="command", summary="ls after resume")
    assert after.get("stored") is not False
    summaries = [e["summary"] for e in client.get("/live/events").json()["events"]]
    assert "ls before pause" in summaries and "ls after resume" in summaries
    assert not any("while paused" in s for s in summaries)


def test_voice_pause_and_resume_recording(client):
    r = client.post("/assistant/message", json={"text": "pause recording", "source": "voice"}).json()
    assert r["status"] == "success" and "paused" in r["reply"].lower()
    assert client.get("/capture/status").json()["paused"] is True
    again = client.post("/assistant/message", json={"text": "stop recording"}).json()
    assert "already paused" in again["reply"]
    r = client.post("/assistant/message", json={"text": "resume recording", "source": "voice"}).json()
    assert r["status"] == "success" and client.get("/capture/status").json()["paused"] is False
    # the finished pause is kept for episode formation
    pauses = m._settings().get("capture_pauses")
    assert pauses and pauses[-1]["start"] < pauses[-1]["end"]
