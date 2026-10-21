// One conversation for voice and text. Both the dock (compact) and the
// Voice Assistant page (immersive) mount views of this same state, and
// every message — spoken or typed — goes through POST /assistant/message,
// the same pipeline the backend uses for /live/ask questions.
import { api } from "./api.js";
import { voice, drawWave, STATES } from "./voice.js";
import { esc, icon, fmtTime, fmtRange, toast, store } from "./ui.js";

const listeners = new Set();
export const convo = {
  id: store("conversationId") || null,
  messages: [],
  pending: false,
};

function notify() { listeners.forEach((fn) => fn()); }
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export async function loadHistory() {
  if (!convo.id) return;
  try {
    const r = await api(`/assistant/conversations/${encodeURIComponent(convo.id)}`);
    convo.messages = r.turns.map((t) => t.role === "user"
      ? { role: "user", text: t.text, source: t.payload.source, at: t.created_at }
      : { role: "assistant", text: t.text, at: t.created_at, ...t.payload, restored: true });
    notify();
  } catch { /* backend down: start fresh */ }
}

export function newConversation() {
  convo.id = null;
  convo.messages = [];
  store("conversationId", null);
  notify();
}

export async function send(text, source = "text") {
  text = (text || "").trim();
  if (!text || convo.pending) return;
  convo.pending = true;
  convo.messages.push({ role: "user", text, source, at: new Date().toISOString() });
  const placeholder = { role: "assistant", text: "", status: "pending", at: new Date().toISOString() };
  convo.messages.push(placeholder);
  notify();
  const speakIt = source === "voice" && voice.ttsEnabled;
  try {
    // Phase 1: side-effect-free intent preview so the UI can say
    // "Opening VS Code." while the verified action runs.
    let phase = "thinking";
    try {
      const pre = await api("/assistant/route", { method: "POST", body: { text, conversation_id: convo.id }, timeout: 5000 });
      phase = pre.phase || "thinking";
      placeholder.progress = pre.progress_speech;
      placeholder.intent = pre.intent;
      notify();
      voice.setState(phase, pre.progress_speech || "");
      if (speakIt && pre.progress_speech) voice.speak(pre.progress_speech);
    } catch { voice.setState("thinking"); }

    const r = await api("/assistant/message", {
      method: "POST", body: { text, conversation_id: convo.id, source }, timeout: 90000,
    });
    if (!convo.id) { convo.id = r.conversation_id; store("conversationId", convo.id); }
    Object.assign(placeholder, r, { text: r.reply, at: new Date().toISOString() });
    notify();
    if (r.client_action === "stop_speaking") voice.stopSpeaking();
    // GraphMemOS in Docker can't open the browser itself; this tab can (popup
    // blockers may refuse — the link is in the reply either way)
    if (r.client_action === "open_url" && /^https:\/\//.test(r.url || "")) window.open(r.url, "_blank", "noopener");
    const ok = ["success", "answered"].includes(r.status);
    const bad = ["failed", "unsupported"].includes(r.status);
    voice.setState(ok ? "success" : bad ? "error" : "idle", bad ? r.reply : "");
    if (speakIt && r.speech) await voice.speak(r.speech, { queue: true });
    return r;
  } catch (e) {
    Object.assign(placeholder, { text: e.message, status: "failed" });
    voice.setState("error", e.message);
    notify();
    if (speakIt) voice.speak("Sorry — I couldn't reach GraphMemOS.");
  } finally {
    convo.pending = false;
    notify();
  }
}

/** Mic button behaviour shared by every surface: click to listen, click again
 *  to stop; Esc cancels. The transcript is sent through `send(..., "voice")`. */
export async function toggleListening() {
  if (voice.state === "listening") { voice.stop(); return; }
  if (voice.state === "transcribing") { voice.cancel(); return; }
  if (voice.isSpeaking) voice.stopSpeaking();
  const text = await voice.listen();
  if (text) await send(text, "voice");
}

// ---- rendering --------------------------------------------------------------

const SUGGESTIONS = [
  "What was I working on yesterday?",
  "Open VS Code",
  "Restore my previous coding workspace",
  "Explain the last error in my terminal",
  "Which files did I modify in my last coding session?",
];

function statusBadge(m) {
  const map = {
    success: ["ok", "done"], answered: ["", "answered"], no_data: ["warn", "no data"], failed: ["err", "failed"],
    unsupported: ["err", "not supported"], needs_confirmation: ["accent", "needs confirmation"], cancelled: ["", "cancelled"],
    clarify: ["warn", "needs detail"], dry_run: ["warn", "dry run"], partial: ["warn", "partial"],
  };
  const [cls, label] = map[m.status] || ["", m.status || ""];
  return label ? `<span class="badge ${cls}">${esc(label)}</span>` : "";
}

function actionHTML(a) {
  if (!a) return "";
  const res = a.result || {};
  const verified = res.verified ? `${icon("check", "s12")} verified: ${esc(res.verification)}` :
    res.status === "dry_run" ? "dry run — nothing launched" : res.status ? esc(res.status) : "";
  const argv = Array.isArray(a.executed) && a.executed.length && typeof a.executed[0] === "string"
    ? a.executed.join(" ") : null;
  return `<div class="action-card">
    <div><span class="ak">Requested</span> ${esc(a.requested || "")}</div>
    ${argv ? `<div><span class="ak">Executed</span> <code>${esc(argv)}</code></div>` : ""}
    ${verified ? `<div><span class="ak">Result</span> ${verified}</div>` : ""}
    ${a.resolution ? `<div><span class="ak">Resolved</span> ${esc(a.resolution)}</div>` : ""}
  </div>`;
}

function planHTML(m) {
  const p = m.plan;
  if (!p || m.status !== "needs_confirmation") return "";
  const steps = p.steps.map((s) => `<div class="small">${s.status === "ready" ? icon("check", "s12") : icon("alert", "s12")} ${esc(s.label)}
      <span class="muted">${s.status !== "ready" ? "— " + esc(s.reason) : ""}</span></div>`).join("");
  const live = m === convo.messages[convo.messages.length - 1];
  return `<div class="action-card">${steps}
    ${live ? `<div style="display:flex;gap:6px;margin-top:6px">
      <button class="btn sm primary" data-say="yes">Restore</button>
      <button class="btn sm" data-say="cancel">Cancel</button>
      <a class="btn sm ghost" href="#/workspace?snapshot=${encodeURIComponent(p.snapshot_id)}">Review</a></div>` : ""}</div>`;
}

function messageHTML(m) {
  if (m.role === "user") {
    return `<div class="msg user"><div class="msg-bubble">${esc(m.text)}</div>
      <div class="msg-meta">${m.source === "voice" ? icon("mic") + "spoken" : "typed"} · ${fmtTime(m.at)}</div></div>`;
  }
  if (m.status === "pending") {
    return `<div class="msg assistant"><div class="msg-bubble"><span class="muted">${esc(m.progress || "Thinking…")}</span></div>
      <div class="msg-meta"><span class="spinner"></span>${esc(m.intent ? m.intent.name : "routing")}</div></div>`;
  }
  const cites = (m.citations || []).map((c) => `<a class="cite" href="#/episodes/${encodeURIComponent(c.episode_id)}" title="${esc(fmtRange(c.start, c.end))}">
      ${icon("layers", "s12")}<span class="ellipsis">${esc(c.title)}</span></a>`).join("");
  const ev = (m.evidence || []).length ? `<details class="evidence"><summary>${icon("info", "s12")} ${m.evidence.length} evidence item(s)</summary>
      <ul>${m.evidence.slice(0, 10).map((e) => `<li>${esc(String(e).slice(0, 300))}</li>`).join("")}</ul></details>` : "";
  const intent = m.intent ? `<span>${esc(m.intent.name)}${m.intent.source === "llm" ? " (llm)" : ""}</span>` : "";
  return `<div class="msg assistant st-${esc(m.status || "")}">
    <div class="msg-bubble">${esc(m.text)}</div>
    ${actionHTML(m.action)}${planHTML(m)}
    ${cites ? `<div class="cites">${cites}</div>` : ""}${ev}
    <div class="msg-meta">${statusBadge(m)}${intent}${m.reasoning ? `<span>· ${esc(String(m.reasoning).split(" (")[0])}</span>` : ""}
      ${m.elapsed_ms != null ? `<span>· ${m.elapsed_ms} ms</span>` : ""}</div>
  </div>`;
}

export function mountConversation(container, { immersive = false } = {}) {
  container.innerHTML = `
    ${immersive ? "" : `<div class="voice-bar">
      <button class="mic" data-mic aria-label="Start voice input">${icon("mic")}</button>
      <div class="voice-info"><div class="voice-state" data-state></div><div class="voice-live" data-live></div></div>
      <canvas class="wave" data-wave aria-hidden="true"></canvas>
      <button class="icon-btn small" data-stop-speaking title="Stop speaking" aria-label="Stop speaking" hidden>${icon("volumeOff")}</button>
    </div>`}
    <div class="convo" data-convo aria-live="polite"></div>
    <form class="composer" data-composer>
      <div class="suggestions" data-suggestions></div>
      <div class="composer-row">
        <textarea rows="1" data-input placeholder="Ask about your activity, or say what to open…" aria-label="Message"></textarea>
        <button class="btn primary" type="submit" aria-label="Send">${icon("send")}</button>
      </div>
      <div class="msg-meta" style="justify-content:space-between">
        <span data-engine></span>
        <button type="button" class="btn ghost sm" data-new>New conversation</button>
      </div>
    </form>`;
  const list = container.querySelector("[data-convo]");
  const input = container.querySelector("[data-input]");
  const sugg = container.querySelector("[data-suggestions]");

  const render = () => {
    if (!convo.messages.length) {
      list.innerHTML = `<div class="empty"><div class="empty-icon">${icon("sparkle")}</div><div class="empty-title">Ask your memory, or give a command</div>
        <div class="empty-text">Answers come only from activity GraphMemOS actually captured. Actions are limited to opening VS Code, Chrome, Brave, Terminal, your projects and saved workspaces.</div></div>`;
      sugg.innerHTML = SUGGESTIONS.map((s) => `<button type="button" class="suggestion">${esc(s)}</button>`).join("");
    } else {
      list.innerHTML = convo.messages.map(messageHTML).join("");
      sugg.innerHTML = "";
      list.scrollTop = list.scrollHeight;
    }
    container.querySelector("[data-engine]").textContent = `Voice: ${voice.engineLabel}`;
  };
  const unsub = subscribe(render);
  render();

  container.addEventListener("click", (e) => {
    const s = e.target.closest(".suggestion");
    if (s) send(s.textContent, "text");
    const say = e.target.closest("[data-say]");
    if (say) send(say.dataset.say, "text");
    if (e.target.closest("[data-new]")) newConversation();
    if (e.target.closest("[data-mic]")) toggleListening();
    if (e.target.closest("[data-stop-speaking]")) voice.stopSpeaking();
  });
  container.querySelector("[data-composer]").addEventListener("submit", (e) => {
    e.preventDefault();
    const t = input.value;
    input.value = "";
    input.style.height = "";
    send(t, "text");
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); container.querySelector("[data-composer]").requestSubmit(); }
  });
  input.addEventListener("input", () => { input.style.height = ""; input.style.height = Math.min(120, input.scrollHeight) + "px"; });

  let stopBar = () => {};
  if (!immersive) stopBar = bindVoiceBar(container);
  return () => { unsub(); stopBar(); };
}

export function bindVoiceBar(root) {
  const mic = root.querySelector("[data-mic]");
  const st = root.querySelector("[data-state]");
  const live = root.querySelector("[data-live]");
  const canvas = root.querySelector("[data-wave]");
  const stopBtn = root.querySelector("[data-stop-speaking]");
  let raf = null;
  const update = () => {
    mic.className = `mic st-${voice.state}`;
    mic.setAttribute("aria-label", voice.state === "listening" ? "Stop listening" : "Start voice input");
    mic.innerHTML = icon(voice.state === "listening" ? "stop" : voice.state === "error" ? "micOff" : "mic");
    st.innerHTML = `${voice.state === "listening" ? '<span class="dot ok live"></span>' : ""}${esc(STATES[voice.state])}${voice.detail ? ` · <span class="ellipsis">${esc(voice.detail)}</span>` : ""}`;
    stopBtn.hidden = !voice.isSpeaking && voice.state !== "speaking";
  };
  const onTranscript = (e) => {
    const { interim, final } = e.detail;
    live.innerHTML = `${esc(final)} <span class="interim">${esc(interim)}</span>`;
  };
  const loop = () => {
    drawWave(canvas, { bars: 16 });
    mic.style.setProperty("--lvl", voice.level.toFixed(3));
    raf = requestAnimationFrame(loop);
  };
  voice.addEventListener("state", update);
  voice.addEventListener("transcript", onTranscript);
  update();
  loop();
  return () => {
    cancelAnimationFrame(raf);
    voice.removeEventListener("state", update);
    voice.removeEventListener("transcript", onTranscript);
  };
}
