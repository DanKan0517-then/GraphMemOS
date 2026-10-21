"""
Incremental, idempotent episode formation over the persisted timeline.

The engine (episode_segmentation.py) is a pure, deterministic function
of its input events. This service decides *which* events to feed it:

  - full rebuild: every event; used on first run, when the engine
    version or configuration changes, and on demand (/live/segment).
  - incremental update: only the tail window that new data can affect.
    Finalized episodes that ended more than one inactivity gap before
    the earliest new/late event — or before the earliest still-
    provisional episode — are frozen and left untouched; everything
    after that point is re-segmented and atomically swapped in.

Because ids are derived from each episode's first event and the engine
uses no corpus-dependent statistics, re-running the same window gives
the same episodes: duplicate ingestion, restarts and repeated updates
never produce duplicate episodes (tests/test_episode_service.py checks
incremental == full rebuild).

Episode formation runs on a background worker thread: /live/ingest
only marks the service dirty and returns, so capture never waits on
segmentation (or on anything slow downstream of it).
"""
import logging
import threading
import time
from datetime import datetime, timedelta
from typing import Callable, List, Optional

from memory.episode_segmentation import Episode, MemoryFormationEngine, SegmentationConfig
from memory.pauses import NO_PAUSES, PauseClock
from storage.episode_store import EpisodeStore, episode_from_record

log = logging.getLogger("graphmemos.episodes")

ENGINE_VERSION = "2.2"   # 2.2: gaps measured in active time (capture pauses excluded)


class EpisodeService:
    def __init__(self, timeline, store: EpisodeStore,
                 config_provider: Callable[[], SegmentationConfig] = SegmentationConfig,
                 clock: Callable[[], datetime] = datetime.now,
                 pauses_provider: Callable[[], PauseClock] = lambda: NO_PAUSES):
        self.timeline = timeline
        self.store = store
        self.config_provider = config_provider
        self.pauses_provider = pauses_provider
        self.clock = clock
        self.lock = threading.RLock()
        self.episodes: List[Episode] = []
        self.excluded = {}          # event_id -> {"reason", "timestamp"}
        self.breaks = []
        self.last_rowid = 0
        self.last_update = None     # {"mode", "at", "duration_ms", "window_start", "changed"}
        self.listeners: List[Callable[[List[Episode], dict], None]] = []
        self._dirty = threading.Event()
        self._stop = threading.Event()
        self._worker = None

    # ---- helpers ---------------------------------------------------------

    def _engine(self, pauses=None):
        return MemoryFormationEngine(config=self.config_provider(),
                                     pauses=pauses if pauses is not None else self.pauses_provider())

    def _config_fingerprint(self):
        return {"engine": ENGINE_VERSION, "config": self.config_provider().to_dict()}

    def _notify(self, info):
        for fn in list(self.listeners):
            try:
                fn(self.episodes, info)
            except Exception:  # a listener must never break segmentation
                log.exception("episode listener failed")

    # ---- lifecycle -------------------------------------------------------

    def load(self):
        """Restore persisted episodes (after an API restart) and bring them
        up to date. Falls back to a full rebuild if they were produced by a
        different engine version/config, or are v1 rows."""
        with self.lock:
            records = self.store.load_records()
            fingerprint = self.store.get_meta("fingerprint")
            if not records or fingerprint != self._config_fingerprint() or any(r.get("legacy_v1") for r in records):
                return self.rebuild(reason="engine/config changed or no persisted episodes")
            ids = [i for r in records for i in r.get("event_ids", [])]
            events = {e.event_id: e for e in self.timeline.get_many(ids)}
            self.episodes = [ep for ep in (episode_from_record(r, events) for r in records) if ep.events]
            self.excluded = self.store.get_meta("excluded", {}) or {}
            self.breaks = self.store.get_meta("breaks", []) or []
            self.last_rowid = self.store.get_meta("last_rowid", 0) or 0
            return self.update()

    def rebuild(self, reason="requested"):
        started = time.perf_counter()
        with self.lock:
            rowid = self.timeline.max_rowid()
            events = self.timeline.all_events()
            engine = self._engine()
            episodes = engine.segment(events, now=self.clock())
            self.store.replace_all(episodes)
            self.episodes = episodes
            self.excluded = self._excluded_map(engine, events)
            self.breaks = engine.last_run["breaks"]
            self.last_rowid = rowid
            self._persist_meta()
            info = {"mode": "full", "reason": reason, "at": self.clock().isoformat(),
                    "duration_ms": round((time.perf_counter() - started) * 1000, 1),
                    "events": len(events), "episodes": len(episodes),
                    "changed_ids": [ep.episode_id for ep in episodes], "removed_ids": []}
            self.last_update = info
        self._notify(info)
        return episodes

    @staticmethod
    def _excluded_map(engine, events):
        ts = {e.event_id: e.timestamp.isoformat() for e in events}
        return {x["event_id"]: {"reason": x["reason"], "timestamp": ts.get(x["event_id"])}
                for x in engine.last_run["excluded"]}

    def _persist_meta(self):
        self.store.set_meta("fingerprint", self._config_fingerprint())
        self.store.set_meta("excluded", self.excluded)
        self.store.set_meta("breaks", self.breaks)
        self.store.set_meta("last_rowid", self.last_rowid)

    def update(self):
        """Incremental update. Safe to call any time; a no-op when nothing
        new arrived and no provisional episode can have changed status."""
        started = time.perf_counter()
        with self.lock:
            cfg = self.config_provider()
            gap = timedelta(minutes=cfg.max_gap_minutes)
            now = self.clock()
            pauses = self.pauses_provider()
            rowid = self.timeline.max_rowid()
            new_events = self.timeline.events_after_rowid(self.last_rowid) if rowid > self.last_rowid else []
            provisional = [ep for ep in self.episodes if ep.status == "provisional"]
            expiring = [ep for ep in provisional if pauses.minutes(ep.end, now) >= cfg.max_gap_minutes]
            if not new_events and not expiring:
                return self.episodes

            candidates = [e.timestamp for e in new_events] + [ep.start for ep in provisional]
            window_start = min(candidates)
            affected = set()
            excluded_ts = sorted(datetime.fromisoformat(v["timestamp"]) for v in self.excluded.values()
                                 if v.get("timestamp"))
            while True:
                grew = False
                # events dropped as isolated noise may stop being isolated
                # once their neighbours arrive — reconsider recent ones too
                reach = pauses.back(window_start, gap)   # one inactivity gap back, in active time
                for ts in excluded_ts:
                    if reach <= ts < window_start:
                        window_start = ts
                        grew = True
                        break
                for ep in self.episodes:
                    if ep.episode_id in affected:
                        continue
                    if ep.end >= reach:
                        affected.add(ep.episode_id)
                        if ep.start < window_start:
                            window_start = ep.start
                        grew = True
                if not grew:
                    break

            window_events = self.timeline.events_between(window_start, None)
            previous_ts = self.timeline.last_timestamp_before(window_start)
            engine = self._engine(pauses)
            fresh = engine.segment(window_events, now=now, previous_ts=previous_ts)

            kept = [ep for ep in self.episodes if ep.episode_id not in affected]
            merged = sorted(kept + fresh, key=lambda ep: (ep.start, ep.episode_id))
            for ep in merged:
                ep.related = []
            engine._link_related(merged)

            self.store.replace(affected, fresh)
            self.store.update_related(kept)
            self.excluded = {k: v for k, v in self.excluded.items() if k not in {e.event_id for e in window_events}}
            self.excluded.update(self._excluded_map(engine, window_events))
            ws_iso = window_start.isoformat()
            self.breaks = [b for b in self.breaks if b < ws_iso] + engine.last_run["breaks"]
            self.episodes = merged
            self.last_rowid = rowid
            self._persist_meta()
            fresh_ids = {ep.episode_id for ep in fresh}
            info = {"mode": "incremental", "at": now.isoformat(), "window_start": ws_iso,
                    "duration_ms": round((time.perf_counter() - started) * 1000, 1),
                    "events": len(window_events), "new_events": len(new_events),
                    "episodes": len(merged), "changed_ids": sorted(fresh_ids),
                    "removed_ids": sorted(affected - fresh_ids)}
            self.last_update = info
        self._notify(info)
        return self.episodes

    # ---- background worker ----------------------------------------------

    def mark_dirty(self):
        self._dirty.set()

    def start_worker(self, debounce_seconds=2.0, idle_check_seconds=60.0):
        if self._worker and self._worker.is_alive():
            return

        def loop():
            while not self._stop.is_set():
                triggered = self._dirty.wait(timeout=idle_check_seconds)
                if self._stop.is_set():
                    break
                if triggered:
                    time.sleep(debounce_seconds)  # coalesce bursts of events
                    self._dirty.clear()
                try:
                    self.update()  # also finalizes provisional episodes as they age out
                except Exception:
                    log.exception("incremental episode update failed")

        self._worker = threading.Thread(target=loop, name="episode-formation", daemon=True)
        self._worker.start()

    def stop_worker(self):
        self._stop.set()
        self._dirty.set()

    # ---- queries ---------------------------------------------------------

    def get(self, episode_id) -> Optional[Episode]:
        with self.lock:
            return next((ep for ep in self.episodes if ep.episode_id == episode_id), None)

    def episode_for_event(self, event_id):
        with self.lock:
            for ep in self.episodes:
                if any(e.event_id == event_id for e in ep.events):
                    return ep
        return None

    def event_index(self):
        with self.lock:
            return {e.event_id: ep.episode_id for ep in self.episodes for e in ep.events}

    def clear(self):
        with self.lock:
            self.episodes = []
            self.excluded = {}
            self.breaks = []
            self.last_rowid = 0
            self.store.clear()
