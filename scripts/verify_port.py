"""
Port migration check: confirms the backend answers on the configured URL
(default http://127.0.0.1:8765), shows the URL every connector resolves,
and flags anything still pointing at the legacy port 8000.

    python3 scripts/verify_port.py
"""
import json
import os
import re
import subprocess
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from core import config  # noqa: E402

ok = True


def check(label, good, detail=""):
    global ok
    ok &= bool(good)
    print(f"  [{'ok ' if good else 'FAIL'}] {label}{' — ' + detail if detail else ''}")


url = config.api_url()
print(f"Configured API URL: {url}  (source: {'env' if os.environ.get('GRAPHMEMOS_API_URL') else 'graphmemos.env' if config._read_env_file().get('GRAPHMEMOS_API_URL') else 'default'})")
warn = config.legacy_url_warning(url)
check("not using legacy port 8000", not warn, warn or "")

try:
    with urllib.request.urlopen(f"{url}/health", timeout=3) as r:
        body = json.load(r)
    check("backend answers /health", body.get("status") == "ok", f"version {body.get('version')}, reports port {body.get('port')}")
except Exception as exc:
    check("backend answers /health", False, f"{exc} — start it with `python -m api`")

out = subprocess.run(["lsof", "-nP", f"-iTCP:{config.port()}", "-sTCP:LISTEN"], capture_output=True, text=True)
check(f"something is listening on {config.port()}", bool(out.stdout.strip()), out.stdout.strip().splitlines()[-1] if out.stdout.strip() else "")

hook = subprocess.run(["zsh", "-f", "-c", f'source "{ROOT}/integrations/terminal_hook.zsh"; print $GRAPHMEMOS_API_URL'],
                      capture_output=True, text=True, env={**os.environ}, timeout=20)
check("terminal hook resolves the same URL", hook.stdout.strip() == url, hook.stdout.strip())

sys.path.insert(0, os.path.join(ROOT, "integrations"))
import _client  # noqa: E402
check("Python connectors resolve the same URL", _client.API_URL == url, _client.API_URL)

manifest = json.load(open(os.path.join(ROOT, "integrations/chrome-extension/manifest.json")))
check("browser extension may reach localhost (any port)", "http://127.0.0.1/*" in manifest["host_permissions"])
bg = open(os.path.join(ROOT, "integrations/chrome-extension/background.js")).read()
default = re.search(r'DEFAULT_API_URL = "([^"]+)"', bg).group(1)
check("browser extension default URL", default == url, f"{default} (change it in the extension's Options page if different)")
pkg = json.load(open(os.path.join(ROOT, "integrations/vscode-extension/package.json")))
vs_default = pkg["contributes"]["configuration"]["properties"]["graphmemos.apiUrl"]["default"]
check("VS Code extension follows shared config", vs_default == "", "empty setting = GRAPHMEMOS_API_URL / graphmemos.env / 8765")

for var in ("GRAPHMEMOS_API",):
    if os.environ.get(var):
        check(f"legacy ${var} not set", ":8000" not in os.environ[var], os.environ[var])

print("\nAll checks passed." if ok else "\nSome checks failed — see above.")
sys.exit(0 if ok else 1)
