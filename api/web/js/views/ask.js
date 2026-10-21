import { api } from "../api.js";
import { send, convo, subscribe } from "../assistant.js";
import { esc, icon, empty, skeleton, errorBanner, fmtDateTime, fmtRange, hydrateIcons } from "../ui.js";
import { eventRow, episodeItem } from "./common.js";

export const title = "Search & Ask";
const QUESTION = /^(what|which|when|where|why|how|who|did|do|does|was|were|is|are|summari[sz]e|explain|tell|show me what|list)\b|\?$/i;

export async function render(root, { query }) {
  root.innerHTML = `<div class="page">
    <div class="page-head"><div><h1 class="page-title">Search &amp; Ask</h1>
      <p class="page-sub">Ask a question about your captured activity, or search it by keyword. Answers cite the episodes they come from; if nothing was captured, you'll be told so.</p></div></div>
    <form class="card" id="askForm" style="margin-bottom:14px"><div class="card-body toolbar">
      <input class="input grow" id="askQ" placeholder="What did I change in the authentication module?" aria-label="Question or search">
      <div class="seg" id="mode" role="group" aria-label="Mode">
        <button type="button" data-m="ask" aria-pressed="true">Ask</button><button type="button" data-m="search" aria-pressed="false">Search</button>
      </div>
      <button class="btn primary" type="submit">${icon("send")}Go</button></div></form>
    <div class="split">
      <div class="card"><div class="card-head"><div class="card-title" id="resTitle">Answer</div></div><div class="card-body" id="answer">
        ${empty("Ask anything about your work", "e.g. “What was I working on yesterday?”, “Explain the last error in my terminal”, “Which project was I on before opening Chrome?”", "sparkle")}</div></div>
      <div class="card"><div class="card-head"><div class="card-title">Evidence</div></div><div class="card-body flush" id="evidence">${empty("No evidence yet", "", "info")}</div></div>
    </div>
  </div>`;
  hydrateIcons(root);
  const $ = (s) => root.querySelector(s);
  let mode = "ask";

  const setMode = (m) => { mode = m; root.querySelectorAll("#mode button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.m === m))); };
  $("#mode").addEventListener("click", (e) => { const b = e.target.closest("[data-m]"); if (b) setMode(b.dataset.m); });

  function showAnswer(r) {
    if (!r) return;
    $("#resTitle").textContent = "Answer";
    const cites = (r.citations || []).map((c) => `<a class="cite" href="#/episodes/${encodeURIComponent(c.episode_id)}">${icon("layers", "s12")}<span class="ellipsis">${esc(c.title)}</span><span class="muted">${esc(fmtRange(c.start, c.end))}</span></a>`).join("");
    $("#answer").innerHTML = `<div style="font-size:14.5px;line-height:1.6">${esc(r.reply)}</div>
      ${cites ? `<div class="cites" style="margin-top:12px">${cites}</div>` : ""}
      <div class="msg-meta" style="margin-top:10px"><span class="badge">${esc(r.status)}</span><span>${esc(r.intent ? r.intent.name : "")}</span>
        ${r.mode ? `<span>· mode ${esc(r.mode)}</span>` : ""}${r.reasoning ? `<span>· ${esc(String(r.reasoning).split(" (")[0])}</span>` : ""}</div>`;
    const ev = r.evidence || [];
    $("#evidence").innerHTML = ev.length ? `<ul class="small" style="margin:0;padding:8px 14px 8px 30px;display:grid;gap:6px">${ev.map((x) => `<li style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(String(x).slice(0, 600))}</li>`).join("")}</ul>`
      : empty(r.status === "no_data" ? "No supporting activity" : "No evidence listed", "", "info");
    hydrateIcons(root);
  }

  async function search(q) {
    $("#resTitle").textContent = `Search: ${q}`;
    $("#answer").innerHTML = skeleton(5);
    try {
      const r = await api(`/memory/search?q=${encodeURIComponent(q)}&limit=100`);
      $("#answer").innerHTML = r.episodes.length ? `<div class="rows">${r.episodes.map((x) => episodeItem(x)).join("")}</div>`
        : `<div class="muted small">No episode titles match — showing matching events.</div>`;
      $("#evidence").innerHTML = r.events.length ? r.events.map((e) => eventRow(e, { episodeTitles: Object.fromEntries(r.events.map((x) => [x.episode_id, x.episode_title])) })).join("")
        : empty(`Nothing matches “${q}”`, "Search covers summaries, file paths, URLs and metadata of captured events.", "search");
      hydrateIcons(root);
    } catch (e) { $("#answer").innerHTML = errorBanner(e); }
  }

  async function run(q) {
    if (!q) return;
    if (mode === "search") return search(q);
    $("#answer").innerHTML = `<div class="small muted" style="display:flex;gap:8px;align-items:center"><span class="spinner"></span>Retrieving from your memory…</div>`;
    const r = await send(q, "text");
    if (r) showAnswer(r);
    else { const last = convo.messages[convo.messages.length - 1]; if (last) showAnswer({ reply: last.text, status: last.status || "failed" }); }
  }

  $("#askForm").addEventListener("submit", (e) => { e.preventDefault(); run($("#askQ").value.trim()); });
  root.addEventListener("click", (e) => { const b = e.target.closest("[data-ep]"); if (b) location.hash = `#/episodes/${encodeURIComponent(b.dataset.ep)}`; });

  const q = query.get("q");
  if (q) { $("#askQ").value = q; setMode(QUESTION.test(q) || q.split(" ").length > 3 ? "ask" : "search"); run(q); }
  return subscribe(() => {});
}
