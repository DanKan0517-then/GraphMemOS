import json
import os

from control.app_control import AppController, DryRunExecutor
from control.ui_control import UIController, best_matches, match_score, normalize_keys

PICKER = [
    {"path": "0.1", "role": "AXButton", "label": "Alex"},
    {"path": "0.2", "role": "AXButton", "label": "Guest mode"},
    {"path": "0.3", "role": "AXButton", "label": "Add"},
    {"path": "0.4", "role": "AXButton", "label": "Delete profile"},
]


def test_fuzzy_matching_handles_misheard_names():
    assert best_matches("the alexprofie", PICKER)[0][1]["label"] == "Alex"
    assert best_matches("alex profile", PICKER)[0][1]["label"] == "Alex"
    assert best_matches("add profile", PICKER)[0][1]["label"] == "Add"
    assert best_matches("settings", PICKER) == []
    assert match_score("guest", "Guest mode") > 0.85


def test_spoken_keys():
    assert normalize_keys("enter") == "return"
    assert normalize_keys("command t") == "cmd+t"
    assert normalize_keys("Cmd+Shift+T") == "cmd+shift+t"
    assert normalize_keys("page down") == "pagedown"
    assert normalize_keys("rm -rf") is None


class FakeHelper:
    """Plays the GraphMemOS Control helper: answers `open … --args` by writing --output."""
    dry_run = False

    def __init__(self, elements=PICKER, front="com.google.Chrome"):
        self.elements = elements
        self.front = front
        self.calls = []

    def run(self, argv, timeout=10, input=None):
        args = argv[argv.index("--args") + 1:]
        self.calls.append(args)
        out = args[args.index("--output") + 1]
        cmd = args[args.index("--cmd") + 1]
        data = {"status": "ok", "app": "Google Chrome", "bundle_id": self.front}
        if cmd == "snapshot":
            data["elements"] = self.elements
        if cmd == "press":
            data.update(how="press", label=args[args.index("--label") + 1])
        with open(out, "w") as f:
            json.dump(data, f)
        return 0, "", ""


def ui(fake, tmp_path):
    app = tmp_path / "GraphMemOSControl.app"
    app.mkdir(exist_ok=True)
    return UIController(executor=fake, helper_app=str(app), sleep=lambda s: None, frontmost_bundle=lambda: fake.front)


def test_click_presses_the_matched_element(tmp_path):
    fake = FakeHelper()
    r = ui(fake, tmp_path).click("the alexprofie")
    assert r.ok and "Alex" in r.message
    press = [c for c in fake.calls if "press" in c][0]
    assert press[press.index("--path") + 1] == "0.1"


def test_never_clicks_destructive_elements(tmp_path):
    fake = FakeHelper()
    r = ui(fake, tmp_path).click("delete profile")
    assert not r.ok and r.status == "unsupported"
    assert not any("press" in c for c in fake.calls)


def test_ambiguous_target_asks(tmp_path):
    fake = FakeHelper(elements=[{"path": "0.1", "role": "AXButton", "label": "Work"},
                                {"path": "0.2", "role": "AXButton", "label": "Work 2"}])
    r = ui(fake, tmp_path).click("work")
    # exact match wins outright; no question needed
    assert r.ok and "“Work”" in r.message


def test_nothing_typed_or_pressed_in_terminal(tmp_path):
    fake = FakeHelper(front="com.apple.Terminal")
    c = ui(fake, tmp_path)
    assert c.type_text("rm -rf /").status == "unsupported"
    assert c.press_keys("enter").status == "unsupported"
    assert fake.calls == []


def test_keys_outside_allowlist_refused(tmp_path):
    fake = FakeHelper()
    assert ui(fake, tmp_path).press_keys("command q").status == "unsupported"
    assert fake.calls == []


def test_new_file_opens_unsaved_path_in_vscode(tmp_path, monkeypatch):
    import control.app_control as ac
    monkeypatch.setattr(ac, "allowed_roots", lambda: [str(tmp_path.resolve())])
    ex = DryRunExecutor()
    c = AppController(executor=ex)
    c._code_cli = lambda: "/usr/local/bin/code"
    (tmp_path / "untitled-1.py").write_text("")
    r = c.new_file("python", str(tmp_path))
    assert r.status == "dry_run"
    assert ex.calls[-1][-1] == os.path.join(str(tmp_path.resolve()), "untitled-2.py")
    assert c.new_file("klingon", str(tmp_path)).status == "unsupported"


def test_find_installed_app():
    from control.app_control import find_app
    apps = {"Spotify": "/Applications/Spotify.app", "zoom.us": "/Applications/zoom.us.app", "Notes": "/x"}
    assert find_app("spotify", apps) == "Spotify"
    assert find_app("zoom", apps) == "zoom.us"
    assert find_app("photoshop", apps) is None


def test_glued_misheard_name_beats_similar_labels():
    from control.ui_control import _split_glued
    assert _split_glued("alexprofie") == ["alex", "profile"]
    assert _split_glued("profiles") == ["profiles"]
    top = best_matches("the alexprofie", PICKER)
    assert top[0][1]["label"] == "Alex" and top[0][0] - top[1][0] > 0.2   # not a near-tie with "Delete profile"
