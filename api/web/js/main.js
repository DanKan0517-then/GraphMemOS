import { api, apiBase, connectStream } from "./api.js";
import { app, emit, on } from "./state.js";
import { voice } from "./voice.js";
import { mountConversation, loadHistory, toggleListening } from "./assistant.js";
import { $, $$, esc, hydrateIcons, ago, store, ICONS, toast } from "./ui.js";

const ROUTES = {
  overview: () => import("./views/overview.js"),
  live: () => import("./views/live.js"),
  timeline: () => import("./views/timeline.js"),
  episodes: () => import("./views/episodes.js"),
  workspace: () => import("./views/workspace.js"),
  ask: () => import("./views/ask.js"),
  voice: () => import("./views/voice.js"),
  connectors: () => import("./views/connectors.js"),
  settings: () => import("./views/settings.js"),
};

let cleanup = null;
let routeToken = 0;

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "") || "overview";
  const [pathPart, query = ""] = raw.split("?");
  const [name, ...rest] = pathPart.split("/");
  return { name: ROUTES[name] ? name : "overview", arg: rest.length ? decodeURIComponent(rest.join("/")) : null,
           query: new URLSearchParams(query) };
}

async function route() {
  const { name, arg, query } = parseHash();
  const token = ++routeToken;
  $$("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.route === name));
  $("#shell").classList.remove("nav-open");
  if (cleanup) { try { cleanup(); } catch (e) { console.error(e); } cleanup = null; }
  const main = $("#main");
  main.scrollTop = 0;
  try {
    const mod = await ROUTES[name]();
    if (token !== routeToken) return;
    main.innerHTML = "";
    cleanup = (await mod.render(main, { arg, query })) || null;
    hydrateIcons(main);
    document.title = `${mod.title || name} · GraphMemOS`;
  } catch (e) {
    console.error(e);
    main.innerHTML = `<div class="page"><div class="state-banner err">Couldn't load this view: ${esc(e.message)}</div></div>`;
  }
  // the immersive voice page has its own conversation surface
  if (name === "voice" && !$("#dock").hidden) setDock(false, { remember: false });
}

// ---- dock (compact assistant) -------------------------------------------

let dockMounted = false;
function setDock(open, { remember = true } = {}) {
  const dock = $("#dock");
  dock.hidden = !open;
  $("#assistantToggle").setAttribute("aria-expanded", String(open));
  if (open && !dockMounted) {
    mountConversation($("#dockBody"));
    hydrateIcons(dock);
    dockMounted = true;
  }
  if (remember) store("dockOpen", open);
}

// ---- status polling ------------------------------------------------------

async function pollHealth() {
  try {
    app.health = await api("/health", { timeout: 5000 });
    app.backendOk = true;
  } catch {
    app.health = null;
    app.backendOk = false;
  }
  renderStatus();
  emit("health", app.health);
}

async function pollStats() {
  if (!app.backendOk) return;
  try {
    app.stats = await api("/live/stats", { timeout: 8000 });
    const n = app.stats.episode_count;
    $("#navEpisodeCount").textContent = n ? n : "";
    emit("stats", app.stats);
  } catch { /* status chip shows the outage */ }
  try {
    const c = await api("/connectors", { timeout: 8000 });
    app.connectors = c.connectors;
    const healthy = c.connectors.filter((x) => x.state === "connected" || x.state === "idle").length;
    $("#navConnectorCount").textContent = `${healthy}/${c.connectors.length}`;
    renderStatus();
    emit("connectors", app.connectors);
  } catch { /* noop */ }
}

async function pollFrontmost() {
  if (!app.backendOk) return;
  try {
    const r = await api("/system/frontmost", { timeout: 5000 });
    app.frontmost = r.frontmost || (r.last_focus_event && { name: r.last_focus_event.metadata.app, fromEvent: true });
  } catch { app.frontmost = null; }
  const chip = $("#frontChip .label");
  chip.textContent = app.frontmost ? app.frontmost.name : "—";
  $("#frontChip").title = app.frontmost
    ? (app.frontmost.fromEvent ? "Last focus event from the active-window connector" : "Frontmost app right now (lsappinfo)")
    : "Frontmost app unavailable";
}

// ---- capture pause -------------------------------------------------------

async function pollCapture() {
  if (!app.backendOk) return;
  try { app.capture = await api("/capture/status", { timeout: 5000 }); } catch { return; }
  renderCapture();
}

function renderCapture() {
  const paused = !!(app.capture && app.capture.paused);
  const btn = $("#captureToggle");
  btn.setAttribute("aria-pressed", String(paused));
  btn.querySelector("i").innerHTML = ICONS[paused ? "play" : "pause"];
  btn.querySelector(".ct-label").textContent = paused ? "Resume" : "Pause";
  btn.title = paused
    ? `Recording paused${app.capture.paused_at ? " since " + new Date(app.capture.paused_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""} — click to resume`
    : "Pause recording — nothing is captured until you resume";
  btn.disabled = !app.backendOk;
  renderStatus();
}

async function toggleCapture() {
  const btn = $("#captureToggle");
  const pausing = !(app.capture && app.capture.paused);
  btn.disabled = true;
  try {
    app.capture = await api(pausing ? "/capture/pause" : "/capture/resume", { method: "POST", timeout: 8000 });
    toast(pausing ? "Recording paused — nothing is captured until you resume." : "Recording resumed.");
  } catch (e) {
    toast(`Couldn't ${pausing ? "pause" : "resume"} recording: ${e.message}`, "err");
  } finally {
    btn.disabled = false;
    renderCapture();
  }
}

function renderStatus() {
  const b = $("#backendChip");
  b.querySelector(".dot").className = `dot ${app.backendOk ? "ok" : "err"}`;
  b.querySelector(".label").textContent = app.backendOk ? (app.streamConnected ? "API · live" : "API") : "API offline";
  b.title = app.backendOk ? `Connected to ${apiBase()}` : `Can't reach ${apiBase()}`;
  $("#footBackendDot").className = `dot ${app.backendOk ? "ok" : "err"}`;
  $("#footBackend").textContent = app.backendOk ? `Backend v${app.health.version}` : "Backend unreachable";
  $("#footApi").textContent = apiBase().replace(/^https?:\/\//, "");

  const cap = $("#captureChip");
  const conns = app.connectors || [];
  const live = conns.filter((c) => c.state === "connected");
  const errs = conns.filter((c) => c.state === "error");
  const lastAt = conns.map((c) => c.last_event_at).filter(Boolean).sort().pop();
  let cls = "", label = "Capture idle";
  if (!app.backendOk) { cls = "err"; label = "Capture offline"; }
  else if (app.capture && app.capture.paused) {
    cls = "warn";
    const n = app.capture.dropped_while_paused;
    label = n ? `Capture paused · ${n} skipped` : "Capture paused";
  }
  else if (errs.length) { cls = "warn"; label = `${live.length} live · ${errs.length} error`; }
  else if (live.length) { cls = "ok live"; label = `${live.length} connector${live.length === 1 ? "" : "s"} live`; }
  cap.querySelector(".dot").className = `dot ${cls}`;
  cap.querySelector(".label").textContent = label;
  cap.title = app.capture && app.capture.paused ? "Nothing is being recorded until you resume"
    : lastAt ? `Last event ${ago(lastAt)}` : "No events yet";
  $("#navLiveDot").hidden = !live.length;
}

// ---- boot ----------------------------------------------------------------

function wire() {
  window.addEventListener("hashchange", route);
  $("#assistantToggle").addEventListener("click", () => setDock($("#dock").hidden));
  $("#captureToggle").addEventListener("click", toggleCapture);
  $("#dockClose").addEventListener("click", () => setDock(false));
  $("#menuBtn").addEventListener("click", () => $("#shell").classList.toggle("nav-open"));
  $("#voiceTrigger").addEventListener("click", () => {
    if (parseHash().name !== "voice" && $("#dock").hidden) setDock(true);
    toggleListening();
  });
  $("#globalSearch").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("#globalSearchInput").value.trim();
    if (q) location.hash = `#/ask?q=${encodeURIComponent(q)}`;
  });
  document.addEventListener("keydown", (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "k") { e.preventDefault(); $("#globalSearchInput").focus(); $("#globalSearchInput").select(); }
    if (mod && e.key.toLowerCase() === "j") { e.preventDefault(); setDock($("#dock").hidden); }
    if (mod && e.shiftKey && e.key.toLowerCase() === "l") {
      e.preventDefault();
      if (parseHash().name !== "voice" && $("#dock").hidden) setDock(true);
      toggleListening();
    }
    if (e.key === "Escape" && (voice.busy || voice.isSpeaking)) voice.cancel();
  });
  const trigger = $("#voiceTrigger");
  voice.addEventListener("state", () => {
    trigger.classList.toggle("listening", voice.state === "listening");
    trigger.classList.toggle("busy", ["transcribing", "thinking", "executing"].includes(voice.state));
    trigger.querySelector(".vt-label").textContent =
      voice.state === "listening" ? "Listening" : voice.state === "idle" ? "Talk" : voice.state[0].toUpperCase() + voice.state.slice(1);
  });
}

async function boot() {
  hydrateIcons();
  wire();
  await pollHealth();
  route();
  voice.loadSettings();
  loadHistory();
  if (store("dockOpen")) setDock(true);
  pollStats();
  pollFrontmost();
  pollCapture();
  setInterval(pollCapture, 10000);
  setInterval(pollHealth, 10000);
  setInterval(pollStats, 15000);
  setInterval(pollFrontmost, 5000);
  connectStream((kind, payload) => {
    if (kind === "status") {
      app.streamConnected = payload.connected;
      renderStatus();
      emit("stream", payload);
      if (payload.connected && !app.backendOk) pollHealth();
      return;
    }
    if (kind === "capture") { app.capture = payload; renderCapture(); }
    emit(kind, payload);
    if (kind === "episodes") pollStats();
  });
  on("event", () => { app.lastEventAt = Date.now(); });
}

boot();
