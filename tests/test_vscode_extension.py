import json
import os
import shutil
import subprocess

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))


@pytest.mark.skipif(not shutil.which("node") or not shutil.which("git"), reason="needs node + git")
def test_extension_posts_save_with_diff_and_heartbeat():
    out = subprocess.run(["node", os.path.join(HERE, "vscode_extension_harness.js")],
                         capture_output=True, text=True, timeout=30)
    received = json.loads(out.stdout.strip().splitlines()[-1])
    paths = [r["path"] for r in received]
    assert "/connectors/heartbeat" in paths
    save = next(r["body"] for r in received if r["path"] == "/live/ingest")
    assert save["connector"] == "vscode" and save["event_type"] == "file_changed"
    assert save["project"] == "myproj" and save["file_path"] == "auth.py"
    md = save["metadata"]
    assert "+b = 2" in md["diff"] and md["lines"] and md["line"] == 2
    assert md["workspace_folder"].endswith(os.path.basename(md["workspace_folder"]))
    assert "(+1/-0)" in save["summary"]
