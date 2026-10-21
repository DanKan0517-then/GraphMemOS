// Loads the real integrations/vscode-extension/extension.js with a stubbed
// `vscode` module, fires a save on a real file in a temp git repo, and
// prints what the extension POSTed. Used by tests/test_vscode_extension.py.
const Module = require("module");
const http = require("http");
const path = require("path");
const fs = require("fs");
const { execSync } = require("child_process");

const repo = fs.mkdtempSync(path.join(require("os").tmpdir(), "gm-ext-"));
execSync("git init -q && git config user.email t@t && git config user.name t", { cwd: repo });
const file = path.join(repo, "auth.py");
fs.writeFileSync(file, "a = 1\n");
execSync("git add . && git commit -qm init", { cwd: repo });
fs.writeFileSync(file, "a = 1\nb = 2\n");

const handlers = {};
const uri = { scheme: "file", fsPath: file };
const folder = { name: "myproj", uri: { fsPath: repo } };
const doc = { uri };
const vscode = {
  workspace: {
    getConfiguration: () => ({ get: (k, d) => d }),
    getWorkspaceFolder: () => folder,
    asRelativePath: () => "auth.py",
    name: "myproj",
    workspaceFolders: [folder],
    onDidOpenTextDocument: (f) => (handlers.open = f),
    onDidSaveTextDocument: (f) => (handlers.save = f),
    onDidCreateFiles: (f) => (handlers.create = f),
    onDidDeleteFiles: (f) => (handlers.del = f),
    onDidRenameFiles: (f) => (handlers.rename = f),
  },
  window: {
    visibleTextEditors: [{ document: doc, selection: { active: { line: 1 } } }],
    activeTextEditor: null,
    createStatusBarItem: () => ({ show() {}, dispose() {} }),
    showWarningMessage: () => Promise.resolve(),
    showInformationMessage: () => {},
  },
  commands: { registerCommand: () => ({ dispose() {} }), executeCommand() {} },
  StatusBarAlignment: { Right: 2 },
};
const origLoad = Module._load;
Module._load = function (req, ...rest) { return req === "vscode" ? vscode : origLoad.call(this, req, ...rest); };

const received = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => { received.push({ path: req.url, body: JSON.parse(body) }); res.end("{}"); });
});
server.listen(0, "127.0.0.1", () => {
  process.env.GRAPHMEMOS_API_URL = `http://127.0.0.1:${server.address().port}`;
  const ext = require(path.join(__dirname, "..", "integrations", "vscode-extension", "extension.js"));
  const ctx = { subscriptions: [] };
  ext.activate(ctx);
  handlers.save(doc);
  setTimeout(() => {
    console.log(JSON.stringify(received));
    ctx.subscriptions.forEach((s) => s && s.dispose && s.dispose());
    server.close();
    fs.rmSync(repo, { recursive: true, force: true });
    process.exit(0);
  }, 1500);
});
