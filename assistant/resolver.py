"""
Resolve which captured episode a request refers to — "the workspace from
yesterday when I was working on GraphMemOS", "my previous coding
workspace", "before my last break", "that session".

Every resolution returns the evidence it used ("matched project
graphmemos; latest work episode yesterday") so the assistant can say
*why* it picked something, and returns None rather than a guess when
nothing fits.
"""
import difflib
import re
from datetime import timedelta

from retrieval.timeparse import parse_time_range

BREAK_MINUTES = 15


def norm(text):
    return re.sub(r"[^a-z0-9]", "", (text or "").lower())


def known_projects(episodes):
    seen = {}
    for ep in episodes:
        if ep.project:
            seen.setdefault(norm(ep.project), ep.project)
    return seen


def match_project(text, episodes):
    """Find a captured project named in free text. Tolerates speech-to-text
    spacing/casing ("graph mem os" -> GraphMemOS) and small mishearings."""
    projects = known_projects(episodes)
    if not projects:
        return None
    t = norm(text)
    best = None
    for key, name in projects.items():
        if len(key) >= 3 and key in t:
            if best is None or len(key) > len(norm(best)):
                best = name
    if best:
        return best
    words = re.findall(r"[a-z0-9][a-z0-9\-_.]*", (text or "").lower())
    grams = set(words)
    for n in (2, 3, 4):
        grams |= {"".join(words[i:i + n]) for i in range(len(words) - n + 1)}
    for g in grams:
        g = norm(g)
        if len(g) < 4:
            continue
        hit = difflib.get_close_matches(g, list(projects), n=1, cutoff=0.84)
        if hit:
            return projects[hit[0]]
    return None


def _is_coding(ep):
    return ep.kind == "work" and any(e.connector in ("vscode", "terminal", "git")
                                     or (e.connector == "filesystem" and e.metadata.get("repo_root"))
                                     for e in ep.events)


def find_breaks(episodes, break_ts=(), min_minutes=BREAK_MINUTES):
    """Breaks = screen locks plus gaps of at least `min_minutes` between
    consecutive activity, newest first, as (break_start, break_end)."""
    spans = sorted((ep.start, ep.end) for ep in episodes if ep.kind != "meeting")
    gaps = []
    last_end = None
    for start, end in spans:
        if last_end and (start - last_end) >= timedelta(minutes=min_minutes):
            gaps.append((last_end, start))
        last_end = max(last_end, end) if last_end else end
    gaps += [(b, b) for b in break_ts]
    return sorted(gaps, reverse=True)


def resolve_episode(text, episodes, context=None, now=None, breaks=(), require_coding=False):
    """Returns (episode, why) or (None, why_not)."""
    context = context or {}
    q = (text or "").lower()
    pool = sorted(episodes, key=lambda ep: ep.end)
    why = []

    if re.search(r"\b(that|this|the same) (session|episode|workspace|project|one)\b|\bit\b", q) and context.get("last_episode_ids"):
        by_id = {ep.episode_id: ep for ep in episodes}
        for eid in context["last_episode_ids"]:
            if eid in by_id:
                return by_id[eid], "the episode from the previous answer"

    coding_words = re.search(r"\b(coding|code|programming|work(ing)?|project|repo|workspace)\b", q)
    if require_coding or coding_words:
        coding = [ep for ep in pool if _is_coding(ep)]
        if coding:
            pool = coding
            why.append("coding/work episodes")

    project = match_project(text, episodes)
    if project:
        pool = [ep for ep in pool if norm(ep.project) == norm(project)]
        why.append(f"project {project}")

    tr = parse_time_range(text, now)
    if tr:
        pool = [ep for ep in pool if tr.overlaps(ep.start, ep.end)]
        why.append(tr.label)

    if re.search(r"\bbefore (my |the )?(last |latest )?break\b", q):
        gaps = find_breaks(episodes, breaks)
        if not gaps:
            return None, "I couldn't find a break in your captured activity"
        brk_start = gaps[0][0]
        pool = [ep for ep in pool if ep.end <= brk_start + timedelta(minutes=1)]
        why.append(f"before the break at {brk_start.strftime('%a %H:%M')}")

    if re.search(r"\b(previous|before that|prior)\b", q) and not tr:
        finals = [ep for ep in pool if ep.status != "provisional"]
        if finals:
            pool = finals
            why.append("previous (not the current) session")

    if not pool:
        detail = ", ".join(why) or "that description"
        return None, f"no captured episode matches {detail}"
    return pool[-1], "latest episode matching " + (", ".join(why) or "your recent activity")
