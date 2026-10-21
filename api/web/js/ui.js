// Small DOM + formatting helpers and the icon set (hand-drawn 24px strokes).
const P = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const ICONS = {
  grid: P('<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>'),
  activity: P('<path d="M3 12h4l2.5-6 5 12 2.5-6h4"/>'),
  timeline: P('<path d="M4 6h9M4 12h16M4 18h11"/>'),
  layers: P('<path d="M12 3.5l8.5 4.5-8.5 4.5L3.5 8z"/><path d="M3.5 12.5L12 17l8.5-4.5"/><path d="M3.5 16.5L12 21l8.5-4.5"/>'),
  restore: P('<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4.5v4h4"/><path d="M12 8v4.5l3 1.8"/>'),
  search: P('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>'),
  mic: P('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>'),
  micOff: P('<path d="M9 9v2a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3"/><path d="M5.5 11a6.5 6.5 0 0 0 10.9 4.8M18.5 11a6.4 6.4 0 0 1-.4 2.3M12 17.5V21M3 3l18 18"/>'),
  plug: P('<path d="M9 3v5M15 3v5"/><path d="M6.5 8h11v3a5.5 5.5 0 0 1-11 0z"/><path d="M12 16.5V21"/>'),
  settings: P('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  menu: P('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  window: P('<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M3 9h18"/>'),
  panel: P('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>'),
  expand: P('<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>'),
  x: P('<path d="M6 6l12 12M18 6L6 18"/>'),
  send: P('<path d="M5 12h13M13 6l6 6-6 6"/>'),
  stop: P('<rect x="6.5" y="6.5" width="11" height="11" rx="2"/>'),
  volume: P('<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>'),
  volumeOff: P('<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>'),
  check: P('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  alert: P('<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.5v.01"/>'),
  info: P('<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.01"/>'),
  copy: P('<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>'),
  refresh: P('<path d="M20 11a8 8 0 0 0-14.3-4.5L4 8.5M4 13a8 8 0 0 0 14.3 4.5L20 15.5"/><path d="M4 4v4.5h4.5M20 20v-4.5h-4.5"/>'),
  pause: P('<path d="M9 5.5v13M15 5.5v13"/>'),
  play: P('<path d="M7.5 5l11 7-11 7z"/>'),
  terminal: P('<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M7 10l3 2.5-3 2.5M12.5 15h4.5"/>'),
  code: P('<path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/>'),
  globe: P('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.2-3.8-8.5s1.2-6.1 3.8-8.5z"/>'),
  folder: P('<path d="M3.5 7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>'),
  git: P('<circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="9" r="2.2"/><path d="M6 8.2v7.6M18 11.2c0 3.5-4 3.3-10.4 5.6"/>'),
  github: P('<path d="M9 19c-4 1.3-4-2-5.5-2.5M14.5 21v-3.4a3 3 0 0 0-.8-2.3c2.8-.3 5.8-1.4 5.8-6.2a4.8 4.8 0 0 0-1.3-3.3 4.5 4.5 0 0 0-.1-3.3s-1-.3-3.4 1.3a11.6 11.6 0 0 0-6.2 0C6.1 2.2 5.1 2.5 5.1 2.5A4.5 4.5 0 0 0 5 5.8 4.8 4.8 0 0 0 3.7 9.1c0 4.8 3 5.9 5.8 6.2a3 3 0 0 0-.8 2.3V21"/>'),
  calendar: P('<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>'),
  user: P('<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>'),
  sparkle: P('<path d="M12 3.5l1.8 5.2L19 10.5l-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8z"/>'),
  link: P('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1"/>'),
  scissors: P('<circle cx="6" cy="6.5" r="2.5"/><circle cx="6" cy="17.5" r="2.5"/><path d="M8 8l12 9M8 16l12-9"/>'),
  camera: P('<path d="M4 8.5a2 2 0 0 1 2-2h2l1.5-2h5L16 6.5h2a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><circle cx="12" cy="13" r="3.5"/>'),
  chevron: P('<path d="M9 6l6 6-6 6"/>'),
  trash: P('<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/>'),
};

export function icon(name, cls = "") {
  return `<i data-icon="${name}" class="${cls}">${ICONS[name] || ""}</i>`;
}
export function hydrateIcons(root = document) {
  root.querySelectorAll("i[data-icon]:empty").forEach((el) => { el.innerHTML = ICONS[el.dataset.icon] || ""; });
}

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const CONNECTORS = {
  terminal: { label: "Terminal", icon: "terminal" },
  vscode: { label: "VS Code", icon: "code" },
  chrome: { label: "Chrome", icon: "globe" },
  brave: { label: "Brave", icon: "globe" },
  filesystem: { label: "Filesystem", icon: "folder" },
  git: { label: "Git", icon: "git" },
  github: { label: "GitHub", icon: "github" },
  system: { label: "Active window", icon: "window" },
  calendar: { label: "Calendar", icon: "calendar" },
  user: { label: "You", icon: "user" },
};
export const KIND_LABEL = { work: "Work", meeting: "Meeting", browsing: "Browsing", context: "Context" };

export function src(connector) {
  const c = CONNECTORS[connector] || { label: connector };
  return `<span class="src" style="--c:var(--c-${esc(connector)})"><span class="src-dot"></span>${esc(c.label)}</span>`;
}

export function parseTs(s) {
  if (!s) return null;
  if (s instanceof Date) return s;
  const d = new Date(s.includes("T") ? s : s.replace(" ", "T"));
  return isNaN(d) ? null : d;
}
export function fmtTime(s, { seconds = false } = {}) {
  const d = parseTs(s);
  if (!d) return "—";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}), hour12: false });
}
export function fmtDay(s) {
  const d = parseTs(s);
  if (!d) return "—";
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const that = new Date(d); that.setHours(0, 0, 0, 0);
  const diff = Math.round((today - that) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
}
export function fmtDateTime(s) { return `${fmtDay(s)} ${fmtTime(s)}`; }
export function fmtRange(a, b) {
  const da = parseTs(a), db = parseTs(b);
  if (!da || !db) return "—";
  const same = da.toDateString() === db.toDateString();
  return `${fmtDay(a)} ${fmtTime(a)}–${same ? fmtTime(b) : fmtDay(b) + " " + fmtTime(b)}`;
}
export function fmtDuration(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  if (sec < 60) return `${sec}s`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, "0")}m`;
}
export function ago(s) {
  const d = parseTs(s);
  if (!d) return "never";
  const sec = Math.round((Date.now() - d.getTime()) / 1000);
  if (sec < 5) return "just now";
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

export function empty(title, text, iconName = "info", action = "") {
  return `<div class="empty"><div class="empty-icon">${icon(iconName)}</div><div class="empty-title">${esc(title)}</div>
    ${text ? `<div class="empty-text">${text}</div>` : ""}${action}</div>`;
}
export function skeleton(n = 5) {
  return Array.from({ length: n }, (_, i) => `<div class="skeleton sk-row" style="width:${70 + ((i * 37) % 30)}%"></div>`).join("");
}
export function errorBanner(err, retryId) {
  return `<div class="state-banner err">${icon("alert")}<div><div>${esc(err.message || err)}</div>
    ${retryId ? `<button class="btn sm" style="margin-top:8px" id="${retryId}">Retry</button>` : ""}</div></div>`;
}

export function diffHTML(text) {
  return String(text || "").split("\n").map((line) => {
    const cls = line.startsWith("+") && !line.startsWith("+++") ? "add"
      : line.startsWith("-") && !line.startsWith("---") ? "del" : line.startsWith("@@") ? "hunk" : "";
    return `<span class="${cls}">${esc(line)}</span>`;
  }).join("\n");
}

export function toast(message, kind = "") {
  const region = document.getElementById("toasts");
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast("Copied"); }
  catch { toast("Copy failed — select and copy manually", "err"); }
}

export function store(key, value) {
  try {
    if (value === undefined) return JSON.parse(localStorage.getItem("graphmemos." + key));
    localStorage.setItem("graphmemos." + key, JSON.stringify(value));
  } catch { return null; }
  return value;
}
