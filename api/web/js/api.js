// API client. Base URL resolution (first hit wins):
//   ?api=<url> query param  →  localStorage "graphmemos.apiUrl"  →
//   this page's origin when served by the backend  →  http://127.0.0.1:8765
const DEFAULT_API = "http://127.0.0.1:8765";
const KEY = "graphmemos.apiUrl";

function safeGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function safeSet(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* storage blocked */ } }

export function apiBase() {
  const param = new URLSearchParams(location.search).get("api");
  if (param) return param.replace(/\/+$/, "");
  const stored = safeGet(KEY);
  if (stored) return stored.replace(/\/+$/, "");
  if (location.protocol.startsWith("http")) return location.origin;
  return DEFAULT_API;
}
export function setApiBase(url) { safeSet(KEY, url ? url.replace(/\/+$/, "") : null); }

export class ApiError extends Error {
  constructor(message, status, body) { super(message); this.status = status; this.body = body; }
}

export async function api(path, { method = "GET", body, timeout = 20000, raw, headers } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(apiBase() + path, {
      method,
      signal: ctrl.signal,
      headers: raw ? headers : { "Content-Type": "application/json", ...(headers || {}) },
      body: raw ? body : body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
    if (!res.ok) {
      const msg = (data && (data.detail || data.error)) || `HTTP ${res.status}`;
      throw new ApiError(typeof msg === "string" ? msg : JSON.stringify(msg), res.status, data);
    }
    return data;
  } catch (e) {
    if (e.name === "AbortError") throw new ApiError("Request timed out", 0);
    if (e instanceof ApiError) throw e;
    throw new ApiError("Can't reach the GraphMemOS API at " + apiBase(), 0);
  } finally {
    clearTimeout(timer);
  }
}

// Live stream: Server-Sent Events with automatic reconnect; callers get
// ("event" | "episodes" | "status", payload).
export function connectStream(onMessage) {
  let es = null, stopped = false, retry = 1000;
  const open = () => {
    if (stopped) return;
    try { es = new EventSource(apiBase() + "/live/stream"); } catch { schedule(); return; }
    es.addEventListener("hello", () => { retry = 1000; onMessage("status", { connected: true }); });
    es.addEventListener("event", (m) => onMessage("event", JSON.parse(m.data)));
    es.addEventListener("episodes", (m) => onMessage("episodes", JSON.parse(m.data)));
    es.addEventListener("capture", (m) => onMessage("capture", JSON.parse(m.data)));
    es.onerror = () => {
      onMessage("status", { connected: false });
      es.close();
      schedule();
    };
  };
  const schedule = () => { if (!stopped) setTimeout(open, retry = Math.min(retry * 2, 15000)); };
  open();
  return () => { stopped = true; es && es.close(); };
}
