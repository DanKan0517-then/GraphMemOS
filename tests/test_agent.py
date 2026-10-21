import json
from types import SimpleNamespace as NS

from assistant.agent import DesktopAgent
from control.app_control import ActionResult


class ScriptedLLM:
    """Returns the scripted tool calls one response at a time."""

    def __init__(self, script):
        self.script = list(script)
        self.seen = []
        self.chat = NS(completions=NS(create=self.create))

    def create(self, **kw):
        self.seen.append(kw["messages"])
        calls = self.script.pop(0)
        tool_calls = [NS(id=f"c{i}", function=NS(name=n, arguments=json.dumps(a))) for i, (n, a) in enumerate(calls)]
        return NS(choices=[NS(message=NS(content="", tool_calls=tool_calls or None))])


class FakeController:
    def __init__(self):
        self.done = []

    def open_any_app(self, name):
        self.done.append(("open", name))
        return ActionResult("open_app", name, True, "done", f"{name} is open.")

    def web_search(self, browser, query):
        self.done.append(("search", browser, query))
        return ActionResult("web_search", browser, True, "done", f"Searched Google for “{query}”.")


class FakeUI:
    def __init__(self):
        self.clicked = []

    def describe(self):
        return {"ok": True, "app": "Google Chrome", "elements": ["button: Alex", "button: Guest mode"]}

    def click(self, target):
        self.clicked.append(target)
        return ActionResult("click", target, True, "done", f"Clicked “{target}”.")


class Backend:
    def pick_browser(self):
        return "chrome"


def test_agent_runs_a_multi_step_plan():
    llm = ScriptedLLM([
        [("open_app", {"name": "Google Chrome"})],
        [("look", {})],
        [("click", {"target": "Alex"})],
        [("web_search", {"query": "what is a car"})],
        [("finish", {"reply": "Opened Chrome as Alex and searched what a car is."})],
    ])
    ctl, ui = FakeController(), FakeUI()
    out = DesktopAgent(ctl, ui, Backend(), sleep=lambda s: None).run(
        "open chrome click the alexprofie and search what is car", llm, "m")
    assert out["status"] == "success"
    assert ctl.done == [("open", "Google Chrome"), ("search", "chrome", "what is a car")]
    assert ui.clicked == ["Alex"]
    assert "Alex" in out["reply"]
    # tool results are fed back to the model
    assert any(m.get("role") == "tool" and "Guest mode" in m["content"] for m in llm.seen[2])


def test_agent_falls_back_when_llm_unreachable():
    class Down:
        chat = NS(completions=NS(create=lambda **kw: (_ for _ in ()).throw(ConnectionError("offline"))))
    assert DesktopAgent(FakeController(), FakeUI(), Backend()).run("do things", Down(), "m") is None


def test_agent_step_cap():
    llm = ScriptedLLM([[("look", {})]] * 20)
    out = DesktopAgent(FakeController(), FakeUI(), Backend(), sleep=lambda s: None).run("loop", llm, "m")
    assert len(out["action"]["agent_steps"]) == 10 and "stopped" in out["reply"]
