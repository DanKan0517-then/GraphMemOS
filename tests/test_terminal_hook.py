"""Runs the real zsh hook in a scripted interactive shell against a local
capture server — proves commands (including exact repeats and exit codes)
are posted, and that empty Enter presses aren't."""
import http.server
import json
import os
import shutil
import subprocess
import threading

import pytest

from core import config

pytestmark = pytest.mark.skipif(not shutil.which("zsh") or not shutil.which("curl"), reason="needs zsh + curl")


def test_hook_posts_real_commands(tmp_path):
    received = []

    class H(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            received.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, *a):
            pass

    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        # history file already holds an old command: it must not be re-posted
        (tmp_path / ".zsh_history").write_text("echo stale-from-another-session\n")
        script = ("HISTFILE=$HOME/.zsh_history; fc -R\n"
                  f'source "{config.REPO_ROOT}/integrations/terminal_hook.zsh"\n'
                  "echo again\n\necho again\nfalse\nsleep 1\nexit\n")
        env = {"PATH": os.environ["PATH"], "HOME": str(tmp_path),
               "GRAPHMEMOS_API_URL": f"http://127.0.0.1:{srv.server_port}"}
        subprocess.run(["zsh", "-fi"], input=script, text=True, env=env, cwd=tmp_path,
                       capture_output=True, timeout=30)
        import time
        time.sleep(1)
    finally:
        srv.shutdown()
    cmds = [(r["summary"], r["metadata"]["exit_code"]) for r in received]
    assert not any("stale" in c or "source " in c for c, _ in cmds), cmds
    assert cmds.count(("echo again", "0")) == 2          # a real repeat is kept
    assert ("false", "1") in cmds                        # exit code captured
    assert len({r["source_id"] for r in received}) == len(received)  # stable, unique identities
    assert all(r["connector"] == "terminal" and r["metadata"]["cwd"] for r in received)
