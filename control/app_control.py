"""
Safe macOS application control.

Everything the assistant can do to the desktop goes through this module,
and this module can only do a small allowlisted set of things:

  open / activate an allowlisted app   (VS Code, Chrome, Brave, Terminal, Finder)
  open any other *installed* app by name (found in the Applications folders)
  open a new, unsaved file of a given language in VS Code
  open a validated folder or file in VS Code (optionally at a line)
  open a Terminal window at a validated directory
  open validated http(s) URLs in Chrome or Brave (incl. a Google search)
  type a single line of plain text into VS Code, Chrome or Brave
  create a new, empty folder in Desktop / Documents / Downloads / home

Nothing here ever runs a shell, and no caller — in particular no LLM —
can pass a command line: requests name an app id from APPS and/or a
path that is validated (absolute, exists, inside an allowed root,
right kind) before any argv is built. argv lists are passed straight
to subprocess without a shell.

Every action is *verified* before it is reported as done: after
`open -b <bundle id>` we poll `lsappinfo` (no extra macOS permission
needed) until the app is running and frontmost. Results distinguish
"done and verified" from "requested but not verifiable" from "failed",
and the assistant only says "VS Code is open" for the first.

GRAPHMEMOS_DRY_RUN_ACTIONS=1 swaps in an executor that records argv
instead of launching anything (used by the test suite); such results are
reported as `dry_run`, never as success.
"""
import difflib
import os
import plistlib
import re
import shutil
import subprocess
import sys
import time
from dataclasses import asdict, dataclass, field
from typing import List, Optional
from urllib.parse import quote_plus, urlparse

from core import config


@dataclass(frozen=True)
class AppSpec:
    app_id: str
    name: str
    bundle_id: str
    aliases: tuple
    app_paths: tuple


APPS = {
    "vscode": AppSpec("vscode", "VS Code", "com.microsoft.VSCode",
                      ("vs code", "vscode", "visual studio code", "visual studio", "code", "my editor",
                       "the editor", "editor", "v s code", "vs-code", "vsc"),
                      ("/Applications/Visual Studio Code.app", "~/Applications/Visual Studio Code.app")),
    "chrome": AppSpec("chrome", "Chrome", "com.google.Chrome",
                      ("chrome", "google chrome", "google"),
                      ("/Applications/Google Chrome.app", "~/Applications/Google Chrome.app")),
    "brave": AppSpec("brave", "Brave", "com.brave.Browser",
                     ("brave", "brave browser"),
                     ("/Applications/Brave Browser.app", "~/Applications/Brave Browser.app")),
    "terminal": AppSpec("terminal", "Terminal", "com.apple.Terminal",
                        ("terminal", "my terminal", "the terminal", "shell", "command line", "console"),
                        ("/System/Applications/Utilities/Terminal.app", "/Applications/Utilities/Terminal.app")),
    "finder": AppSpec("finder", "Finder", "com.apple.finder",
                      ("finder", "file manager", "files"),
                      ("/System/Library/CoreServices/Finder.app",)),
}
BROWSER_APPS = ("chrome", "brave")
GENERIC_BROWSER_WORDS = ("browser", "the browser", "my browser", "web browser", "internet")

MAX_URLS_PER_ACTION = 20

# Typing is keystrokes into the frontmost app, so it is limited to apps
# where stray text is harmless — never Terminal — and to one line (no
# newline means Enter is never pressed).
TYPE_APPS = ("vscode", "chrome", "brave")
MAX_TYPE_CHARS = 500
FOLDER_LOCATIONS = {"desktop": "~/Desktop", "documents": "~/Documents", "downloads": "~/Downloads", "home": "~"}
FOLDER_NAME = re.compile(r"^[\w][\w .()\-]{0,99}$")
APP_DIRS = ("/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities",
            "~/Applications", "/System/Library/CoreServices/Applications")
FILE_EXTENSIONS = {
    "python": ".py", "py": ".py", "javascript": ".js", "js": ".js", "typescript": ".ts", "ts": ".ts",
    "react": ".tsx", "tsx": ".tsx", "jsx": ".jsx", "html": ".html", "css": ".css", "markdown": ".md", "md": ".md",
    "json": ".json", "yaml": ".yaml", "text": ".txt", "txt": ".txt", "plain": ".txt", "java": ".java", "c": ".c",
    "c++": ".cpp", "cpp": ".cpp", "go": ".go", "golang": ".go", "rust": ".rs", "ruby": ".rb", "swift": ".swift",
    "kotlin": ".kt", "shell": ".sh", "bash": ".sh", "sql": ".sql", "php": ".php", "notebook": ".ipynb",
    "jupyter": ".ipynb", "r": ".r", "csv": ".csv", "toml": ".toml",
}


def installed_apps():
    """{display name: app path} for apps in the standard Applications folders."""
    found = {}
    for d in APP_DIRS:
        d = os.path.expanduser(d)
        try:
            names = os.listdir(d)
        except OSError:
            continue
        for n in names:
            if n.endswith(".app"):
                found.setdefault(n[:-4], os.path.join(d, n))
    return found


def find_app(name, apps=None):
    """Best installed-app match for a spoken name, or None."""
    apps = installed_apps() if apps is None else apps
    want = re.sub(r"[^a-z0-9]", "", (name or "").lower())
    want = re.sub(r"(app|application)$", "", want) or want
    if len(want) < 2:
        return None
    keyed = {re.sub(r"[^a-z0-9]", "", n.lower()): n for n in apps}
    if want in keyed:
        return keyed[want]
    starts = sorted((k for k in keyed if k.startswith(want) and len(want) >= 3), key=len)
    if starts:
        return keyed[starts[0]]
    close = difflib.get_close_matches(want, list(keyed), n=1, cutoff=0.82)
    return keyed[close[0]] if close else None


def bundle_id_of(app_path):
    try:
        with open(os.path.join(app_path, "Contents", "Info.plist"), "rb") as f:
            return plistlib.load(f).get("CFBundleIdentifier")
    except (OSError, plistlib.InvalidFileException, ValueError):
        return None


KEYSTROKE_DENIED = re.compile(r"1002|-1743|-1719|-25211|not allowed|not authori[sz]ed|assistive", re.I)


def resolve_app(text: str) -> Optional[str]:
    """Map spoken/typed app names to an allowlisted app id (or None)."""
    t = re.sub(r"[^a-z0-9 ]", " ", (text or "").lower())
    t = re.sub(r"\s+", " ", t).strip()
    t = re.sub(r"^(the|my|a)\s+", "", t)
    t = re.sub(r"\s+(app|application|window|please|for me|now)$", "", t).strip()
    if not t:
        return None
    for spec in APPS.values():
        if t == spec.app_id or t in spec.aliases:
            return spec.app_id
    for spec in sorted(APPS.values(), key=lambda s: -max(len(a) for a in s.aliases)):
        for alias in sorted(spec.aliases, key=len, reverse=True):
            if len(alias) > 3 and re.search(rf"\b{re.escape(alias)}\b", t):
                return spec.app_id
    if t in GENERIC_BROWSER_WORDS or t.endswith("browser"):
        return "browser"
    return None


@dataclass
class ActionResult:
    action: str
    target: str
    ok: bool
    status: str               # done | already_running | failed | dry_run | unsupported | invalid
    message: str
    verified: bool = False
    verification: str = ""
    argv: Optional[List[str]] = None
    details: dict = field(default_factory=dict)

    def to_dict(self):
        return asdict(self)


class PathValidationError(ValueError):
    pass


def allowed_roots():
    roots = [os.path.realpath(os.path.expanduser("~")), "/Volumes"]
    extra = config.get("GRAPHMEMOS_ALLOWED_ROOTS")
    if extra:
        roots += [os.path.realpath(os.path.expanduser(p)) for p in extra.split(os.pathsep) if p]
    return roots


def validate_path(path, kind="any", roots=None):
    """Returns the real, absolute path or raises PathValidationError."""
    if not isinstance(path, str) or not path.strip():
        raise PathValidationError("no path given")
    if "\x00" in path or len(path) > 4096:
        raise PathValidationError("invalid path")
    expanded = os.path.expanduser(path.strip())
    if not os.path.isabs(expanded):
        raise PathValidationError(f"not an absolute path: {path}")
    real = os.path.realpath(expanded)
    roots = roots or allowed_roots()
    if not any(real == r or real.startswith(r.rstrip("/") + "/") for r in roots):
        raise PathValidationError(f"{real} is outside the allowed folders ({', '.join(roots)})")
    if not os.path.exists(real):
        raise PathValidationError(f"{real} does not exist")
    if kind == "dir" and not os.path.isdir(real):
        raise PathValidationError(f"{real} is not a folder")
    if kind == "file" and not os.path.isfile(real):
        raise PathValidationError(f"{real} is not a file")
    return real


def validate_url(url):
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    return parsed.scheme in ("http", "https") and bool(parsed.netloc) and len(url) < 4096


# ---------------------------------------------------------------------------
# Executors
# ---------------------------------------------------------------------------

class MacExecutor:
    dry_run = False

    def run(self, argv, timeout=10, input=None):
        try:
            proc = subprocess.run(argv, capture_output=True, text=True, timeout=timeout, shell=False, input=input)
            return proc.returncode, proc.stdout, proc.stderr
        except FileNotFoundError as exc:
            return 127, "", str(exc)
        except subprocess.TimeoutExpired:
            return 124, "", f"timed out after {timeout}s"


class DryRunExecutor:
    """Records what would run. lsappinfo queries are answered as 'not
    running' so nothing is ever reported as verified."""
    dry_run = True

    def __init__(self):
        self.calls = []

    def run(self, argv, timeout=10, input=None):
        self.calls.append(list(argv))
        return 0, "", ""


class UnavailableExecutor:
    """Inside Docker (or on a non-Mac host) there is no desktop to control:
    every call fails fast with an explanation instead of a missing binary."""
    dry_run = False
    available = False
    reason = "desktop control isn't available here"

    def run(self, argv, timeout=10, input=None):
        return 127, "", self.reason


def default_executor():
    if config.flag("GRAPHMEMOS_DRY_RUN_ACTIONS"):
        return DryRunExecutor()
    if config.in_container() or sys.platform != "darwin":
        return UnavailableExecutor()
    return MacExecutor()


# ---------------------------------------------------------------------------
# Controller
# ---------------------------------------------------------------------------

class AppController:
    def __init__(self, executor=None, verify_timeout=6.0, poll_interval=0.25, sleep=time.sleep, ui=None):
        self.executor = executor or default_executor()
        self.ui = ui      # control.ui_control.UIController, when the helper is set up
        self.verify_timeout = verify_timeout
        self.poll_interval = poll_interval
        self.sleep = sleep

    @property
    def available(self):
        """False when there is no desktop to act on (Docker, non-Mac host)."""
        return getattr(self.executor, "available", True)

    # ---- state queries (lsappinfo: no Automation permission needed) ----

    def is_installed(self, app_id):
        spec = APPS[app_id]
        for p in spec.app_paths:
            if os.path.isdir(os.path.expanduser(p)):
                return True
        rc, out, _ = self.executor.run(["mdfind", f"kMDItemCFBundleIdentifier == '{spec.bundle_id}'"], timeout=5)
        return rc == 0 and bool(out.strip())

    def is_running(self, app_id):
        rc, out, _ = self.executor.run(["lsappinfo", "info", "-only", "pid", "-app", APPS[app_id].bundle_id], timeout=3)
        return rc == 0 and bool(re.search(r'"pid"\s*=\s*\d+', out))

    def frontmost_bundle(self):
        rc, asn, _ = self.executor.run(["lsappinfo", "front"], timeout=3)
        asn = asn.strip()
        if rc != 0 or not asn:
            return None
        rc, out, _ = self.executor.run(["lsappinfo", "info", "-only", "bundleid", asn], timeout=3)
        m = re.search(r'"CFBundleIdentifier"\s*=\s*"([^"]+)"', out)
        return m.group(1) if m else None

    def frontmost_app(self):
        bundle = self.frontmost_bundle()
        if not bundle:
            return None
        for spec in APPS.values():
            if spec.bundle_id == bundle:
                return {"app_id": spec.app_id, "name": spec.name, "bundle_id": bundle}
        return {"app_id": None, "name": bundle.split(".")[-1], "bundle_id": bundle}

    def _verify(self, app_id, need_front=True):
        return self._verify_bundle(APPS[app_id].bundle_id, need_front)

    def _bundle_running(self, bundle_id):
        rc, out, _ = self.executor.run(["lsappinfo", "info", "-only", "pid", "-app", bundle_id], timeout=3)
        return rc == 0 and bool(re.search(r'"pid"\s*=\s*\d+', out))

    def _verify_bundle(self, bundle_id, need_front=True):
        deadline = time.monotonic() + self.verify_timeout
        running = front = False
        while True:
            running = self._bundle_running(bundle_id)
            front = self.frontmost_bundle() == bundle_id
            if running and (front or not need_front):
                return True, "running and frontmost" if front else "running"
            if time.monotonic() >= deadline:
                break
            self.sleep(self.poll_interval)
        if running:
            return (not need_front), "running but not frontmost"
        return False, "not running after launch request"

    def pick_browser(self, recent_browser=None):
        """'the browser' → whichever allowlisted browser makes most sense:
        the recently used one if given, else the one running, else installed."""
        if recent_browser in BROWSER_APPS and self.is_installed(recent_browser):
            return recent_browser
        for app_id in BROWSER_APPS:
            if self.is_running(app_id):
                return app_id
        for app_id in BROWSER_APPS:
            if self.is_installed(app_id):
                return app_id
        return None

    # ---- actions -----------------------------------------------------------

    def _dry(self, action, target, argv, message):
        return ActionResult(action, target, ok=False, status="dry_run", argv=argv,
                            message=f"(dry run) would {message} — nothing was launched")

    def open_app(self, app_id):
        if app_id not in APPS:
            return ActionResult("open_app", str(app_id), False, "unsupported",
                                f"I can only open {', '.join(s.name for s in APPS.values())}.")
        spec = APPS[app_id]
        if not self.executor.dry_run and not self.is_installed(app_id):
            return ActionResult("open_app", spec.name, False, "failed", f"{spec.name} isn't installed on this Mac.")
        was_running = (not self.executor.dry_run) and self.is_running(app_id)
        # `open -b` launches the app if needed or activates the existing
        # instance — it never starts a duplicate copy.
        argv = ["open", "-b", spec.bundle_id]
        if self.executor.dry_run:
            self.executor.run(argv)
            return self._dry("open_app", spec.name, argv, f"open {spec.name}")
        rc, _, err = self.executor.run(argv, timeout=15)
        if rc != 0:
            return ActionResult("open_app", spec.name, False, "failed",
                                f"macOS refused to open {spec.name}: {err.strip() or f'exit {rc}'}", argv=argv)
        verified, how = self._verify(app_id)
        if not verified:
            return ActionResult("open_app", spec.name, False, "failed",
                                f"I asked macOS to open {spec.name}, but it is {how}.",
                                verified=False, verification=how, argv=argv)
        if was_running:
            return ActionResult("open_app", spec.name, True, "already_running",
                                f"{spec.name} was already running — it's in front now.",
                                verified=True, verification=how, argv=argv)
        return ActionResult("open_app", spec.name, True, "done", f"{spec.name} is open.",
                            verified=True, verification=how, argv=argv)

    def open_any_app(self, name):
        """Open an installed app that isn't in the APPS allowlist ("open Spotify")."""
        resolved = resolve_app(name)
        if resolved in APPS:
            return self.open_app(resolved)
        app_name = find_app(name)
        if not app_name:
            return ActionResult("open_app", str(name), False, "not_found", f"I couldn't find an app called “{name}”.")
        path = installed_apps()[app_name]
        bundle = bundle_id_of(path)
        argv = ["open", "-b", bundle] if bundle else ["open", "-a", path]
        if self.executor.dry_run:
            self.executor.run(argv)
            return self._dry("open_app", app_name, argv, f"open {app_name}")
        was_running = bool(bundle) and self._bundle_running(bundle)
        rc, _, err = self.executor.run(argv, timeout=15)
        if rc != 0:
            return ActionResult("open_app", app_name, False, "failed",
                                f"macOS refused to open {app_name}: {err.strip() or f'exit {rc}'}", argv=argv)
        if not bundle:
            return ActionResult("open_app", app_name, True, "done", f"Asked macOS to open {app_name}.", argv=argv,
                                verification="no bundle id to verify against")
        verified, how = self._verify_bundle(bundle)
        if not verified:
            return ActionResult("open_app", app_name, False, "failed", f"I asked macOS to open {app_name}, but it is {how}.",
                                verification=how, argv=argv)
        return ActionResult("open_app", app_name, True, "already_running" if was_running else "done",
                            f"{app_name} {'was already running — it' if was_running else 'is open; it'}'s in front."
                            if was_running else f"{app_name} is open.",
                            verified=True, verification=how, argv=argv)

    def new_file(self, language="text", folder=None):
        """Open a new, unsaved file of `language` in VS Code. The path doesn't
        exist yet, so VS Code shows an empty editor in that language and only
        writes the file if the user saves it."""
        ext = FILE_EXTENSIONS.get((language or "text").lower().strip())
        if not ext:
            return ActionResult("new_file", str(language), False, "unsupported",
                                f"I don't know what kind of file “{language}” is.")
        folder = folder or os.path.expanduser("~/Desktop")
        try:
            folder = validate_path(folder, kind="dir")
        except PathValidationError as exc:
            return ActionResult("new_file", str(folder), False, "invalid", f"Can't create a file there: {exc}")
        n = 1
        while os.path.exists(os.path.join(folder, f"untitled-{n}{ext}")):
            n += 1
        path = os.path.join(folder, f"untitled-{n}{ext}")
        cli = self._code_cli()
        if not cli:
            return ActionResult("new_file", path, False, "failed", "The VS Code `code` command isn't installed "
                                "(in VS Code: ⌘⇧P → “Shell Command: Install 'code' command in PATH”).")
        argv = [cli, "--reuse-window", path]
        if self.executor.dry_run:
            self.executor.run(argv)
            return self._dry("new_file", path, argv, f"open a new {language} file in VS Code")
        rc, _, err = self.executor.run(argv, timeout=20)
        if rc != 0:
            return ActionResult("new_file", path, False, "failed", f"VS Code couldn't open it: {err.strip() or f'exit {rc}'}",
                                argv=argv)
        verified, how = self._verify("vscode")
        kind = language.capitalize() if len(language) > 3 else language.upper()
        return ActionResult("new_file", path, verified, "done" if verified else "failed",
                            f"Opened a new {kind} file in VS Code ({os.path.basename(path)} in {folder} — "
                            "it's saved only when you save it)." if verified else f"VS Code is {how}.",
                            verified=verified, verification=how, argv=argv)

    def activate_app(self, app_id):
        if app_id not in APPS:
            return ActionResult("activate_app", str(app_id), False, "unsupported",
                                f"I can only switch to {', '.join(s.name for s in APPS.values())}.")
        result = self.open_app(app_id)
        result.action = "activate_app"
        if result.ok:
            result.message = f"{APPS[app_id].name} is in front."
        return result

    def _code_cli(self):
        for p in ("/usr/local/bin/code", "/opt/homebrew/bin/code",
                  "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"):
            if os.path.exists(p):
                return p
        return shutil.which("code")

    def open_in_vscode(self, path, line=None, kind="any"):
        """Open a validated folder or file in VS Code. A folder already open
        in a window is focused rather than opened twice (VS Code's own
        de-duplication); a file opens in the current window."""
        try:
            real = validate_path(path, kind=kind)
        except PathValidationError as exc:
            return ActionResult("open_in_vscode", str(path), False, "invalid", f"Can't open in VS Code: {exc}")
        is_dir = os.path.isdir(real)
        if is_dir:
            argv = ["open", "-b", APPS["vscode"].bundle_id, real]
        else:
            cli = self._code_cli()
            line_no = int(line) if isinstance(line, (int, float, str)) and str(line).isdigit() else None
            if cli:
                argv = [cli, "--reuse-window", "--goto", f"{real}:{line_no or 1}"]
            else:
                argv = ["open", "-b", APPS["vscode"].bundle_id, real]
        what = f"{'folder' if is_dir else 'file'} {real}" + (f" at line {line}" if line and not is_dir else "")
        if self.executor.dry_run:
            self.executor.run(argv)
            return self._dry("open_in_vscode", real, argv, f"open {what} in VS Code")
        if not self.is_installed("vscode"):
            return ActionResult("open_in_vscode", real, False, "failed", "VS Code isn't installed on this Mac.")
        rc, _, err = self.executor.run(argv, timeout=20)
        if rc != 0:
            return ActionResult("open_in_vscode", real, False, "failed",
                                f"VS Code couldn't open {what}: {err.strip() or f'exit {rc}'}", argv=argv)
        verified, how = self._verify("vscode")
        return ActionResult("open_in_vscode", real, verified, "done" if verified else "failed",
                            (f"Opened {what} in VS Code." if verified else
                             f"Asked VS Code to open {what}, but VS Code is {how}."),
                            verified=verified,
                            verification=how + ("; which folder/file is shown isn't independently checked"
                                                if verified else ""),
                            argv=argv)

    def open_terminal_at(self, path):
        try:
            real = validate_path(path, kind="dir")
        except PathValidationError as exc:
            return ActionResult("open_terminal_at", str(path), False, "invalid", f"Can't open Terminal there: {exc}")
        argv = ["open", "-b", APPS["terminal"].bundle_id, real]
        if self.executor.dry_run:
            self.executor.run(argv)
            return self._dry("open_terminal_at", real, argv, f"open a Terminal window at {real}")
        rc, _, err = self.executor.run(argv, timeout=10)
        if rc != 0:
            return ActionResult("open_terminal_at", real, False, "failed",
                                f"Terminal couldn't open {real}: {err.strip() or f'exit {rc}'}", argv=argv)
        verified, how = self._verify("terminal")
        return ActionResult("open_terminal_at", real, verified, "done" if verified else "failed",
                            f"Opened a Terminal window at {real}." if verified else f"Terminal is {how}.",
                            verified=verified, verification=how, argv=argv)

    def open_urls(self, browser_id, urls):
        if browser_id not in BROWSER_APPS:
            return ActionResult("open_urls", str(browser_id), False, "unsupported", "Only Chrome and Brave are supported.")
        valid = [u for u in urls if validate_url(u)]
        skipped = len(urls) - len(valid)
        valid = list(dict.fromkeys(valid))[:MAX_URLS_PER_ACTION]
        spec = APPS[browser_id]
        if not valid:
            return ActionResult("open_urls", spec.name, False, "invalid", "No valid http(s) URLs to open.")
        argv = ["open", "-b", spec.bundle_id, *valid]
        if self.executor.dry_run:
            self.executor.run(argv)
            return self._dry("open_urls", spec.name, argv, f"open {len(valid)} tab(s) in {spec.name}")
        if not self.is_installed(browser_id):
            return ActionResult("open_urls", spec.name, False, "failed", f"{spec.name} isn't installed on this Mac.")
        rc, _, err = self.executor.run(argv, timeout=20)
        if rc != 0:
            return ActionResult("open_urls", spec.name, False, "failed",
                                f"{spec.name} refused the URLs: {err.strip() or f'exit {rc}'}", argv=argv)
        verified, how = self._verify(browser_id, need_front=False)
        msg = f"Opened {len(valid)} tab(s) in {spec.name}." if verified else f"{spec.name} is {how}."
        if skipped:
            msg += f" Skipped {skipped} non-web URL(s)."
        return ActionResult("open_urls", spec.name, verified, "done" if verified else "failed", msg,
                            verified=verified, verification=how, argv=argv, details={"opened": valid})

    def web_search(self, browser_id, query):
        query = (query or "").strip()[:300]
        if not query:
            return ActionResult("web_search", str(browser_id), False, "invalid", "What should I search for?")
        result = self.open_urls(browser_id, [f"https://www.google.com/search?q={quote_plus(query)}"])
        result.action = "web_search"
        result.details["query"] = query
        if result.ok:
            result.message = f"Searched Google for “{query}” in {APPS[browser_id].name}."
        return result

    def type_text(self, app_id, text):
        """Bring an allowlisted app to the front, then send `text` as
        keystrokes. The text is an osascript *argument*, never part of the
        script, so it can't inject AppleScript."""
        if app_id not in TYPE_APPS:
            return ActionResult("type_text", str(app_id), False, "unsupported",
                                f"I can only type into {', '.join(APPS[a].name for a in TYPE_APPS)}.")
        text = (text or "").strip()
        if not text or len(text) > MAX_TYPE_CHARS or any(ord(c) < 32 for c in text):
            return ActionResult("type_text", APPS[app_id].name, False, "invalid",
                                f"I can only type one line of up to {MAX_TYPE_CHARS} characters.")
        spec = APPS[app_id]
        argv = ["osascript", "-e", "on run argv", "-e",
                'tell application "System Events" to keystroke (item 1 of argv)', "-e", "end run", text]
        if self.executor.dry_run:
            self.executor.run(["open", "-b", spec.bundle_id])
            self.executor.run(argv)
            return self._dry("type_text", spec.name, argv, f"type “{text}” into {spec.name}")
        opened = self.open_app(app_id)
        if not opened.ok:
            opened.action = "type_text"
            return opened
        if opened.status == "done":
            self.sleep(1.5)  # freshly launched: give the window time to take keyboard focus
        if self.frontmost_bundle() != spec.bundle_id:
            return ActionResult("type_text", spec.name, False, "failed",
                                f"{spec.name} lost focus, so I didn't type anything.", argv=argv)
        if self.ui is not None and self.ui.available:
            typed = self.ui.type_text(text)
            if typed.ok:
                typed.target = spec.name
                typed.message = f"Typed “{text}” into {spec.name}."
                return typed
        rc, _, err = self.executor.run(argv, timeout=15)
        if rc == 0:
            return ActionResult("type_text", spec.name, True, "done", f"Typed “{text}” into {spec.name}.",
                                verified=False, argv=argv,
                                verification=f"{spec.name} was frontmost; where the text landed isn't checked")
        if KEYSTROKE_DENIED.search(err or "") and app_id == "vscode" and self._code_cli():
            # No Accessibility permission: `code -` opens the text in a new
            # untitled editor instead, which needs no permission.
            alt = [self._code_cli(), "--reuse-window", "-"]
            rc2, _, err2 = self.executor.run(alt, timeout=15, input=text)
            if rc2 == 0:
                return ActionResult("type_text", spec.name, True, "done",
                                    f"Put “{text}” in a new VS Code tab (typing needs Accessibility permission "
                                    "for GraphMemOS in System Settings → Privacy & Security → Accessibility).",
                                    verified=False, argv=alt, verification="code CLI accepted the text")
            err = err2 or err
        if KEYSTROKE_DENIED.search(err or ""):
            return ActionResult("type_text", spec.name, False, "failed",
                                "macOS blocked the keystrokes. Allow GraphMemOS (or the Python/Terminal app running "
                                "it) in System Settings → Privacy & Security → Accessibility.", argv=argv)
        return ActionResult("type_text", spec.name, False, "failed",
                            f"Typing into {spec.name} failed: {err.strip() or f'exit {rc}'}", argv=argv)

    def create_folder(self, name, location="desktop"):
        """Create one new, empty folder. Never overwrites or creates parents."""
        name = (name or "").strip()
        if location not in FOLDER_LOCATIONS:
            return ActionResult("create_folder", str(location), False, "unsupported",
                                f"I can create folders in {', '.join(FOLDER_LOCATIONS)}.")
        if not FOLDER_NAME.match(name) or ".." in name:
            return ActionResult("create_folder", name, False, "invalid",
                                f"“{name}” isn't a folder name I'll create — use letters, numbers, spaces, - _ . ( ).")
        try:
            parent = validate_path(os.path.expanduser(FOLDER_LOCATIONS[location]), kind="dir")
        except PathValidationError as exc:
            return ActionResult("create_folder", name, False, "invalid", f"Can't create a folder there: {exc}")
        target = os.path.join(parent, name)
        if self.executor.dry_run:
            return self._dry("create_folder", target, None, f"create the folder {target}")
        if os.path.exists(target):
            return ActionResult("create_folder", target, os.path.isdir(target),
                                "already_exists" if os.path.isdir(target) else "failed",
                                f"{target} already exists — I left it as it is." if os.path.isdir(target)
                                else f"A file named {name} already exists in {parent}.")
        try:
            os.mkdir(target)
        except OSError as exc:
            return ActionResult("create_folder", target, False, "failed", f"Couldn't create {target}: {exc.strerror}")
        ok = os.path.isdir(target)
        return ActionResult("create_folder", target, ok, "done" if ok else "failed",
                            f"Created the folder {name} in {location.capitalize()} ({target})." if ok
                            else f"Asked to create {target}, but it isn't there.",
                            verified=ok, verification="folder exists" if ok else "folder missing")
