import { esc, icon, src, fmtTime, fmtRange, fmtDuration, KIND_LABEL } from "../ui.js";

export function localIso(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
export function startOfToday() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }

export function eventRow(e, { fresh = false, showEpisode = true, episodeTitles = {} } = {}) {
  const md = e.metadata || {};
  const detail = e.file_path || md.url || md.cwd || "";
  const ep = e.episode_id && showEpisode
    ? `<a class="row-ep ellipsis" href="#/episodes/${encodeURIComponent(e.episode_id)}" title="Open episode">${esc(episodeTitles[e.episode_id] || "episode")}</a>` : `<span class="row-ep muted-2">—</span>`;
  return `<div class="row${fresh ? " fresh" : ""}">
    <span class="t">${fmtTime(e.timestamp || e.time, { seconds: true })}</span>
    <span class="src-col">${src(e.connector)}</span>
    <span class="main-text"><span class="etype">${esc(e.event_type)}</span><span class="summary" title="${esc(e.summary)}${detail ? "\n" + esc(detail) : ""}">${esc(e.summary || "(no summary)")}</span>
      ${e.project ? `<span class="chip">${esc(e.project)}${md.project_source === "inferred" ? " ·inferred" : ""}</span>` : ""}</span>
    <span class="end-col">${ep}</span>
  </div>`;
}

export function episodeItem(ep, { selected = false } = {}) {
  const outcome = ep.outcome && ep.outcome.status && !["unknown", "in_progress"].includes(ep.outcome.status)
    ? `<span class="badge ok">${esc(ep.outcome.status.replace(/_/g, " "))}</span>` : "";
  return `<button class="ep-item kind-${esc(ep.kind)}${selected ? " selected" : ""}" data-ep="${esc(ep.episode_id)}">
    <span class="ep-bar"></span>
    <span style="min-width:0">
      <div class="ep-item-title">${esc(ep.title)}</div>
      <div class="ep-item-meta">
        <span>${esc(fmtRange(ep.start, ep.end))}</span><span>· ${fmtDuration(ep.duration_seconds)}</span>
        ${ep.project ? `<span class="chip">${esc(ep.project)}</span>` : ""}
        <span class="badge outline">${esc(KIND_LABEL[ep.kind] || ep.kind)}</span>
        ${ep.status === "provisional" ? '<span class="badge accent">open</span>' : ""}${outcome}
      </div>
    </span>
  </button>`;
}

export function confidenceBadge(c) {
  const cls = c >= 0.75 ? "ok" : c >= 0.55 ? "" : "warn";
  const label = c >= 0.75 ? "high" : c >= 0.55 ? "medium" : "low";
  return `<span class="badge ${cls}" title="Segmentation confidence ${c}">${label} confidence · ${Math.round(c * 100)}%</span>`;
}

export function kindLegend() {
  return `<div class="legend">${["work", "meeting", "browsing", "context"].map((k) =>
    `<span class="kind-${k}"><i class="sw"></i>${KIND_LABEL[k]}</span>`).join("")}</div>`;
}
export { icon };
