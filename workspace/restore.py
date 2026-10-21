"""
Workspace restoration: snapshot -> validated plan -> confirmed execution.

  plan(snapshot)     inspects every recorded resource *now* (does the
                     folder still exist? the file? is the browser
                     installed?) and returns steps marked ready / missing
                     / unavailable / info. Nothing is executed.
  execute(snapshot, step_ids)
                     runs only the selected ready steps through the
                     AppController (allowlisted, validated, verified) and
                     reports each step's actual result.

Rules this enforces:
  - restore only what was recorded; never substitute another project or
    folder when a path is missing — it's reported as missing instead
  - never check out a git branch (could discard uncommitted work): the
    branch is surfaced as information with the command to run
  - browser tabs and Terminal windows are side effects, so execution
    always requires an explicit step selection (the "confirm" step)
"""
import os

from control.app_control import AppController, PathValidationError, validate_path, validate_url

BROWSER_NAMES = {"chrome": "Chrome", "brave": "Brave"}
MAX_TABS = 15


def _step(step_id, kind, label, status, reason="", target=None, args=None, default_selected=None):
    return {
        "step_id": step_id, "kind": kind, "label": label, "status": status, "reason": reason,
        "target": target, "args": args or {},
        "selected": (status == "ready") if default_selected is None else default_selected,
    }


def plan(snapshot, controller: AppController):
    res = snapshot.get("resources") or {}
    steps = []

    vs = res.get("vscode") or {}
    folder = vs.get("folder")
    if folder:
        try:
            real = validate_path(folder, kind="dir")
            steps.append(_step("vscode_folder", "vscode_folder", f"Open {os.path.basename(real)} in VS Code",
                               "ready", "folder exists", real))
        except PathValidationError as exc:
            steps.append(_step("vscode_folder", "vscode_folder", f"Open {folder} in VS Code", "missing", str(exc), folder))
    for i, f in enumerate(vs.get("files") or []):
        label = f"Open {f.get('path') or os.path.basename(f['abs_path'])}" + (f" at line {f['line']}" if f.get("line") else "")
        try:
            real = validate_path(f["abs_path"], kind="file")
            steps.append(_step(f"vscode_file_{i}", "vscode_file", label, "ready", "file exists", real,
                               {"line": f.get("line")}))
        except PathValidationError as exc:
            steps.append(_step(f"vscode_file_{i}", "vscode_file", label, "missing", str(exc), f["abs_path"]))

    term = res.get("terminal") or {}
    if term.get("cwd"):
        try:
            real = validate_path(term["cwd"], kind="dir")
            steps.append(_step("terminal", "terminal", f"Open a Terminal window in {real}", "ready",
                               f"last command there: {term.get('last_command') or '—'}", real))
        except PathValidationError as exc:
            steps.append(_step("terminal", "terminal", f"Open Terminal in {term['cwd']}", "missing", str(exc), term["cwd"]))

    for conn, tabs in (res.get("browser") or {}).items():
        urls = [t["url"] for t in tabs if validate_url(t.get("url", ""))]
        name = BROWSER_NAMES.get(conn, conn)
        if not urls:
            continue
        installed = controller.executor.dry_run or controller.is_installed(conn)
        reason = f"{len(urls)} tab(s) visited during the episode and still open at its end"
        if len(urls) > MAX_TABS:
            reason += f"; only the first {MAX_TABS} will be opened"
            urls = urls[:MAX_TABS]
        steps.append(_step(f"browser_{conn}", "browser", f"Reopen {len(urls)} tab(s) in {name}",
                           "ready" if installed else "unavailable",
                           reason if installed else f"{name} is not installed",
                           conn, {"urls": urls, "titles": [t.get("title") for t in tabs][:len(urls)]}))

    git = res.get("git") or {}
    if git.get("branch"):
        repo = git.get("repo_root") or folder
        cmd = f"git -C {repo} checkout {git['branch']}" if repo else f"git checkout {git['branch']}"
        steps.append(_step("git_branch", "info", f"You were on branch {git['branch']}", "info",
                           f"Not switched automatically (could discard uncommitted work). Run: {cmd}",
                           git["branch"], {"command": cmd}, default_selected=False))

    ready = [s for s in steps if s["status"] == "ready"]
    missing = [s for s in steps if s["status"] in ("missing", "unavailable")]
    return {
        "snapshot_id": snapshot.get("snapshot_id"),
        "version": snapshot.get("version"),
        "project": snapshot.get("project"),
        "episode_id": snapshot.get("episode_id"),
        "episode_title": snapshot.get("episode_title"),
        "as_of": snapshot.get("as_of"),
        "steps": steps,
        "ready_count": len(ready),
        "missing_count": len(missing),
        "requires_confirmation": True,
        "limitations": [
            "Unsaved editor buffers, scroll positions and terminal history are not captured, so they can't be restored.",
            "Browser tabs reopen as new tabs in the existing window; tabs that are already open may appear twice.",
        ],
    }


def execute(snapshot, step_ids, controller: AppController):
    p = plan(snapshot, controller)
    wanted = set(step_ids or [])
    results = []
    for step in p["steps"]:
        if step["step_id"] not in wanted:
            continue
        if step["status"] == "info":
            continue  # informational only (e.g. git branch) — never executed
        if step["status"] != "ready":
            results.append({"step_id": step["step_id"], "label": step["label"], "ok": False,
                            "status": "skipped", "message": f"Not restorable: {step['reason']}"})
            continue
        kind = step["kind"]
        if kind == "vscode_folder":
            r = controller.open_in_vscode(step["target"], kind="dir")
        elif kind == "vscode_file":
            r = controller.open_in_vscode(step["target"], line=step["args"].get("line"), kind="file")
        elif kind == "terminal":
            r = controller.open_terminal_at(step["target"])
        elif kind == "browser":
            r = controller.open_urls(step["target"], step["args"]["urls"])
        else:
            continue
        results.append({"step_id": step["step_id"], "label": step["label"], **r.to_dict()})
    executed = [r for r in results if r.get("status") != "skipped"]
    ok = [r for r in executed if r.get("ok")]
    if not results:
        overall = "nothing_selected"
    elif any(r.get("status") == "dry_run" for r in executed):
        overall = "dry_run"
    elif executed and len(ok) == len(executed) and len(executed) == len(results):
        overall = "success"
    elif ok:
        overall = "partial"
    else:
        overall = "failed"
    return {"snapshot_id": p["snapshot_id"], "version": p["version"], "project": p["project"],
            "status": overall, "results": results, "plan": p}
