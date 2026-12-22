import { api, apiBase, setApiBase } from "../api.js";
import { voice } from "../voice.js";
import { esc, icon, errorBanner, hydrateIcons, toast } from "../ui.js";

export const title = "Settings";
const lines = (v) => (v || []).join("\n");
const parseLines = (t) => t.split("\n").map((x) => x.trim()).filter(Boolean);

export async function render(root) {
  root.innerHTML = `<div class="page"><div class="page-head"><div><h1 class="page-title">Settings</h1>
    <p class="page-sub">Connection, voice, privacy and segmentation. Stored in the backend, so they survive restarts.</p></div></div>
    <div id="body"><div class="state-banner">Loading…</div></div></div>`;
  let s, cfg, vs;
  try { [s, cfg, vs] = await Promise.all([api("/settings"), api("/config"), api("/voice/status")]); }
  catch (e) { root.querySelector("#body").innerHTML = errorBanner(e); return; }
  const ex = s.exclusions || {};
  const seg = s._effective.segmentation;
  const local = vs.server.local, groq = vs.server.groq;
  const voices = voice.voices();
  root.querySelector("#body").innerHTML = `<div class="grid cols-2">
    <div class="card"><div class="card-head"><div class="card-title">Connection</div></div><div class="card-body grid">
      <div class="field"><label class="field-label" for="apiUrl">Dashboard API URL</label>
        <div class="toolbar"><input class="input grow mono" id="apiUrl" value="${esc(apiBase())}"><button class="btn" id="saveApi">Save</button><button class="btn ghost" id="resetApi">Reset</button></div>
        <div class="field-help">Backend reports <code>${esc(cfg.api_url)}</code> (port ${cfg.port}). Connectors read <code>GRAPHMEMOS_API_URL</code> / <code>graphmemos.env</code>; the browser extension has its own Options page.</div>
        ${cfg.legacy_warning ? `<div class="state-banner warn">${esc(cfg.legacy_warning)}</div>` : ""}</div>
      <dl class="kv"><dt>Data folder</dt><dd class="mono small">${esc(cfg.data_dir)}</dd>
        <dt>App control</dt><dd>${cfg.dry_run_actions ? '<span class="badge warn">dry run — nothing launches</span>' : '<span class="badge ok">live</span>'} ${cfg.supported_apps.map((a) => esc(a.name)).join(", ")}</dd></dl>
    </div></div>

    <div class="card"><div class="card-head"><div class="card-title">Voice</div></div><div class="card-body grid">
      <div class="field"><label class="field-label" for="stt">Speech recognition</label>
        <select class="select" id="stt">${[["auto", "Automatic (browser if supported, else on-device)"], ["browser", "Browser Web Speech API"], ["local", "On-device macOS recognizer"], ["groq", "Groq Whisper (cloud)"], ["off", "Off (type only)"]]
          .map(([v, l]) => `<option value="${v}" ${s.stt_engine === v ? "selected" : ""}>${l}</option>`).join("")}</select>
        <div class="field-help">This browser: ${voice.browserSupported ? "Web Speech API available" : "no Web Speech API (e.g. Brave) — uses the backend recognizer"}.
          On-device: <b>${esc(local.status)}</b> — ${esc(local.detail)}. Groq: ${esc(groq.detail)}.</div></div>
      <label class="toolbar"><span class="switch"><input type="checkbox" id="wake" ${s.wake_word_enabled !== false ? "checked" : ""}><span></span></span>
        Listen for “Hi Gem” everywhere (menu-bar agent on Mac, tray agent on Windows)</label>
      <div class="field-help">Agent: <b>${esc(vs.wake_agent.state.replace("_", " "))}</b>${vs.wake_agent.detail ? " — " + esc(vs.wake_agent.detail) : ""}.
        Recognition is on-device only; only the words after “Hi Gem” are sent, to this computer's GraphMemOS. Turning this off releases the microphone.</div>
      <label class="toolbar"><span class="switch"><input type="checkbox" id="tts" ${s.tts_enabled ? "checked" : ""}><span></span></span>Speak replies to voice requests</label>
      <div class="field"><label class="field-label" for="voiceName">Voice (this browser)</label>
        <select class="select" id="voiceName"><option value="">System default</option>${voices.map((v) => `<option ${v.name === voice.voiceName ? "selected" : ""}>${esc(v.name)}</option>`).join("")}</select></div>
      <div class="field-help">The microphone opens only when you press Talk and closes when listening ends. Audio is never stored.</div>
    </div></div>

    <div class="card"><div class="card-head"><div class="card-title">Privacy</div></div><div class="card-body grid">
      <label class="toolbar"><span class="switch"><input type="checkbox" id="llm" ${s._effective.external_llm_allowed ? "checked" : ""} ${cfg.llm.configured ? "" : "disabled"}><span></span></span>
        Allow sending retrieved evidence to Groq (${esc(cfg.llm.model)}) to phrase answers</label>
      <div class="field-help">${cfg.llm.configured ? "Off = deterministic local answers only." : "GROQ_API_KEY is not set — everything stays local."}</div>
      <div class="field"><label class="field-label">Exclude URLs (one pattern per line)</label><textarea class="input" id="exUrl" rows="2" placeholder="*bank*">${esc(lines(ex.url_patterns))}</textarea></div>
      <div class="field"><label class="field-label">Exclude paths</label><textarea class="input" id="exPath" rows="2" placeholder="*/secrets/*">${esc(lines(ex.path_patterns))}</textarea></div>
      <div class="field"><label class="field-label">Exclude apps (active-window names)</label><textarea class="input" id="exApp" rows="2" placeholder="1Password">${esc(lines(ex.apps))}</textarea></div>
      <div class="field"><label class="field-label">Exclude terminal commands (regex)</label><textarea class="input" id="exCmd" rows="2" placeholder="^(pass|op) ">${esc(lines(ex.command_patterns))}</textarea></div>
      <div class="toolbar"><button class="btn primary" id="savePrivacy">Save privacy settings</button></div>
      <div class="hr"></div>
      <div class="field"><div class="field-label">Delete captured data</div>
        <div class="toolbar"><select class="select" id="delConn"><option value="">All connectors</option>${cfg.supported_apps ? "" : ""}${["terminal","vscode","chrome","brave","filesystem","git","github","system","calendar"].map((c) => `<option>${c}</option>`).join("")}</select>
          <select class="select" id="delRange"><option value="1">Last hour</option><option value="24">Last 24 hours</option><option value="168">Last 7 days</option><option value="all">Everything</option></select>
          <label class="small toolbar"><input type="checkbox" id="delSnaps"> snapshots</label><label class="small toolbar"><input type="checkbox" id="delConv"> conversations</label>
          <button class="btn danger" id="delBtn">${icon("trash")}Delete</button></div></div>
    </div></div>

    <div class="card"><div class="card-head"><div class="card-title">Episode segmentation</div></div><div class="card-body grid">
      ${[["max_gap_minutes", "Inactivity that ends an episode (min)"], ["context_attach_minutes", "Browser/app activity joins work this recent (min)"], ["commit_boundary_minutes", "Commit + gap + new files ⇒ new task (min)"], ["temporal_decay_minutes", "Temporal decay (min)"], ["join_threshold", "Join threshold (0–1)"], ["follow_up_days", "Link follow-ups within (days)"]]
        .map(([k, l]) => `<div class="field"><label class="field-label" for="seg_${k}">${l}</label><input class="input" type="number" step="any" id="seg_${k}" value="${seg[k]}"></div>`).join("")}
      <div class="toolbar"><button class="btn primary" id="saveSeg">Save &amp; re-segment</button></div>
    </div></div>

    <div class="card span-2"><div class="card-head"><div class="card-title">Demo sandbox</div><span class="badge warn">scripted data</span></div><div class="card-body grid">
      <div class="small muted">Runs the scripted JWT session in memory only. It never touches your live history and never appears in Live Capture, Episodes or answers.</div>
      <div class="toolbar"><button class="btn" id="demoBtn">Run demo session</button><a class="btn ghost" href="/classic#demo">Open classic dashboard</a></div><div id="demoOut"></div>
    </div></div>
  </div>`;
  hydrateIcons(root);
  const $ = (q) => root.querySelector(q);
  const patch = async (body, msg) => { try { await api("/settings", { method: "PATCH", body }); toast(msg); } catch (e) { toast(e.message, "err"); } };

  $("#saveApi").onclick = () => { setApiBase($("#apiUrl").value.trim()); toast("Saved — reloading"); setTimeout(() => location.reload(), 400); };
  $("#resetApi").onclick = () => { setApiBase(null); location.reload(); };
  $("#stt").onchange = async () => { voice.preference = $("#stt").value; await patch({ stt_engine: $("#stt").value }, "Speech recognition updated"); };
  $("#wake").onchange = () => patch({ wake_word_enabled: $("#wake").checked }, $("#wake").checked ? "“Hi Gem” on — the agent resumes within 15 s" : "“Hi Gem” off — the agent releases the microphone within 15 s");
  $("#tts").onchange = async () => { voice.ttsEnabled = $("#tts").checked; await patch({ tts_enabled: $("#tts").checked }, "Saved"); };
  $("#voiceName").onchange = () => { voice.voiceName = $("#voiceName").value || null; try { localStorage.setItem("graphmemos.voice", JSON.stringify({ voiceName: voice.voiceName, rate: voice.rate })); } catch {} voice.speak("This is how I'll sound."); };
  $("#llm").onchange = () => patch({ external_llm: $("#llm").checked }, $("#llm").checked ? "External LLM allowed" : "Answers stay local");
  $("#savePrivacy").onclick = () => patch({ exclusions: { url_patterns: parseLines($("#exUrl").value), path_patterns: parseLines($("#exPath").value), apps: parseLines($("#exApp").value), command_patterns: parseLines($("#exCmd").value) } }, "Privacy settings saved");
  $("#saveSeg").onclick = () => {
    const segBody = {};
    root.querySelectorAll("[id^=seg_]").forEach((el) => { segBody[el.id.slice(4)] = Number(el.value); });
    patch({ segmentation: segBody }, "Saved — re-segmenting in the background");
  };
  $("#delBtn").onclick = async () => {
    const r = $("#delRange").value, conn = $("#delConn").value;
    const what = `${conn || "all connectors"}, ${r === "all" ? "everything" : `last ${r}h`}`;
    if (!confirm(`Permanently delete captured events (${what})? This can't be undone.`)) return;
    const body = { connector: conn || null, include_snapshots: $("#delSnaps").checked, include_conversations: $("#delConv").checked };
    if (r !== "all") { const d = new Date(Date.now() - Number(r) * 36e5); body.start = d.toISOString().slice(0, 19); body.start = new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 19); }
    try { const out = await api("/privacy/delete", { method: "POST", body, timeout: 120000 }); toast(`Deleted ${out.deleted_events} event(s)`); }
    catch (e) { toast(e.message, "err"); }
  };
  $("#demoBtn").onclick = async () => {
    $("#demoBtn").disabled = true; $("#demoOut").innerHTML = '<span class="spinner"></span>';
    try { const r = await api("/run-demo-session", { method: "POST", timeout: 60000 }); $("#demoOut").innerHTML = `<div class="small">Demo produced ${r.episodes.length} episode(s): ${r.episodes.map((e) => esc(e.title)).join("; ")}</div>`; }
    catch (e) { $("#demoOut").innerHTML = errorBanner(e); } finally { $("#demoBtn").disabled = false; }
  };
}
