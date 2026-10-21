"""
Deterministic relative-time parsing for questions like "what was I doing
this morning?" or "restore yesterday's workspace". Rule-based on purpose
(auditable, offline), matching the rest of the retrieval pipeline.

parse_time_range(text, now) -> TimeRange(start, end, label) | None
"""
import re
from dataclasses import dataclass
from datetime import datetime, time, timedelta

WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
NUMBER_WORDS = {"a": 1, "an": 1, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6,
                "seven": 7, "eight": 8, "nine": 9, "ten": 10, "couple of": 2, "few": 3}


@dataclass
class TimeRange:
    start: datetime
    end: datetime
    label: str

    def contains(self, dt):
        return self.start <= dt <= self.end

    def overlaps(self, start, end):
        return start <= self.end and end >= self.start


def _day(d, label, frm=time.min, to=time.max):
    return TimeRange(datetime.combine(d, frm), datetime.combine(d, to), label)


def _num(word):
    if word.isdigit():
        return int(word)
    return NUMBER_WORDS.get(word)


def parse_time_range(text, now=None):
    q = (text or "").lower()
    now = now or datetime.now()
    today = now.date()

    m = re.search(r"\b(?:in the |over the )?(?:last|past) (\d+|an?|one|two|three|four|five|six|few|couple of) hours?\b", q)
    if m and _num(m.group(1)):
        return TimeRange(now - timedelta(hours=_num(m.group(1))), now, f"the last {_num(m.group(1))} hour(s)")
    if re.search(r"\b(last|past) hour\b", q):
        return TimeRange(now - timedelta(hours=1), now, "the last hour")
    if re.search(r"\b(last|past) (\d+|few|couple of) minutes\b", q):
        n = _num(re.search(r"\b(?:last|past) (\d+|few|couple of) minutes\b", q).group(1)) or 15
        return TimeRange(now - timedelta(minutes=n), now, f"the last {n} minutes")

    if "day before yesterday" in q:
        return _day(today - timedelta(days=2), "the day before yesterday")
    if "last night" in q:
        y = today - timedelta(days=1)
        return TimeRange(datetime.combine(y, time(18)), datetime.combine(today, time(5)), "last night")
    if "yesterday" in q:
        d = today - timedelta(days=1)
        if "morning" in q:
            return _day(d, "yesterday morning", time(5), time(12))
        if "afternoon" in q:
            return _day(d, "yesterday afternoon", time(12), time(18))
        if "evening" in q:
            return _day(d, "yesterday evening", time(18))
        return _day(d, "yesterday")
    if "this morning" in q:
        return _day(today, "this morning", time(5), time(12))
    if "this afternoon" in q:
        return _day(today, "this afternoon", time(12), time(18))
    if "this evening" in q or "tonight" in q:
        return _day(today, "this evening", time(18))
    if "earlier today" in q or re.search(r"\btoday\b", q):
        return TimeRange(datetime.combine(today, time.min), now, "today")

    m = re.search(r"\b(\d+|one|two|three|four|five|six|seven|a couple of|a few) days? ago\b", q)
    if m:
        n = _num(m.group(1).replace("a ", "")) or 1
        return _day(today - timedelta(days=n), f"{n} day(s) ago")
    if "last week" in q:
        start = today - timedelta(days=today.weekday() + 7)
        return TimeRange(datetime.combine(start, time.min),
                         datetime.combine(start + timedelta(days=6), time.max), "last week")
    if "this week" in q:
        start = today - timedelta(days=today.weekday())
        return TimeRange(datetime.combine(start, time.min), now, "this week")
    for i, name in enumerate(WEEKDAYS):
        if re.search(rf"\b(on |last )?{name}\b", q):
            delta = (today.weekday() - i) % 7 or 7
            return _day(today - timedelta(days=delta), name.capitalize())
    return None
