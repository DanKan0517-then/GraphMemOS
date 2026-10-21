import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "integrations"))
import filesystem_watch as fw  # noqa: E402

HOME = os.path.expanduser("~")


def test_whole_disk_noise_is_ignored():
    for p in ["/System/Library/x", "/private/var/log/system.log", "/usr/local/bin/x",
              f"{HOME}/Library/Caches/com.x/y", f"{HOME}/.zsh_history", f"{HOME}/.cache/pip/x",
              f"{HOME}/code/app/node_modules/a/b.js", f"{HOME}/code/app/.git/index",
              "/Applications/Foo.app/Contents/Info.plist", f"{HOME}/Desktop/~$report.docx",
              f"{HOME}/Downloads/file.crdownload"]:
        assert fw._ignored(p), p


def test_user_files_are_kept():
    for p in [f"{HOME}/Desktop/report.docx", f"{HOME}/code/app/src/main.py", f"{HOME}/code/app/.github/workflows/ci.yml",
              "/Volumes/External/Projects/design.fig",
              f"{HOME}/Library/Mobile Documents/com~apple~CloudDocs/Notes/plan.md"]:
        assert not fw._ignored(p), p


def test_throttle_coalesces_and_caps():
    t = fw.Throttle()
    assert t.allow(("file_modified", "/a")) and not t.allow(("file_modified", "/a"))
    allowed = sum(t.allow(("file_created", f"/f{i}")) for i in range(200))
    assert allowed == fw.MAX_EVENTS_PER_WINDOW - 1 and t.dropped > 0
