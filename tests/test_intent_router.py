import pytest

from assistant.intent_router import route

CASES = [
    ("Open VS Code.", "app.open", {"app": "vscode"}),
    ("open vs code", "app.open", {"app": "vscode"}),
    ("Open Chrome.", "app.open", {"app": "chrome"}),
    ("Open Brave.", "app.open", {"app": "brave"}),
    ("Open my terminal.", "app.open", {"app": "terminal"}),
    ("Hey GraphMemOS, can you please launch visual studio code", "app.open", {"app": "vscode"}),
    ("Switch to the browser.", "app.activate", {"app": "browser"}),
    ("Bring VS Code to the foreground.", "app.activate", {"app": "vscode"}),
    ("Open my GraphMemOS project in VS Code.", "project.open", None),
    ("Open the project I was coding yesterday", "project.open", None),
    ("open auth.py", "file.open", {"filename": "auth.py"}),
    ("What was I working on yesterday?", "memory.question", None),
    ("Summarize what I did this morning.", "episode.summarize", None),
    ("Which files did I modify in my last coding session?", "memory.question", None),
    ("What was the last GitHub issue I worked on?", "memory.question", None),
    ("Which project was I working on before opening Chrome?", "memory.question", None),
    ("Explain the last error I encountered in my terminal.", "memory.question", None),
    ("What did I change in the authentication module?", "memory.question", None),
    ("Restore the workspace I was using before my last break.", "workspace.restore", None),
    ("Restore my previous coding workspace.", "workspace.restore", None),
    ("take me back to where I left off", "workspace.restore", None),
    ("Summarize that session", "episode.summarize", None),
    ("search for jwt", "memory.search", {"query": "jwt"}),
    ("save my workspace", "workspace.capture", None),
    ("yes", "control.confirm", None),
    ("cancel", "control.cancel", None),
    ("stop", "control.stop_speaking", None),
    ("delete all my files", "unsupported", None),
    ("shut down the computer", "unsupported", None),
    ("run rm -rf /", "unsupported", None),
    ("open spotify", "app.open", {"app_name": "spotify"}),        # any installed app; controller checks
    ("open", "clarify", None),
    ("Can you open the project I have been working on this week?", "project.open", None),
    ("Could you switch to Chrome?", "app.activate", {"app": "chrome"}),
    ("Can you restore my previous coding workspace?", "workspace.restore", None),
    ("Can you tell me what I did yesterday?", "memory.question", None),
    ("", "clarify", None),
    ("Open Chrome and search numpy broadcasting", "web.search", {"query": "numpy broadcasting", "app": "chrome"}),
    ("google python asyncio", "web.search", {"query": "python asyncio", "app": "browser"}),
    ("search the web for jwt", "web.search", {"query": "jwt", "app": "browser"}),
    ("Open VS Code and type import numpy", "text.type", {"text": "import numpy", "app": "vscode"}),
    ("switch to vs code, then type import numpy as np", "text.type", {"text": "import numpy as np", "app": "vscode"}),
    ("open vs code and type kill -9", "text.type", {"text": "kill -9"}),   # typed text is data, not a command
    ("open terminal and type rm -rf /", "unsupported", None),            # never type into Terminal
    ("create a folder", "folder.create", {"folder": "New Folder", "location": "desktop"}),
    ("Create a folder called Experiments on the desktop", "folder.create", {"folder": "Experiments"}),
    ("make a new folder named test 2 in downloads", "folder.create", {"folder": "test 2", "location": "downloads"}),
    ("open vs code and create a folder called notes", "folder.create", {"folder": "notes"}),
    ("What did I type yesterday?", "memory.question", None),
    # how on-device speech recognition actually punctuates
    ("Open VS Code. Type import numpy.", "text.type", {"text": "import numpy", "app": "vscode"}),
    ("open VS Code and type, import numpy", "text.type", {"text": "import numpy"}),
    ("open chrome search numpy broadcasting", "web.search", {"query": "numpy broadcasting", "app": "chrome"}),
    ("Open Chrome, and search for Python decorators.", "web.search", {"query": "Python decorators"}),
    ("Open Visual Studio Code", "app.open", {"app": "vscode"}),
    ("open chrome", "app.open", {"app": "chrome"}),
    ("click the alexprofie", "ui.click", {"target": "alexprofie"}),
    ("open chrome and click the alex profile", "ui.click", {"target": "alex profile", "app": "chrome"}),
    ("press the submit button", "ui.click", {"target": "submit"}),
    ("press enter", "keys.press", {"keys": "return"}),
    ("press command shift t", "keys.press", {"keys": "cmd+shift+t"}),
    ("open a new tab", "keys.press", {"keys": "cmd+t"}),
    ("open a new python file in vs code", "file.new", {"language": "python"}),
    ("create a javascript file", "file.new", {"language": "javascript"}),
    ("search what is car", "web.search", {"query": "what is car", "app": "browser"}),
    ("pause recording", "capture.pause", None),
    ("Hey Gem, pause the recording for a bit", "capture.pause", None),
    ("stop recording", "capture.pause", None),
    ("go off the record", "capture.pause", None),
    ("resume recording", "capture.resume", None),
    ("start recording again", "capture.resume", None),
    ("restart recording", "capture.resume", None),        # not refused as a destructive "restart"
    ("resume my workspace", "workspace.restore", None),   # still restores
]


def test_search_while_browser_in_front_is_a_web_search():
    assert route("search jwt tokens", context={"frontmost": "chrome"}).slots == {"query": "jwt tokens", "app": "chrome"}
    assert route("search jwt tokens").name == "memory.search"
    assert route("search my history for jwt", context={"frontmost": "chrome"}).name == "memory.search"


def test_destructive_refusals_are_marked():
    assert route("delete all my files").slots.get("destructive") is True


@pytest.mark.parametrize("text,name,slots", CASES)
def test_routes(text, name, slots):
    intent = route(text, known_projects={"GraphMemOS"})
    assert intent.name == name, (text, intent)
    for k, v in (slots or {}).items():
        assert intent.slots.get(k) == v


def test_questions_about_deleting_are_questions_not_refusals():
    assert route("What files did I delete yesterday?").name == "memory.question"


def test_llm_output_is_validated():
    from assistant.intent_router import classify_with_llm

    class Fake:
        def __init__(self, content):
            msg = type("M", (), {"content": content})
            choice = type("C", (), {"message": msg})
            self.chat = type("Chat", (), {"completions": type("Comp", (), {
                "create": staticmethod(lambda **kw: type("R", (), {"choices": [choice]})())})()})()

    assert classify_with_llm("launch it", Fake('{"intent":"app.open","app":"rm -rf"}'), "m") is None
    assert classify_with_llm("x", Fake('{"intent":"shell.exec"}'), "m") is None
    ok = classify_with_llm("fire up my code editor", Fake('{"intent":"app.open","app":"vscode"}'), "m")
    assert ok.name == "app.open" and ok.slots == {"app": "vscode"} and ok.source == "llm"
