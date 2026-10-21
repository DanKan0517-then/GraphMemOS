"""
Gem's multi-step desktop agent.

For requests the deterministic router can't fully handle ("open Chrome,
pick the Alex profile and search what a car is", "close this tab and go
back", anything phrased loosely) an LLM plans the steps — but it can only
act through the tools below, and every tool goes through the same
validated controllers the rules use (control/app_control.py,
control/ui_control.py). The model never produces commands to execute: it
picks a tool and arguments, and the controller decides whether that is
allowed (allowlisted keys, no clicks on Delete/Pay/Send, nothing in
Terminal or System Settings, real installed apps only).

The loop: plan → call tools → observe results (and, via `look`, what's on
screen) → continue or finish, capped at MAX_STEPS tool calls and
MAX_SECONDS overall. The reply only claims what tool results reported.
"""
import json
import logging
import re
import time

log = logging.getLogger("graphmemos.agent")

MAX_STEPS = 10
MAX_SECONDS = 45
SETTLE_AFTER = {"open_app": 1.0, "open_url": 1.2, "web_search": 1.2, "click": 0.7, "press_keys": 0.4,
                "new_file": 1.0}


def _fn(name, description, /, **props):
    required = [k for k, v in props.items() if not v.pop("optional", False)]
    return {"type": "function", "function": {"name": name, "description": description, "parameters": {
        "type": "object", "properties": props, "required": required}}}


S = lambda d, **kw: {"type": "string", "description": d, **kw}  # noqa: E731

TOOLS = [
    _fn("open_app", "Open or bring to front any installed Mac app by name (e.g. 'Google Chrome', 'VS Code', "
                    "'Spotify', 'Notes').", name=S("app name")),
    _fn("open_url", "Open a web address in the browser.", url=S("http(s) URL or domain like youtube.com"),
        browser=S("'chrome' or 'brave'", optional=True)),
    _fn("web_search", "Search Google in the browser (opens a new tab with the results).", query=S("what to search"),
        browser=S("'chrome' or 'brave'", optional=True)),
    _fn("look", "List the buttons, links, tabs and fields visible in the frontmost app's window. Use it before "
                "clicking when you don't know the exact label, and to check what happened after an action."),
    _fn("click", "Click a visible button/link/tab/field in the frontmost app by its label (fuzzy matched). "
                 "Clicking a text field focuses it so type_text goes there.", target=S("label of the element")),
    _fn("type_text", "Type one line of text into the frontmost app at the cursor (does not press Enter).",
        text=S("text to type")),
    _fn("press_keys", "Press a key or shortcut in the frontmost app: return, escape, tab, shift+tab, space, arrows "
                      "(up/down/left/right), pageup/pagedown, cmd+t (new tab), cmd+w (close tab), cmd+n, cmd+l (address bar), cmd+f, "
                      "cmd+s, cmd+z, cmd+a, cmd+c, cmd+v, cmd+r, cmd+[ / cmd+] (back/forward), cmd+1..9, ctrl+tab.",
        keys=S("e.g. 'return' or 'cmd+t'")),
    _fn("new_file", "Open a new, unsaved file of a language in VS Code (e.g. python, javascript, markdown).",
        language=S("language name")),
    _fn("create_folder", "Create a new empty folder.", name=S("folder name"),
        location=S("desktop, documents, downloads or home", optional=True)),
    _fn("open_project", "Open one of the user's coding projects (from their captured history) in VS Code.",
        query=S("project name or description")),
    _fn("ask_memory", "Answer a question about what the user did/worked on, from their captured activity history.",
        question=S("the question")),
    _fn("finish", "End the task and tell the user what happened.",
        reply=S("one or two short spoken sentences; only claim what the tools reported as done")),
]

SYSTEM = """You are Gem, a voice assistant that operates the user's Mac by calling tools.
Frontmost app right now: {front}.

How to work:
- Split the request into steps and do them in order with tools. Do exactly what was asked — no extra steps.
- To pick something on screen (a Chrome profile, a button, a tab, a search box) call look, then click using a
  label you saw. Speech recognition mangles names ("alexprofie" = "Alex profile"), so pick the closest label.
- After opening an app or page, call look if the next step depends on what's on screen.
- "search X" with a browser means web_search; to type into a page, click its field first, then type_text, then
  press_keys return if they asked to submit/search.
- Writing code in VS Code: open_app VS Code, then type_text. For a new file call new_file alone — it opens VS
  Code itself, so don't call open_app first.
- If a tool fails, try one sensible alternative (e.g. look, then click a better label); otherwise stop.
- Never delete, send, buy, pay, sign out, run terminal commands or change system settings — the tools refuse and
  so should you: finish and explain that the user has to do that themselves.
- Always end with finish. Keep the reply short and honest: say what was done, and what wasn't."""


class DesktopAgent:
    def __init__(self, controller, ui, tools_backend, clock=time.monotonic, sleep=time.sleep):
        """tools_backend supplies the non-UI tools: pick_browser(), open_project(query),
        ask_memory(question), new_file_folder()."""
        self.controller = controller
        self.ui = ui
        self.backend = tools_backend
        self.clock = clock
        self.sleep = sleep

    # ---- tool execution ---------------------------------------------------

    def _browser(self, name):
        b = (name or "").lower().strip()
        if b in ("chrome", "google chrome"):
            return "chrome"
        if b in ("brave", "brave browser"):
            return "brave"
        return self.backend.pick_browser()

    def execute(self, name, args):
        """Run one tool; returns a small JSON-able dict the model sees."""
        c = self.controller
        try:
            if name == "open_app":
                r = c.open_any_app(args.get("name", ""))
            elif name == "open_url":
                url = (args.get("url") or "").strip()
                if url and not re.match(r"^https?://", url):
                    url = "https://" + url
                browser = self._browser(args.get("browser"))
                if not browser:
                    return {"ok": False, "message": "No browser (Chrome or Brave) is installed."}
                r = c.open_urls(browser, [url])
            elif name == "web_search":
                browser = self._browser(args.get("browser"))
                if not browser:
                    return {"ok": False, "message": "No browser (Chrome or Brave) is installed."}
                r = c.web_search(browser, args.get("query", ""))
            elif name == "look":
                return self.ui.describe()
            elif name == "click":
                r = self.ui.click(args.get("target", ""))
            elif name == "type_text":
                r = self.ui.type_text(args.get("text", ""))
            elif name == "press_keys":
                r = self.ui.press_keys(args.get("keys", ""))
            elif name == "new_file":
                r = c.new_file(args.get("language", "text"), self.backend.new_file_folder())
            elif name == "create_folder":
                r = c.create_folder(args.get("name", ""), (args.get("location") or "desktop").lower())
            elif name == "open_project":
                return self.backend.open_project(args.get("query", ""))
            elif name == "ask_memory":
                return self.backend.ask_memory(args.get("question", ""))
            else:
                return {"ok": False, "message": f"unknown tool {name}"}
        except Exception as exc:  # a tool bug must not kill the turn
            log.exception("agent tool %s failed", name)
            return {"ok": False, "message": f"{name} failed: {exc}"}
        out = {"ok": r.ok, "status": r.status, "message": r.message}
        if r.details.get("candidates"):
            out["candidates"] = r.details["candidates"]
        return out

    # ---- loop ---------------------------------------------------------------

    def run(self, text, client, model, history=(), frontmost=None):
        started = self.clock()
        messages = [{"role": "system", "content": SYSTEM.format(front=frontmost or "unknown")}]
        for turn in list(history)[-6:]:
            if turn.get("text"):
                messages.append({"role": "user" if turn["role"] == "user" else "assistant",
                                 "content": turn["text"][:500]})
        messages.append({"role": "user", "content": text})
        steps, reply = [], None
        if hasattr(client, "with_options"):
            # the SDK's default retries back off for tens of seconds on a rate
            # limit — far too long for a voice turn
            client = client.with_options(max_retries=1)
        for _ in range(MAX_STEPS + 2):
            if len(steps) >= MAX_STEPS or self.clock() - started > MAX_SECONDS:
                break
            try:
                resp = client.chat.completions.create(model=model, messages=messages, tools=TOOLS,
                                                      tool_choice="auto", temperature=0, max_tokens=700)
            except Exception as exc:
                log.warning("agent LLM call failed: %s", exc)
                if not steps:
                    return None          # let the caller fall back to the rule-based answer
                reply = "I lost my connection to the planner partway through. " + _summary(steps)
                break
            msg = resp.choices[0].message
            calls = list(msg.tool_calls or [])
            if not calls:
                reply = (msg.content or "").strip() or _summary(steps)
                break
            messages.append({"role": "assistant", "content": msg.content or "", "tool_calls": [
                {"id": tc.id, "type": "function", "function": {"name": tc.function.name,
                                                               "arguments": tc.function.arguments or "{}"}}
                for tc in calls]})
            for tc in calls:
                try:
                    args = json.loads(tc.function.arguments or "{}")
                except ValueError:
                    args = {}
                name = _tool_name(tc.function.name)
                if name == "finish":
                    reply = str(args.get("reply") or "").strip() or _summary(steps)
                    result = {"ok": True}
                else:
                    result = self.execute(name, args)
                    steps.append({"tool": name, "args": args, "result": result})
                    if result.get("ok") and name in SETTLE_AFTER:
                        self.sleep(SETTLE_AFTER[name])   # let the window/page settle before the next look
                messages.append({"role": "tool", "tool_call_id": tc.id,
                                 "content": json.dumps(result, ensure_ascii=False)[:4000]})
            if reply is not None:
                break
        if reply is None:
            reply = "I stopped before finishing. " + _summary(steps)
        acted = [s for s in steps if s["tool"] not in ("look", "ask_memory")]
        failed = [s for s in acted if not s["result"].get("ok")]
        dry = any(s["result"].get("status") == "dry_run" for s in acted)
        status = ("dry_run" if dry else "success" if acted and not failed
                  else "partial" if acted and len(failed) < len(acted)
                  else "failed" if failed else "answered")
        return {"status": status, "reply": reply, "action": {"requested": text, "agent_steps": steps,
                                                             "executed": [s["tool"] for s in steps]}}


TOOL_NAMES = {t["function"]["name"] for t in TOOLS}


def _tool_name(raw):
    """gpt-oss sometimes emits 'functions.finish' or 'name=functions.finish'."""
    m = re.search(r"([a-z_]+)\W*$", raw or "")
    name = m.group(1) if m else (raw or "")
    return name if name in TOOL_NAMES else (raw or "")


def _summary(steps):
    done = [s["result"].get("message") for s in steps if s["result"].get("ok") and s["result"].get("message")]
    failed = [s["result"].get("message") for s in steps if not s["result"].get("ok") and s["result"].get("message")]
    parts = []
    if done:
        parts.append("Done: " + " ".join(done[-3:]))
    if failed:
        parts.append("Didn't work: " + " ".join(failed[-2:]))
    return " ".join(parts) or "Nothing was done."
