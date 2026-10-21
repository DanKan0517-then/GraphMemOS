"""Behaviour when GraphMemOS runs in Docker (no desktop to control)."""
import importlib

from core import config
from control.app_control import AppController, UnavailableExecutor


def test_container_paths_are_reported_as_host_paths():
    win = ("/workspace", "C:\\Users\\ana\\code")
    assert config.to_host_path("/workspace/shop/src/app.py", win) == "C:\\Users\\ana\\code\\shop\\src\\app.py"
    assert config.to_host_path("/workspace", win) == "C:\\Users\\ana\\code"
    assert config.to_host_path("/workspaces/other", win) == "/workspaces/other"
    mac = ("/workspace", "/Users/ana/code")
    assert config.to_host_path("/workspace/shop/a.py", mac) == "/Users/ana/code/shop/a.py"


def test_path_map_parsing(monkeypatch):
    monkeypatch.setenv("GRAPHMEMOS_PATH_MAP", "/workspace=C:\\Users\\ana\\code\\")
    assert config.path_map() == ("/workspace", "C:\\Users\\ana\\code")
    monkeypatch.setenv("GRAPHMEMOS_PATH_MAP", "nonsense")
    assert config.path_map() is None


def test_client_rewrites_paths_in_events(monkeypatch):
    import sys, os
    sys.path.insert(0, os.path.join(config.REPO_ROOT, "integrations"))
    import _client
    monkeypatch.setattr(_client, "_PATH_MAP", ("/workspace", "/Users/ana/code"))
    sent = {}
    monkeypatch.setattr(_client, "_request", lambda path, payload, timeout=2: sent.update(payload) or {})
    _client.post_event({"file_path": "/workspace/shop/a.py",
                        "metadata": {"repo_root": "/workspace/shop", "changed_files": ["a.py"], "n": 3}})
    assert sent["file_path"] == "/Users/ana/code/shop/a.py"
    assert sent["metadata"] == {"repo_root": "/Users/ana/code/shop", "changed_files": ["a.py"], "n": 3}


def test_only_folder_watchers_are_managed_in_the_container(monkeypatch):
    import control.connector_manager as cm
    monkeypatch.setenv("GRAPHMEMOS_CONTAINER", "1")
    try:
        importlib.reload(cm)
        assert set(cm.MANAGED) == {"filesystem", "git"}
        assert cm.MANAGED["git"]["args"] == ["--discover", "--root", "/workspace"]
    finally:
        monkeypatch.delenv("GRAPHMEMOS_CONTAINER")
        importlib.reload(cm)
    assert "system" in cm.MANAGED


def test_no_desktop_actions_are_refused_cleanly():
    from assistant.service import AssistantService

    class State:
        def get_context(self, cid): return {}
        def set_context(self, cid, ctx): pass
        def turns(self, cid, limit=6): return []
        def add_turn(self, *a, **k): return "t"
        def list_snapshots(self, limit=20): return []

    ctl = AppController(executor=UnavailableExecutor())
    assert not ctl.available
    svc = AssistantService(state=State(), episode_service=type("E", (), {"episodes": [], "breaks": []})(),
                           engine_factory=None, controller=ctl, snapshots=None, ui=object())
    assert svc.agent is None                       # no planner without a desktop
    for text in ("open chrome", "open vs code and type import numpy", "click the alex profile",
                 "create a folder called x", "open a new python file in vs code"):
        r = svc.handle(text)
        assert r["status"] == "unsupported" and "Docker" in r["reply"], (text, r)
    r = svc.handle("search what is a car")
    assert r["client_action"] == "open_url" and r["url"].startswith("https://www.google.com/search?q=what+is+a+car")
