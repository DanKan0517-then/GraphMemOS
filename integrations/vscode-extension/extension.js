// GraphMemOS VS Code connector.
//
// Real events, not scripted: watches this VS Code window's actual
// file opens and saves and POSTs them to the local GraphMemOS API's
// /live/ingest endpoint.

const vscode = require("vscode");
const fs = require("fs");
const http = require("http");
const https = require("https");
const path = require("path");
const { execFile } = require("child_process");

const DEFAULT_API_URL = "http://127.0.0.1:8765";
const LEGACY_PORT = "8000";
const HEARTBEAT_MS = 30000;
// <repo>/graphmemos.env — the same file the backend and the Python
// connectors read, so one edit reconfigures every connector. When installed
// as a .vsix the extension lives in ~/.vscode/extensions, so the build step
// records the repo location in graphmemos-root.json.
function repoRoot() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, "graphmemos-root.json"), "utf8")).root;
  } catch {
    return path.join(__dirname, "..", "..");
  }
}
const ENV_FILE = path.join(repoRoot(), "graphmemos.env");

function envFileValue(key) {
  try {
    const text = fs.readFileSync(ENV_FILE, "utf8");
    let value = null;
    for (const raw of text.split("\n")) {
      const line = raw.trim().replace(/^export\s+/, "");
      if (!line || line.startsWith("#")) continue;
      const idx = line.indexOf("=");
      if (idx > 0 && line.slice(0, idx).trim() === key) {
        value = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
      }
    }
    return value || null;
  } catch {
    return null;
  }
}

// Resolution order: explicit VS Code setting -> GRAPHMEMOS_API_URL env ->
// graphmemos.env -> default. An empty setting means "follow the shared config".
function apiUrl() {
  const configured = vscode.workspace.getConfiguration("graphmemos").get("apiUrl", "");
  return (configured || process.env.GRAPHMEMOS_API_URL || envFileValue("GRAPHMEMOS_API_URL") || DEFAULT_API_URL)
    .replace(/\/+$/, "");
}

const health = { sent: 0, failed: 0, lastError: null, lastOk: null };
let statusItem = null;

function updateStatusItem() {
  if (!statusItem) return;
  const url = apiUrl();
  const ok = health.lastOk && (!health.lastError || health.lastOk >= health.lastErrorAt);
  statusItem.text = ok ? "$(pulse) GraphMemOS" : "$(debug-disconnect) GraphMemOS";
  statusItem.tooltip = ok
    ? `Connected to ${url} — ${health.sent} event(s) sent`
    : `Cannot reach ${url}${health.lastError ? ` (${health.lastError})` : ""}`;
}

function request(pathname, payload, cb) {
  let url;
  try {
    url = new URL(pathname, apiUrl());
  } catch {
    return;
  }
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const lib = url.protocol === "https:" ? https : http;
  const req = lib.request(
    {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: "POST",
      timeout: 1000,
      headers: { "Content-Type": "application/json", "Content-Length": body.length },
    },
    (res) => {
      res.resume();
      health.lastOk = Date.now();
      if (cb) cb(null);
      updateStatusItem();
    }
  );
  req.on("error", (err) => {
    health.lastError = err.code || err.message;
    health.lastErrorAt = Date.now();
    if (cb) cb(err);
    updateStatusItem();
  });
  req.on("timeout", () => req.destroy(new Error("timeout")));
  req.write(body);
  req.end();
}

function projectNameFor(uri) {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  if (folder) return folder.name;
  return vscode.workspace.name || "unknown";
}

function post(payload) {
  request("/live/ingest", payload, (err) => {
    if (err) health.failed++;
    else health.sent++;
  });
}

function heartbeat() {
  request("/connectors/heartbeat", {
    connector: "vscode",
    status: "ok",
    error: null,
    details: {
      window: vscode.workspace.name || null,
      folders: (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath),
      sent: health.sent,
      failed: health.failed,
    },
  });
}

// Workspace Restoration needs to know exactly where you were, not just
// what file — the real cursor line and a resolvable absolute path
// (file_path elsewhere is workspace-relative, on purpose, for cross-
// connector file-relationship matching; this is additive, not a change
// to that).
function cursorLineFor(document) {
  const editor = vscode.window.visibleTextEditors.find((e) => e.document === document)
    || vscode.window.activeTextEditor;
  if (editor && editor.document === document) {
    return editor.selection.active.line + 1; // 1-indexed for humans
  }
  return null;
}

function send(document, eventType, summaryVerb) {
  if (document.uri.scheme !== "file") return;
  const relPath = vscode.workspace.asRelativePath(document.uri, false);
  post({
    connector: "vscode",
    event_type: eventType,
    project: projectNameFor(document.uri),
    file_path: relPath,
    summary: `${summaryVerb} ${relPath}`,
    metadata: { ...workspaceMeta(document.uri), line: cursorLineFor(document) },
  });
}

// The point of these events isn't "a file changed" — it's being able to
// reconstruct WHAT changed later. Pull the real working-tree diff via git
// instead of just recording that a save happened.
function gitDiffFor(filePath, cb) {
  execFile(
    "git",
    ["-C", path.dirname(filePath), "diff", "--", filePath],
    { timeout: 2000, maxBuffer: 1024 * 1024 },
    (err, stdout) => cb(err ? null : stdout)
  );
}

function diffStat(diffText) {
  let added = 0, removed = 0;
  for (const line of diffText.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { added, removed };
}

// Real line numbers from the diff's own hunk headers (@@ -a,b +c,d @@) —
// "what did I change" needs to answer with actual lines, not a guess.
function diffLineRange(diffText) {
  const hunks = [...diffText.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)];
  if (!hunks.length) return null;
  let min = Infinity, max = -Infinity;
  for (const [, startStr, lenStr] of hunks) {
    const start = parseInt(startStr, 10);
    const len = lenStr ? parseInt(lenStr, 10) : 1;
    min = Math.min(min, start);
    max = Math.max(max, start + Math.max(len - 1, 0));
  }
  return `${min}-${max}`;
}

function sendSave(document) {
  if (document.uri.scheme !== "file") return;
  const relPath = vscode.workspace.asRelativePath(document.uri, false);
  const project = projectNameFor(document.uri);
  const metadata = { ...workspaceMeta(document.uri), line: cursorLineFor(document) };
  gitDiffFor(document.uri.fsPath, (diffText) => {
    let summary = `Changed ${relPath}`;
    if (diffText) {
      const { added, removed } = diffStat(diffText);
      summary = `Changed ${relPath} (+${added}/-${removed})`;
      metadata.diff = diffText.slice(0, 4000);
      metadata.lines = diffLineRange(diffText);
    }
    post({
      connector: "vscode",
      event_type: "file_changed",
      project,
      file_path: relPath,
      summary,
      metadata,
    });
  });
}

function sendUri(uri, eventType, summaryVerb) {
  if (uri.scheme !== "file") return;
  const relPath = vscode.workspace.asRelativePath(uri, false);
  post({
    connector: "vscode",
    event_type: eventType,
    project: projectNameFor(uri),
    file_path: relPath,
    summary: `${summaryVerb} ${relPath}`,
    metadata: workspaceMeta(uri),
  });
}

// Workspace Restoration reopens the *folder*, not just a file — record
// which workspace folder each event belongs to.
function workspaceMeta(uri) {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  const meta = { abs_path: uri.fsPath };
  if (folder) meta.workspace_folder = folder.uri.fsPath;
  return meta;
}

function activate(context) {
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
  statusItem.command = "graphmemos.showStatus";
  statusItem.show();
  updateStatusItem();

  const url = apiUrl();
  if (new URL(url).port === LEGACY_PORT) {
    vscode.window.showWarningMessage(
      `GraphMemOS connector is configured for ${url} (legacy port ${LEGACY_PORT}). The backend now defaults to ${DEFAULT_API_URL}.`,
      "Open settings"
    ).then((choice) => {
      if (choice) vscode.commands.executeCommand("workbench.action.openSettings", "graphmemos.apiUrl");
    });
  }

  heartbeat();
  const timer = setInterval(heartbeat, HEARTBEAT_MS);

  context.subscriptions.push(
    statusItem,
    { dispose: () => clearInterval(timer) },
    vscode.commands.registerCommand("graphmemos.showStatus", () => {
      vscode.window.showInformationMessage(
        `GraphMemOS → ${apiUrl()} · sent ${health.sent} · failed ${health.failed}` +
        (health.lastError ? ` · last error: ${health.lastError}` : "")
      );
    }),
    vscode.workspace.onDidOpenTextDocument((doc) => send(doc, "file_opened", "Opened")),
    vscode.workspace.onDidSaveTextDocument(sendSave),
    vscode.workspace.onDidCreateFiles((e) => {
      for (const uri of e.files) sendUri(uri, "file_created", "Created");
    }),
    vscode.workspace.onDidDeleteFiles((e) => {
      for (const uri of e.files) sendUri(uri, "file_deleted", "Deleted");
    }),
    vscode.workspace.onDidRenameFiles((e) => {
      for (const { oldUri, newUri } of e.files) {
        if (newUri.scheme !== "file") continue;
        post({
          connector: "vscode",
          event_type: "file_renamed",
          project: projectNameFor(newUri),
          file_path: vscode.workspace.asRelativePath(newUri, false),
          summary: `Renamed ${vscode.workspace.asRelativePath(oldUri, false)} -> ${vscode.workspace.asRelativePath(newUri, false)}`,
          metadata: workspaceMeta(newUri),
        });
      }
    })
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
