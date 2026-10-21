const DEFAULT_API_URL = "http://127.0.0.1:8765";
const input = document.getElementById("apiUrl");
const statusEl = document.getElementById("status");

function setStatus(text, ok) {
  statusEl.textContent = text;
  statusEl.style.color = ok === false ? "#c0392b" : ok ? "#1e8449" : "#5b616e";
}

function validate(value) {
  try {
    const url = new URL(value);
    if (!["127.0.0.1", "localhost"].includes(url.hostname)) return "Host must be 127.0.0.1 or localhost";
    if (url.protocol !== "http:") return "Use http:// for the local API";
    return null;
  } catch {
    return "Not a valid URL";
  }
}

chrome.storage.sync.get({ apiUrl: DEFAULT_API_URL }, ({ apiUrl }) => { input.value = apiUrl; });

document.getElementById("save").addEventListener("click", () => {
  const value = input.value.trim().replace(/\/+$/, "");
  const err = validate(value);
  if (err) return setStatus(err, false);
  chrome.storage.sync.set({ apiUrl: value }, () => setStatus("Saved", true));
});

document.getElementById("reset").addEventListener("click", () => {
  input.value = DEFAULT_API_URL;
  chrome.storage.sync.set({ apiUrl: DEFAULT_API_URL }, () => setStatus("Reset", true));
});

document.getElementById("test").addEventListener("click", async () => {
  const value = input.value.trim().replace(/\/+$/, "");
  const err = validate(value);
  if (err) return setStatus(err, false);
  setStatus("Testing…");
  try {
    const res = await fetch(`${value}/health`);
    const body = await res.json();
    setStatus(body.status === "ok" ? `Connected (port ${new URL(value).port || 80})` : "Unexpected reply", body.status === "ok");
  } catch (e) {
    setStatus(`Unreachable: ${e.message}`, false);
  }
});
