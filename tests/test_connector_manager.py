import os
import sys
import time

from control.connector_manager import ConnectorManager


def _mgr(tmp_path, script_body, settings=None, pgrep=None):
    script = tmp_path / "fake_watch.py"
    script.write_text(script_body)
    st = settings if settings is not None else {}
    m = ConnectorManager(lambda: st, str(tmp_path / "data"), python=sys.executable,
                         managed={"fake": {"script": str(script), "args": ["--x"]}},
                         pgrep=pgrep or (lambda name: []))
    return m


def _wait(cond, timeout=5):
    end = time.time() + timeout
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.05)
    return False


def test_start_stop_and_log(tmp_path):
    m = _mgr(tmp_path, "import sys,time\nprint('hello', sys.argv[1:], flush=True)\ntime.sleep(60)\n")
    s = m.start("fake")
    assert s["running"] and s["pid"]
    assert _wait(lambda: "hello ['--x']" in m.tail("fake"))
    pid = s["pid"]
    s = m.stop("fake")
    assert not s["running"] and not m._alive(pid) and s["stopped_by_user"]


def test_crashed_watcher_is_restarted_with_backoff(tmp_path):
    m = _mgr(tmp_path, "import sys; sys.exit(3)\n")
    m.start("fake")
    assert _wait(lambda: m.procs["fake"].popen.poll() is not None)
    m.check()
    st = m.status("fake")
    assert st["last_exit"] == 3 and not st["running"]
    m.procs["fake"].next_try = 0           # skip the backoff wait
    m.check()
    assert m.status("fake")["restarts"] == 1
    assert m.procs["fake"].backoff > 5     # backoff grows after repeated failures
    m.shutdown()


def test_user_stop_is_respected_by_supervisor(tmp_path):
    m = _mgr(tmp_path, "import time; time.sleep(60)\n")
    m.start("fake")
    m.stop("fake")
    m.check()
    assert not m.status("fake")["running"]


def test_autostart_respects_settings(tmp_path):
    m = _mgr(tmp_path, "import time; time.sleep(60)\n", settings={"autostart_connectors": []})
    m.start_all()
    assert not m.status("fake")["running"]


def test_terminal_copy_is_not_duplicated_unless_taking_over(tmp_path):
    import subprocess
    ext = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    try:
        m = _mgr(tmp_path, "import time; time.sleep(60)\n", pgrep=lambda name: [ext.pid] if ext.poll() is None else [])
        s = m.start("fake")
        assert not s["running"] and s["running_externally"]
        s = m.start("fake", take_over=True)
        assert s["running"]
        assert _wait(lambda: ext.poll() is not None)   # terminal copy was stopped
        m.shutdown()
    finally:
        ext.kill()


def test_readopts_after_api_restart(tmp_path):
    m = _mgr(tmp_path, "import time; time.sleep(60)\n")
    pid = m.start("fake")["pid"]
    m2 = ConnectorManager(lambda: {}, str(tmp_path / "data"), python=sys.executable,
                          managed=m.managed, pgrep=lambda name: [pid])
    m2.start_all()                       # must adopt, not spawn a second copy
    assert m2.status("fake")["pid"] == pid
    m2.shutdown()
    # m (same test process) is still the parent: reap it, then it's gone
    assert m.procs["fake"].popen.wait(timeout=5) is not None
