"""
Seeing and operating the frontmost app's UI (click by name, type, keys).

The GraphMemOS Control helper (integrations/control) does the Accessibility
work and exits; this module decides what it may do:

  - clicks go to an element *found on screen* by fuzzy-matching the spoken
    name ("the alexprofie" → button "Alex"), never to raw coordinates
    from a caller
  - elements whose label looks destructive (Delete, Pay, Send, Sign out…)
    are never clicked
  - nothing is clicked, typed or pressed while Terminal-like or settings
    apps are frontmost
  - key presses are limited to an allowlist of navigation/editing combos

The helper is launched through LaunchServices (`open`) so macOS attributes
Accessibility permission to "GraphMemOS Control" by name, like the speech
helper. In dry-run mode nothing is launched.
"""
import difflib
import json
import os
import re
import tempfile
import time

from control.app_control import ActionResult, AppController, default_executor
from core import config

HELPER_APP = os.path.join(config.REPO_ROOT, "integrations", "control", "GraphMemOSControl.app")
HELPER_TIMEOUT = 12

BLOCKED_BUNDLES = {
    "com.apple.Terminal", "com.googlecode.iterm2", "dev.warp.Warp-Stable", "net.kovidgoyal.kitty",
    "com.github.wez.wezterm", "io.alacritty", "com.apple.systempreferences", "com.apple.Settings",
    "com.apple.keychainaccess", "com.apple.ActivityMonitor",
}
DANGEROUS_LABEL = re.compile(
    r"\b(delete|remove|erase|trash|uninstall|sign ?out|log ?out|buy|purchase|pay|checkout|place order|send|"
    r"transfer|withdraw|format|reset|shut ?down|restart|discard|unsubscribe|deactivate|revoke|wipe|empty)\b", re.I)
ALLOWED_KEYS = {
    "return", "escape", "tab", "shift+tab", "space", "up", "down", "left", "right", "pageup", "pagedown",
    "home", "end", "cmd+n", "cmd+t", "cmd+shift+n", "cmd+shift+t", "cmd+l", "cmd+f", "cmd+s", "cmd+z",
    "cmd+shift+z", "cmd+w", "cmd+a", "cmd+c", "cmd+v", "cmd+r", "cmd+[", "cmd+]", "cmd+=", "cmd+-", "cmd+0",
    "cmd+1", "cmd+2", "cmd+3", "cmd+4", "cmd+5", "cmd+6", "cmd+7", "cmd+8", "cmd+9", "cmd+b", "cmd+p",
    "ctrl+tab", "ctrl+shift+tab", "cmd+shift+[", "cmd+shift+]", "cmd+/",
}
GENERIC_WORDS = {"the", "a", "an", "on", "button", "link", "tab", "icon", "option", "item", "menu", "field", "box",
                 "that", "this", "please"}
SPOKEN_KEYS = {
    "enter": "return", "return": "return", "escape": "escape", "esc": "escape", "tab": "tab", "space": "space",
    "spacebar": "space", "up": "up", "down": "down", "left": "left", "right": "right", "page up": "pageup",
    "page down": "pagedown", "home": "home", "end": "end", "up arrow": "up", "down arrow": "down",
    "left arrow": "left", "right arrow": "right",
}
MODIFIERS = {"command": "cmd", "cmd": "cmd", "shift": "shift", "control": "ctrl", "ctrl": "ctrl",
             "option": "alt", "alt": "alt"}


def normalize_keys(spoken):
    """'command shift t' / 'Cmd+T' / 'enter' → 'cmd+shift+t' / 'cmd+t' / 'return' (or None)."""
    s = re.sub(r"[+\-]", " ", (spoken or "").lower()).strip()
    s = re.sub(r"\s+(key|button)$", "", s)
    if s in SPOKEN_KEYS:
        return SPOKEN_KEYS[s]
    mods, key = [], None
    words = s.split()
    i = 0
    while i < len(words):
        w = words[i]
        if w in MODIFIERS:
            mods.append(MODIFIERS[w])
        elif i + 1 < len(words) and f"{w} {words[i + 1]}" in SPOKEN_KEYS:
            key = SPOKEN_KEYS[f"{w} {words[i + 1]}"]
            i += 1
        elif w in SPOKEN_KEYS:
            key = SPOKEN_KEYS[w]
        elif len(w) == 1:
            key = w
        else:
            return None
        i += 1
    if not key:
        return None
    order = [m for m in ("cmd", "ctrl", "alt", "shift") if m in mods]
    return "+".join(order + [key])


def _norm(s):
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()


# Words people add when naming a thing ("the Alex profile") that the
# label itself often lacks ("Alex"); tried both with and without.
SOFT_WORDS = {"profile", "account", "user", "person", "page", "window", "file", "folder", "website", "site"}


def _split_glued(word):
    """Speech recognition glues a name to the noun after it, often misheard:
    "alexprofie" → ["alex", "profile"]. Splits off the best-matching trailing
    soft word, keeping at least a 3-letter name in front."""
    if any(difflib.SequenceMatcher(None, word, soft).ratio() >= 0.8 for soft in SOFT_WORDS):
        return [word]                       # "profile", "profiles", "acount"
    best = None
    for soft in SOFT_WORDS:
        for k in range(max(3, len(soft) - 2), len(soft) + 2):
            if len(word) - k < 3:
                continue
            ratio = difflib.SequenceMatcher(None, word[-k:], soft).ratio()
            if ratio >= 0.8 and (best is None or (ratio, k) > best[:2]):
                best = (ratio, k, soft)
    return [word[:-best[1]], best[2]] if best else [word]


def match_score(target, label):
    """0..1 similarity between a spoken target and an element label."""
    words = [part for w in _norm(target).split() if w not in GENERIC_WORDS for part in _split_glued(w)]
    core = [w for w in words if w not in SOFT_WORDS]
    score = _score(words, label)
    if core and core != words:
        score = max(score, _score(core, label) * 0.97)
    return score


def _score(t_words, label):
    l_norm = _norm(label)
    if not t_words or not l_norm:
        return 0.0
    t, tc, lc = " ".join(t_words), "".join(t_words), l_norm.replace(" ", "")
    if t == l_norm or tc == lc:
        return 1.0
    l_words = l_norm.split()
    if all(w in l_words for w in t_words):
        return 0.92 - min(0.2, 0.02 * (len(l_words) - len(t_words)))
    if len(lc) >= 3 and lc in tc:            # "alexprofile" ⊇ "alex"
        return 0.85 * min(1.0, len(lc) / max(4, len(tc)) + 0.35)
    if len(tc) >= 3 and tc in lc:            # "alex" ⊆ "alexsprofile"
        return 0.88
    best = difflib.SequenceMatcher(None, tc, lc).ratio()
    for w in l_words:                        # one misheard word: "alexprofie" ~ "alex profile"
        best = max(best, difflib.SequenceMatcher(None, tc, w).ratio() * 0.95)
    return round(best * 0.9, 3)


def best_matches(target, elements, threshold=0.6):
    scored = []
    for e in elements:
        s = match_score(target, e.get("label", ""))
        if s >= threshold:
            # prefer real controls over text cells when scores tie
            bonus = 0.02 if e.get("role") in ("AXButton", "AXLink", "AXMenuItem", "AXRadioButton", "AXTab") else 0
            scored.append((s + bonus, e))
    scored.sort(key=lambda p: -p[0])
    return scored


class UIController:
    def __init__(self, executor=None, helper_app=HELPER_APP, sleep=time.sleep, frontmost_bundle=None):
        self.executor = executor or default_executor()
        self.helper_app = helper_app
        self.sleep = sleep
        # checked *before* typing/pressing — the helper only reports the app afterwards
        self.frontmost_bundle = frontmost_bundle or AppController(executor=self.executor).frontmost_bundle

    @property
    def available(self):
        return os.path.isdir(self.helper_app)

    def _call(self, *args, timeout=HELPER_TIMEOUT):
        if not self.available:
            return {"status": "not_built",
                    "error": "Screen control isn't built yet — run integrations/control/build.sh."}
        workdir = tempfile.mkdtemp(prefix="gm-ctl-")
        out = os.path.join(workdir, "result.json")
        argv = ["open", "-n", "-g", "-a", self.helper_app, "--args", *args, "--output", out]
        rc, _, err = self.executor.run(argv, timeout=10)
        if self.executor.dry_run:
            return {"status": "dry_run", "argv": argv}
        if rc != 0:
            return {"status": "error", "error": f"couldn't start GraphMemOS Control: {err.strip()[:200]}"}
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if os.path.exists(out):
                try:
                    with open(out, encoding="utf-8") as f:
                        return json.load(f)
                except ValueError:
                    pass
            self.sleep(0.05)
        return {"status": "timeout", "error": "GraphMemOS Control didn't answer. If an Accessibility prompt is "
                                              "showing, allow it and try again."}

    def status(self):
        return self._call("--cmd", "status", timeout=5)

    def request_permission(self):
        return self._call("--cmd", "prompt", timeout=5)

    def _not_ready(self, action, data):
        st = data.get("status")
        if st == "dry_run":
            return ActionResult(action, "", False, "dry_run", "(dry run) would use GraphMemOS Control — nothing was done",
                                argv=data.get("argv"))
        if st == "not_trusted":
            self.request_permission()
        return ActionResult(action, "", False, "failed", data.get("error") or f"screen control failed ({st})")

    def snapshot(self, bundle_id=None):
        args = ["--cmd", "snapshot"] + (["--bundle", bundle_id] if bundle_id else [])
        return self._call(*args)

    def describe(self, limit=60):
        """Compact view of the frontmost window for the agent's next step."""
        snap = self.snapshot()
        if snap.get("status") != "ok":
            return {"ok": False, "error": snap.get("error") or snap.get("status")}
        seen, items = set(), []
        for e in snap.get("elements", []):
            key = (e["role"], e["label"])
            if key in seen or not e["label"].strip():
                continue
            seen.add(key)
            items.append(f"{e['role'].removeprefix('AX').lower()}: {e['label'][:70]}")
            if len(items) >= limit:
                break
        return {"ok": True, "app": snap.get("app"), "window": snap.get("window"), "elements": items}

    def _blocked(self, bundle_id):
        return bundle_id in BLOCKED_BUNDLES

    def click(self, target):
        target = (target or "").strip()
        if not target:
            return ActionResult("click", "", False, "invalid", "What should I click?")
        snap = self.snapshot()
        if snap.get("status") != "ok":
            return self._not_ready("click", snap)
        app = snap.get("app") or "the app"
        if self._blocked(snap.get("bundle_id")):
            return ActionResult("click", target, False, "unsupported", f"I don't click things in {app}.")
        matches = best_matches(target, snap.get("elements", []))
        if not matches:
            return ActionResult("click", target, False, "failed",
                                f"I can't see anything called “{target}” in {app}.",
                                details={"app": app, "window": snap.get("window")})
        score, el = matches[0]
        rivals = [e for s, e in matches[1:4] if s >= score - 0.03 and _norm(e["label"]) != _norm(el["label"])]
        if rivals:
            options = " or ".join(f"“{e['label']}”" for e in [el] + rivals[:2])
            return ActionResult("click", target, False, "ambiguous", f"Did you mean {options}?",
                                details={"candidates": [el["label"]] + [e["label"] for e in rivals]})
        if DANGEROUS_LABEL.search(el["label"]):
            return ActionResult("click", el["label"], False, "unsupported",
                                f"I won't click “{el['label']}” — that could delete, send or pay for something. "
                                "Please click it yourself.")
        res = self._call("--cmd", "press", "--path", el["path"], "--label", el["label"])
        if res.get("status") != "ok":
            return ActionResult("click", el["label"], False, "failed",
                                res.get("error") or f"Couldn't click “{el['label']}”.")
        verb = "Selected" if res.get("how") == "focus" else "Clicked"
        return ActionResult("click", el["label"], True, "done", f"{verb} “{el['label']}” in {app}.",
                            verified=False, verification=f"{res.get('how')} sent; result not re-checked",
                            details={"app": app, "role": el["role"], "score": round(score, 2)})

    def _refuse_if_blocked(self, action, what):
        bundle = None if self.executor.dry_run else self.frontmost_bundle()
        if bundle in BLOCKED_BUNDLES:
            name = bundle.split(".")[-1]
            return ActionResult(action, what, False, "unsupported", f"I don't {action.replace('_', ' ')} in {name}.")
        return None

    def type_text(self, text):
        text = (text or "").strip()
        if not text or len(text) > 500 or any(ord(c) < 32 for c in text):
            return ActionResult("type_text", "", False, "invalid", "I can only type one line of up to 500 characters.")
        refused = self._refuse_if_blocked("type_text", text)
        if refused:
            return refused
        res = self._call("--cmd", "type", "--text", text)
        if res.get("status") != "ok":
            return self._not_ready("type_text", res)
        return ActionResult("type_text", res.get("app", ""), True, "done", f"Typed “{text}” into {res.get('app')}.",
                            verification="keystrokes sent to the frontmost app")

    def press_keys(self, spoken):
        combo = normalize_keys(spoken)
        if not combo or combo not in ALLOWED_KEYS:
            return ActionResult("press_keys", str(spoken), False, "unsupported",
                                f"I don't press “{spoken}”. I can press navigation and editing keys like Enter, "
                                "Tab, arrows, ⌘T, ⌘N, ⌘L, ⌘F or ⌘S.")
        refused = self._refuse_if_blocked("press_keys", combo)
        if refused:
            return refused
        res = self._call("--cmd", "keys", "--keys", combo)
        if res.get("status") != "ok":
            return self._not_ready("press_keys", res)
        return ActionResult("press_keys", combo, True, "done", f"Pressed {combo} in {res.get('app')}.",
                            verification="key event sent to the frontmost app")
