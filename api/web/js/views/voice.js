import { voice, STATES } from "../voice.js";
import { mountConversation, toggleListening } from "../assistant.js";
import { esc, icon, hydrateIcons } from "../ui.js";

export const title = "Voice Assistant";

export async function render(root) {
  root.innerHTML = `<div class="immersive">
    <div class="immersive-stage">
      <div class="stage-state" id="stState"></div>
      <button class="orb" id="orb" aria-label="Start voice input"><canvas id="orbCanvas" aria-hidden="true"></canvas>${icon("mic")}</button>
      <div class="stage-transcript" id="stTranscript" aria-live="polite"></div>
      <div class="stage-reply" id="stReply" aria-live="polite"></div>
      <div class="stage-controls">
        <button class="btn" id="stCancel">${icon("x")}Cancel</button>
        <button class="btn" id="stStopSpeak">${icon("volumeOff")}Stop speaking</button>
        <button class="btn" id="stTts" aria-pressed="${voice.ttsEnabled}"></button>
      </div>
      <div class="stage-hint"><span><kbd>⌘⇧L</kbd> talk</span><span><kbd>Esc</kbd> cancel / stop</span><span id="stEngine"></span></div>
    </div>
    <div class="immersive-side" id="side"></div>
  </div>`;
  hydrateIcons(root);
  const $ = (s) => root.querySelector(s);
  const unmount = mountConversation($("#side"), { immersive: true });

  const ttsBtn = () => { $("#stTts").innerHTML = `${icon(voice.ttsEnabled ? "volume" : "volumeOff")}Spoken replies ${voice.ttsEnabled ? "on" : "off"}`; $("#stTts").setAttribute("aria-pressed", String(voice.ttsEnabled)); };
  const update = () => {
    $("#orb").className = `orb st-${voice.state}`;
    $("#orb").setAttribute("aria-label", voice.state === "listening" ? "Stop listening" : "Start voice input");
    $("#stState").innerHTML = `${voice.state === "listening" ? '<span class="dot ok live"></span>' : ""}${esc(STATES[voice.state])}${voice.detail ? " · " + esc(voice.detail) : ""}`;
    $("#stEngine").textContent = voice.engineLabel;
  };
  const onT = (e) => { $("#stTranscript").innerHTML = `${esc(e.detail.final)} <span class="interim">${esc(e.detail.interim)}</span>`; };
  voice.addEventListener("state", update);
  voice.addEventListener("transcript", onT);
  const { subscribe, convo } = await import("../assistant.js");
  const unsub = subscribe(() => {
    const last = [...convo.messages].reverse().find((m) => m.role === "assistant");
    $("#stReply").textContent = last ? (last.status === "pending" ? (last.progress || "…") : last.text) : "";
  });

  $("#orb").addEventListener("click", toggleListening);
  $("#stCancel").addEventListener("click", () => voice.cancel());
  $("#stStopSpeak").addEventListener("click", () => voice.stopSpeaking());
  $("#stTts").addEventListener("click", () => { voice.ttsEnabled = !voice.ttsEnabled; if (!voice.ttsEnabled) voice.stopSpeaking(); ttsBtn(); });
  ttsBtn(); update();

  const canvas = $("#orbCanvas");
  let raf;
  const draw = () => {
    const ctx = canvas.getContext("2d"), dpr = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== w * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    const freq = voice.state === "listening" ? voice.frequencyData() : null;
    const pulse = voice.state === "speaking" ? voice.speakPulse() : 0;
    const n = 64, cx = w / 2, cy = h / 2, r0 = 92;
    for (let i = 0; i < n; i++) {
      let v = freq ? freq[Math.floor((i / n) * freq.length * 0.5) + 1] / 255 : pulse * (0.4 + 0.6 * Math.abs(Math.sin(i * 0.9 + performance.now() / 160)));
      if (v < 0.02) continue;
      const a = (i / n) * Math.PI * 2 - Math.PI / 2, len = 4 + v * 34;
      ctx.strokeStyle = voice.state === "speaking" ? "rgba(180,190,255,.8)" : "rgba(139,156,255,.85)";
      ctx.globalAlpha = 0.35 + v * 0.65; ctx.lineWidth = 2; ctx.lineCap = "round";
      ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len)); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    $("#orb").style.setProperty("--lvl", voice.level.toFixed(3));
    raf = requestAnimationFrame(draw);
  };
  draw();
  return () => { cancelAnimationFrame(raf); unmount(); unsub(); voice.removeEventListener("state", update); voice.removeEventListener("transcript", onT); };
}
