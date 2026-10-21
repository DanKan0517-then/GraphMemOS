"""
Assistant orchestration: one entry point (`handle`) for typed and spoken
input. Voice and text share every step — intent routing, memory
retrieval (the same ReasoningEngine that backs /live/ask), app control,
workspace restoration — so a spoken question gets exactly the answer the
same typed question would.

Responses are structured and honest:
  status   answered | no_data | success | failed | needs_confirmation |
           cancelled | unsupported | clarify | dry_run
  reply    text for the transcript
  speech   shorter text for text-to-speech
  action   what was requested, what was executed, and the verified result
  citations / evidence   the captured episodes/events an answer rests on

Conversation context (last referenced episodes, a pending restoration
awaiting "yes") is persisted per conversation in the state store, so
follow-ups like "summarize that session" work across restarts too.
"""
import logging
import os
import re
from urllib.parse import quote_plus
import time
import uuid
from datetime import datetime

from assistant import intent_router
from assistant.agent import DesktopAgent
from assistant.resolver import match_project, resolve_episode
from control.app_control import APPS, BROWSER_APPS
from workspace import restore as restore_mod

log = logging.getLogger("graphmemos.assistant")

# Requests that need planning: several actions, or actions the rules have no
# intent for ("scroll down", "close this tab", "go back").
ACTION_VERBS = re.compile(r"\b(open|launch|click|tap|press|type|write|search|google|go to|visit|create|make|select|"
                          r"choose|scroll|close|switch|play|pause|reload|refresh|navigate|fill|log in|sign in|"
                          r"go back|go forward|zoom|maximi[sz]e|minimi[sz]e|copy|paste|save)\b")
IMPERATIVE_START = re.compile(r"^(scroll|close|go back|go forward|play|pause|reload|refresh|navigate|visit|zoom|"
                              r"maximi[sz]e|minimi[sz]e|fill|log in|sign in|copy|paste|save|find|show me|put|set)\b")
DESKTOP_INTENTS = {"app.open", "app.activate", "project.open", "file.open", "text.type", "folder.create", "file.new",
                   "ui.click", "keys.press", "workspace.restore", "control.confirm"}
NO_DESKTOP_REPLY = ("I can't control apps from here — this GraphMemOS runs in Docker (or on a system without the "
                    "desktop helpers), so it can't reach your apps, windows or keyboard. Asking about your activity, "
                    "searching your memory and pausing recording all still work.")
SINGLE_STEP = {"app.open", "app.activate", "project.open", "file.open", "memory.search", "memory.question"}
FOLLOW_UP_REF = re.compile(r"\b(that|this|the same) (session|episode|one|task|time)\b|\b(in it|during it|then|there)\b")


def _speech(text, limit=260):
    t = re.sub(r"`([^`]*)`", r"\1", text or "")
    t = re.sub(r"https?://\S+", "a link", t)
    t = re.sub(r"[*_#>]", "", t)
    if len(t) <= limit:
        return t
    cut = t[:limit]
    end = max(cut.rfind(". "), cut.rfind("? "), cut.rfind("! "))
    return (cut[:end + 1] if end > 80 else cut.rstrip() + "…")


class AssistantService:
    def __init__(self, *, state, episode_service, engine_factory, controller, snapshots,
                 llm_client_factory=None, clock=datetime.now, ui=None, capture=None):
        self.state = state
        self.episodes = episode_service
        self.engine_factory = engine_factory      # (scope=None) -> ReasoningEngine over live episodes
        self.controller = controller
        self.snapshots = snapshots
        self.llm_client_factory = llm_client_factory
        self.clock = clock
        self.ui = ui
        self.capture = capture        # pause() / resume() / status() for live recording
        self.agent = DesktopAgent(controller, ui, self) if ui is not None and controller.available else None

    # ---- entry point -----------------------------------------------------

    def preview(self, text, conversation_id=None):
        """Route without executing anything — lets the UI say "Opening VS
        Code." immediately while the real (verified) action runs."""
        context = self.state.get_context(conversation_id) if conversation_id else {}
        context["frontmost"] = self._frontmost_id()
        projects = {ep.project for ep in self.episodes.episodes if ep.project}
        intent = intent_router.route(text, known_projects=projects, context=context)
        progress = None
        if self._wants_agent(intent):
            return {"intent": intent.to_dict(), "progress_speech": "On it.", "phase": "executing"}
        if intent.name in ("app.open", "app.activate"):
            app = intent.slots.get("app")
            name = APPS[app].name if app in APPS else "the browser"
            progress = f"{'Opening' if intent.name == 'app.open' else 'Switching to'} {name}."
        elif intent.name == "project.open":
            progress = "Opening that project."
        elif intent.name == "file.open":
            progress = f"Opening {intent.slots.get('filename')}."
        elif intent.name == "web.search":
            progress = f"Searching for {intent.slots.get('query')}."
        elif intent.name == "text.type":
            progress = "Typing that."
        elif intent.name == "folder.create":
            progress = f"Creating the folder {intent.slots.get('folder')}."
        elif intent.name == "file.new":
            progress = f"Opening a new {intent.slots.get('language')} file."
        elif intent.name in ("capture.pause", "capture.resume"):
            progress = None
        elif intent.name == "ui.click" and intent.slots.get("app"):
            progress = f"Opening {APPS[intent.slots['app']].name if intent.slots['app'] in APPS else 'it'}."
        elif intent.name == "workspace.restore":
            progress = "Looking for that workspace."
        elif intent.name == "control.confirm" and context.get("pending"):
            progress = "Restoring your workspace."
        phase = "executing" if intent.name in ("app.open", "app.activate", "project.open", "file.open", "web.search",
                                               "text.type", "folder.create", "file.new", "ui.click", "keys.press") \
            or (intent.name == "control.confirm" and context.get("pending")) else "thinking"
        return {"intent": intent.to_dict(), "progress_speech": progress, "phase": phase}

    def handle(self, text, conversation_id=None, source="text"):
        started = time.perf_counter()
        conversation_id = conversation_id or uuid.uuid4().hex[:12]
        context = self.state.get_context(conversation_id)
        episodes = list(self.episodes.episodes)
        projects = [ep.project for ep in episodes if ep.project]

        frontmost = self._frontmost_id()
        intent = intent_router.route(text, known_projects=set(projects), context={**context, "frontmost": frontmost})
        client = model = None
        if self.llm_client_factory and intent.normalized and (intent.name == "clarify" or self._wants_agent(intent)):
            client, model = self.llm_client_factory()
        if intent.name == "clarify" and client and not self.agent:
            llm_intent = intent_router.classify_with_llm(intent.normalized, client, model)
            if llm_intent:
                intent = llm_intent

        history = self.state.turns(conversation_id, limit=6)
        self.state.add_turn(conversation_id, "user", text, {"source": source})
        try:
            resp = None
            if client and self._wants_agent(intent):
                front = self.controller.frontmost_app()
                resp = self.agent.run(intent.normalized, client, model, history=history,
                                      frontmost=(front or {}).get("name"))
                if resp is not None:
                    intent.source = "agent"
            if resp is None:
                resp = self._dispatch(intent, context, episodes)
        except Exception as exc:  # never leave the user without an answer
            log.exception("assistant failed")
            resp = {"status": "failed", "reply": f"Something went wrong handling that: {exc}"}

        resp.setdefault("speech", _speech(resp.get("reply", "")))
        resp.setdefault("citations", [])
        resp.setdefault("evidence", [])
        resp.setdefault("action", None)
        resp["intent"] = intent.to_dict()
        resp["conversation_id"] = conversation_id
        resp["source"] = source
        resp["elapsed_ms"] = round((time.perf_counter() - started) * 1000)

        ctx_update = resp.pop("_context", None)
        if ctx_update is not None:
            context.update(ctx_update)
        if resp.get("citations"):
            context["last_episode_ids"] = [c["episode_id"] for c in resp["citations"]]
        context["last_intent"] = intent.name
        self.state.set_context(conversation_id, context)
        resp["turn_id"] = self.state.add_turn(conversation_id, "assistant", resp["reply"],
                                              {k: resp[k] for k in ("status", "intent", "action", "citations")})
        return resp

    def _dispatch(self, intent, context, episodes):
        name = intent.name
        if name == "control.stop_speaking":
            return {"status": "success", "reply": "Okay.", "speech": "", "client_action": "stop_speaking"}
        if name == "control.cancel":
            if context.get("pending"):
                return {"status": "cancelled", "reply": "Cancelled — nothing was restored.", "_context": {"pending": None}}
            return {"status": "cancelled", "reply": "Okay, nothing to cancel."}
        if name == "control.confirm":
            return self._confirm(context)
        if name in ("capture.pause", "capture.resume"):
            return self._capture_toggle(name == "capture.pause")
        if not self.controller.available:
            if name == "web.search":
                # no desktop, but the browser showing the dashboard can open it
                url = f"https://www.google.com/search?q={quote_plus(intent.slots['query'])}"
                return {"status": "success", "reply": f"Here are the results for “{intent.slots['query']}”: {url}",
                        "speech": f"Searching for {intent.slots['query']}.", "client_action": "open_url", "url": url}
            if name in DESKTOP_INTENTS and not (name == "control.confirm" and not context.get("pending")):
                return {"status": "unsupported", "reply": NO_DESKTOP_REPLY}
        if name == "unsupported":
            return {"status": "unsupported", "reply": intent.slots.get("reason", "I can't do that.")}
        if name == "clarify":
            return {"status": "clarify", "reply": intent.slots.get("reason", "Could you rephrase that?")}
        if name == "app.open" and intent.slots.get("app_name"):
            return self._run_action(self.controller.open_any_app(intent.slots["app_name"]),
                                    f"Open {intent.slots['app_name']}")
        if name in ("app.open", "app.activate"):
            return self._open_app(intent.slots["app"], name, episodes)
        if name == "file.new":
            return self._run_action(self.controller.new_file(intent.slots.get("language", "text"), self.new_file_folder()),
                                    f"New {intent.slots.get('language', 'text')} file in VS Code")
        if name in ("ui.click", "keys.press"):
            return self._ui_action(intent, episodes)
        if name == "project.open":
            return self._open_project(intent.slots.get("query", ""), episodes, context)
        if name == "file.open":
            return self._open_file(intent.slots["filename"], episodes)
        if name == "web.search":
            return self._web_search(intent.slots["query"], intent.slots.get("app") or "browser", episodes)
        if name == "text.type":
            return self._run_action(self.controller.type_text(intent.slots.get("app") or "vscode", intent.slots["text"]),
                                    f"Type “{intent.slots['text']}”")
        if name == "folder.create":
            return self._run_action(self.controller.create_folder(intent.slots["folder"], intent.slots.get("location")),
                                    f"Create folder {intent.slots['folder']}")
        if name == "workspace.restore":
            return self._plan_restore(intent.slots.get("query", ""), episodes, context)
        if name == "workspace.capture":
            return self._capture(episodes)
        if name == "episode.summarize":
            return self._summarize(intent.slots.get("query", ""), episodes, context)
        if name == "memory.search":
            return self._search(intent.slots["query"], episodes)
        return self._question(intent.slots.get("question") or intent.normalized, episodes, context)

    # ---- apps --------------------------------------------------------------

    def _recent_browser(self, episodes):
        for ep in reversed(episodes):
            for e in reversed(ep.events):
                if e.connector in BROWSER_APPS:
                    return e.connector
        return None

    def _open_app(self, app_id, intent_name, episodes):
        if app_id == "browser":
            app_id = self.controller.pick_browser(self._recent_browser(episodes))
            if not app_id:
                return {"status": "failed", "reply": "I couldn't find Chrome or Brave on this Mac."}
        result = (self.controller.activate_app(app_id) if intent_name == "app.activate"
                  else self.controller.open_app(app_id))
        action = {"requested": f"{'Switch to' if intent_name == 'app.activate' else 'Open'} {APPS[app_id].name}",
                  "executed": result.argv, "result": result.to_dict()}
        status = "success" if result.ok else ("dry_run" if result.status == "dry_run" else "failed")
        return {"status": status, "reply": result.message, "action": action,
                "progress_speech": f"Opening {APPS[app_id].name}." if intent_name == "app.open" else None}

    def _run_action(self, result, requested):
        status = "success" if result.ok else ("dry_run" if result.status == "dry_run" else "failed")
        return {"status": status, "reply": result.message,
                "action": {"requested": requested, "executed": result.argv, "result": result.to_dict()}}

    # ---- recording pause -----------------------------------------------------

    def _capture_toggle(self, pause):
        if self.capture is None:
            return {"status": "unsupported", "reply": "Pausing recording isn't available here."}
        before = self.capture.status()
        if pause and before.get("paused"):
            return {"status": "success", "reply": "Recording is already paused. Say “resume recording” when you're ready."}
        if not pause and not before.get("paused"):
            return {"status": "success", "reply": "Recording is already on."}
        after = self.capture.pause() if pause else self.capture.resume()
        ok = bool(after.get("paused")) == pause
        if not ok:
            return {"status": "failed", "reply": f"I couldn't {'pause' if pause else 'resume'} recording."}
        return {"status": "success",
                "reply": ("Recording paused — nothing is captured until you resume." if pause
                          else "Recording resumed."),
                "action": {"requested": "Pause recording" if pause else "Resume recording", "executed": None,
                           "result": after}}

    # ---- screen control ----------------------------------------------------

    def _frontmost_id(self):
        try:
            front = self.controller.frontmost_app()
        except Exception:
            return None
        return (front or {}).get("app_id")

    def _wants_agent(self, intent):
        if self.agent is None:
            return False
        if intent.name == "unsupported" and not intent.slots.get("destructive"):
            return True
        if intent.name == "clarify":
            return True
        if intent.name == "app.open" and intent.slots.get("app_name"):
            return False if len(intent.slots["app_name"].split()) <= 2 else True
        lower = intent.normalized.lower()
        verbs = len(ACTION_VERBS.findall(lower))
        if verbs >= 3:
            return True
        if verbs == 2 and intent.name in SINGLE_STEP:
            return True
        return intent.name == "memory.question" and bool(IMPERATIVE_START.match(lower))

    def _ui_action(self, intent, episodes):
        if self.ui is None:
            return {"status": "unsupported", "reply": "Screen control isn't set up on this Mac."}
        app = intent.slots.get("app")
        steps = []
        if app:
            opened = self._open_app(app, "app.activate", episodes)
            steps.append(opened)
            if opened["status"] == "failed":
                return opened
            self.controller.sleep(1.0)   # let the window appear before reading it
        if intent.name == "keys.press":
            result = self.ui.press_keys(intent.slots["keys"])
            return self._run_action(result, f"Press {intent.slots['keys']}")
        target = intent.slots["target"]
        result = self.ui.click(target)
        # a freshly opened window (e.g. Chrome's profile picker) can take a moment to fill in
        for _ in range(3 if app else 1):
            if result.status != "failed" or "can't see" not in result.message:
                break
            self.controller.sleep(0.8)
            result = self.ui.click(target)
        resp = self._run_action(result, f"Click {target}")
        if result.status == "ambiguous":
            resp["status"] = "clarify"
        return resp

    # ---- agent backend (tools that need assistant state) ---------------------

    def pick_browser(self):
        return self.controller.pick_browser(self._recent_browser(list(self.episodes.episodes)))

    def open_project(self, query):
        r = self._open_project(query, list(self.episodes.episodes), {})
        return {"ok": r["status"] == "success", "status": r["status"], "message": r["reply"]}

    def ask_memory(self, question):
        r = self._question(question, list(self.episodes.episodes), {})
        return {"ok": r["status"] == "answered", "answer": r["reply"][:1500]}

    def new_file_folder(self):
        """Folder of the most recent VS Code workspace, else the Desktop."""
        for snap in self.state.list_snapshots(limit=20):
            folder = ((snap.get("resources") or {}).get("vscode") or {}).get("folder")
            if folder and os.path.isdir(folder):
                return folder
        return None

    def _web_search(self, query, app_id, episodes):
        if app_id == "browser":
            app_id = self.controller.pick_browser(self._recent_browser(episodes))
            if not app_id:
                return {"status": "failed", "reply": "I couldn't find Chrome or Brave on this Mac."}
        return self._run_action(self.controller.web_search(app_id, query), f"Search the web for “{query}”")

    # ---- projects / files --------------------------------------------------

    def _open_project(self, query, episodes, context):
        ep, why = resolve_episode(query, episodes, context=context, now=self.clock(), require_coding=True,
                                  breaks=self._breaks())
        named = match_project(query, episodes)
        generic = re.sub(r"\b(my|the|project|repo|repository|folder|workspace|codebase|in|vs ?code|code)\b", "", query).strip()
        if ep is None or (generic and not named and not re.search(r"\b(i was|yesterday|today|last|previous|before)\b", query)):
            what = f"'{generic}'" if generic else "that"
            return {"status": "no_data", "reply": f"I couldn't find a project matching {what} in your captured activity."}
        snap = self.snapshots.for_episode(ep.episode_id)
        folder = ((snap or {}).get("resources", {}).get("vscode") or {}).get("folder") if snap else None
        if not folder:
            return {"status": "no_data",
                    "reply": f"I found {ep.project or 'the episode'} ({ep.title}), but no project folder was recorded for it, "
                             "so I can't tell which folder to open.",
                    "citations": self._cite([ep])}
        result = self.controller.open_in_vscode(folder, kind="dir")
        action = {"requested": f"Open {ep.project or folder} in VS Code", "executed": result.argv,
                  "result": result.to_dict(), "resolution": why}
        status = "success" if result.ok else ("dry_run" if result.status == "dry_run" else "failed")
        reply = (f"Opened {ep.project} in VS Code ({folder})." if result.ok else result.message)
        return {"status": status, "reply": reply, "action": action, "citations": self._cite([ep]),
                "progress_speech": f"Opening {ep.project or 'the project'} in VS Code."}

    def _open_file(self, filename, episodes):
        hits = [e for ep in episodes for e in ep.events
                if e.file_path and e.file_path.lower() == filename.lower() and e.metadata.get("abs_path")]
        if not hits:
            return {"status": "no_data", "reply": f"I haven't seen you work on {filename}, so I don't know where it is."}
        latest = max(hits, key=lambda e: e.timestamp)
        result = self.controller.open_in_vscode(latest.metadata["abs_path"], line=latest.metadata.get("line"), kind="file")
        status = "success" if result.ok else ("dry_run" if result.status == "dry_run" else "failed")
        return {"status": status, "reply": result.message,
                "action": {"requested": f"Open {filename} in VS Code", "executed": result.argv, "result": result.to_dict()}}

    # ---- workspace ---------------------------------------------------------

    def _breaks(self):
        out = []
        for b in getattr(self.episodes, "breaks", []) or []:
            try:
                out.append(datetime.fromisoformat(b))
            except ValueError:
                pass
        return out

    def _plan_restore(self, query, episodes, context):
        ep, why = resolve_episode(query, episodes, context=context, now=self.clock(),
                                  require_coding=True, breaks=self._breaks())
        if ep is None:
            return {"status": "no_data", "reply": f"I couldn't find a workspace to restore: {why}."}
        snap = self.snapshots.for_episode(ep.episode_id)
        if not snap:
            return {"status": "no_data", "citations": self._cite([ep]),
                    "reply": f"I found the episode ({ep.title}), but no restorable workspace was recorded for it."}
        p = restore_mod.plan(snap, self.controller)
        ready = [s for s in p["steps"] if s["status"] == "ready"]
        missing = [s for s in p["steps"] if s["status"] in ("missing", "unavailable")]
        if not ready:
            reasons = "; ".join(f"{s['label']}: {s['reason']}" for s in missing) or "nothing restorable was recorded"
            return {"status": "failed", "plan": p, "citations": self._cite([ep]),
                    "reply": f"I can't restore {ep.project or ep.title}: {reasons}."}
        listing = "; ".join(s["label"] for s in ready)
        miss = f" Unavailable: {'; '.join(s['label'] + ' (' + s['reason'] + ')' for s in missing)}." if missing else ""
        reply = (f"I found {ep.project or 'your workspace'} — {ep.title} ({ep.end.strftime('%a %H:%M')}). "
                 f"Restoring will: {listing}.{miss} Say \"yes\" or press Restore to continue, or \"cancel\".")
        speech = (f"I found your {ep.project or ''} workspace from {ep.end.strftime('%A at %H:%M')}. "
                  f"I'll do {len(ready)} step{'s' if len(ready) != 1 else ''}. Shall I go ahead?")
        pending = {"type": "restore", "snapshot_id": snap["snapshot_id"], "version": snap.get("version"),
                   "step_ids": [s["step_id"] for s in ready], "created_at": self.clock().isoformat()}
        return {"status": "needs_confirmation", "reply": reply, "speech": speech, "plan": p,
                "citations": self._cite([ep]), "resolution": why, "_context": {"pending": pending}}

    def _confirm(self, context):
        pending = context.get("pending")
        if not pending:
            return {"status": "clarify", "reply": "There's nothing waiting for confirmation."}
        snap = self.state.get_snapshot(pending["snapshot_id"], pending.get("version"))
        if not snap:
            return {"status": "failed", "reply": "That workspace snapshot no longer exists.", "_context": {"pending": None}}
        outcome = restore_mod.execute(snap, pending["step_ids"], self.controller)
        return self._restore_reply(outcome) | {"_context": {"pending": None}}

    def _restore_reply(self, outcome):
        results = outcome["results"]
        ok = [r for r in results if r.get("ok")]
        failed = [r for r in results if not r.get("ok")]
        if outcome["status"] == "dry_run":
            reply = "Dry-run mode is on, so nothing was opened: " + "; ".join(r["message"] for r in results)
            status = "dry_run"
        elif outcome["status"] == "success":
            reply = f"Restored {outcome['project'] or 'your workspace'}: " + "; ".join(r["message"] for r in ok)
            status = "success"
        else:
            parts = []
            if ok:
                parts.append("Done: " + "; ".join(r["message"] for r in ok))
            if failed:
                parts.append("Failed: " + "; ".join(r["message"] for r in failed))
            reply = " ".join(parts) or "Nothing was restored."
            status = "failed" if not ok else "partial"
        speech = (f"Your workspace is restored." if status == "success" else
                  f"I restored {len(ok)} of {len(results)} items. {len(failed)} didn't work — details are on screen."
                  if status == "partial" else _speech(reply))
        return {"status": status, "reply": reply, "speech": speech,
                "action": {"requested": "Restore workspace", "executed": [r.get("argv") for r in results],
                           "result": outcome}}

    def _capture(self, episodes):
        work = [ep for ep in episodes if ep.kind == "work"]
        if not work:
            return {"status": "no_data", "reply": "There's no captured work activity to snapshot yet."}
        ep = max(work, key=lambda e: e.end)
        snap = self.snapshots.capture(ep)
        res = snap.get("resources") or {}
        parts = []
        if res.get("vscode"):
            parts.append(f"VS Code ({len(res['vscode'].get('files') or [])} file(s))")
        if res.get("terminal"):
            parts.append("Terminal location")
        for b, tabs in (res.get("browser") or {}).items():
            parts.append(f"{len(tabs)} {b} tab(s)")
        return {"status": "success", "citations": self._cite([ep]),
                "reply": f"Saved a workspace snapshot of {ep.project or ep.title}: {', '.join(parts) or 'no restorable resources were recorded'}.",
                "snapshot": snap}

    # ---- memory ------------------------------------------------------------

    def _cite(self, eps):
        return [{"episode_id": ep.episode_id, "title": ep.title or ep.goal, "project": ep.project,
                 "start": ep.start.isoformat(), "end": ep.end.isoformat(), "kind": ep.kind} for ep in eps]

    def _scope_from_context(self, text, context, episodes):
        if FOLLOW_UP_REF.search(text.lower()) and context.get("last_episode_ids"):
            by_id = {ep.episode_id: ep for ep in episodes}
            scope = [by_id[i] for i in context["last_episode_ids"] if i in by_id]
            return scope or None
        return None

    def _question(self, question, episodes, context, instruction=None):
        scope = self._scope_from_context(question, context, episodes)
        engine = self.engine_factory()
        result = engine.answer(question, scope=scope, instruction=instruction)
        status = "no_data" if result.get("no_evidence") else "answered"
        return {"status": status, "reply": result["answer"], "citations": result.get("citations", []),
                "evidence": result.get("evidence", [])[:12], "reasoning": result.get("reasoning"),
                "mode": result.get("mode"), "scoped_to_previous": bool(scope)}

    def _summarize(self, query, episodes, context):
        from retrieval.timeparse import parse_time_range
        if parse_time_range(query, self.clock()) and not FOLLOW_UP_REF.search(query):
            return self._question(query, episodes, context,
                                  instruction="Summarize the activity as a short paragraph covering each episode.")
        ep = None
        if FOLLOW_UP_REF.search(query) or re.search(r"\b(it|that)\b", query):
            by_id = {e.episode_id: e for e in episodes}
            for eid in context.get("last_episode_ids") or []:
                if eid in by_id:
                    ep = by_id[eid]
                    break
            if ep is None and not context.get("last_episode_ids"):
                return {"status": "clarify", "reply": "Which session should I summarize? Ask about one first, "
                                                      "or say e.g. \"summarize my last coding session\"."}
        if ep is None:
            ep, _ = resolve_episode(query, episodes, context=context, now=self.clock(), breaks=self._breaks())
        if ep is None:
            return {"status": "no_data", "reply": "I couldn't find a session to summarize."}
        engine = self.engine_factory()
        llm = engine._llm_synthesize(
            "Summarize this work session.", engine._build_evidence([ep], "scoped"),
            instruction="Write a 2-4 sentence summary: what was worked on, notable problems, and the outcome. "
                        "Mention only what the evidence shows.")
        return {"status": "answered", "reply": llm or self.deterministic_summary(ep),
                "citations": self._cite([ep]), "reasoning": "groq" if llm else "template"}

    @staticmethod
    def deterministic_summary(ep):
        d = ep.details or {}
        mins = max(1, round(ep.duration_seconds / 60))
        bits = [f"{ep.title} — {ep.start.strftime('%a %d %b %H:%M')}–{ep.end.strftime('%H:%M')} ({mins} min"
                + (f", {ep.project}" if ep.project else "") + ")."]
        if d.get("applications"):
            bits.append(f"Used {', '.join(d['applications'][:5])}.")
        files = [f["path"] for f in d.get("files", [])][:5]
        if files:
            bits.append(f"Files: {', '.join(files)}.")
        if d.get("terminal"):
            bits.append(f"Ran {len(d['terminal'])} terminal command(s).")
        for f in d.get("findings", [])[:3]:
            bits.append(f["text"].rstrip(".") + ".")
        outcome = (d.get("outcome") or {}).get("status")
        if outcome and outcome not in ("unknown",):
            bits.append(f"Outcome: {outcome.replace('_', ' ')}.")
        return " ".join(bits)

    def _search(self, query, episodes):
        q = query.lower().strip()
        terms = [t for t in re.findall(r"[a-z0-9_.\-]{2,}", q)]
        hits = []
        for ep in episodes:
            for e in ep.events:
                hay = " ".join([e.summary or "", e.file_path or "", str(e.metadata.get("url") or ""),
                                str(e.metadata.get("title") or "")]).lower()
                if terms and all(t in hay for t in terms):
                    hits.append((e, ep))
        hits.sort(key=lambda p: p[0].timestamp, reverse=True)
        if not hits:
            return {"status": "no_data", "reply": f"Nothing in your captured activity matches \"{query}\"."}
        eps = list(dict.fromkeys(ep for _, ep in hits))
        lines = [f"{e.timestamp.strftime('%a %H:%M')} · {e.connector} · {e.summary[:90]}" for e, _ in hits[:8]]
        return {"status": "answered", "citations": self._cite(eps[:8]), "evidence": lines,
                "reply": f"Found {len(hits)} matching event(s) across {len(eps)} episode(s). Most recent: {lines[0]}.",
                "speech": f"I found {len(hits)} matching events across {len(eps)} episodes."}

    # ---- direct (non-conversational) restore execution ------------------

    def execute_restore(self, snapshot_id, step_ids, version=None):
        snap = self.state.get_snapshot(snapshot_id, version)
        if not snap:
            return None
        return self._restore_reply(restore_mod.execute(snap, step_ids, self.controller))
