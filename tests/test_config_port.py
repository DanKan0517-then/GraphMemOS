import os
import re
import subprocess

from core import config

ROOT = config.REPO_ROOT


def test_default_port_is_8765(monkeypatch):
    for k in ("GRAPHMEMOS_API_URL", "GRAPHMEMOS_API", "GRAPHMEMOS_PORT", "GRAPHMEMOS_HOST"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(config, "ENV_FILE", "/nonexistent")
    monkeypatch.setattr(config, "_read_env_file", lambda path=None: {})
    assert config.port() == 8765
    assert config.api_url() == "http://127.0.0.1:8765"


def test_env_overrides(monkeypatch):
    monkeypatch.setattr(config, "_read_env_file", lambda path=None: {})
    monkeypatch.setenv("GRAPHMEMOS_API_URL", "http://127.0.0.1:9999/")
    monkeypatch.delenv("GRAPHMEMOS_PORT", raising=False)
    assert config.api_url() == "http://127.0.0.1:9999"
    assert config.port() == 9999


def test_legacy_variable_still_honoured_but_flagged(monkeypatch):
    monkeypatch.setattr(config, "_read_env_file", lambda path=None: {})
    monkeypatch.delenv("GRAPHMEMOS_API_URL", raising=False)
    monkeypatch.setenv("GRAPHMEMOS_API", "http://localhost:8000")
    assert config.api_url() == "http://localhost:8000"
    assert "legacy port 8000" in config.legacy_url_warning(config.api_url())


def test_env_file(monkeypatch, tmp_path):
    f = tmp_path / "graphmemos.env"
    f.write_text("# comment\nexport GRAPHMEMOS_API_URL='http://127.0.0.1:7001'\n")
    monkeypatch.delenv("GRAPHMEMOS_API_URL", raising=False)
    monkeypatch.delenv("GRAPHMEMOS_API", raising=False)
    monkeypatch.setattr(config, "ENV_FILE", str(f))
    monkeypatch.setattr(config, "_read_env_file", lambda path=str(f): config.__class__ and _read(str(f)))
    assert config.api_url() == "http://127.0.0.1:7001"


def _read(path):
    out = {}
    for line in open(path):
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, _, v = line.replace("export ", "", 1).partition("=")
            out[k.strip()] = v.strip().strip("'\"")
    return out


def test_no_connector_or_doc_still_targets_port_8000():
    """Every reference to :8000 must be a deliberate legacy-migration note."""
    allowed = {"core/config.py", "tests/test_config_port.py", "integrations/terminal_hook.zsh",
               "integrations/vscode-extension/extension.js", "README.md", "integrations/README.md",
               "MIGRATION.md", "scripts/verify_port.py", "api/dashboard.html"}
    hits = []
    for dirpath, dirs, files in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in (".venv", "node_modules", "data", ".git", "__pycache__", "_sandbox_repo")
                   and not d.endswith(".app")]
        for name in files:
            if not name.endswith((".py", ".js", ".json", ".zsh", ".sh", ".md", ".html", ".env", ".example")):
                continue
            path = os.path.join(dirpath, name)
            rel = os.path.relpath(path, ROOT)
            text = open(path, encoding="utf-8", errors="ignore").read()
            if re.search(r"(localhost|127\.0\.0\.1):8000\b|port 8000\b|--port 8000", text) and rel not in allowed:
                hits.append(rel)
    assert not hits, f"unexpected :8000 references in {hits}"
    for rel in ("integrations/chrome-extension/manifest.json", "integrations/chrome-extension/background.js",
                "integrations/vscode-extension/package.json", "integrations/_client.py"):
        assert ":8000" not in open(os.path.join(ROOT, rel)).read(), rel


def test_terminal_hook_resolves_8765(tmp_path):
    env = {"PATH": os.environ["PATH"], "HOME": str(tmp_path)}
    out = subprocess.run(["zsh", "-f", "-c", f'source "{ROOT}/integrations/terminal_hook.zsh"; print $GRAPHMEMOS_API_URL'],
                         capture_output=True, text=True, env=env, timeout=20)
    expected = config._read_env_file().get("GRAPHMEMOS_API_URL", "http://127.0.0.1:8765")
    assert out.stdout.strip() == expected
