"""
Unified intent router for voice and text input.

Every utterance — typed or transcribed — becomes exactly one validated
Intent from a fixed allowlist. Rules come first (deterministic,
offline, explainable); an LLM may *classify* an utterance the rules
can't place, but its output is parsed into the same Intent schema and
anything outside the allowlist is discarded. No path from here leads
to executing generated commands: intents carry app ids, project names
or question text, and the executor (assistant/service.py ->
control/app_control.py) decides what, if anything, is allowed.

Intent names:
  app.open            {app}                 "open VS Code"
  app.activate        {app}                 "switch to the browser"
  project.open        {query}               "open my GraphMemOS project in VS Code"
  file.open           {filename}            "open auth.py"
  web.search          {query, app}          "open chrome and search numpy broadcasting"
  text.type           {text, app}           "open VS Code and type import numpy"
  folder.create       {folder, location}    "create a folder called experiments on the desktop"
  file.new            {language}            "open a new python file in VS Code"
  ui.click            {target, app?}        "click the Alex profile" (any app, by on-screen name)
  keys.press          {keys, app?}          "press enter", "open a new tab"
  app.open            {app_name}            "open Spotify" — any installed app, not only the allowlist
  capture.pause / capture.resume            "pause recording" / "resume recording"
  workspace.restore   {query}               "restore the workspace I was using before my break"
  workspace.capture   {}                    "save my workspace"
  episode.summarize   {query}               "summarize that session"
  memory.search       {query}               "search for jwt"
  memory.question     {question}            anything asking about captured activity
  control.confirm / control.cancel / control.stop_speaking
  unsupported         {reason}              destructive or out-of-scope requests
  clarify             {reason}              too ambiguous to act on
"""
import json
import re
from dataclasses import asdict, dataclass, field
from typing import Optional

from control.app_control import APPS, FILE_EXTENSIONS, resolve_app
from control.ui_control import normalize_keys

INTENTS = {
    "app.open", "app.activate", "project.open", "file.open", "web.search", "text.type", "folder.create",
    "file.new", "ui.click", "keys.press", "capture.pause", "capture.resume",
    "workspace.restore", "workspace.capture",
    "episode.summarize", "memory.search", "memory.question", "control.confirm", "control.cancel",
    "control.stop_speaking", "unsupported", "clarify",
}

# Intents whose slots carry free text to act on: only the rules may produce
# them, never the LLM fallback.
PAYLOAD_INTENTS = {"web.search", "text.type", "folder.create", "file.new", "ui.click", "keys.press"}


@dataclass
class Intent:
    name: str
    slots: dict = field(default_factory=dict)
    confidence: float = 1.0
    source: str = "rules"
    text: str = ""
    normalized: str = ""

    def to_dict(self):
        return asdict(self)


LEADING_FILLERS = re.compile(
    r"^(?:(?:hey|hi|ok|okay|yo)\s+)?(?:graph\s*mem\s*os|graphmemos|graph memo s|computer|gem)?[\s,]*"
    r"(?:(?:please|kindly|can you|could you|would you|will you|i want you to|i'd like you to|i would like to|"
    r"i'd like to|i want to|go ahead and|just|now|um+|uh+|so|and)\s+)*", re.I)
TRAILING_FILLERS = re.compile(r"(?:\s+(?:please|for me|now|thanks|thank you|right now|again))+$", re.I)

STOP_SPEAKING = re.compile(r"^(stop|stop talking|stop speaking|be quiet|quiet|shut up|silence|enough|shh+)$")
CANCEL = re.compile(r"^(cancel|cancel that|never ?mind|forget it|no|nope|don't|do not|abort|no thanks)$")
CONFIRM = re.compile(r"^(yes|yeah|yep|yup|sure|ok|okay|confirm|confirmed|do it|go ahead|go for it|proceed|"
                     r"restore( it)?|yes restore( it)?|yes please|please do|sounds good|continue)$")

DESTRUCTIVE = re.compile(
    r"\b(delete|remove|erase|wipe|format|destroy|rm\s+-rf|shut ?down|power off|restart|reboot|log ?out|"
    r"kill|force quit|quit|close all|uninstall|empty (the )?trash|send (an? )?(email|message)|"
    r"buy|purchase|pay|transfer|git push|force push|reset --hard|checkout|run (the )?command|execute)\b")

OPEN_VERBS = r"(?:open(?: up)?|launch|start|run|fire up|load|boot up|pull up|reopen)"
SWITCH_VERBS = r"(?:switch(?: over)? to|go to|change to|move to|bring up|bring|focus(?: on)?|activate|show me|show|jump to|take me to)"
RESTORE_VERBS = r"(?:restore|take me back(?: to)?|bring back|resume|return to|go back to|get back to|reload|reopen|set up again)"
PROJECT_WORDS = re.compile(r"\b(project|repo|repository|folder|workspace|codebase|directory)\b")
IN_EDITOR = re.compile(r"\s+in\s+(?:vs ?code|v s code|visual studio code|code|the editor|my editor)\s*$")
FILENAME = re.compile(r"\b[\w\-]+\.(py|js|ts|tsx|jsx|md|json|html|css|go|rs|java|rb|c|cpp|h|swift|kt|sh|yml|yaml|toml|txt|sql)\b")
QUESTION_START = re.compile(r"^(what|which|when|where|why|how|who|whose|did|do|does|was|were|is|are|have|has|had|can|could|should|tell me|show me what|list|explain|describe)\b")
ACTION_START = re.compile(rf"^({OPEN_VERBS}|{SWITCH_VERBS}|{RESTORE_VERBS}|summari[sz]e|search|find|save|snapshot)\b")
SUMMARIZE = re.compile(r"\b(summari[sz]e|summary|recap|sum up|overview of|tl;?dr|run me through|walk me through)\b")
SEARCH = re.compile(r"^(?:search(?: my memory| memory| my activity)?(?: for)?|find|look up|look for|lookup)\s+(.+)$")
CAPTURE_TARGET = r"(?:the\s+|my\s+)?(?:recording|capture|capturing|tracking|memory|graph ?mem ?os|logging|watching|activity)"
CAPTURE_PAUSE = re.compile(rf"^(?:pause|stop|turn off|disable|suspend|halt)\s+{CAPTURE_TARGET}"
                           r"(?:\s+(?:for now|for a (?:bit|while|moment)))?$|^(?:go )?off the record$")
CAPTURE_RESUME = re.compile(rf"^(?:resume|restart|start|continue|turn on|enable|unpause|un-pause)\s+{CAPTURE_TARGET}"
                            r"(?:\s+again)?$|^(?:go )?back on the record$")
CAPTURE = re.compile(r"^(save|snapshot|capture|bookmark|remember)\b.*\b(workspace|setup|session|state|where i am|this)\b")

# "open chrome and search X" / "switch to vs code, then type Y"
# Speech recognizers punctuate freely ("Open VS Code. Type import numpy.")
# and sometimes drop the "and" ("open chrome search numpy").
PAYLOAD_VERB = r"(?:type|write|enter|put|search|google|look up|look for|find|create|make|click|tap|press|select)"
COMPOUND = re.compile(rf"^(?:{OPEN_VERBS}|{SWITCH_VERBS})\s+(.+?)(?:\s*[,.;]\s*(?:and\s+(?:then\s+)?|then\s+)?"
                      rf"|\s+(?:and\s+(?:then\s+)?|then\s+)|\s+(?={PAYLOAD_VERB}\b))(.+)$", re.I)
TYPE_IN_APP = re.compile(r"^(?:type(?: out| in)?|write|enter|put)[\s,:]+(.+)$", re.I)
TYPE_ALONE = re.compile(r"^type(?: out)?[\s,:]+(.+?)(?:\s+in(?:to)?\s+(?:the\s+|my\s+)?"
                        r"(vs ?code|visual studio code|the editor|editor|chrome|brave|browser))?$", re.I)
WEB_SEARCH_IN_APP = re.compile(r"^(?:search|google|look up|look for|find)(?:\s+(?:google|the web|online|the internet))?"
                               r"(?:\s+for)?[\s,:]+(.+)$", re.I)
WEB_SEARCH = re.compile(r"^(?:google\s+(?:for\s+)?(.+)|search\s+(?:google|the web|online|the internet)\s+for\s+(.+)|"
                        r"(?:search|look up)\s+(?:for\s+)?(.+?)\s+(?:on|in|using)\s+(?:the\s+)?"
                        r"(?:google|chrome|brave|web|internet|browser))$", re.I)
FOLDER_LOCATION = re.compile(r"\s+(?:on|in|inside|under|to)\s+(?:the\s+|my\s+)?(desktop|documents|downloads|home)"
                             r"(?:\s+folder)?\b", re.I)
CREATE_FOLDER = re.compile(r"^(?:create|make|add|new)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:folder|directory)\b"
                           r"(?:\s+(?:called|named|with the name|name))?\s*(.*)$", re.I)
NEW_FILE = re.compile(r"^(?:(?:open|create|make|start|give me|add)\s+)?(?:up\s+)?(?:a\s+|an\s+)?(?:new|blank|empty)\s+"
                      r"(?:([\w+#]+)\s+)?file(?:\s+in\s+(?:the\s+|my\s+)?(?:vs ?code|visual studio code|code|editor))?$", re.I)
CREATE_FILE = re.compile(r"^(?:create|make|start)\s+(?:a\s+|an\s+)?([\w+#]+)\s+file"
                         r"(?:\s+in\s+(?:the\s+|my\s+)?(?:vs ?code|visual studio code|code|editor))?$", re.I)
NEW_TAB = re.compile(r"^(?:open\s+)?(?:a\s+)?new\s+(tab|window|incognito window|private window)"
                     r"(?:\s+in\s+(?:the\s+)?(chrome|brave|browser|vs ?code))?$", re.I)
NEW_TAB_KEYS = {"tab": "cmd+t", "window": "cmd+n", "incognito window": "cmd+shift+n",
                "private window": "cmd+shift+n"}
PRESS_KEYS = re.compile(r"^(?:press|hit|push)\s+(?:the\s+)?(.+?)(?:\s+key)?$", re.I)
CLICK = re.compile(r"^(?:double[- ]?click|click|tap|press|hit|select|choose)(?:\s+on)?\s+(?:the\s+|my\s+)?(.+?)"
                   r"(?:\s+(?:button|link|icon|option))?$", re.I)


def normalize(text):
    t = (text or "").strip()
    t = re.sub(r"[“”\"]", "", t)
    t = t.replace("’", "'")
    t = LEADING_FILLERS.sub("", t).strip()
    t = re.sub(r"[.!?,;:]+$", "", t).strip()
    t = TRAILING_FILLERS.sub("", t).strip()
    return re.sub(r"\s+", " ", t)


def _strip_target(t):
    t = re.sub(r"^(the|my|a|an|up)\s+", "", t.strip())
    t = re.sub(r"\s+(to the (front|foreground)|to front|window|app|application)$", "", t)
    return t.strip()


def route(text, known_projects=(), context=None) -> Intent:
    raw = text or ""
    t = normalize(raw)
    lower = t.lower()
    context = context or {}

    def mk(name, **slots):
        conf = slots.pop("_confidence", 1.0)
        return Intent(name=name, slots=slots, confidence=conf, text=raw, normalized=t)

    if not lower:
        return mk("clarify", reason="I didn't catch anything.", _confidence=0.0)
    if STOP_SPEAKING.match(lower):
        return mk("control.stop_speaking")
    if CANCEL.match(lower):
        return mk("control.cancel")
    if CONFIRM.match(lower):
        return mk("control.confirm", _confidence=1.0 if context.get("pending") else 0.6)
    # before the destructive check ("restart recording") and restore ("resume …")
    if CAPTURE_PAUSE.match(lower):
        return mk("capture.pause")
    if CAPTURE_RESUME.match(lower):
        return mk("capture.resume")

    # Compound and payload-carrying commands are parsed before the
    # destructive-word check: the text to type or search for is data,
    # never something we execute.
    if not QUESTION_START.match(lower):
        hit = _route_payload(t)
        if hit:
            return mk(hit[0], **hit[1])

    # "Can you open the project I worked on?" is a polite *command*: the
    # leading "can you" was stripped by normalize(), so a trailing "?" only
    # makes it a question when what's left doesn't start with an action verb.
    is_question = bool(QUESTION_START.match(lower)) or (
        raw.strip().endswith("?") and not ACTION_START.match(lower))

    if DESTRUCTIVE.search(lower) and not is_question:
        verb = DESTRUCTIVE.search(lower).group(0)
        return mk("unsupported", reason=f"I don't perform '{verb}' actions from voice or chat — please do that "
                                        f"yourself.", destructive=True)

    if CAPTURE.match(lower) and not is_question:
        return mk("workspace.capture")

    # restore / take me back
    m = re.match(rf"^{RESTORE_VERBS}\b\s*(.*)$", lower)
    if m and not is_question:
        rest = m.group(1)
        app = resolve_app(_strip_target(rest)) if rest else None
        if app and app != "browser" and not PROJECT_WORDS.search(rest):
            return mk("app.open", app=app)
        return mk("workspace.restore", query=rest or lower)
    if re.search(r"\b(where i left off|pick up where|continue where i)\b", lower) and not is_question:
        return mk("workspace.restore", query=lower)

    # open / launch
    m = re.match(rf"^{OPEN_VERBS}\b\s*(.*)$", lower)
    if m and not is_question:
        target = m.group(1).strip()
        in_editor = bool(IN_EDITOR.search(target))
        target_core = IN_EDITOR.sub("", target).strip()
        if not target_core:
            if in_editor:
                return mk("app.open", app="vscode")
            return mk("clarify", reason="What should I open? I can open VS Code, Chrome, Brave, Terminal or one of your projects.",
                      _confidence=0.3)
        fname = FILENAME.search(target_core)
        if fname and not PROJECT_WORDS.search(target_core):
            return mk("file.open", filename=fname.group(0))
        app = resolve_app(_strip_target(target_core))
        if app and not PROJECT_WORDS.search(target_core) and not in_editor:
            if app == "browser":
                return mk("app.open", app="browser")
            return mk("app.open", app=app)
        if PROJECT_WORDS.search(target_core) or in_editor or _mentions_project(target_core, known_projects) \
                or re.search(r"\b(i was|i've been|i had)\b", target_core):
            return mk("project.open", query=target_core)
        # any other installed app ("open Spotify"); the controller checks it exists
        return mk("app.open", app_name=_strip_target(target_core), _confidence=0.7)

    # switch / bring to front
    m = re.match(rf"^{SWITCH_VERBS}\s+(.+)$", lower)
    if m and not is_question:
        target = _strip_target(m.group(1))
        app = resolve_app(target)
        if app:
            return mk("app.activate", app=app)
        if _mentions_project(target, known_projects) or PROJECT_WORDS.search(target):
            return mk("project.open", query=target)

    if SUMMARIZE.search(lower):
        return mk("episode.summarize", query=lower)

    m = SEARCH.match(lower)
    if m:
        query = re.match(SEARCH.pattern, t, re.I).group(1)
        front = context.get("frontmost")
        # "search what is a car" is a web question, and so is any search said
        # while a browser is in front — unless memory/history is named
        names_memory = re.match(r"^(?:in |through )?my (?:memory|activity|history|captured)\b", m.group(1))
        if not names_memory and (QUESTION_START.match(m.group(1)) or front in ("chrome", "brave")):
            return mk("web.search", query=query, app=front if front in ("chrome", "brave") else "browser")
        if not QUESTION_START.match(m.group(1)):
            return mk("memory.search", query=m.group(1))

    # a bare app name, e.g. answering "what should I open?"
    if len(lower.split()) <= 3:
        app = resolve_app(_strip_target(lower))
        if app and app != "browser":
            return mk("app.open", app=app, _confidence=0.7)

    if is_question or len(lower.split()) >= 3:
        return mk("memory.question", question=t)
    return mk("clarify", reason=f"I'm not sure what you'd like me to do with \"{t}\". You can ask about your "
                                "activity, or say \"open VS Code\" or \"restore my last workspace\".", _confidence=0.3)


def _route_payload(t):
    """(intent, slots) for search / type / create-folder commands, else None.
    Works on the case-preserving normalized text so typed text keeps its case."""
    lone = _route_single(t)
    if lone and lone[0] == "file.new":
        return lone
    m = COMPOUND.match(t)
    if m:
        app = resolve_app(_strip_target(m.group(1).lower()))
        rest = m.group(2).strip()
        if app in ("chrome", "brave", "browser"):
            s = WEB_SEARCH_IN_APP.match(rest)
            if s:
                return "web.search", {"query": s.group(1).strip(), "app": app}
        if app in ("vscode", "chrome", "brave"):
            ty = TYPE_IN_APP.match(rest)
            if ty:
                return "text.type", {"text": ty.group(1).strip(), "app": app}
        if app and TYPE_IN_APP.match(rest):
            return "unsupported", {"reason": "I can only type into VS Code, Chrome or Brave."}
        if app:
            follow = _route_single(rest)
            if follow and follow[0] in ("ui.click", "keys.press"):
                return follow[0], {**follow[1], "app": app}
            if follow and follow[0] in ("folder.create", "file.new"):
                return follow
            return None
    return lone


def _route_single(t):
    m = NEW_FILE.match(t) or CREATE_FILE.match(t)
    if m and (m.group(1) is None or m.group(1).lower() in FILE_EXTENSIONS):
        return "file.new", {"language": (m.group(1) or "text").lower()}
    m = NEW_TAB.match(t)
    if m:
        app = resolve_app(m.group(2)) if m.group(2) else None
        return "keys.press", {"keys": NEW_TAB_KEYS[m.group(1).lower()], **({"app": app} if app else {})}
    m = PRESS_KEYS.match(t)
    if m and normalize_keys(m.group(1)):
        return "keys.press", {"keys": normalize_keys(m.group(1))}
    m = CLICK.match(t)
    if m:
        return "ui.click", {"target": m.group(1).strip()}
    m = WEB_SEARCH.match(t)
    if m:
        return "web.search", {"query": next(g for g in m.groups() if g).strip(), "app": "browser"}
    m = TYPE_ALONE.match(t)
    if m:
        app = resolve_app(m.group(2)) if m.group(2) else "vscode"
        return "text.type", {"text": m.group(1).strip(), "app": app}
    m = CREATE_FOLDER.match(t)
    if m:
        rest = m.group(1)
        loc = FOLDER_LOCATION.search(" " + rest)
        location = loc.group(1).lower() if loc else "desktop"
        if loc:
            rest = (" " + rest)[:loc.start()] + (" " + rest)[loc.end():]
        name = re.sub(r"^(?:called|named|with the name|name)\s+", "", rest.strip(), flags=re.I).strip()
        return "folder.create", {"folder": name or "New Folder", "location": location}
    return None


def _mentions_project(text, known_projects):
    t = re.sub(r"[^a-z0-9]", "", text.lower())
    return any(len(p) >= 3 and re.sub(r"[^a-z0-9]", "", p.lower()) in t for p in known_projects)


LLM_PROMPT = """Classify the user's request for a desktop memory assistant into exactly one intent.
Allowed intents: {intents}.
Allowed app ids for app.open/app.activate: {apps}.
Reply with JSON only: {{"intent": "...", "app": "...", "query": "..."}} (omit unused keys).
If the request is to delete, send, buy, run a command or anything not listed, use "unsupported".
Request: {text}"""


def classify_with_llm(text, client, model) -> Optional[Intent]:
    """Optional fallback for utterances the rules sent to `clarify`. The
    model only labels; its JSON is validated against the allowlist."""
    if client is None:
        return None
    try:
        resp = client.chat.completions.create(
            model=model, temperature=0, max_tokens=80,
            messages=[{"role": "user", "content": LLM_PROMPT.format(
                intents=", ".join(sorted(INTENTS - {"control.confirm", "control.cancel"} - PAYLOAD_INTENTS)),
                apps=", ".join(APPS), text=text[:500])}],
        )
        raw = resp.choices[0].message.content.strip()
        data = json.loads(re.search(r"\{.*\}", raw, re.S).group(0))
    except Exception:
        return None
    name = data.get("intent")
    if name not in INTENTS or name in ("control.confirm",) or name in PAYLOAD_INTENTS:
        return None
    slots = {}
    if name in ("app.open", "app.activate"):
        if data.get("app") not in APPS:
            return None
        slots["app"] = data["app"]
    elif name == "memory.question":
        slots["question"] = text
    elif data.get("query"):
        slots["query"] = str(data["query"])[:300]
    return Intent(name=name, slots=slots, confidence=0.6, source="llm", text=text, normalized=normalize(text))
