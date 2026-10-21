"""
Capture pauses as "time that didn't happen" for episode formation.

While capture is paused nothing is recorded, so the timeline shows a gap
that is not real inactivity: the user was still working, just not being
recorded. Segmentation therefore measures gaps in *active* time — wall
time minus any paused time in between — so a task that continues after a
2-hour pause scores exactly as if it had continued immediately (temporal
decay, the 45-minute cut-off, the context-attach window, commit
boundaries all use active time). Event timestamps are never altered:
the timeline and "what did I do at 3pm" still use real clock times.
"""
from datetime import datetime, timedelta
from typing import Iterable, List, Optional, Tuple


class PauseClock:
    def __init__(self, intervals: Iterable[Tuple[datetime, datetime]] = ()):
        merged: List[Tuple[datetime, datetime]] = []
        for s, e in sorted((s, e) for s, e in intervals if s and e and e > s):
            if merged and s <= merged[-1][1]:
                merged[-1] = (merged[-1][0], max(merged[-1][1], e))
            else:
                merged.append((s, e))
        self.intervals = merged

    def __bool__(self):
        return bool(self.intervals)

    def paused_seconds(self, a: datetime, b: datetime) -> float:
        """Paused time inside [a, b] (order-insensitive)."""
        if a > b:
            a, b = b, a
        total = 0.0
        for s, e in self.intervals:
            if e <= a:
                continue
            if s >= b:
                break
            total += (min(b, e) - max(a, s)).total_seconds()
        return total

    def seconds(self, a: datetime, b: datetime) -> float:
        """Active seconds from a to b (negative if b < a)."""
        raw = (b - a).total_seconds()
        paused = self.paused_seconds(a, b)
        return raw - paused if raw >= 0 else raw + paused

    def minutes(self, a: datetime, b: datetime) -> float:
        return self.seconds(a, b) / 60

    def back(self, ts: datetime, delta: timedelta) -> datetime:
        """Earliest wall time t with active(t → ts) <= delta: `ts - delta`
        stretched over any pauses in between."""
        remaining = delta.total_seconds()
        cur = ts
        for s, e in reversed(self.intervals):
            if s >= cur:
                continue
            active = (cur - min(e, cur)).total_seconds()   # unpaused stretch between this pause and cur
            if active >= remaining:
                break
            remaining -= active
            cur = s                                        # step over the pause
        return cur - timedelta(seconds=remaining)

    @classmethod
    def from_records(cls, records, ongoing_since: Optional[str] = None, now: Optional[datetime] = None):
        """records: [{"start": iso, "end": iso}, …] as stored in settings; an
        ongoing pause counts up to `now`."""
        intervals = []
        for r in records or []:
            try:
                intervals.append((datetime.fromisoformat(r["start"]), datetime.fromisoformat(r["end"])))
            except (KeyError, TypeError, ValueError):
                continue
        if ongoing_since:
            try:
                intervals.append((datetime.fromisoformat(ongoing_since), now or datetime.now()))
            except ValueError:
                pass
        return cls(intervals)


NO_PAUSES = PauseClock()
