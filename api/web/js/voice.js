// Voice I/O: microphone capture, speech-to-text, text-to-speech.
//
// Engines
//   browser  Web Speech API (Chrome, Edge, Safari) — live interim transcripts.
//            Chrome sends audio to Google's recognizer; Safari uses Apple's.
//   server   MediaRecorder → POST /voice/transcribe → on-device macOS
//            recognizer (or Groq if you allowed it). Used for Brave/Firefox,
//            or when Settings → Voice prefers local recognition.
//
// Privacy: the microphone is opened only after an explicit click/shortcut
// and every track is stopped as soon as listening ends — there is no
// background or continuous recording, and audio is never stored.
//
// Every visual state is driven by real signals: `level` comes from a Web
// Audio analyser on the actual mic stream; `speaking` pulses come from the
// speech synthesizer's word-boundary events.
import { api, apiBase } from "./api.js";

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

export const STATES = {
  idle: "Ready",
  listening: "Listening",
  transcribing: "Transcribing",
  thinking: "Thinking",
  executing: "Executing",
  speaking: "Speaking",
  success: "Done",
  error: "Error",
};

class Voice extends EventTarget {
  constructor() {
    super();
    this.state = "idle";
    this.detail = "";
    this.level = 0;
    this.interim = "";
    this.finalText = "";
    this.preference = "auto";        // auto | browser | local | groq | off
    this.isBrave = false;
    this.ttsEnabled = true;
    this.voiceName = null;
    this.rate = 1.05;
    this._stream = null;
    this._ctx = null;
    this._analyser = null;
    this._raf = null;
    this._rec = null;
    this._recorder = null;
    this._chunks = [];
    this._resolve = null;
    this._cancelled = false;
    this._speakPulse = 0;
    this._detectBrave();
  }

  async _detectBrave() {
    try { this.isBrave = !!(navigator.brave && (await navigator.brave.isBrave())); } catch { this.isBrave = false; }
  }

  get browserSupported() { return !!SR && !this.isBrave; }
  get engine() {
    if (this.preference === "browser") return this.browserSupported ? "browser" : "server";
    if (this.preference === "local" || this.preference === "groq") return "server";
    return this.browserSupported ? "browser" : "server";
  }
  get engineLabel() {
    if (this.engine === "browser") return /Safari/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent)
      ? "Safari speech recognition" : "Browser speech recognition (Web Speech API)";
    return this.preference === "groq" ? "Groq Whisper (cloud)" : "On-device macOS recognizer";
  }
  get busy() { return !["idle", "success", "error"].includes(this.state); }

  setState(state, detail = "") {
    this.state = state;
    this.detail = detail;
    this.dispatchEvent(new CustomEvent("state", { detail: { state, detail } }));
    if (state === "success" || state === "error") {
      clearTimeout(this._settle);
      this._settle = setTimeout(() => { if (this.state === state) this.setState("idle"); }, state === "error" ? 6000 : 1800);
    }
  }
  _emitTranscript() {
    this.dispatchEvent(new CustomEvent("transcript", { detail: { interim: this.interim, final: this.finalText } }));
  }

  // ---- microphone + level meter ---------------------------------------

  async _openMic() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("This browser can't access a microphone (needs http://127.0.0.1 or localhost).");
    }
    try {
      this._stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      if (e.name === "NotAllowedError" || e.name === "SecurityError") {
        throw new Error("Microphone access is blocked. Allow it for this page in the browser's site settings, and for the browser in System Settings → Privacy & Security → Microphone.");
      }
      if (e.name === "NotFoundError") throw new Error("No microphone was found.");
      throw new Error(`Couldn't open the microphone: ${e.message}`);
    }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this._ctx = new Ctx();
    const srcNode = this._ctx.createMediaStreamSource(this._stream);
    this._analyser = this._ctx.createAnalyser();
    this._analyser.fftSize = 1024;
    this._analyser.smoothingTimeConstant = 0.6;
    srcNode.connect(this._analyser);
    const buf = new Float32Array(this._analyser.fftSize);
    const tick = () => {
      if (!this._analyser) return;
      this._analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      this.level = Math.min(1, rms * 9);
      this.dispatchEvent(new CustomEvent("level", { detail: this.level }));
      this._raf = requestAnimationFrame(tick);
    };
    tick();
  }

  frequencyData() {
    if (!this._analyser) return null;
    const data = new Uint8Array(this._analyser.frequencyBinCount);
    this._analyser.getByteFrequencyData(data);
    return data;
  }

  _closeMic() {
    cancelAnimationFrame(this._raf);
    this._raf = null;
    if (this._stream) this._stream.getTracks().forEach((t) => t.stop());
    this._stream = null;
    if (this._ctx) this._ctx.close().catch(() => {});
    this._ctx = null;
    this._analyser = null;
    this.level = 0;
    this.dispatchEvent(new CustomEvent("level", { detail: 0 }));
  }

  // ---- listening ---------------------------------------------------------

  /** Listen once. Resolves with the final transcript ("" if nothing heard),
   *  or null if cancelled. */
  async listen() {
    if (this.state === "listening") { this.stop(); return null; }
    this.stopSpeaking();
    this._cancelled = false;
    this.interim = "";
    this.finalText = "";
    this._emitTranscript();
    try {
      await this._openMic();
    } catch (e) {
      this.setState("error", e.message);
      return null;
    }
    this.setState("listening", this.engineLabel);
    return new Promise((resolve) => {
      this._resolve = resolve;
      if (this.engine === "browser") this._listenBrowser();
      else this._listenServer();
    });
  }

  _finish(text) {
    this._closeMic();
    const resolve = this._resolve;
    this._resolve = null;
    if (resolve) resolve(this._cancelled ? null : text);
  }

  _listenBrowser() {
    const rec = new SR();
    this._rec = rec;
    rec.lang = navigator.language || "en-US";
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = "";
    let failed = null;
    rec.onresult = (ev) => {
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      this.finalText = finalText.trim();
      this.interim = interim.trim();
      this._emitTranscript();
    };
    rec.onerror = (ev) => {
      failed = ev.error;
      if (ev.error === "network" || ev.error === "service-not-allowed" || ev.error === "language-not-supported") {
        // e.g. Brave, offline Chrome: fall back to the server recognizer for this and later turns
        this.preference = this.preference === "browser" ? "local" : "local";
        this.dispatchEvent(new CustomEvent("fallback", { detail: ev.error }));
      }
    };
    rec.onend = () => {
      this._rec = null;
      if (this._cancelled) return this._finish(null);
      if (failed === "network" || failed === "service-not-allowed" || failed === "language-not-supported") {
        // restart this turn on the server engine with the mic still open
        this._closeMic();
        this._openMic().then(() => this._listenServer()).catch((e) => { this.setState("error", e.message); this._finish(null); });
        return;
      }
      if (failed && failed !== "no-speech" && failed !== "aborted") {
        const msg = failed === "not-allowed" ? "Microphone permission was denied." :
          failed === "audio-capture" ? "No microphone is available." : `Speech recognition error: ${failed}`;
        this.setState("error", msg);
        return this._finish(null);
      }
      const text = (finalText || this.interim).trim();
      this.finalText = text;
      this.interim = "";
      this._emitTranscript();
      if (!text) this.setState("error", "I didn't hear anything.");
      this._finish(text);
    };
    try { rec.start(); } catch (e) { this.setState("error", e.message); this._finish(null); }
  }

  _listenServer() {
    const types = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
    const mime = types.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || "";
    let recorder;
    try { recorder = new MediaRecorder(this._stream, mime ? { mimeType: mime } : undefined); }
    catch (e) { this.setState("error", `Recording isn't supported here: ${e.message}`); return this._finish(null); }
    this._recorder = recorder;
    this._chunks = [];
    recorder.ondataavailable = (e) => e.data.size && this._chunks.push(e.data);
    recorder.onstop = () => this._transcribe(recorder.mimeType || mime || "audio/webm");
    recorder.start(250);
    this.interim = "Recording… it's transcribed on this Mac when you stop.";
    this._emitTranscript();

    // End-of-speech detection on the real mic level: stop after ~1.4s of
    // quiet once speech was heard; give up after 7s if nothing was said.
    const started = performance.now();
    let heard = false, quietSince = null, floor = 0.02, samples = 0;
    const check = () => {
      if (!this._recorder || this._recorder.state !== "recording") return;
      const now = performance.now();
      const lvl = this.level;
      if (now - started < 350) { floor = Math.max(floor, lvl * 1.4); samples++; }
      const speaking = lvl > Math.max(0.06, floor);
      if (speaking) { heard = true; quietSince = null; }
      else if (heard) quietSince = quietSince || now;
      if ((heard && quietSince && now - quietSince > 1400) || (!heard && now - started > 7000) || now - started > 20000) {
        this.stop();
        return;
      }
      this._vad = setTimeout(check, 80);
    };
    check();
  }

  async _transcribe(mime) {
    clearTimeout(this._vad);
    this._recorder = null;
    this._closeMic();
    if (this._cancelled) return this._finish(null);
    const blob = new Blob(this._chunks, { type: mime.split(";")[0] });
    this._chunks = [];
    if (blob.size < 2000) {
      this.interim = "";
      this._emitTranscript();
      this.setState("error", "I didn't hear anything.");
      return this._finish("");
    }
    this.setState("transcribing", this.engineLabel);
    this.interim = "Transcribing…";
    this._emitTranscript();
    try {
      const engine = this.preference === "auto" || this.preference === "browser" ? "auto" : this.preference;
      const res = await fetch(`${apiBase()}/voice/transcribe?engine=${encodeURIComponent(engine)}`, {
        method: "POST", headers: { "Content-Type": blob.type || "audio/webm" }, body: blob,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Transcription failed (HTTP ${res.status})`);
      this.finalText = (data.text || "").trim();
      this.interim = "";
      this.lastEngine = data.engine;
      this._emitTranscript();
      if (!this.finalText) this.setState("error", "I didn't catch any words.");
      this._finish(this.finalText);
    } catch (e) {
      this.interim = "";
      this._emitTranscript();
      this.setState("error", e.message);
      this._finish(null);
    }
  }

  /** Stop listening and use what was heard. */
  stop() {
    if (this._rec) { try { this._rec.stop(); } catch { /* already stopped */ } }
    if (this._recorder && this._recorder.state === "recording") this._recorder.stop();
  }

  /** Abort listening/transcription and discard the audio. */
  cancel() {
    this._cancelled = true;
    if (this._rec) { try { this._rec.abort(); } catch { /* noop */ } }
    if (this._recorder && this._recorder.state === "recording") this._recorder.stop();
    clearTimeout(this._vad);
    this.interim = "";
    this.finalText = "";
    this._emitTranscript();
    if (this._stream) this._finish(null);
    this.stopSpeaking();
    this.setState("idle");
  }

  // ---- speaking ------------------------------------------------------------

  voices() { return window.speechSynthesis ? speechSynthesis.getVoices().filter((v) => v.lang && v.lang.startsWith("en")) : []; }

  speak(text, { queue = false } = {}) {
    if (!this.ttsEnabled || !text || !window.speechSynthesis) return Promise.resolve();
    if (!queue) speechSynthesis.cancel();
    return new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(text);
      const v = this.voices().find((x) => x.name === this.voiceName)
        || this.voices().find((x) => x.localService && /Samantha|Ava|Allison|Daniel|Karen/.test(x.name))
        || this.voices().find((x) => x.localService);
      if (v) u.voice = v;
      u.rate = this.rate;
      u.onstart = () => this.setState("speaking", v ? v.name : "");
      u.onboundary = () => { this._speakPulse = 1; };
      const done = () => {
        if (this.state === "speaking" && !speechSynthesis.speaking) this.setState("idle");
        resolve();
      };
      u.onend = done;
      u.onerror = done;
      speechSynthesis.speak(u);
    });
  }
  speakPulse() { this._speakPulse *= 0.88; return this._speakPulse; }
  get isSpeaking() { return !!(window.speechSynthesis && speechSynthesis.speaking); }
  stopSpeaking() {
    if (window.speechSynthesis && (speechSynthesis.speaking || speechSynthesis.pending)) speechSynthesis.cancel();
    if (this.state === "speaking") this.setState("idle");
  }

  async loadSettings() {
    try {
      const s = await api("/settings");
      this.preference = s.stt_engine || "auto";
      this.ttsEnabled = s.tts_enabled !== false;
    } catch { /* keep defaults */ }
    try {
      const local = JSON.parse(localStorage.getItem("graphmemos.voice") || "{}");
      if (local.voiceName) this.voiceName = local.voiceName;
      if (local.rate) this.rate = local.rate;
    } catch { /* storage blocked */ }
  }
}

export const voice = new Voice();

/** Draw a level-driven bar visualizer into a canvas (real mic / speech data only). */
export function drawWave(canvas, { bars = 24, color = "#8b9cff", idle = "rgba(255,255,255,0.12)" } = {}) {
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== w * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const freq = voice.state === "listening" ? voice.frequencyData() : null;
  const pulse = voice.state === "speaking" ? voice.speakPulse() : 0;
  const gap = 2, bw = Math.max(1.5, (w - gap * (bars - 1)) / bars);
  for (let i = 0; i < bars; i++) {
    let v = 0;
    if (freq) {
      const idx = Math.floor((i / bars) * freq.length * 0.45) + 1;
      v = freq[idx] / 255;
    } else if (pulse > 0.02) {
      v = pulse * (0.45 + 0.55 * Math.abs(Math.sin(i * 1.7 + performance.now() / 140)));
    }
    const bh = Math.max(2, v * h);
    ctx.fillStyle = v > 0.02 ? color : idle;
    ctx.globalAlpha = v > 0.02 ? 0.55 + v * 0.45 : 1;
    const x = i * (bw + gap);
    const y = (h - bh) / 2;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(x, y, bw, bh, bw / 2) : ctx.rect(x, y, bw, bh);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}
