// GraphMemOS Chrome/Brave connector.
//
// Real tab activity, not scripted: reports this browser's actual page
// loads to the local GraphMemOS API's /live/ingest endpoint. The same
// unpacked extension works in both browsers (Brave is Chromium-based)
// — it self-identifies via Brave's own navigator.brave.isBrave() API
// so activity is attributed correctly no matter which one loaded it.
//
// The API URL comes from the Options page (chrome.storage.sync), and
// defaults to the same http://127.0.0.1:8765 the backend binds to.

const DEFAULT_API_URL = "http://127.0.0.1:8765";
const HEARTBEAT_MINUTES = 1;
const lastUrlByTab = new Map();
const stats = { sent: 0, failed: 0, lastError: null };

async function apiUrl() {
  try {
    const { apiUrl } = await chrome.storage.sync.get({ apiUrl: DEFAULT_API_URL });
    return (apiUrl || DEFAULT_API_URL).replace(/\/+$/, "");
  } catch {
    return DEFAULT_API_URL;
  }
}

let _connectorName = null;
async function connectorName() {
  if (_connectorName) return _connectorName;
  try {
    _connectorName = (navigator.brave && (await navigator.brave.isBrave())) ? "brave" : "chrome";
  } catch {
    _connectorName = "chrome";
  }
  return _connectorName;
}

function shouldSkip(tab, url) {
  if (tab && tab.incognito) return true; // never report private browsing
  if (!url) return true;
  return (
    url.startsWith("chrome://") ||
    url.startsWith("brave://") ||
    url.startsWith("chrome-extension://") ||
    url.startsWith("about:") ||
    url.startsWith("devtools://")
  );
}

async function postJSON(path, payload) {
  const base = await apiUrl();
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res;
}

async function post(eventType, tabId, tab) {
  try {
    const connector = await connectorName();
    const url = tab ? tab.url : (lastUrlByTab.get(tabId) || {}).url;
    const title = tab ? tab.title : (lastUrlByTab.get(tabId) || {}).title;
    const verb = eventType === "tab_opened" ? "Opened" : "Closed";
    const res = await postJSON("/live/ingest", {
      connector,
      event_type: eventType,
      project: "",
      summary: `${verb} tab: ${title || url}`,
      // tab_id lets the server reconstruct "which tabs were actually open
      // at time T" — without it, tab_opened/tab_closed can't be paired up
      // and "what did I do" can't report a real tab count, only isolated visits.
      metadata: { url, title, tab_id: tabId, window_id: tab ? tab.windowId : undefined },
    });
    stats.sent++;
    console.log(`[GraphMemOS] (${connector}) ${eventType}`, url, "->", res.status);
  } catch (err) {
    stats.failed++;
    stats.lastError = String(err && err.message || err);
    console.error("[GraphMemOS] failed to reach API", err);
  }
}

async function heartbeat() {
  try {
    const connector = await connectorName();
    await postJSON("/connectors/heartbeat", {
      connector,
      status: stats.lastError && stats.failed > 0 && stats.sent === 0 ? "error" : "ok",
      error: stats.lastError,
      details: { extension_version: chrome.runtime.getManifest().version, sent: stats.sent, failed: stats.failed },
    });
  } catch {
    // API down — nothing to report to.
  }
}

async function report(tab) {
  if (shouldSkip(tab, tab.url)) return;
  const prev = lastUrlByTab.get(tab.id);
  if (prev && prev.url === tab.url) return;
  lastUrlByTab.set(tab.id, { url: tab.url, title: tab.title });
  await post("tab_opened", tab.id, tab);
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete") report(tab);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (lastUrlByTab.has(tabId)) {
    post("tab_closed", tabId, null);
    lastUrlByTab.delete(tabId);
  }
});

chrome.alarms.create("graphmemos-heartbeat", { periodInMinutes: HEARTBEAT_MINUTES });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "graphmemos-heartbeat") heartbeat();
});
chrome.runtime.onStartup.addListener(heartbeat);
chrome.runtime.onInstalled.addListener(heartbeat);
