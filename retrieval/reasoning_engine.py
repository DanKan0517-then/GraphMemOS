"""
Graph + Vector + Temporal reasoning engine (Section 4.4 / 5.2).

Retrieval modes feed the same grounding/synthesis pipeline:
  - changes   ("what did I change in database.py?",
               "what did I change in the authentication module?",
               "what was the last change I made?")     -> real diffs, not summaries
  - errors    ("explain the last error in my terminal") -> failed commands
  - github    ("what was the last GitHub issue I worked on?")
  - before    ("which project was I on before opening Chrome?")
  - recent    ("what was I working on?", "my previous session")
  - temporal  ("what was I working on yesterday?",
               "summarize what I did this morning")    -> filter by time range
  - files     ("which files did I modify [in my last coding session]?")
  - docs      ("what documentation did I use?")
  - vector    (everything else, e.g. "why did I
               change database.py?")                   -> lexical top-k

Whichever mode selects the episodes, evidence is built strictly from
their real events — including the actual captured diff/line-range for
file changes, never just a one-line summary — graph-grounded via
traverse_from, then (only with consent) handed to an LLM (Groq,
openai/gpt-oss-120b) to phrase as natural language. The LLM only ever
sees this evidence and is instructed never to add to it. Without a key
or consent it falls back to the deterministic template, so the pipeline
works with zero external dependencies. When nothing relevant was
captured the answer says so — it never guesses.
"""
import os
import re
from datetime import datetime

from collector.tab_state import tabs_open_at, BROWSER_CONNECTORS
from graph.graph_store import GraphStore
from retrieval.timeparse import parse_time_range
from retrieval.vector_search import VectorStore

try:
    from groq import Groq
except ImportError:
    Groq = None

GROQ_MODEL = "openai/gpt-oss-120b"
LLM_TIMEOUT_SECONDS = 20
FILE_CHANGE_TYPES = ("file_changed", "file_modified")

FILES_INTENT = re.compile(r"\bfiles?\b.*\b(which|what)\b|\b(which|what)\b.*\bfiles?\b")
DOCS_INTENT = re.compile(r"\b(doc(s|umentation)?|research|read(ing)?|websites?|pages?|tabs?|brows(e|ed|ing))\b")
CHANGES_INTENT = re.compile(r"\bwhat\b[^?]*\bchang|\b(last|latest|most recent)\s+change\b|\bwhat did i (edit|modify)\b")
ERROR_INTENT = re.compile(r"\b(error|errors|fail(ed|ure|ing)?|crash(ed)?|broke|went wrong|exception|traceback)\b")
GITHUB_INTENT = re.compile(r"\b(github|issue|issues|pull request|\bpr\b|prs)\b")
BEFORE_INTENT = re.compile(r"\bbefore (?:i )?(?:opening|opened|open|switching to|switched to|going to|using|launching) (?:the |my )?([a-z0-9 .\-]+?)(?:\?|$| app\b| and\b)")
RECENT_INTENT = re.compile(
    r"\b(what was i (just )?(doing|working on|coding|discussing|up to)|what am i working on|"
    r"(last|latest|previous|recent|most recent) (coding |work )?(session|episode|task)|where (did )?i (left|leave) off|"
    r"what did i (just )?do)\b")
CODING_SCOPE = re.compile(r"\b(last|latest|previous|recent) (coding|work|programming) session\b")
FILENAME_PATTERN = re.compile(r"\b[\w\-]+\.[a-zA-Z]{1,5}\b")
TASK_KEYWORD_PATTERN = re.compile(r"during\s+(?:the|my)?\s*([a-z0-9 _-]+?)\s*(?:task|work|episode)?\s*\??$")
QUESTION_STOPWORDS = set("""
what which who when where why how did do does i my me was were is are the a an in on of to for
change changed changes modify modified edit edited module file files code last latest recent most
yesterday today this that morning afternoon about with from into make made and or work working
""".split())


def _temporal_range(question: str, now=None):
    """Back-compat helper: date range (start_date, end_date) or None."""
    tr = parse_time_range(question, now)
    if not tr:
        return None
    return tr.start.date(), tr.end.date()


def _is_coding(ep):
    """Editor saves, terminal commands, commits — or filesystem changes
    inside a git repo. A download landing in ~/Downloads isn't coding."""
    return any(e.connector in ("vscode", "terminal", "git")
               or (e.connector == "filesystem" and e.metadata.get("repo_root"))
               for e in ep.events)


class ReasoningEngine:
    def __init__(self, graph_store: GraphStore, vector_store: VectorStore, episodes,
                 allow_llm=None, now=None, event_source=None):
        self.graph = graph_store
        self.vectors = vector_store
        self.episodes = sorted(episodes, key=lambda ep: ep.start)
        self.episodes_by_id = {ep.episode_id: ep for ep in episodes}
        self.last_llm_error = None
        self.now = now
        # optional callable -> all captured events, so lookups like "before I
        # opened Chrome" also see focus/tab events that weren't grouped into
        # any episode (e.g. a short isolated visit)
        self.event_source = event_source

        if allow_llm is None:
            allow_llm = os.environ.get("GRAPHMEMOS_EXTERNAL_LLM", "1") != "0"
        self._groq_client = None
        api_key = os.environ.get("GROQ_API_KEY")
        if allow_llm and api_key and Groq is not None:
            self._groq_client = Groq(api_key=api_key, timeout=LLM_TIMEOUT_SECONDS)

    # ---- retrieval: which episodes answer this question -----------

    @staticmethod
    def _extract_filename(question):
        m = FILENAME_PATTERN.search(question)
        return m.group(0) if m else None

    @staticmethod
    def _extract_task_keyword(question):
        m = TASK_KEYWORD_PATTERN.search(question.lower())
        return m.group(1).strip() if m else None

    @staticmethod
    def _topic_stems(question):
        """Content words of a "what did I change in the X module" question,
        plus a 4-letter stem for long words so "authentication" matches
        auth.py and "database" matches database.py / db-ish names."""
        stems = set()
        for w in re.findall(r"[a-z][a-z0-9_]{2,}", question.lower()):
            if w in QUESTION_STOPWORDS:
                continue
            stems.add(w)
            if len(w) >= 8:
                stems.add(w[:4])
        return stems

    def _in_range(self, episodes, question):
        tr = parse_time_range(question, self.now)
        if not tr:
            return episodes, None
        return [ep for ep in episodes if tr.overlaps(ep.start, ep.end)], tr

    def _select_for_changes(self, question, episodes):
        """"What did I change" needs actual file-change events (with their
        real diff/line-range), not a generic episode dump — narrowed by
        whatever the question specifies: a filename, a module/topic, a time
        range, a named task, or "the last change", in any combination."""
        q = question.lower()
        episodes, _ = self._in_range(episodes, question)
        if CODING_SCOPE.search(q):
            coding = [ep for ep in episodes if _is_coding(ep)]
            episodes = coding[-1:] if coding else []

        task_kw = self._extract_task_keyword(question)
        if task_kw:
            by_task = [ep for ep in episodes if task_kw in ep.goal.lower()]
            if by_task:
                episodes = by_task

        filename = self._extract_filename(question)
        stems = set() if filename else self._topic_stems(question)

        changes = []
        for ep in episodes:
            for e in ep.events:
                if e.event_type not in FILE_CHANGE_TYPES:
                    continue
                path = (e.metadata.get("abs_path") or e.file_path or "").lower()
                if filename and filename.lower() not in path:
                    continue
                if stems and not any(s in path for s in stems):
                    continue
                changes.append((e, ep))
        changes.sort(key=lambda pair: pair[0].timestamp, reverse=True)

        if re.search(r"\b(last|latest|most recent)\s+change\b", q) and changes:
            changes = changes[:1]

        matched, seen = [], set()
        for _, ep in changes:
            if ep.episode_id not in seen:
                seen.add(ep.episode_id)
                matched.append(ep)
        return matched, "changes", None, changes

    def _select_errors(self, question, episodes):
        episodes, _ = self._in_range(episodes, question)
        failures = []
        for ep in episodes:
            for e in ep.events:
                code = str(e.metadata.get("exit_code", ""))
                if e.connector == "terminal" and code not in ("", "0", "None"):
                    failures.append((e, ep))
                elif e.event_type == "test_run" and not e.metadata.get("passed", True):
                    failures.append((e, ep))
        failures.sort(key=lambda p: p[0].timestamp, reverse=True)
        if re.search(r"\b(last|latest|most recent)\b", question.lower()):
            failures = failures[:1]
        matched = list(dict.fromkeys(ep for _, ep in failures))
        return matched, "errors", None, failures

    def _select_github(self, question, episodes):
        episodes, _ = self._in_range(episodes, question)
        q = question.lower()
        items = [(e, ep) for ep in episodes for e in ep.events if e.connector == "github"]
        if re.search(r"\bissues?\b", q):
            items = [(e, ep) for e, ep in items if e.event_type in ("issues", "issue_comment")
                     or e.metadata.get("kind") == "issue"]
        elif re.search(r"\b(pull request|prs?)\b", q):
            items = [(e, ep) for e, ep in items if "pull_request" in e.event_type or e.metadata.get("kind") == "pull_request"]
        items.sort(key=lambda p: p[0].timestamp, reverse=True)
        if re.search(r"\b(last|latest|most recent)\b", q):
            items = items[:1]
        matched = list(dict.fromkeys(ep for _, ep in items))
        return matched, "github", None, items

    def _select_before(self, question, target, episodes):
        from control.app_control import APPS, resolve_app
        app_id = resolve_app(target)
        names = {target.strip().lower()}
        connectors = set()
        if app_id in APPS:
            names |= {APPS[app_id].name.lower(), *APPS[app_id].aliases}
            if app_id in ("chrome", "brave"):
                connectors.add(app_id)
        if app_id == "browser":
            connectors |= set(BROWSER_CONNECTORS)
            names |= {"google chrome", "brave browser", "chrome", "brave"}
        moments = []
        pool = self.event_source() if self.event_source else [e for ep in self.episodes for e in ep.events]
        for e in pool:
            app = (e.metadata.get("app") or "").lower()
            if (e.connector == "system" and app in names) or e.connector in connectors:
                moments.append(e.timestamp)
        episodes, _ = self._in_range(episodes, question)
        if not moments:
            return [], "before", None, {"target": target, "found": False}
        anchor = max(moments)
        # the most recent stretch of real project work before that moment
        candidates = [ep for ep in episodes if ep.start < anchor and ep.project and ep.kind == "work"]
        candidates.sort(key=lambda ep: min(ep.end, anchor))
        matched = candidates[-1:] if candidates else []
        return matched, "before", None, {"target": target, "found": True, "anchor": anchor}

    def _select_episodes(self, question: str, top_k: int, scope=None):
        q = question.lower()
        episodes = scope if scope is not None else self.episodes
        if CHANGES_INTENT.search(q):
            return self._select_for_changes(question, episodes)
        if ERROR_INTENT.search(q) and not FILES_INTENT.search(q):
            return self._select_errors(question, episodes)
        if GITHUB_INTENT.search(q):
            return self._select_github(question, episodes)
        m = BEFORE_INTENT.search(q)
        if m:
            return self._select_before(question, m.group(1), episodes)

        if FILES_INTENT.search(q):
            ranged, tr = self._in_range(episodes, question)
            if CODING_SCOPE.search(q):
                coding = [ep for ep in ranged if _is_coding(ep) and ep.files_touched]
                return coding[-1:], "files", None, None
            return [ep for ep in ranged if ep.files_touched], "files", None, None

        ranged, tr = self._in_range(episodes, question)
        if tr:
            ranged = [ep for ep in ranged if ep.kind != "context" or len(ep.events) >= 5]
            return sorted(ranged, key=lambda ep: ep.start), "temporal", None, {"range": tr}

        if scope is not None and not DOCS_INTENT.search(q):
            return list(scope), "scoped", None, None

        if RECENT_INTENT.search(q):
            pool = [ep for ep in episodes if ep.kind in ("work", "meeting")] or list(episodes)
            if CODING_SCOPE.search(q) or "coding" in q:
                pool = [ep for ep in pool if _is_coding(ep)]
            pool.sort(key=lambda ep: ep.end)
            if re.search(r"\b(previous|before that)\b", q):
                finals = [ep for ep in pool if ep.status != "provisional"]
                pool = finals or pool
            return pool[-1:], "recent", None, None

        if DOCS_INTENT.search(q):
            matched = [ep for ep in episodes if any(e.connector in BROWSER_CONNECTORS for e in ep.events)]
            return matched, "docs", None, None

        hits = self.vectors.search(question, top_k=top_k) if self.vectors else []
        allowed = {ep.episode_id for ep in episodes}
        matched = []
        for i, (episode_id, score) in enumerate(hits):
            if episode_id not in self.episodes_by_id or episode_id not in allowed or score <= 0:
                continue
            if not matched or score > 0.15:  # keep top hit unconditionally, extras only if relevant
                matched.append(self.episodes_by_id[episode_id])
        similarity = round(float(hits[0][1]), 3) if hits else 0.0
        return matched, "vector", similarity, None

    # ---- evidence: real facts only, nothing inferred beyond this ---

    @staticmethod
    def _file_change_evidence(event, episode):
        """The actual diff is the source of truth for "what changed" — this
        block is what an LLM (or the template) explains, never invents."""
        block = [f"File: {event.file_path or 'unknown'}", f"Time: {event.timestamp.strftime('%Y-%m-%d %H:%M:%S')}"]
        lines = event.metadata.get("lines")
        if lines:
            block.append(f"Lines: {lines}")
        diff = event.metadata.get("diff")
        if diff:
            block.append(f"Diff:\n{diff[:600]}")
        block.append(f"Episode: {episode.title or episode.goal}")
        return "\n".join(block)

    @staticmethod
    def _episode_activity_summary(ep):
        """Real per-source counts for "what did I do on day X" — how many
        tabs were actually open (reconstructed from real open/close
        pairs, the same logic Workspace Restoration uses, so the number
        you're told matches what "Take Me Back" would actually reopen),
        how many commands ran, which files were touched."""
        lines = []
        term_events = [e for e in ep.events if e.connector == "terminal"]
        if term_events:
            cmds = "; ".join(e.summary for e in term_events[:6])
            lines.append(f"Terminal: ran {len(term_events)} command(s) — {cmds}")
        for conn in BROWSER_CONNECTORS:
            tabs = tabs_open_at(ep.events, conn, ep.end)
            if tabs:
                titles = "; ".join((t["title"] or t["url"] or "") for t in tabs[:6])
                lines.append(f"{conn.capitalize()}: {len(tabs)} tab(s) open — {titles}")
        vscode_files = sorted({e.file_path for e in ep.events if e.connector == "vscode" and e.file_path})
        if vscode_files:
            lines.append(f"VS Code: worked on {', '.join(vscode_files)}")
        return lines

    def _episode_header(self, ep):
        header = (f"Episode '{ep.title or ep.goal}' ({ep.start.strftime('%Y-%m-%d %H:%M')}–{ep.end.strftime('%H:%M')}"
                  f"{', project ' + ep.project if ep.project else ''}): result={ep.result or 'in progress'}")
        if ep.problem:
            header += f", problem={ep.problem}"
        if ep.resolution:
            header += f", resolution={ep.resolution}"
        return header

    def _build_evidence(self, matched, mode=None, changes=None, max_events=40):
        if mode == "changes":
            return [self._file_change_evidence(e, ep) for e, ep in (changes or [])[:12]]
        if mode in ("errors", "github"):
            return [f"[{e.timestamp.strftime('%Y-%m-%d %H:%M:%S')}] {e.connector}: {e.summary}"
                    + (f" (exit_code={e.metadata.get('exit_code')}, cwd={e.metadata.get('cwd')})" if mode == "errors" else "")
                    + f" — during '{ep.title or ep.goal}'" for e, ep in (changes or [])[:10]]

        evidence = []
        for ep in matched[:8]:
            evidence.append(self._episode_header(ep))
            if mode in ("temporal", "recent", "scoped", "before"):
                evidence.extend(self._episode_activity_summary(ep))
            events = sorted(ep.events, key=lambda e: e.timestamp)
            if len(events) > max_events:
                events = [e for e in events if e.connector not in ("system",)][:max_events]
            for e in events:
                line = f"[{e.timestamp.strftime('%H:%M:%S')}] {e.connector}: {e.summary}"
                exit_code = e.metadata.get("exit_code")
                if exit_code not in (None, ""):
                    line += f" (exit_code={exit_code})"
                if e.event_type in FILE_CHANGE_TYPES:
                    lines = e.metadata.get("lines")
                    if lines:
                        line += f" (lines {lines})"
                    diff = e.metadata.get("diff")
                    if diff:
                        line += f"\ndiff:\n{diff[:400]}"
                evidence.append(line)
        return evidence

    # ---- synthesis: template always works, LLM upgrades it --------

    @staticmethod
    def _span(ep):
        same_day = ep.start.date() == ep.end.date()
        return (f"{ep.start.strftime('%a %d %b %H:%M')}–{ep.end.strftime('%H:%M') if same_day else ep.end.strftime('%a %H:%M')}")

    def _template_answer(self, mode, matched, changes=None, question=""):
        if mode == "changes":
            changes = changes or []
            if not changes:
                return "No matching file changes were recorded."
            if len(changes) == 1:
                e, ep = changes[0]
                parts = [f"You changed {e.file_path} at {e.timestamp.strftime('%Y-%m-%d %H:%M')}"]
                lines = e.metadata.get("lines")
                if lines:
                    parts.append(f"(lines {lines})")
                parts.append(f"during '{ep.title or ep.goal}'.")
                return " ".join(parts)
            by_file = {}
            for e, ep in changes:
                by_file.setdefault(e.file_path, []).append(e)
            parts = [f"{f} ({len(es)}x, last at {max(es, key=lambda e: e.timestamp).timestamp.strftime('%H:%M')})" for f, es in by_file.items()]
            return f"Files changed: {'; '.join(parts)}."

        if mode == "errors":
            e, ep = changes[0]
            more = f" ({len(changes) - 1} earlier failure(s) too)" if len(changes) > 1 else ""
            return (f"The last failure was `{e.summary}` (exit code {e.metadata.get('exit_code', '?')}) in "
                    f"{e.metadata.get('cwd') or ep.project or 'your terminal'} at {e.timestamp.strftime('%a %H:%M')}"
                    f"{more}. Only the command and exit code were captured — not its output — so I can't see the error message itself.")

        if mode == "github":
            e, ep = changes[0]
            return f"Most recent GitHub activity: {e.summary} ({e.timestamp.strftime('%a %d %b %H:%M')})."

        if mode == "before":
            ep = matched[0]
            return (f"Before switching to {changes['target']} (last at {changes['anchor'].strftime('%a %H:%M')}), "
                    f"you were working on {ep.project}: {ep.title} ({self._span(ep)}).")

        if mode == "temporal":
            label = changes["range"].label if changes and changes.get("range") else "that time"
            if len(matched) == 1:
                ep = matched[0]
                return f"{label.capitalize()} you worked on: {ep.title} ({self._span(ep)}). Result: {ep.result}."
            parts = [f"{ep.title} ({ep.start.strftime('%H:%M')}–{ep.end.strftime('%H:%M')})" for ep in matched[:6]]
            extra = f", plus {len(matched) - 6} more" if len(matched) > 6 else ""
            return f"{label.capitalize()} you had {len(matched)} episode(s): " + "; ".join(parts) + extra + "."

        if mode == "files":
            files = sorted({f for ep in matched for f in ep.files_touched})
            return f"Files modified: {', '.join(files)}." if files else "No files were modified in the recorded activity."

        if mode == "docs":
            docs = list(dict.fromkeys(e.summary.replace("Opened tab: ", "") for ep in matched for e in ep.events
                                      if e.connector in BROWSER_CONNECTORS and e.event_type == "tab_opened"))
            return f"Pages you visited: {'; '.join(docs[:10])}." if docs else "No browsing activity was recorded."

        ep = matched[0]
        pieces = [f"{'Most recently' if mode == 'recent' else 'Episode'}: {ep.title or ep.goal}"
                  + (f" in {ep.project}" if ep.project else "") + f" ({self._span(ep)})."]
        if ep.problem:
            pieces.append(f"Problem: {ep.problem}.")
        if ep.resolution:
            pieces.append(f"Resolution: {ep.resolution}.")
        if ep.result:
            pieces.append(f"Result: {ep.result}.")
        return " ".join(pieces)

    def _llm_synthesize(self, question, evidence, instruction=None):
        self.last_llm_error = None
        if not self._groq_client or not evidence:
            return None
        system = (
            "You are GraphMemOS, a developer's episodic memory assistant. "
            "Answer the question using ONLY the evidence listed below — real "
            "events captured from the developer's terminal, editor, browser, "
            "and git activity. Never invent a file, command, commit, or "
            "activity that isn't in the evidence. If the evidence doesn't "
            "answer the question, say so plainly instead of guessing. "
            "Answer in 1-3 concise sentences, second person ('you')."
        )
        if instruction:
            system += " " + instruction
        user = "Evidence:\n" + "\n".join(f"- {line}" for line in evidence[:80]) + f"\n\nQuestion: {question}"
        try:
            resp = self._groq_client.chat.completions.create(
                model=GROQ_MODEL,
                messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
                temperature=0.2,
                max_tokens=400,
            )
            return resp.choices[0].message.content.strip()
        except Exception as exc:
            self.last_llm_error = str(exc)[:200]
            return None

    def citations(self, matched):
        return [{"episode_id": ep.episode_id, "title": ep.title or ep.goal, "project": ep.project,
                 "start": ep.start.isoformat(), "end": ep.end.isoformat(), "kind": ep.kind}
                for ep in matched[:8]]

    # ---- entry point -------------------------------------------------

    def _no_answer(self, question, mode, similarity, extra=None):
        if not self.episodes:
            text = "I don't have any captured activity yet, so I can't answer that from memory."
        elif mode == "changes":
            text = "I couldn't find any recorded file changes matching that."
        elif mode == "errors":
            text = "I didn't find any failed terminal commands in your captured activity for that."
        elif mode == "github":
            text = "I don't have any captured GitHub activity matching that. Is the GitHub connector running?"
        elif mode == "before":
            if extra and not extra.get("found"):
                text = f"I have no record of you opening {extra['target']}."
            else:
                text = f"I couldn't find project work before you opened {extra['target']}."
        elif mode == "temporal":
            tr = extra.get("range") if extra else None
            text = f"I don't have any captured activity for {tr.label if tr else 'that time'}."
        else:
            text = "I couldn't find anything in your captured activity about that."
        return {
            "answer": text, "matched_episode": None, "matched_episodes": [], "similarity": similarity,
            "grounded_in": [], "evidence": [], "reasoning": "none", "mode": mode, "citations": [],
            "no_evidence": True,
        }

    def answer(self, question: str, top_k=3, scope=None, instruction=None):
        matched, mode, similarity, extra = self._select_episodes(question, top_k, scope=scope)
        if not matched:
            return self._no_answer(question, mode, similarity, extra if isinstance(extra, dict) else None)

        # (2) graph traversal: pull linked artefacts/problem/resolution/commit
        # across every matched episode, per Section 4.4 step 2.
        grounded_nodes = set()
        for ep in matched:
            if self.graph is not None and ep.episode_id in self.graph.g:
                grounded_nodes |= set(self.graph.traverse_from(ep.episode_id, depth=2).nodes())

        changes = extra if mode in ("changes", "errors", "github") else None
        evidence = self._build_evidence(matched, mode, changes)

        llm_answer = self._llm_synthesize(question, evidence, instruction)
        if llm_answer:
            final_answer = llm_answer
            reasoning = f"groq/{GROQ_MODEL}"
        else:
            final_answer = self._template_answer(mode, matched, extra, question)
            reasoning = "template" if not self.last_llm_error else f"template (groq unavailable: {self.last_llm_error})"

        return {
            "answer": final_answer,
            "matched_episode": matched[0].episode_id,
            "matched_episodes": [ep.episode_id for ep in matched],
            "similarity": similarity,
            "grounded_in": list(grounded_nodes),
            "evidence": evidence,
            "reasoning": reasoning,
            "mode": mode,
            "citations": self.citations(matched),
            "no_evidence": False,
        }
