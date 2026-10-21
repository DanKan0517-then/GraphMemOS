from datetime import datetime, timedelta

from collector.event_schema import Event
from memory.episode_segmentation import MemoryFormationEngine
from retrieval.reasoning_engine import ReasoningEngine
from retrieval.vector_search import VectorStore

NOW = datetime(2026, 3, 5, 15, 0)


def _engine(events):
    eps = MemoryFormationEngine().segment(events, now=NOW)
    vs = VectorStore()
    vs.upsert(eps)
    return ReasoningEngine(None, vs, eps, allow_llm=False, now=NOW, event_source=lambda: list(events))


def _ev(dt, **kw):
    return Event(timestamp=dt, **kw)


Y = NOW - timedelta(days=1)
EVENTS = [
    _ev(Y.replace(hour=10), connector="vscode", event_type="file_changed", project="payments-api", file_path="auth.py",
        summary="Changed auth.py (+3/-1)", metadata={"abs_path": "/x/payments-api/auth.py", "lines": "10-14", "diff": "+jwt"}),
    _ev(Y.replace(hour=10, minute=5), connector="terminal", event_type="command_run", project="payments-api",
        summary="pytest tests/test_auth.py", metadata={"cwd": "/x/payments-api", "exit_code": "1"}),
    _ev(Y.replace(hour=10, minute=12), connector="system", event_type="app_focused", summary="Switched to Google Chrome",
        metadata={"app": "Google Chrome"}),
    _ev(Y.replace(hour=10, minute=13), connector="chrome", event_type="tab_opened", summary="Opened tab: PyJWT docs",
        metadata={"url": "https://pyjwt.readthedocs.io", "tab_id": 1}),
    _ev(Y.replace(hour=14), connector="github", event_type="issues", project="payments-api",
        summary="Opened issue #41 in payments-api: Tokens never expire", metadata={"number": 41, "title": "Tokens never expire"}),
]


def test_yesterday_is_grounded():
    r = _engine(EVENTS).answer("What was I working on yesterday?")
    assert r["mode"] == "temporal" and not r["no_evidence"]
    assert r["citations"] and all(c["start"].startswith(Y.date().isoformat()) for c in r["citations"])


def test_no_data_is_honest():
    r = _engine(EVENTS).answer("What did I do last week?")
    assert r["no_evidence"] and "don't have any captured activity" in r["answer"]
    r = _engine([]).answer("what was I working on?")
    assert r["no_evidence"]


def test_module_change_question_matches_file():
    r = _engine(EVENTS).answer("What did I change in the authentication module?")
    assert r["mode"] == "changes" and "auth.py" in r["answer"]


def test_last_error():
    r = _engine(EVENTS).answer("Explain the last error I encountered in my terminal")
    assert r["mode"] == "errors" and "pytest tests/test_auth.py" in r["answer"]
    assert "not its output" in r["answer"]  # honest about what was captured


def test_last_github_issue():
    r = _engine(EVENTS).answer("What was the last GitHub issue I worked on?")
    assert "#41" in r["answer"]


def test_before_opening_chrome():
    r = _engine(EVENTS).answer("Which project was I working on before opening Chrome?")
    assert r["mode"] == "before" and "payments-api" in r["answer"]


def test_unrelated_question_has_no_answer():
    r = _engine(EVENTS).answer("why did I buy a boat?")
    assert r["no_evidence"]
