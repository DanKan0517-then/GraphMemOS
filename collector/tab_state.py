"""
Browser tab lifecycle reconstruction — shared by the API (Workspace
Restoration) and the reasoning engine (so "you had 7 tabs open" and
what actually gets reopened by "Take Me Back" are always the same
number, computed the same way).
"""

BROWSER_CONNECTORS = ("chrome", "brave")


def tabs_open_at(history, connector, as_of):
    """Reconstructs which real browser tabs were open at a point in time,
    by pairing each tab's tab_opened/tab_closed events on the browser's
    own tab id — not just "the last tab we saw", which can't answer "how
    many tabs were open" or restore more than one of them."""
    by_tab = {}
    for e in history:
        if e.connector != connector or e.timestamp > as_of:
            continue
        tab_id = e.metadata.get("tab_id")
        if tab_id is None:
            continue
        entry = by_tab.setdefault(tab_id, {"opened_at": None, "closed_at": None, "url": None, "title": None})
        if e.event_type == "tab_opened":
            entry["opened_at"] = e.timestamp
            entry["closed_at"] = None  # tab id reused/reopened
            entry["url"] = e.metadata.get("url")
            entry["title"] = e.summary.split(": ", 1)[-1]
        elif e.event_type == "tab_closed":
            entry["closed_at"] = e.timestamp

    return [
        {"url": v["url"], "title": v["title"]}
        for v in by_tab.values()
        if v["opened_at"] and v["opened_at"] <= as_of and (v["closed_at"] is None or v["closed_at"] > as_of)
    ]
