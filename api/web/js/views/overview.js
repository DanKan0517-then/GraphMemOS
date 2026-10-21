import { api } from "../api.js";
import { app, on } from "../state.js";
import { esc, icon, empty, skeleton, errorBanner, fmtDuration, fmtRange, ago, src, hydrateIcons, toast } from "../ui.js";
import { eventRow, episodeItem, localIso, startOfToday } from "./common.js";

export const title = "Overview";

export async function render(root) {
  root.innerHTML = `<div class="page">
    <div class="page-head">
      <div><h1 class="page-title">Overview</h1><p class="page-sub">What GraphMemOS has captured from your real activity today.</p></div>
      <div class="page-actions">
        <a class="btn" href="#/workspace">${icon("restore")}Restore a workspace</a>
        <a class="btn primary" href="#/ask">${icon("sparkle")}Ask your memory</a>
      </div>
    </div>
    <div id="ovError"></div>
    <div class="grid cols-4" style="margin-bottom:14px">
      <div class="card kpi"><div class="kpi-label">Events today</div><div class="kpi-value" id="kEvents">–</div><div class="kpi-sub" id="kEventsSub">&nbsp;</div></div>
      <div class="card kpi"><div class="kpi-label">Episodes today</div><div class="kpi-value" id="kEpisodes">–</div><div class="kpi-sub" id="kEpisodesSub">&nbsp;</div></div>
      <div class="card kpi"><div class="kpi-label">Active time today</div><div class="kpi-value" id="kActive">–</div><div class="kpi-sub">sum of episode spans</div></div>
      <div class="card kpi"><div class="kpi-label">Connectors live</div><div class="kpi-value" id="kConn">–</div><div class="kpi-sub" id="kConnSub">&nbsp;</div></div>
    </div>
    <div class="card" style="margin-bottom:14px">
      <div class="card-head"><div class="card-title">Today's activity <span class="count">events per 15 minutes</span></div><span class="small muted" id="stripNote"></span></div>
      <div class="card-body"><div class="strip" id="strip"></div>
        <div class="strip-axis"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div></div>
    </div>
    <div class="split">
      <div class="grid">
        <div class="card" id="nowCard"><div class="card-head"><div class="card-title">Current episode</div></div><div class="card-body">${skeleton(3)}</div></div>
        <div class="card">
          <div class="card-head"><div class="card-title">Recent episodes</div><a class="btn ghost sm" href="#/episodes">All episodes ${icon("chevron")}</a></div>
          <div class="card-body flush" id="recentEps">${skeleton(5)}</div>
        </div>
      </div>
      <div class="grid">
        <div class="card">
          <div class="card-head"><div class="card-title">Live activity</div><a class="btn ghost sm" href="#/live">Open feed ${icon("chevron")}</a></div>
          <div class="card-body flush rows" id="miniFeed">${skeleton(6)}</div>
        </div>
        <div class="card">
          <div class="card-head"><div class="card-title">Connector health</div><a class="btn ghost sm" href="#/connectors">Details ${icon("chevron")}</a></div>
          <div class="card-body flush" id="connMini">${skeleton(4)}</div>
        </div>
      </div>
    </div>
  </div>`;
  hydrateIcons(root);

  let events = [];
  let titles = {};
  const today = startOfToday();

  const renderStrip = () => {
    const buckets = new Array(96).fill(0);
    events.forEach((e) => {
      const d = new Date(e.timestamp);
      if (d >= today) buckets[Math.min(95, Math.floor((d.getHours() * 60 + d.getMinutes()) / 15))]++;
    });
    const max = Math.max(1, ...buckets);
    const nowIdx = Math.floor((new Date().getHours() * 60 + new Date().getMinutes()) / 15);
    root.querySelector("#strip").innerHTML = buckets.map((n, i) =>
      `<span class="${n ? "on" : ""}" style="height:${n ? 18 + (n / max) * 82 : 6}%;--o:${(0.35 + 0.65 * n / max).toFixed(2)};${i > nowIdx ? "opacity:.35" : ""}" title="${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")} — ${n} event(s)"></span>`).join("");
    root.querySelector("#kEvents").textContent = events.length;
    const conns = new Set(events.map((e) => e.connector));
    root.querySelector("#kEventsSub").textContent = conns.size ? `from ${conns.size} source${conns.size === 1 ? "" : "s"}` : "nothing captured yet";
  };
  const renderFeed = () => {
    const el = root.querySelector("#miniFeed");
    el.innerHTML = events.length ? events.slice(0, 8).map((e) => eventRow(e, { showEpisode: false })).join("")
      : empty("No events today", "Start a connector — see Connectors for setup.", "activity");
    hydrateIcons(el);
  };
  const renderConn = () => {
    const el = root.querySelector("#connMini");
    const cs = app.connectors;
    if (!cs) return;
    const live = cs.filter((c) => c.state === "connected").length;
    root.querySelector("#kConn").textContent = `${live}/${cs.length}`;
    const errs = cs.filter((c) => c.state === "error").length;
    root.querySelector("#kConnSub").textContent = errs ? `${errs} reporting errors` : "by heartbeat or recent events";
    const cls = { connected: "ok", error: "err", paused: "warn", idle: "", disconnected: "", not_seen: "" };
    el.innerHTML = cs.map((c) => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto">
      <span class="main-text">${src(c.connector)}<span class="muted small ellipsis">${c.last_event_at ? "last event " + ago(c.last_event_at) : esc(c.detail)}</span></span>
      <span class="badge ${cls[c.state]}">${esc(c.state.replace("_", " "))}</span></div>`).join("");
  };

  async function loadEvents() {
    try {
      const r = await api(`/live/events?since=${encodeURIComponent(localIso(today))}&limit=5000`);
      events = r.events;
      renderStrip();
      renderFeed();
    } catch (e) {
      root.querySelector("#ovError").innerHTML = errorBanner(e);
      root.querySelector("#miniFeed").innerHTML = empty("Backend unreachable", esc(e.message), "alert");
    }
  }

  async function loadEpisodes() {
    try {
      const r = await api("/memory/episodes?limit=60");
      const eps = r.episodes;
      titles = Object.fromEntries(eps.map((x) => [x.episode_id, x.title]));
      const todays = eps.filter((x) => new Date(x.end) >= today);
      root.querySelector("#kEpisodes").textContent = todays.length;
      root.querySelector("#kEpisodesSub").textContent = `${todays.filter((x) => x.kind === "work").length} work · ${r.total} total`;
      root.querySelector("#kActive").textContent = fmtDuration(todays.reduce((s, x) => s + x.duration_seconds, 0));
      const recent = root.querySelector("#recentEps");
      recent.innerHTML = eps.length ? eps.slice(0, 7).map((x) => episodeItem(x)).join("")
        : empty("No episodes yet", "Episodes form automatically as connectors report activity.", "layers");
      const current = eps.find((x) => x.status === "provisional" && x.kind === "work") || eps.find((x) => x.kind === "work");
      const now = root.querySelector("#nowCard");
      if (!current) {
        now.innerHTML = `<div class="card-head"><div class="card-title">Current episode</div></div>${empty("No work episode yet", "Edit a file, run a command or commit — the current task appears here.", "layers")}`;
      } else {
        now.innerHTML = `<div class="card-head"><div class="card-title">${current.status === "provisional" ? '<span class="dot ok live"></span>Current episode' : "Latest work episode"}</div>
            <span class="small muted">${esc(fmtRange(current.start, current.end))}</span></div>
          <div class="card-body">
            <div style="font-size:15px;font-weight:600;margin-bottom:6px">${esc(current.title)}</div>
            <div class="chips" style="margin-bottom:10px">${current.project ? `<span class="chip">${esc(current.project)}</span>` : ""}
              ${current.applications.slice(0, 5).map((a) => `<span class="chip">${esc(a)}</span>`).join("")}
              ${current.files.slice(0, 4).map((f) => `<span class="chip mono">${esc(f)}</span>`).join("")}</div>
            <div class="small muted" style="margin-bottom:12px">${current.event_count} events · ${fmtDuration(current.duration_seconds)} · ${esc(current.boundary.start_reason || "")}</div>
            <div class="toolbar">
              <a class="btn sm" href="#/episodes/${encodeURIComponent(current.episode_id)}">Inspect</a>
              ${current.has_snapshot ? `<a class="btn sm" href="#/workspace?snapshot=${encodeURIComponent("ws_" + current.episode_id)}">${icon("restore")}Restore plan</a>` : ""}
              <button class="btn sm ghost" id="snapNow">${icon("camera")}Save snapshot</button>
            </div>
          </div>`;
        hydrateIcons(now);
        now.querySelector("#snapNow").addEventListener("click", async () => {
          try { await api("/workspace/snapshots", { method: "POST", body: { episode_id: current.episode_id } }); toast("Workspace snapshot saved"); }
          catch (e) { toast(e.message, "err"); }
        });
      }
      hydrateIcons(recent);
    } catch (e) {
      root.querySelector("#recentEps").innerHTML = empty("Couldn't load episodes", esc(e.message), "alert");
    }
  }

  root.addEventListener("click", (e) => {
    const b = e.target.closest("[data-ep]");
    if (b) location.hash = `#/episodes/${encodeURIComponent(b.dataset.ep)}`;
  });

  await Promise.all([loadEvents(), loadEpisodes()]);
  renderConn();
  const offs = [
    on("event", (e) => { events.unshift(e); renderStrip(); renderFeed(); }),
    on("episodes", () => loadEpisodes()),
    on("connectors", renderConn),
  ];
  const t = setInterval(renderStrip, 60000);
  return () => { offs.forEach((f) => f()); clearInterval(t); };
}
