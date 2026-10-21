import { api } from "../api.js";
import { on } from "../state.js";
import { esc, icon, empty, skeleton, errorBanner, src, fmtTime, fmtRange, fmtDuration, fmtDateTime, diffHTML, hydrateIcons, KIND_LABEL, toast } from "../ui.js";
import { episodeItem, confidenceBadge } from "./common.js";

export const title = "Episodes";

export async function render(root, { arg }) {
  root.innerHTML = `<div class="page">
    <div class="page-head">
      <div><h1 class="page-title">Episodes</h1>
        <p class="page-sub">Your activity grouped into coherent work episodes. Every grouping decision is shown with the evidence behind it.</p></div>
      <div class="page-actions">
        <button class="btn" id="boundaryBtn" title="Everything after this starts a new episode">${icon("scissors")}Start new task</button>
        <button class="btn" id="resegBtn">${icon("refresh")}Re-segment</button>
      </div>
    </div>
    <div class="master-detail">
      <div class="card sticky">
        <div class="card-body" style="border-bottom:1px solid var(--line);display:grid;gap:8px">
          <input class="input" id="q" type="search" placeholder="Search titles, files, commands…" aria-label="Search episodes">
          <div class="toolbar">
            <select class="select" id="project" aria-label="Project" style="flex:1"><option value="">All projects</option></select>
            <select class="select" id="kind" aria-label="Kind"><option value="work,meeting">Work + meetings</option><option value="">All kinds</option>
              <option value="work">Work</option><option value="meeting">Meetings</option><option value="browsing">Browsing</option><option value="context">Context</option></select>
          </div>
        </div>
        <div class="card-body flush" id="list" style="max-height:calc(100vh - 260px);overflow:auto">${skeleton(8)}</div>
        <div class="card-foot" style="justify-content:space-between"><span class="small muted" id="listNote"></span></div>
      </div>
      <div class="card" id="detail">${empty("Select an episode", "Pick one on the left to see its timeline, evidence and restore options.", "layers")}</div>
    </div>
  </div>`;
  hydrateIcons(root);
  const $ = (s) => root.querySelector(s);
  let selected = arg, episodes = [];

  async function loadList() {
    const params = new URLSearchParams({ limit: 500 });
    if ($("#q").value.trim()) params.set("q", $("#q").value.trim());
    if ($("#project").value) params.set("project", $("#project").value);
    if ($("#kind").value) params.set("kind", $("#kind").value);
    try {
      const r = await api(`/memory/episodes?${params}`);
      episodes = r.episodes;
      const cur = $("#project").value;
      $("#project").innerHTML = '<option value="">All projects</option>' + r.projects.map((p) => `<option>${esc(p)}</option>`).join("");
      $("#project").value = cur;
      $("#list").innerHTML = episodes.length ? episodes.map((ep) => episodeItem(ep, { selected: ep.episode_id === selected })).join("")
        : empty("No episodes match", "Change the filters, or capture some activity first.", "layers");
      const u = r.last_update;
      $("#listNote").textContent = `${r.total} episode${r.total === 1 ? "" : "s"}${u ? ` · updated ${fmtTime(u.at)} (${u.mode})` : ""}`;
      if (!selected && episodes.length) select(episodes[0].episode_id, { replace: true });
    } catch (e) { $("#list").innerHTML = errorBanner(e); }
  }

  function select(id, { replace = false } = {}) {
    selected = id;
    root.querySelectorAll(".ep-item").forEach((b) => b.classList.toggle("selected", b.dataset.ep === id));
    const h = `#/episodes/${encodeURIComponent(id)}`;
    if (location.hash !== h) history[replace ? "replaceState" : "pushState"](null, "", h);
    loadDetail(id);
  }

  async function loadDetail(id) {
    const el = $("#detail");
    el.innerHTML = `<div class="card-body">${skeleton(10)}</div>`;
    try {
      const ep = await api(`/memory/episodes/${encodeURIComponent(id)}`);
      el.innerHTML = detailHTML(ep);
      hydrateIcons(el);
      loadGraph(ep.episode_id, el.querySelector("#graph"));
    } catch (e) {
      el.innerHTML = e.status === 404
        ? empty("Episode not found", "It may have been re-segmented into a different episode. Pick one from the list.", "alert")
        : `<div class="card-body">${errorBanner(e)}</div>`;
    }
  }

  let t;
  $("#q").addEventListener("input", () => { clearTimeout(t); t = setTimeout(loadList, 250); });
  $("#project").addEventListener("change", loadList);
  $("#kind").addEventListener("change", loadList);
  $("#list").addEventListener("click", (e) => { const b = e.target.closest("[data-ep]"); if (b) select(b.dataset.ep); });
  $("#detail").addEventListener("click", (e) => { const b = e.target.closest("[data-goto]"); if (b) select(b.dataset.goto); });
  $("#resegBtn").addEventListener("click", async () => {
    $("#resegBtn").disabled = true;
    try { await api("/live/segment", { method: "POST", timeout: 120000 }); toast("Re-segmented from the full timeline"); await loadList(); if (selected) loadDetail(selected); }
    catch (e) { toast(e.message, "err"); } finally { $("#resegBtn").disabled = false; }
  });
  $("#boundaryBtn").addEventListener("click", async () => {
    try { await api("/memory/boundary", { method: "POST", body: { note: "from dashboard" } }); toast("Task boundary recorded — new activity starts a new episode"); }
    catch (e) { toast(e.message, "err"); }
  });

  await loadList();
  if (selected) loadDetail(selected);
  const off = on("episodes", (p) => {
    loadList();
    if (selected && (p.changed || []).includes(selected)) loadDetail(selected);
  });
  const onPop = () => { const m = location.hash.match(/^#\/episodes\/(.+)$/); if (m && decodeURIComponent(m[1]) !== selected) select(decodeURIComponent(m[1]), { replace: true }); };
  window.addEventListener("popstate", onPop);
  return () => { off(); window.removeEventListener("popstate", onPop); };
}

function detailHTML(ep) {
  const d = ep.details || {};
  const o = ep.objective;
  const outcome = d.outcome || {};
  const sec = (title, body, count) => body ? `<div class="detail-section"><div class="section-title">${title}${count != null ? ` <span class="muted-2">${count}</span>` : ""}</div>${body}</div>` : "";

  const timeline = ep.events.map((e) => {
    const a = e.assignment || {};
    const diff = e.metadata && e.metadata.diff ? `<details class="diff"><summary>${icon("code", "s12")}diff${e.metadata.lines ? ` · lines ${esc(e.metadata.lines)}` : ""}</summary><pre class="code">${diffHTML(e.metadata.diff)}</pre></details>` : "";
    const code = e.metadata && e.metadata.exit_code != null && e.metadata.exit_code !== "" ? ` <span class="badge ${String(e.metadata.exit_code) === "0" ? "" : "err"}">exit ${esc(e.metadata.exit_code)}</span>` : "";
    return `<div class="tl-item${a.signals && a.signals.absorbed ? " absorbed" : ""}" style="--c:var(--c-${esc(e.connector)})">
      <div class="tl-line"><span class="tl-time">${fmtTime(e.timestamp, { seconds: true })}</span>${src(e.connector)}<span class="tl-text">${esc(e.summary || e.event_type)}${code}</span></div>
      ${a.reason ? `<div class="tl-why">${esc(a.reason)}${a.score != null ? ` · score ${a.score}` : ""}</div>` : ""}${diff}
    </div>`;
  }).join("");

  const files = (d.files || []).map((f) => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto auto;padding-left:0;padding-right:0">
      <span class="ellipsis mono small" title="${esc(f.abs_path || f.path)}">${esc(f.abs_path || f.path)}</span>
      <span class="small muted">${esc((f.last_change || "").replace(/_/g, " "))}${f.lines ? " · lines " + esc(f.lines) : ""}</span><span class="badge">${f.events}×</span></div>`).join("");
  const commits = (d.commits || []).map((c) => `<div class="small" style="margin-bottom:6px"><span class="mono muted">${esc(c.sha || "")}</span> ${esc(c.message)}
      ${c.branch ? `<span class="chip">${esc(c.branch)}</span>` : ""}<div class="muted-2">${esc((c.files || []).join(", "))}</div></div>`).join("");
  const gh = (d.github || []).map((g) => `<div class="small" style="margin-bottom:5px">${g.url ? `<a href="${esc(g.url)}" target="_blank" rel="noopener" style="color:var(--accent-2)">${esc(g.summary)}</a>` : esc(g.summary)}
      <span class="muted"> · ${fmtTime(g.at)}</span></div>`).join("");
  const browser = (d.browser || []).slice(0, 30).map((b) => `<div class="small ellipsis" style="margin-bottom:4px">${src(b.browser)} ${b.url ? `<a href="${esc(b.url)}" target="_blank" rel="noopener" title="${esc(b.url)}">${esc(b.title || b.url)}</a>` : esc(b.title)}
      ${b.dev_relevant ? '<span class="badge accent">docs/dev</span>' : ""}${b.visits > 1 ? ` <span class="muted">×${b.visits}</span>` : ""}</div>`).join("");
  const findings = (d.findings || []).map((f) => `<li>${esc(f.text)}</li>`).join("");
  const related = (ep.related || []).map((r) => `<button class="btn sm ghost" data-goto="${esc(r.episode_id)}" style="justify-content:flex-start;width:100%;height:auto;padding:6px 8px;text-align:left">
      <span class="badge outline">${esc(r.relation.replace(/_/g, " "))}</span><span class="ellipsis">${esc(r.title || r.episode_id)}</span><span class="muted small">${esc(r.reason || "")}</span></button>`).join("");
  const excluded = (ep.excluded_in_window || []).slice(0, 20).map((x) => `<div class="small" style="margin-bottom:4px"><span class="mono muted">${fmtTime(x.event.timestamp, { seconds: true })}</span> ${src(x.event.connector)} ${esc(x.event.summary)} <span class="muted">— ${esc(x.reason)}</span></div>`).join("");
  const snap = ep.snapshot;
  const res = snap ? snap.resources || {} : {};
  const snapBody = snap ? `<dl class="kv">
      ${res.vscode ? `<dt>VS Code</dt><dd>${esc(res.vscode.folder || "(folder not recorded)")}${(res.vscode.files || []).length ? `<div class="muted small">${res.vscode.files.length} file(s): ${esc(res.vscode.files.map((f) => f.path || f.abs_path).join(", "))}</div>` : ""}</dd>` : ""}
      ${res.terminal ? `<dt>Terminal</dt><dd class="mono small">${esc(res.terminal.cwd)}</dd>` : ""}
      ${Object.entries(res.browser || {}).map(([b, tabs]) => `<dt>${esc(b)}</dt><dd>${tabs.length} tab(s)</dd>`).join("")}
      ${res.git ? `<dt>Git branch</dt><dd>${esc(res.git.branch)} <span class="muted small">(shown, never checked out automatically)</span></dd>` : ""}
    </dl><div style="margin-top:10px"><a class="btn sm primary" href="#/workspace?snapshot=${encodeURIComponent(snap.snapshot_id)}">${icon("restore")}Preview restoration</a>
      <span class="small muted" style="margin-left:8px">v${snap.version} · as of ${fmtDateTime(snap.as_of)}</span></div>` : "";

  return `
    <div class="detail-head">
      <h2 class="detail-title">${esc(ep.title)}</h2>
      <div class="detail-meta">
        <span>${esc(fmtRange(ep.start, ep.end))}</span><span>· ${fmtDuration(ep.duration_seconds)}</span><span>· ${ep.event_count} events</span>
        ${ep.project ? `<span class="chip">${esc(ep.project)}</span>` : ""}
        <span class="badge outline">${esc(KIND_LABEL[ep.kind] || ep.kind)}</span>
        <span class="badge ${ep.status === "provisional" ? "accent" : ""}" title="${ep.status === "provisional" ? "Still open — new activity may extend it" : "No activity for longer than the inactivity limit"}">${esc(ep.status)}</span>
        ${confidenceBadge(ep.confidence)}
      </div>
    </div>
    <div class="detail-section">
      <div class="explain">
        <div class="explain-item"><div class="k">Objective</div>${o ? `${esc(o.text)}<div class="muted small">from ${esc(o.source)}${o.inferred ? " · inferred" : ""}</div>` : '<span class="muted">No evidence of an explicit objective</span>'}</div>
        <div class="explain-item"><div class="k">Outcome</div>${esc((outcome.status || "unknown").replace(/_/g, " "))}${ep.problem ? `<div class="muted small">problem: ${esc(ep.problem)}</div>` : ""}${ep.resolution ? `<div class="muted small">${esc(ep.resolution)}</div>` : ""}</div>
        <div class="explain-item"><div class="k">Why it started</div>${esc(ep.explanation.start_reason || "—")}</div>
        <div class="explain-item"><div class="k">Why it ended</div>${esc(ep.explanation.end_reason || "—")}</div>
      </div>
      <div class="chips" style="margin-top:10px">${(ep.applications || []).map((a) => `<span class="chip">${esc(a)}</span>`).join("")}</div>
    </div>
    ${sec("Findings", findings ? `<ul class="small" style="margin:0;padding-left:18px;display:grid;gap:3px">${findings}</ul>` : "")}
    ${sec("Workspace snapshot", snapBody)}
    ${sec("Timeline", `<div class="tl">${timeline}</div>`, ep.events.length)}
    ${sec("Files", files, (d.files || []).length)}
    ${sec("Commits", commits, (d.commits || []).length)}
    ${sec("GitHub", gh, (d.github || []).length)}
    ${sec("Browser research", browser, (d.browser || []).length)}
    ${sec("Related episodes", `<div style="display:grid;gap:4px">${related}</div>`)}
    ${sec("Excluded in this window", excluded ? `<div class="muted small" style="margin-bottom:6px">Captured during this episode's time span but not part of it:</div>${excluded}` : "", (ep.excluded_in_window || []).length || null)}
    <div class="detail-section"><div class="section-title">Knowledge graph</div><div id="graph" class="muted small">Loading…</div></div>`;
}

const NODE_COLORS = { Episode: "var(--accent)", Project: "#9aa0ad", File: "var(--c-filesystem)", BrowserResource: "var(--c-chrome)",
  TerminalCommand: "var(--c-terminal)", Commit: "var(--c-git)", Problem: "var(--err)", Resolution: "var(--c-system)", Outcome: "var(--ok)" };

async function loadGraph(id, el) {
  try {
    const data = await api(`/live/graph?episode_id=${encodeURIComponent(id)}`);
    if (data.error || !data.nodes) { el.textContent = data.error || "No graph data."; return; }
    const center = data.nodes.find((n) => n.kind === "Episode");
    let others = data.nodes.filter((n) => n !== center);
    if (others.length > 28) others = others.filter((n) => n.kind !== "TerminalCommand" && n.kind !== "BrowserResource").concat(others.filter((n) => n.kind === "TerminalCommand" || n.kind === "BrowserResource").slice(0, 10));
    const W = 560, H = 300, cx = W / 2, cy = H / 2;
    const pos = { [center.id]: [cx, cy] };
    others.forEach((n, i) => {
      const a = (i / others.length) * Math.PI * 2 - Math.PI / 2;
      const r = i % 2 ? 118 : 96;
      pos[n.id] = [cx + r * 1.65 * Math.cos(a), cy + r * Math.sin(a)];
    });
    const edges = data.edges.filter((e) => pos[e.source] && pos[e.target]).map((e) =>
      `<line class="graph-edge" x1="${pos[e.source][0].toFixed(1)}" y1="${pos[e.source][1].toFixed(1)}" x2="${pos[e.target][0].toFixed(1)}" y2="${pos[e.target][1].toFixed(1)}"><title>${esc(e.relation)}</title></line>`).join("");
    const nodes = [center, ...others].map((n) => {
      const [x, y] = pos[n.id];
      const ep = n === center;
      const label = String(n.label || "").slice(0, ep ? 28 : 20);
      return `<g class="graph-node${ep ? " episode" : ""}" transform="translate(${x.toFixed(1)},${y.toFixed(1)})"><title>${esc(n.kind)}: ${esc(n.label)}</title>
        <circle r="${ep ? 9 : 5}" fill="${ep ? "var(--accent)" : "var(--surface)"}" stroke="${NODE_COLORS[n.kind] || "var(--text-3)"}" stroke-width="1.6"/>
        <text class="graph-label" text-anchor="middle" dy="${ep ? 22 : 16}">${esc(label)}</text></g>`;
    }).join("");
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" class="graph-svg" role="img" aria-label="Knowledge graph for this episode">${edges}${nodes}</svg>
      <div class="legend" style="margin-top:6px">${Object.entries(NODE_COLORS).map(([k, c]) => `<span><i class="sw" style="--k:${c};border-radius:50%"></i>${k}</span>`).join("")}</div>`;
  } catch (e) { el.textContent = e.message; }
}
