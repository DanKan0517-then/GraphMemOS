import { api } from "../api.js";
import { app, on } from "../state.js";
import { esc, icon, empty, skeleton, errorBanner, hydrateIcons, CONNECTORS } from "../ui.js";
import { eventRow, localIso, startOfToday } from "./common.js";

export const title = "Live Capture";

const RANGES = { "1h": () => new Date(Date.now() - 3600e3), today: startOfToday, "7d": () => new Date(Date.now() - 7 * 864e5), all: () => null };

export async function render(root) {
  root.innerHTML = `<div class="page">
    <div class="page-head">
      <div><h1 class="page-title">Live Capture</h1>
        <p class="page-sub">Real events from installed connectors, as they arrive. Scripted demo data never appears here.</p></div>
      <div class="page-actions">
        <span class="small muted" id="streamState"></span>
        <button class="btn" id="pauseBtn" aria-pressed="false">${icon("pause")}Pause feed</button>
      </div>
    </div>
    <div id="liveBanner"></div>
    <div class="card">
      <div class="card-body" style="border-bottom:1px solid var(--line)">
        <div class="toolbar">
          <input class="input grow" id="fText" type="search" placeholder="Filter by text, file, URL…" aria-label="Filter text">
          <select class="select" id="fConn" aria-label="Source"><option value="">All sources</option></select>
          <select class="select" id="fProject" aria-label="Project"><option value="">All projects</option></select>
          <select class="select" id="fType" aria-label="Event type"><option value="">All event types</option></select>
          <div class="seg" id="fRange" role="group" aria-label="Time range">
            ${Object.keys(RANGES).map((k) => `<button type="button" data-r="${k}" aria-pressed="${k === "today"}">${k === "all" ? "All" : k === "today" ? "Today" : k}</button>`).join("")}
          </div>
        </div>
      </div>
      <div class="rows" id="feed">${skeleton(10)}</div>
      <div class="card-foot" style="justify-content:space-between"><span class="small muted" id="feedCount"></span>
        <button class="btn sm" id="moreBtn" hidden>Load older</button></div>
    </div>
  </div>`;
  hydrateIcons(root);
  const $ = (s) => root.querySelector(s);
  let events = [], paused = false, buffered = [], range = "today", loading = false, titles = {};

  const filters = () => ({ q: $("#fText").value.trim(), connector: $("#fConn").value, project: $("#fProject").value, event_type: $("#fType").value });
  const qs = (extra = {}) => {
    const f = { ...filters(), limit: 200, ...extra };
    const since = RANGES[range]();
    if (since) f.since = localIso(since);
    return Object.entries(f).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
  };
  const matches = (e) => {
    const f = filters();
    if (f.connector && e.connector !== f.connector) return false;
    if (f.project && e.project !== f.project) return false;
    if (f.event_type && e.event_type !== f.event_type) return false;
    if (f.q && !`${e.summary} ${e.file_path || ""} ${JSON.stringify(e.metadata || {})}`.toLowerCase().includes(f.q.toLowerCase())) return false;
    return true;
  };

  const renderFeed = (freshIds = new Set()) => {
    const el = $("#feed");
    if (!events.length) {
      const anyFilter = Object.values(filters()).some(Boolean) || range !== "all";
      el.innerHTML = anyFilter
        ? empty("No matching events", "Try a wider time range or clear the filters.", "search")
        : empty("No events captured yet", 'Run a command in a terminal with the hook installed, or save a file in VS Code with the extension running. <a href="#/connectors" style="color:var(--accent-2)">Connector setup →</a>', "activity");
    } else {
      el.innerHTML = events.map((e) => eventRow(e, { fresh: freshIds.has(e.event_id), episodeTitles: titles })).join("");
    }
    $("#feedCount").textContent = events.length ? `${events.length} event${events.length === 1 ? "" : "s"} shown${buffered.length ? ` · ${buffered.length} new while paused` : ""}` : "";
    $("#moreBtn").hidden = events.length < 200 || events.length % 200 !== 0;
    hydrateIcons(el);
  };

  async function load() {
    loading = true;
    $("#feed").innerHTML = skeleton(10);
    try {
      const [r, eps] = await Promise.all([api(`/live/events?${qs()}`), api("/memory/episodes?limit=2000")]);
      titles = Object.fromEntries(eps.episodes.map((x) => [x.episode_id, x.title]));
      events = r.events;
      $("#liveBanner").innerHTML = "";
      renderFeed();
    } catch (e) {
      events = [];
      $("#feed").innerHTML = "";
      $("#liveBanner").innerHTML = errorBanner(e, "liveRetry");
      root.querySelector("#liveRetry")?.addEventListener("click", load);
    } finally { loading = false; }
  }

  async function loadFacets() {
    try {
      const f = await api("/live/facets");
      const fill = (sel, items, label) => {
        const cur = sel.value;
        sel.innerHTML = `<option value="">${label}</option>` + items.map(([v, n]) => `<option value="${esc(v)}">${esc(v)} (${n})</option>`).join("");
        sel.value = cur;
      };
      fill($("#fConn"), Object.entries(f.connectors).map(([k, v]) => [k, v.count]), "All sources");
      [...$("#fConn").options].forEach((o) => { if (CONNECTORS[o.value]) o.textContent = `${CONNECTORS[o.value].label} (${f.connectors[o.value].count})`; });
      fill($("#fProject"), f.projects.map((p) => [p.project, p.count]), "All projects");
      fill($("#fType"), f.event_types.map((t) => [t.event_type, t.count]), "All event types");
    } catch { /* banner from load() covers it */ }
  }

  const streamState = () => {
    $("#streamState").innerHTML = app.streamConnected
      ? '<span class="src"><span class="dot ok live"></span>Streaming</span>'
      : app.backendOk ? '<span class="src"><span class="dot warn"></span>Reconnecting stream…</span>' : '<span class="src"><span class="dot err"></span>Disconnected</span>';
  };

  let t;
  ["#fText"].forEach((s) => $(s).addEventListener("input", () => { clearTimeout(t); t = setTimeout(load, 250); }));
  ["#fConn", "#fProject", "#fType"].forEach((s) => $(s).addEventListener("change", load));
  $("#fRange").addEventListener("click", (e) => {
    const b = e.target.closest("[data-r]");
    if (!b) return;
    range = b.dataset.r;
    root.querySelectorAll("#fRange button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    load();
  });
  $("#pauseBtn").addEventListener("click", () => {
    paused = !paused;
    $("#pauseBtn").setAttribute("aria-pressed", String(paused));
    $("#pauseBtn").innerHTML = paused ? `${icon("play")}Resume feed` : `${icon("pause")}Pause feed`;
    if (!paused && buffered.length) {
      const ids = new Set(buffered.map((e) => e.event_id));
      events = [...buffered.filter(matches), ...events];
      buffered = [];
      renderFeed(ids);
    } else renderFeed();
  });
  $("#moreBtn").addEventListener("click", async () => {
    const oldest = events[events.length - 1];
    if (!oldest) return;
    try {
      const r = await api(`/live/events?${qs({ before: oldest.timestamp })}`);
      events = events.concat(r.events);
      renderFeed();
    } catch (e) { $("#liveBanner").innerHTML = errorBanner(e); }
  });

  streamState();
  await Promise.all([load(), loadFacets()]);
  const offs = [
    on("event", (e) => {
      if (loading || !matches(e)) return;
      if (paused) { buffered.unshift(e); renderFeed(); return; }
      events.unshift(e);
      if (events.length > 1000) events.length = 1000;
      renderFeed(new Set([e.event_id]));
    }),
    on("episodes", async () => {
      try {
        const eps = await api("/memory/episodes?limit=2000");
        titles = Object.fromEntries(eps.episodes.map((x) => [x.episode_id, x.title]));
        const idx = await api(`/live/events?${qs()}`);
        if (!paused) { events = idx.events; renderFeed(); }
      } catch { /* keep current */ }
    }),
    on("stream", streamState),
    on("health", streamState),
  ];
  const ft = setInterval(loadFacets, 30000);
  return () => { offs.forEach((f) => f()); clearInterval(ft); };
}
