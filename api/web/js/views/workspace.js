import { api } from "../api.js";
import { esc, icon, empty, skeleton, errorBanner, fmtDateTime, fmtRange, hydrateIcons, toast, copyText } from "../ui.js";

export const title = "Workspace Restore";

export async function render(root, { query }) {
  root.innerHTML = `<div class="page">
    <div class="page-head">
      <div><h1 class="page-title">Workspace Restoration</h1>
        <p class="page-sub">Return to a previous task. Snapshots are built from captured activity and stored with versions, so they survive restarts. Nothing runs until you confirm.</p></div>
      <div class="page-actions"><button class="btn" id="captureBtn">${icon("camera")}Snapshot current work</button></div>
    </div>
    <form class="card" id="findForm" style="margin-bottom:14px"><div class="card-body toolbar">
      <input class="input grow" id="findQ" placeholder="Describe it — e.g. “yesterday when I was working on GraphMemOS” or “before my last break”" aria-label="Describe the workspace">
      <button class="btn" type="submit">${icon("search")}Find workspace</button></div></form>
    <div class="master-detail">
      <div class="card sticky">
        <div class="card-head"><div class="card-title">Snapshots <span class="count" id="snapCount"></span></div></div>
        <div class="card-body flush" id="snaps" style="max-height:calc(100vh - 300px);overflow:auto">${skeleton(6)}</div>
      </div>
      <div class="card" id="plan">${empty("Choose a snapshot", "The restoration plan shows exactly what will be opened and anything that's no longer available.", "restore")}</div>
    </div>
  </div>`;
  hydrateIcons(root);
  const $ = (s) => root.querySelector(s);
  let snaps = [], current = null;

  async function loadSnaps() {
    try {
      const r = await api("/workspace/snapshots?limit=200");
      snaps = r.snapshots;
      $("#snapCount").textContent = snaps.length || "";
      $("#snaps").innerHTML = snaps.length ? snaps.map((s) => {
        const res = s.resources || {};
        const bits = [res.vscode && "VS Code", res.terminal && "Terminal", ...Object.keys(res.browser || {}).map((b) => b[0].toUpperCase() + b.slice(1))].filter(Boolean);
        return `<button class="ep-item kind-work${current && current.snapshot_id === s.snapshot_id ? " selected" : ""}" data-snap="${esc(s.snapshot_id)}">
          <span class="ep-bar" style="${s.source === "manual" ? "background:var(--warn)" : ""}"></span>
          <span style="min-width:0"><div class="ep-item-title">${esc(s.project || "(no project)")} — ${esc(s.episode_title || "")}</div>
          <div class="ep-item-meta"><span>${esc(fmtDateTime(s.as_of))}</span>${s.source === "manual" ? '<span class="badge warn">manual</span>' : ""}<span>v${s.version}</span>
          ${bits.map((b) => `<span class="chip">${esc(b)}</span>`).join("")}</div></span></button>`;
      }).join("") : empty("No snapshots yet", "Snapshots are created automatically for work episodes that recorded a folder, files, a terminal location or browser tabs.", "restore");
    } catch (e) { $("#snaps").innerHTML = errorBanner(e); }
  }

  function renderPlan(p, results) {
    current = p;
    root.querySelectorAll("[data-snap]").forEach((b) => b.classList.toggle("selected", b.dataset.snap === p.snapshot_id));
    const byStep = Object.fromEntries((results ? results.results : []).map((r) => [r.step_id, r]));
    const steps = p.steps.map((s) => {
      const r = byStep[s.step_id];
      const resultLine = r ? `<div class="step-result ${r.status === "dry_run" ? "dry" : r.ok ? "ok" : "fail"}">${icon(r.ok ? "check" : "alert", "s12")}
          <span>${esc(r.message)}${r.verification ? ` <span class="muted">· ${esc(r.verification)}</span>` : ""}</span></div>` : "";
      const statusBadge = { ready: "ok", missing: "err", unavailable: "err", info: "" }[s.status];
      const control = s.status === "ready"
        ? `<input type="checkbox" data-step="${esc(s.step_id)}" ${s.selected ? "checked" : ""} aria-label="Include: ${esc(s.label)}">`
        : `<span class="muted">${icon(s.status === "info" ? "info" : "alert", "s14")}</span>`;
      const copy = s.args && s.args.command ? `<button class="btn sm ghost" data-copy="${esc(s.args.command)}">${icon("copy")}Copy command</button>` : "";
      const tabs = s.args && s.args.urls ? `<details class="evidence" style="margin-top:4px"><summary>${s.args.urls.length} URL(s)</summary><ul>${s.args.urls.map((u, i) =>
        `<li class="ellipsis">${esc((s.args.titles || [])[i] || u)}</li>`).join("")}</ul></details>` : "";
      return `<div class="step">${control}<div style="min-width:0"><div class="step-label">${esc(s.label)}</div>
        <div class="step-reason">${esc(s.reason)}</div>${tabs}${resultLine}</div>
        <div style="display:flex;gap:6px;align-items:center">${copy}<span class="badge ${statusBadge}">${esc(s.status)}</span></div></div>`;
    }).join("");
    const overall = results ? `<div class="state-banner ${results.status === "success" ? "info" : results.status === "dry_run" || results.status === "partial" ? "warn" : "err"}" style="margin:12px 14px 0">
        ${icon(results.status === "success" ? "check" : "alert")}<div>${esc(results.reply || results.status)}</div></div>` : "";
    $("#plan").innerHTML = `
      <div class="detail-head">
        <h2 class="detail-title">${esc(p.project || "Workspace")} — ${esc(p.episode_title || "")}</h2>
        <div class="detail-meta"><span>as of ${esc(fmtDateTime(p.as_of))}</span><span>· v${p.version}</span>
          <span class="badge ok">${p.ready_count} ready</span>${p.missing_count ? `<span class="badge err">${p.missing_count} unavailable</span>` : ""}
          ${p.resolution ? `<span class="muted">· ${esc(p.resolution)}</span>` : ""}
          ${p.episode_id ? `<a class="btn sm ghost" href="#/episodes/${encodeURIComponent(p.episode_id)}">Episode ${icon("chevron")}</a>` : ""}</div>
      </div>
      ${overall}
      <div class="card-body flush" style="padding-top:8px">${steps || empty("Nothing recorded", "This snapshot has no restorable resources.", "info")}</div>
      <div class="detail-section"><div class="section-title">Limitations</div><ul class="small muted" style="margin:0;padding-left:18px">${p.limitations.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>
      <div class="card-foot"><button class="btn ghost" id="cancelPlan">Cancel</button>
        <button class="btn primary" id="runPlan" ${p.ready_count ? "" : "disabled"}>${icon("restore")}Restore selected</button></div>`;
    hydrateIcons($("#plan"));
  }

  async function openPlan(body) {
    $("#plan").innerHTML = `<div class="card-body">${skeleton(6)}</div>`;
    try { renderPlan(await api("/workspace/restore/plan", { method: "POST", body })); }
    catch (e) { $("#plan").innerHTML = `<div class="card-body">${errorBanner(e)}</div>`; current = null; }
  }

  $("#snaps").addEventListener("click", (e) => { const b = e.target.closest("[data-snap]"); if (b) openPlan({ snapshot_id: b.dataset.snap }); });
  $("#findForm").addEventListener("submit", (e) => { e.preventDefault(); const q = $("#findQ").value.trim(); if (q) openPlan({ query: q }); });
  $("#plan").addEventListener("click", async (e) => {
    const c = e.target.closest("[data-copy]");
    if (c) copyText(c.dataset.copy);
    if (e.target.closest("#cancelPlan")) { current = null; $("#plan").innerHTML = empty("Cancelled", "Nothing was opened.", "x"); hydrateIcons($("#plan")); }
    if (e.target.closest("#runPlan") && current) {
      const ids = [...root.querySelectorAll("[data-step]:checked")].map((x) => x.dataset.step);
      if (!ids.length) { toast("Select at least one step"); return; }
      const btn = $("#runPlan");
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span>Restoring…';
      try {
        const r = await api("/workspace/restore/execute", { method: "POST", timeout: 120000,
          body: { snapshot_id: current.snapshot_id, version: current.version, step_ids: ids } });
        renderPlan(r.action.result.plan, { ...r.action.result, reply: r.reply });
      } catch (err) { toast(err.message, "err"); btn.disabled = false; btn.textContent = "Restore selected"; }
    }
  });
  $("#captureBtn").addEventListener("click", async () => {
    try {
      const s = await api("/workspace/snapshots", { method: "POST", body: {} });
      toast(`Saved snapshot of ${s.project || s.episode_title}`);
      await loadSnaps();
      openPlan({ snapshot_id: s.snapshot_id });
    } catch (e) { toast(e.message, "err"); }
  });

  await loadSnaps();
  const pre = query.get("snapshot");
  if (pre) openPlan({ snapshot_id: pre });
  else if (query.get("q")) { $("#findQ").value = query.get("q"); openPlan({ query: query.get("q") }); }
}
