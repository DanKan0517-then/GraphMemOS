import { api } from "../api.js";
import { on } from "../state.js";
import { esc, empty, skeleton, errorBanner, fmtDay, fmtDuration, fmtRange, hydrateIcons, parseTs } from "../ui.js";
import { kindLegend } from "./common.js";

export const title = "Memory Timeline";

export async function render(root) {
  root.innerHTML = `<div class="page">
    <div class="page-head">
      <div><h1 class="page-title">Memory Timeline</h1>
        <p class="page-sub">Every episode on the clock, day by day. Bars are placed by their real start and end times; overlapping episodes stack in two lanes.</p></div>
      <div class="page-actions">
        <div class="seg" id="zoom" role="group" aria-label="Hours shown">
          <button type="button" data-z="active" aria-pressed="true">Active hours</button>
          <button type="button" data-z="day" aria-pressed="false">Full day</button>
        </div>
        <select class="select" id="days" aria-label="Days shown">
          <option value="7">7 days</option><option value="14" selected>14 days</option><option value="30">30 days</option><option value="90">90 days</option>
        </select>
      </div>
    </div>
    <div class="card">
      <div class="card-head">${kindLegend()}<span class="small muted" id="tlNote"></span></div>
      <div class="card-body flush"><div class="track-axis" id="axis"></div><div id="days-list">${skeleton(6)}</div></div>
    </div>
  </div>`;
  const $ = (s) => root.querySelector(s);
  let data = null, zoom = "active";

  const draw = () => {
    if (!data) return;
    const list = $("#days-list");
    if (!data.days.length) {
      const wider = { 7: 14, 14: 30, 30: 90 }[$("#days").value];
      list.innerHTML = empty("Nothing in this range", "No episodes in the selected days.", "timeline",
        wider ? `<button class="btn sm" id="widen" style="margin-top:6px">Show ${wider} days</button>` : "");
      const w = list.querySelector("#widen");
      if (w) w.onclick = () => { $("#days").value = String(wider); load(); };
      $("#axis").innerHTML = "";
      return;
    }
    let lo = 0, hi = 24;
    if (zoom === "active") {
      const hours = data.days.flatMap((d) => d.episodes.flatMap((ep) => [parseTs(ep.start), parseTs(ep.end)]))
        .map((t) => t.getHours() + t.getMinutes() / 60);
      lo = Math.max(0, Math.floor(Math.min(...hours)) - 1);
      hi = Math.min(24, Math.ceil(Math.max(...hours)) + 1);
      if (hi - lo < 4) hi = Math.min(24, lo + 4);
    }
    const span = hi - lo;
    const ticks = [];
    const step = span > 12 ? 3 : span > 6 ? 2 : 1;
    for (let h = lo; h <= hi; h += step) ticks.push(`<span>${String(h).padStart(2, "0")}:00</span>`);
    $("#axis").innerHTML = ticks.join("");
    const breaks = (data.breaks || []).map(parseTs);

    list.innerHTML = data.days.map((d) => {
      const dayStart = parseTs(d.date + "T00:00:00");
      const lanes = [];
      const blocks = d.episodes.map((ep) => {
        const s = parseTs(ep.start), e = parseTs(ep.end);
        const sh = Math.max(lo, (s - dayStart) / 36e5), eh = Math.min(hi, Math.max(sh + 0.02, (e - dayStart) / 36e5));
        let lane = lanes.findIndex((end) => end <= sh);
        if (lane === -1) { lane = lanes.length; lanes.push(eh); } else lanes[lane] = eh;
        return { ep, left: ((sh - lo) / span) * 100, width: Math.max(0.35, ((eh - sh) / span) * 100), lane: Math.min(lane, 1) };
      });
      const multi = lanes.length > 1;
      const dayBreaks = breaks.filter((b) => b && b.toDateString() === dayStart.toDateString())
        .map((b) => (b - dayStart) / 36e5).filter((h) => h >= lo && h <= hi);
      return `<div class="day">
        <div><div class="day-label">${esc(fmtDay(d.date + "T12:00:00"))}</div>
          <div class="day-sub">${d.episodes.length} episode${d.episodes.length === 1 ? "" : "s"} · ${fmtDuration(d.active_seconds)}</div>
          ${d.projects.length ? `<div class="day-sub ellipsis" title="${esc(d.projects.join(", "))}">${esc(d.projects.slice(0, 3).join(", "))}</div>` : ""}</div>
        <div><div class="track">
          ${dayBreaks.map((h) => `<span title="Screen locked" style="position:absolute;left:${((h - lo) / span) * 100}%;top:0;bottom:0;width:1px;background:var(--warn);opacity:.5"></span>`).join("")}
          ${blocks.map((b) => `<button class="track-block kind-${esc(b.ep.kind)} lane-${b.lane}${multi ? " has-lanes" : ""}"
            style="left:${b.left.toFixed(3)}%;width:${b.width.toFixed(3)}%;${multi ? (b.lane ? "top:21px;bottom:4px" : "top:4px;bottom:21px") : ""}"
            data-ep="${esc(b.ep.episode_id)}" title="${esc(b.ep.title)}\n${esc(fmtRange(b.ep.start, b.ep.end))} · ${b.ep.event_count} events"
            aria-label="${esc(b.ep.title)}, ${esc(fmtRange(b.ep.start, b.ep.end))}"></button>`).join("")}
        </div>
        <div class="day-episodes">${d.episodes.filter((x) => x.kind === "work" || x.kind === "meeting").slice(0, 6).map((x) =>
          `<a class="chip kind-${esc(x.kind)}" href="#/episodes/${encodeURIComponent(x.episode_id)}" style="border-left:2px solid var(--k)">${esc(x.title)}</a>`).join("")}</div>
        </div>
      </div>`;
    }).join("");
    $("#tlNote").textContent = `${data.days.reduce((s, d) => s + d.episodes.length, 0)} episodes`;
    hydrateIcons(list);
  };

  async function load() {
    try {
      data = await api(`/memory/timeline?days=${$("#days").value}`);
      draw();
    } catch (e) { $("#days-list").innerHTML = errorBanner(e); }
  }
  $("#days").addEventListener("change", load);
  $("#zoom").addEventListener("click", (e) => {
    const b = e.target.closest("[data-z]");
    if (!b) return;
    zoom = b.dataset.z;
    root.querySelectorAll("#zoom button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    draw();
  });
  root.addEventListener("click", (e) => {
    const b = e.target.closest("[data-ep]");
    if (b) location.hash = `#/episodes/${encodeURIComponent(b.dataset.ep)}`;
  });
  await load();
  return on("episodes", load);
}
