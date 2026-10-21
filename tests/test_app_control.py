import os

import pytest

from control.app_control import (AppController, DryRunExecutor, PathValidationError, resolve_app,
                                 validate_path, validate_url)


class FakeMac:
    """Simulates open/lsappinfo/mdfind: apps in `installed`; `open -b` makes them running+front."""
    dry_run = False

    def __init__(self, installed=("com.microsoft.VSCode",), launch_works=True):
        self.installed = set(installed)
        self.running = set()
        self.front = None
        self.calls = []
        self.launch_works = launch_works

    def run(self, argv, timeout=10):
        self.calls.append(argv)
        if argv[0] == "mdfind":
            bid = argv[1].split("'")[1]
            return 0, ("/Applications/X.app\n" if bid in self.installed else ""), ""
        if argv[:2] == ["lsappinfo", "front"]:
            return 0, "ASN:1\n" if self.front else "", ""
        if argv[0] == "lsappinfo" and "pid" in argv:
            return 0, ('"pid"=42' if argv[-1] in self.running else ""), ""
        if argv[0] == "lsappinfo" and "bundleid" in argv:
            return 0, f'"CFBundleIdentifier"="{self.front}"', ""
        if argv[0] == "open":
            bid = argv[2]
            if bid not in self.installed:
                return 1, "", "Unable to find application"
            if self.launch_works:
                self.running.add(bid)
                self.front = bid
            return 0, "", ""
        return 0, "", ""


def ctl(fake):
    c = AppController(executor=fake, verify_timeout=0.2, poll_interval=0.01, sleep=lambda s: None)
    c.is_installed = lambda app_id: __import__("control.app_control", fromlist=["APPS"]).APPS[app_id].bundle_id in fake.installed
    return c


def test_open_verifies_before_claiming_success():
    fake = FakeMac()
    r = ctl(fake).open_app("vscode")
    assert r.ok and r.verified and r.status == "done" and r.message == "VS Code is open."
    assert ["open", "-b", "com.microsoft.VSCode"] in fake.calls


def test_already_running_is_activated_not_duplicated():
    fake = FakeMac()
    fake.running.add("com.microsoft.VSCode")
    r = ctl(fake).open_app("vscode")
    assert r.status == "already_running" and r.ok
    assert sum(1 for c in fake.calls if c[0] == "open") == 1  # one activation, no second launch


def test_launch_that_never_appears_is_reported_as_failure():
    fake = FakeMac(launch_works=False)
    r = ctl(fake).open_app("vscode")
    assert not r.ok and r.status == "failed" and "not running" in r.message


def test_missing_app_is_reported():
    r = ctl(FakeMac(installed=())).open_app("brave")
    assert not r.ok and "isn't installed" in r.message


def test_only_allowlisted_apps():
    r = ctl(FakeMac()).open_app("rm -rf /")
    assert r.status == "unsupported" and not r.ok


def test_dry_run_never_claims_success():
    c = AppController(executor=DryRunExecutor())
    r = c.open_app("vscode")
    assert r.status == "dry_run" and not r.ok


def test_path_validation(tmp_path, monkeypatch):
    home = os.path.realpath(os.path.expanduser("~"))
    with pytest.raises(PathValidationError):
        validate_path("relative/path")
    with pytest.raises(PathValidationError):
        validate_path("/etc/passwd")                    # outside allowed roots
    with pytest.raises(PathValidationError):
        validate_path(os.path.join(home, "definitely-not-here-xyz"))
    with pytest.raises(PathValidationError):
        validate_path("/tmp/\x00evil")
    d = tmp_path / "proj"
    d.mkdir()
    assert validate_path(str(d), kind="dir", roots=[str(tmp_path.resolve())]) == str(d.resolve())
    with pytest.raises(PathValidationError):
        validate_path(str(d), kind="file", roots=[str(tmp_path.resolve())])


def test_open_folder_rejects_invalid_path():
    r = ctl(FakeMac()).open_in_vscode("/etc", kind="dir")
    assert r.status == "invalid" and not r.ok


def test_urls_validated():
    assert validate_url("https://docs.python.org/3/")
    assert not validate_url("javascript:alert(1)")
    assert not validate_url("file:///etc/passwd")


def test_resolve_app_aliases():
    assert resolve_app("Visual Studio Code") == "vscode"
    assert resolve_app("my terminal") == "terminal"
    assert resolve_app("the browser") == "browser"
    assert resolve_app("photoshop") is None


class FakeTyping(FakeMac):
    def __init__(self, keystroke_err=None, **kw):
        super().__init__(**kw)
        self.keystroke_err = keystroke_err

    def run(self, argv, timeout=10, input=None):
        if argv[0] == "osascript":
            self.calls.append(argv)
            return (1, "", self.keystroke_err) if self.keystroke_err else (0, "", "")
        if argv[-1] == "-":
            self.calls.append(argv + [input])
            return 0, "", ""
        return super().run(argv, timeout)


def test_type_text_passes_text_as_argument_not_script():
    fake = FakeTyping()
    r = ctl(fake).type_text("vscode", 'import numpy" & do shell script "x')
    assert r.ok and r.status == "done"
    osa = [c for c in fake.calls if c[0] == "osascript"][0]
    assert osa[-1] == 'import numpy" & do shell script "x' and "do shell script" not in " ".join(osa[:-1])


def test_type_text_refuses_terminal_and_newlines():
    assert ctl(FakeTyping()).type_text("terminal", "ls").status == "unsupported"
    assert ctl(FakeTyping()).type_text("vscode", "ls\nrm -rf /").status == "invalid"


def test_type_text_without_accessibility_falls_back_to_new_vscode_tab():
    fake = FakeTyping(keystroke_err="osascript is not allowed to send keystrokes. (1002)")
    c = ctl(fake)
    c._code_cli = lambda: "/usr/local/bin/code"
    r = c.type_text("vscode", "import numpy")
    assert r.ok and "new VS Code tab" in r.message
    assert ["/usr/local/bin/code", "--reuse-window", "-", "import numpy"] in fake.calls


def test_web_search_builds_google_url():
    fake = FakeMac(installed=("com.google.Chrome",))
    r = ctl(fake).web_search("chrome", "numpy broadcasting")
    assert r.ok and ["open", "-b", "com.google.Chrome",
                     "https://www.google.com/search?q=numpy+broadcasting"] in fake.calls


def test_create_folder(tmp_path, monkeypatch):
    import control.app_control as ac
    monkeypatch.setitem(ac.FOLDER_LOCATIONS, "desktop", str(tmp_path))
    monkeypatch.setattr(ac, "allowed_roots", lambda: [str(tmp_path.resolve())])
    c = ctl(FakeMac())
    r = c.create_folder("Experiments", "desktop")
    assert r.ok and r.verified and (tmp_path / "Experiments").is_dir()
    assert c.create_folder("Experiments", "desktop").status == "already_exists"
    assert c.create_folder("../escape", "desktop").status == "invalid"
    assert c.create_folder("x", "/etc").status == "unsupported"
    assert AppController(executor=DryRunExecutor()).create_folder("Y", "desktop").status == "dry_run"
    assert not (tmp_path / "Y").exists()
