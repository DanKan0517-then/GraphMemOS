import { api } from "../api.js";
import { on } from "../state.js";
import { esc, icon, skeleton, errorBanner, ago, hydrateIcons, copyText, toast, CONNECTORS } from "../ui.js";
import { eventRow } from "./common.js";

export const title = "Connectors";
const STATE_CLS = { connected: "ok", error: "err", paused: "warn", idle: "", disconnected: "", not_seen: "", starting: "accent" };

function processHTML(c) {
  const p = c.process;
  if (!p) return "";
  let line;
  if (p.running) line = `<span class="src"><span class="dot ok"></span>Running in the background · pid ${p.pid}${p.restarts ? ` · restarted ${p.restarts}×` : ""}</span>`;
  else if (p.running_externally) line = `<span class="src"><span class="dot warn"></span>Running in a terminal (pid ${p.external_pids.join(", ")})</span>`;
  else if (p.last_exit != null && p.last_exit !== 0) line = `<span class="src"><span class="dot err"></span>Exited with code ${p.last_exit}${p.autostart && !p.stopped_by_user ? " — retrying" : ""}</span>`;
  else line = `<span class="src"><span class="dot"></span>Not running</span>`;
  const btns = p.running
    ? `<button class="btn sm" data-proc="restart" data-name="${c.connector}">${icon("refresh")}Restart</button><button class="btn sm ghost" data-proc="stop" data-name="${c.connector}">${icon("stop")}Stop</button>`
    : p.running_externally
      ? `<button class="btn sm" data-proc="takeover" data-name="${c.connector}" title="Stop the terminal copy and run it in the background">Run in background instead</button>`
      : `<button class="btn sm primary" data-proc="start" data-name="${c.connector}">${icon("play")}Start</button>`;
  return `<div style="display:grid;gap:8px;padding:8px 10px;border:1px solid var(--line);border-radius:var(--r);background:var(--surface-2)">
    <div class="small">${line}</div>
    <div class="toolbar">${btns}
      <button class="btn sm ghost" data-proc="log" data-name="${c.connector}">Log</button>
      <label class="small toolbar" style="margin-left:auto" title="Start with GraphMemOS and restart if it stops">
        <span class="switch"><input type="checkbox" data-autostart="${c.connector}" ${p.autostart ? "checked" : ""}><span></span></span>Auto-start</label>
    </div></div>`;
}

export async function render(root) {
  root.innerHTML = `<div class="page">
    <div class="page-head"><div><h1 class="page-title">Connectors</h1>
      <p class="page-sub">Watchers for files, git, GitHub, the active window and Calendar run in the background, started by GraphMemOS itself.
      The terminal hook and the VS Code/browser extensions live in your shell, editor and browser. Every state below comes from real heartbeats and events.
      All connectors post to <code id="apiUrl"></code>.</p></div>
      <div class="page-actions"><button class="btn" id="refresh">${icon("refresh")}Refresh</button></div></div>
    <div id="err"></div>
    <div class="grid cols-3" id="cards">${skeleton(6)}</div>
    <div class="card" style="margin-top:14px"><div class="card-head"><div class="card-title" id="recentTitle">Recent events</div></div>
      <div class="card-body flush rows" id="recent"></div></div>
  </div>`;
  hydrateIcons(root);
  const $ = (s) => root.querySelector(s);
  let selected = null;

  async function load() {
    try {
      const r = await api("/connectors");
      $("#apiUrl").textContent = r.api_url;
      $("#err").innerHTML = "";
      $("#cards").innerHTML = r.connectors.map((c) => `<div class="card conn-card" style="--c:var(--c-${c.connector})">
        <div class="conn-top"><span class="conn-icon">${icon((CONNECTORS[c.connector] || {}).icon || "plug")}</span>
          <div><div class="conn-name">${esc(c.label)}</div><div class="small muted">${esc(c.detail)}</div></div>
          <span class="conn-state badge ${STATE_CLS[c.state]}">${c.state === "connected" ? '<span class="dot ok live" style="width:6px;height:6px"></span>' : ""}${esc(c.state.replace("_", " "))}</span></div>
        <div class="conn-stats">
          <div class="conn-stat"><div class="v">${c.events_total}</div><div class="l">events stored</div></div>
          <div class="conn-stat"><div class="v">${c.last_event_at ? esc(ago(c.last_event_at)) : "—"}</div><div class="l">last event</div></div>
          <div class="conn-stat"><div class="v">${c.last_heartbeat ? esc(ago(c.last_heartbeat)) : "—"}</div><div class="l">heartbeat</div></div>
        </div>
        ${c.last_error ? `<div class="state-banner err small">${icon("alert")}<div>${esc(c.last_error)}${c.last_error_at ? ` <span class="muted">(${esc(ago(c.last_error_at))})</span>` : ""}</div></div>` : ""}
        ${c.events_rejected ? `<div class="small muted">${c.events_rejected} event(s) dropped by pause/exclusion rules</div>` : ""}
        ${c.permissions ? `<div class="small muted">${icon("info", "s12")} ${esc(c.permissions)}</div>` : ""}
        ${c.note ? `<div class="small muted">${esc(c.note)}</div>` : ""}
        ${processHTML(c)}
        ${!c.process && (c.setup_required || c.state === "disconnected" || c.state === "not_seen") ? `<div class="setup-box"><code>${esc(c.setup)}</code>
          <button class="icon-btn small" data-copy="${esc(c.setup)}" aria-label="Copy setup command">${icon("copy")}</button></div>` : ""}
        <div class="toolbar"><button class="btn sm" data-recent="${c.connector}">Recent events</button>
          <button class="btn sm ghost" data-${c.paused ? "resume" : "pause"}="${c.connector}">${icon(c.paused ? "play" : "pause")}${c.paused ? "Resume" : "Pause"}</button></div>
      </div>`).join("");
      hydrateIcons($("#cards"));
    } catch (e) { $("#err").innerHTML = errorBanner(e); $("#cards").innerHTML = ""; }
  }
  async function recent(conn) {
    selected = conn;
    $("#recentTitle").textContent = conn ? `Recent ${CONNECTORS[conn]?.label || conn} events` : "Recent events";
    try {
      const r = await api(`/live/events?limit=25${conn ? `&connector=${conn}` : ""}`);
      $("#recent").innerHTML = r.events.length ? r.events.map((e) => eventRow(e, { showEpisode: false })).join("") : `<div class="empty"><div class="empty-text">No events from this connector yet.</div></div>`;
    } catch (e) { $("#recent").innerHTML = errorBanner(e); }
  }
  root.addEventListener("change", async (e) => {
    const t = e.target.closest("[data-autostart]");
    if (!t) return;
    try {
      await api(`/connectors/${t.dataset.autostart}/autostart?enabled=${t.checked}`, { method: "POST", timeout: 15000 });
      toast(t.checked ? "Will start automatically" : "Auto-start off");
      load();
    } catch (err) { toast(err.message, "err"); }
  });
  root.addEventListener("click", async (e) => {
    const pr = e.target.closest("[data-proc]");
    if (pr) {
      const { proc, name } = pr.dataset;
      if (proc === "log") {
        $("#recentTitle").textContent = `${CONNECTORS[name]?.label || name} watcher log`;
        try {
          const r = await api(`/connectors/${name}/log?lines=120`);
          $("#recent").innerHTML = `<pre class="code" style="margin:10px 14px;max-height:360px">${esc(r.log || "(empty)")}</pre><div class="small muted" style="padding:0 14px 10px">${esc(r.path)}</div>`;
        } catch (err) { $("#recent").innerHTML = errorBanner(err); }
        return;
      }
      pr.disabled = true;
      const path = proc === "takeover" ? `/connectors/${name}/start?take_over=true` : `/connectors/${name}/${proc}`;
      try { await api(path, { method: "POST", timeout: 20000 }); toast(`${CONNECTORS[name]?.label || name}: ${proc === "takeover" ? "now running in the background" : proc + "ed"}`); }
      catch (err) { toast(err.message, "err"); }
      setTimeout(load, 1200);
      return;
    }
    const t = e.target.closest("[data-copy],[data-recent],[data-pause],[data-resume]");
    if (!t) return;
    if (t.dataset.copy) return copyText(t.dataset.copy);
    if (t.dataset.recent) return recent(t.dataset.recent);
    const name = t.dataset.pause || t.dataset.resume;
    try { await api(`/connectors/${name}/${t.dataset.pause ? "pause" : "resume"}`, { method: "POST" }); toast(`${name} ${t.dataset.pause ? "paused — its events will be dropped" : "resumed"}`); load(); }
    catch (err) { toast(err.message, "err"); }
  });
  $("#refresh").addEventListener("click", load);
  await load(); recent(null);
  const offs = [on("connectors", load), on("event", (ev) => { if (!selected || ev.connector === selected) recent(selected); })];
  return () => offs.forEach((f) => f());
}
