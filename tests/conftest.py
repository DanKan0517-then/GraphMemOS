"""
Test isolation: every test session gets its own temporary data dir and
app-control runs in dry-run mode, so tests never read or write the real
data/live_*.db and never launch applications on this Mac.

These env vars must be set before api.main is imported (it opens its
stores at import time), hence module level.
"""
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

_TMP = tempfile.mkdtemp(prefix="graphmemos-test-")
os.environ["GRAPHMEMOS_DATA_DIR"] = _TMP
os.environ["GRAPHMEMOS_DRY_RUN_ACTIONS"] = "1"
os.environ["GRAPHMEMOS_DISABLE_WORKER"] = "1"
os.environ["GRAPHMEMOS_EXTERNAL_LLM"] = "0"   # never call Groq from tests
os.environ.pop("GRAPHMEMOS_API_URL", None)
os.environ.pop("GRAPHMEMOS_API", None)
os.environ.pop("GRAPHMEMOS_PORT", None)
os.environ["GRAPHMEMOS_DISABLE_CONNECTORS"] = "1"
