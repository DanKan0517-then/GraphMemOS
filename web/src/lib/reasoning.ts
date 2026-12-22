// Demo-mode reasoning engine. It mirrors the retrieval plan of Section 4.7
// (temporal, graph and vector retrieval merged into one grounded context) and
// the voice router of Section 4.9.9, over whatever dataset it is given.
// Every sentence it returns is assembled from stored fields; when nothing
// relevant is retrieved it says so instead of answering.

import { matchApp, parseCommand, resolveEntity, tfidfRank, tokenize, type Candidate, type ParsedCommand, type TimeRange } from './nlp'
import type { ArtifactRef, AskResult, Episode, MemoryEvent, MemoryGraph, RetrievalStage } from './types'

export interface Dataset {
  events: MemoryEvent[]
  episodes: Episode[]
  graph: MemoryGraph
}

const basename = (p: string) => p.split('/').pop() ?? p
const fmtDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: 'long' })
const fmtClock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
const fmtRange = (r: TimeRange) =>
  `${r.from.toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })} → ${r.to.toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`

function episodeText(ep: Episode, events: MemoryEvent[]) {
  const arts = events
    .filter((e) => e.episodeId === ep.id)
    .map((e) => [e.artifact ? basename(e.artifact) : '', e.title ?? ''].join(' '))
    .join(' ')
  return [ep.goal, ep.problem, ep.resolution, ep.result, arts].filter(Boolean).join(' ')
}

export interface ArtifactRecord {
  id: string
  kind: 'file' | 'page'
  name: string
  ref: string
  title?: string
  line: number | null
  column: number | null
  lastSeen: number
  source: string
}

export function artifactPool(events: MemoryEvent[]): Candidate<ArtifactRecord>[] {
  const map = new Map<string, ArtifactRecord>()
  for (const e of events) {
    if (!e.artifact) continue
    const isPage = /^https?:/.test(e.artifact)
    const isFile = !isPage && /\.[a-z0-9]+$/i.test(e.artifact)
    if (!isPage && !isFile) continue
    const prev = map.get(e.artifact)
    const t = new Date(e.timestamp).getTime()
    map.set(e.artifact, {
      id: e.artifact,
      kind: isPage ? 'page' : 'file',
      name: isPage ? e.title ?? e.artifact : basename(e.artifact),
      ref: e.artifact,
      title: e.title ?? prev?.title,
      line: e.line ?? prev?.line ?? null,
      column: e.column ?? prev?.column ?? null,
      lastSeen: Math.max(t, prev?.lastSeen ?? 0),
      source: e.source,
    })
  }
  return [...map.values()].map((a) => {
    const stem = a.name.replace(/\.[a-z0-9]+$/i, '')
    const keys = a.kind === 'file' ? [a.name, stem, `${stem} file`] : [a.name, ...(a.title ? [a.title] : [])]
    if (/fastapi/i.test(a.ref)) keys.push('jwt docs', 'jwt', 'fastapi jwt')
    if (/postgresql/i.test(a.ref)) keys.push('postgres docs', 'postgres', 'postgresql')
    if (/rfc6749/i.test(a.ref)) keys.push('rfc', 'refresh token docs')
    if (/stackoverflow/i.test(a.ref)) keys.push('stack overflow', 'asyncpg')
    return { item: a, keys, kind: a.kind, lastSeen: a.lastSeen }
  })
}

function insufficient(question: string, stages: RetrievalStage[], why: string): AskResult {
  return {
    question,
    answer: `I could not find enough evidence to answer this. ${why}`,
    grounded: false,
    evidence: [],
    eventIds: [],
    artifacts: [],
    stages,
    origin: 'demo',
    askedAt: new Date().toISOString(),
  }
}

function linkedDocs(graph: MemoryGraph, episodeId: string) {
  const isDoc = (id: string) => graph.nodes.find((n) => n.id === id)?.type === 'doc'
  const inner = new Set(graph.nodes.filter((n) => n.episode === episodeId).map((n) => n.id))
  const fixDocs = new Set<string>()
  for (const e of graph.edges) {
    if (e.rel === 'READ_TO_FIX' && inner.has(e.source) && isDoc(e.target)) fixDocs.add(e.target)
    if (e.rel === 'SUPPORTS' && inner.has(e.target) && isDoc(e.source)) fixDocs.add(e.source)
  }
  const usedDocs = graph.edges.filter((e) => e.source === episodeId && e.rel === 'USED' && isDoc(e.target)).map((e) => e.target)
  return { fixDocs: [...fixDocs], usedDocs }
}

function episodeArtifacts(ep: Episode, events: MemoryEvent[]): ArtifactRef[] {
  const seen = new Set<string>()
  const out: ArtifactRef[] = []
  for (const e of events) {
    if (e.episodeId !== ep.id || !e.artifact || seen.has(e.artifact)) continue
    const isPage = /^https?:/.test(e.artifact)
    if (!isPage && !/\.[a-z0-9]+$/i.test(e.artifact)) continue
    seen.add(e.artifact)
    out.push({ kind: isPage ? 'page' : 'file', name: isPage ? e.title ?? e.artifact : basename(e.artifact), ref: e.artifact })
  }
  return out
}

export function askDemo(question: string, data: Dataset, now = new Date()): AskResult {
  const q = question.trim()
  const lower = q.toLowerCase()
  const parsed = parseCommand(q, now)
  const { episodes, events, graph } = data
  const stages: RetrievalStage[] = []
  const done = (r: Omit<AskResult, 'question' | 'stages' | 'origin' | 'askedAt'>): AskResult => ({ ...r, question: q, stages, origin: 'demo', askedAt: new Date().toISOString() })

  if (!episodes.length) return insufficient(q, stages, 'There are no episodes in memory yet.')

  // --- Sequence: "events leading to my last commit" ---
  if (/last commit|leading to|before (my|the) commit/.test(lower)) {
    stages.push({ key: 'plan', label: 'Plan', detail: 'Sequence question → temporal path anchored on the latest commit_created event', hits: [] })
    const commit = [...events].filter((e) => e.type === 'commit_created').sort((a, b) => b.timestamp.localeCompare(a.timestamp))[0]
    if (!commit) return insufficient(q, stages, 'No Git commit has been recorded.')
    const ep = episodes.find((x) => x.id === commit.episodeId)
    const chain = events.filter((e) => e.episodeId === commit.episodeId && e.timestamp <= commit.timestamp).sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    stages.push({ key: 'temporal', label: 'Temporal', detail: `${chain.length} events in ${ep?.id ?? 'the episode'} up to ${fmtClock(commit.timestamp)}`, hits: chain.map((e) => e.id) })
    stages.push({ key: 'assemble', label: 'Assemble', detail: 'Ordered event summaries from the timeline store', hits: [] })
    const lines = chain.map((e) => `${fmtClock(e.timestamp)}  ${e.summary}`)
    return done({
      answer: `Your last commit was ${String(commit.attributes.hash ?? '')} on ${fmtDay(commit.timestamp)} at ${fmtClock(commit.timestamp)}${ep?.goal ? `, closing “${ep.goal}”` : ''}. The ${chain.length} events leading to it:\n${lines.join('\n')}`,
      grounded: true,
      evidence: ep ? [ep.id] : [],
      eventIds: chain.map((e) => e.id),
      artifacts: ep ? episodeArtifacts(ep, events) : [],
    })
  }

  // --- Temporal: activity and resume ---
  if (parsed.intent === 'ask_activity' || parsed.intent === 'resume' || /what was i (doing|trying)/.test(lower)) {
    let range = parsed.time
    let hits: Episode[]
    if (!range || parsed.intent === 'resume') {
      hits = [...episodes].sort((a, b) => b.end.localeCompare(a.end)).slice(0, 1)
      stages.push({ key: 'plan', label: 'Plan', detail: 'No time phrase → temporal path, latest episode', hits: [] })
    } else {
      stages.push({ key: 'plan', label: 'Plan', detail: `Activity question → temporal-first. “${range.phrase}” resolved to ${fmtRange(range)}`, hits: [] })
      const r = range
      hits = episodes.filter((ep) => new Date(ep.start) <= r.to && new Date(ep.end) >= r.from).sort((a, b) => a.start.localeCompare(b.start))
      if (r.point) {
        const p = r.point
        const containing = hits.filter((ep) => new Date(ep.start) <= p && new Date(ep.end) >= p)
        if (containing.length) hits = containing
      }
    }
    stages.push({ key: 'temporal', label: 'Temporal', detail: `${hits.length} episode${hits.length === 1 ? '' : 's'} in range`, hits: hits.map((h) => h.id) })
    if (!hits.length) return insufficient(q, stages, range ? `No episodes overlap ${fmtRange(range)}.` : 'No episodes found.')
    stages.push({ key: 'assemble', label: 'Assemble', detail: 'Goal and result fields of each episode', hits: [] })
    const day = range?.phrase ? ` ${range.phrase}` : ''
    const lines = hits.map((ep, i) => `${i + 1}. ${ep.goal ?? 'Untitled episode'} (${fmtClock(ep.start)}–${fmtClock(ep.end)})${ep.problem ? `. Problem: ${ep.problem}` : ''}. Result: ${ep.result ?? 'not recorded'}.`)
    const lead = parsed.intent === 'resume' || !range ? 'Your most recent episode:' : `${hits.length === 1 ? 'One episode' : `${hits.length} episodes`}${day}:`
    return done({
      answer: `${lead}\n${lines.join('\n')}`,
      grounded: true,
      evidence: hits.map((h) => h.id),
      eventIds: hits.flatMap((h) => h.eventIds),
      artifacts: hits.flatMap((h) => episodeArtifacts(h, events)).slice(0, 6),
    })
  }

  // --- Graph-first: why ---
  if (parsed.intent === 'ask_why') {
    const target = parsed.target ?? ''
    stages.push({ key: 'plan', label: 'Plan', detail: `Why-question → graph-first. Target “${target}”`, hits: [] })
    if (/test/.test(target)) {
      const ep = [...episodes].filter((e) => e.problem).sort((a, b) => b.end.localeCompare(a.end))[0]
      if (!ep) return insufficient(q, stages, 'No episode records a test failure.')
      stages.push({ key: 'graph', label: 'Graph', detail: `Latest Outcome:test_failed belongs to ${ep.id}`, hits: [ep.id] })
      return done({ answer: `${ep.problem}. This happened in “${ep.goal}”. It was resolved: ${ep.resolution ?? 'no resolution recorded'}.`, grounded: true, evidence: [ep.id], eventIds: ep.eventIds, artifacts: episodeArtifacts(ep, events) })
    }
    const res = resolveEntity(target, artifactPool(events).filter((c) => c.kind === 'file'))
    stages.push({ key: 'graph', label: 'Entity', detail: res.status === 'match' ? `Matched ${res.best!.name} (score ${res.score})` : res.status === 'ambiguous' ? `Ambiguous: ${res.candidates.map((c) => c.item.name).join(' / ')}` : 'No remembered file matches', hits: [] })
    if (res.status === 'ambiguous') return insufficient(q, stages, `Did you mean ${res.candidates.slice(0, 2).map((c) => c.item.name).join(' or ')}?`)
    if (res.status !== 'match') return insufficient(q, stages, `Nothing called “${target}” appears in memory.`)
    const art = res.best!
    const changes = events.filter((e) => e.artifact === art.ref && (e.type === 'modified' || e.type === 'created')).sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    const touchers = changes.length ? changes : events.filter((e) => e.artifact === art.ref)
    const ep = episodes.find((x) => x.id === touchers[0]?.episodeId)
    if (!ep) return insufficient(q, stages, `${art.name} is remembered but not linked to an episode.`)
    const { fixDocs } = linkedDocs(graph, ep.id)
    const docTitles = fixDocs.map((d) => graph.nodes.find((n) => n.id === d)?.label).filter(Boolean)
    stages.push({ key: 'graph', label: 'Graph', detail: `traverse_from(${ep.id}) → ${docTitles.length ? `docs: ${docTitles.join(', ')}` : 'no documentation linked'}`, hits: [ep.id, ...fixDocs] })
    stages.push({ key: 'temporal', label: 'Temporal', detail: `Latest change to ${art.name} at ${fmtClock(touchers[0].timestamp)} ${fmtDay(touchers[0].timestamp)}`, hits: [touchers[0].id] })
    stages.push({ key: 'assemble', label: 'Assemble', detail: 'Goal, problem and resolution fields only', hits: [] })
    const parts = [`You changed ${art.name} on ${fmtDay(touchers[0].timestamp)} while working on “${ep.goal}”.`]
    if (ep.problem) parts.push(`The problem was: ${ep.problem}.`)
    else parts.push('The episode records no problem, so the only stated reason is its goal.')
    if (ep.resolution) parts.push(`Resolution: ${ep.resolution}.`)
    if (docTitles.length) parts.push(`Documentation read while fixing it: ${docTitles.join(', ')}.`)
    return done({ answer: parts.join(' '), grounded: true, evidence: [ep.id], eventIds: [touchers[0].id, ...ep.eventIds.filter((id) => events.find((e) => e.id === id)?.type === 'test_run')], artifacts: episodeArtifacts(ep, events) })
  }

  // --- Vector-first: sources and general search ---
  const isSource = parsed.intent === 'ask_source' || /\b(docs?|documentation|read about|pages?)\b/.test(lower)
  const ranked = tfidfRank(q, episodes.map((ep) => ({ id: ep.id, text: episodeText(ep, events) })))
  const terms = tokenize(q)
  stages.push({ key: 'plan', label: 'Plan', detail: isSource ? 'Source question → vector-first, then linked documentation' : 'Open question → vector-first', hits: [] })
  stages.push({ key: 'vector', label: 'Vector', detail: `TF-IDF over ${episodes.length} episodes on [${terms.join(', ') || 'no content words'}]: ${ranked.map((r) => `${r.id} ${r.score.toFixed(2)}`).join(' · ')}`, hits: ranked.filter((r) => r.score > 0).map((r) => r.id) })
  const top = ranked[0]
  if (!terms.length) return insufficient(q, stages, 'The question has no content words for TF-IDF to match. This is the known limitation of the prototype’s vector stand-in (report Table 6.2). Try naming a file, topic or time.')
  if (!top || top.score < 0.08) return insufficient(q, stages, 'No episode is similar enough to the question.')
  const ep = episodes.find((x) => x.id === top.id)!
  const { fixDocs, usedDocs } = linkedDocs(graph, ep.id)

  if (isSource) {
    const topic = parsed.target ?? q
    const docIds = (/(fix|resolve|problem|helped)/.test(lower) && fixDocs.length ? fixDocs : [...new Set([...usedDocs, ...fixDocs])])
    const pool = artifactPool(events).filter((c) => c.kind === 'page')
    const docs = docIds
      .map((id) => graph.nodes.find((n) => n.id === id)!)
      .filter(Boolean)
      .map((n) => {
        const rec = pool.find((c) => c.keys.some((k) => k.toLowerCase() === n.label.toLowerCase()) || n.facts.some(([, v]) => c.item.title?.includes(v)))
        const score = Math.max(...(rec?.keys ?? [n.label]).map((k) => (tokenize(topic).some((t) => k.toLowerCase().includes(t)) ? 1 : 0)))
        return { n, rec, score }
      })
      .sort((a, b) => b.score - a.score)
    stages.push({ key: 'graph', label: 'Graph', detail: `Documentation linked to ${ep.id}: ${docs.map((d) => d.n.label).join(', ') || 'none'}`, hits: docs.map((d) => d.n.id) })
    if (!docs.length) return insufficient(q, stages, `The closest episode (${ep.id}) has no documentation linked to it.`)
    stages.push({ key: 'assemble', label: 'Assemble', detail: 'Doc titles from linked artifacts', hits: [] })
    const names = docs.map((d) => `${d.n.label}${d.n.extension ? ' (Brave, sample connector)' : ''}`)
    const helped = /(fix|resolve|problem|helped)/.test(lower)
    return done({
      answer: helped
        ? `While fixing “${ep.problem}”, you read ${names.join(' and ')}. ${ep.resolution ? `The fix: ${ep.resolution}.` : ''}`
        : `For “${ep.goal}” you used ${names.join(', then ')}.`,
      grounded: true,
      evidence: [ep.id],
      eventIds: events.filter((e) => e.episodeId === ep.id && /tab_/.test(e.type)).map((e) => e.id),
      artifacts: docs.map((d) => ({ kind: 'page', name: d.rec?.item.title ?? d.n.label, ref: d.rec?.item.ref })),
    })
  }

  stages.push({ key: 'graph', label: 'Graph', detail: `traverse_from(${ep.id}) → ${graph.edges.filter((e) => e.source === ep.id).length} linked nodes`, hits: [ep.id] })
  stages.push({ key: 'assemble', label: 'Assemble', detail: 'Episode fields of the top match', hits: [] })
  const fields = [`Closest episode: “${ep.goal}” (${fmtDay(ep.start)}, ${fmtClock(ep.start)}–${fmtClock(ep.end)}).`]
  if (ep.problem) fields.push(`Problem: ${ep.problem}.`)
  if (ep.resolution) fields.push(`Resolution: ${ep.resolution}.`)
  fields.push(`Result: ${ep.result ?? 'not recorded'}.`)
  return done({ answer: fields.join(' '), grounded: true, evidence: [ep.id], eventIds: ep.eventIds, artifacts: episodeArtifacts(ep, events) })
}

// ---------- Voice router (demo) ----------

export interface VoiceOutcome {
  parsed: ParsedCommand
  speech: string
  detail: string
  actions: string[]
  needsConfirmation: boolean
  resolved: string | null
  evidence: string[]
  capture?: 'pause' | 'resume'
}

export const VOICE_HELP = [
  'open auth.py',
  'open VS Code',
  'what did I work on yesterday?',
  'why did I change database dot py?',
  'what docs did I use for JWT?',
  'take me back to yesterday at six thirty pm',
  'where did I stop?',
  'pause recording',
  'forget the last episode',
]

export function episodeAt(episodes: Episode[], point: Date): Episode | null {
  const sorted = [...episodes].sort((a, b) => a.start.localeCompare(b.start))
  const containing = sorted.find((ep) => new Date(ep.start) <= point && new Date(ep.end) >= point)
  if (containing) return containing
  return [...sorted].reverse().find((ep) => new Date(ep.end) <= point) ?? null
}

export function restoreActions(ep: Episode): string[] {
  const s = ep.snapshot
  if (!s) return []
  const out: string[] = []
  if (s.branch) out.push(`git switch ${s.branch}`)
  if (s.file) out.push(`code -g ${s.file}${s.line ? `:${s.line}${s.column ? `:${s.column}` : ''}` : ''}`)
  for (const t of s.tabs) out.push(`open ${t.url}`)
  if (s.cwd) out.push(`terminal: cd ${s.cwd}`)
  return out
}

export function routeVoice(text: string, data: Dataset, pending: { episodeId: string } | null, now = new Date()): VoiceOutcome {
  const parsed = parseCommand(text, now)
  const base = { parsed, actions: [] as string[], needsConfirmation: false, resolved: null as string | null, evidence: [] as string[], detail: '' }
  const latest = [...data.episodes].sort((a, b) => b.end.localeCompare(a.end))[0]

  switch (parsed.intent) {
    case 'help':
      return { ...base, speech: 'You can say things like: open auth.py, what did I work on yesterday, or take me back to six.', detail: VOICE_HELP.join(' · ') }
    case 'pause':
      return { ...base, speech: 'Capture paused. Nothing new will be recorded.', capture: 'pause' }
    case 'resume_capture':
      return { ...base, speech: 'Capture resumed.', capture: 'resume' }
    case 'confirm':
      if (!pending) return { ...base, speech: 'There is nothing waiting for confirmation.' }
      return { ...base, speech: 'Confirmed. In demo mode nothing is deleted.', detail: `The real system would permanently delete ${pending.episodeId}.`, evidence: [pending.episodeId] }
    case 'cancel':
      return { ...base, speech: pending ? 'Okay, cancelled.' : 'Nothing to cancel.' }
    case 'forget': {
      if (!latest) return { ...base, speech: 'There are no episodes to forget.' }
      return { ...base, speech: `This will permanently delete the episode “${latest.goal}”. Say yes to confirm or no to cancel.`, needsConfirmation: true, resolved: latest.id, evidence: [latest.id] }
    }
    case 'open': {
      const target = parsed.target ?? ''
      const app = matchApp(target)
      if (app) return { ...base, speech: `Opening ${app.label}.`, resolved: `Application registry → ${app.label}`, actions: [app.linux] }
      const res = resolveEntity(target, artifactPool(data.events))
      if (res.status === 'ambiguous') return { ...base, speech: `Did you mean ${res.candidates.slice(0, 2).map((c) => c.item.name).join(' or ')}?`, resolved: 'Ambiguous' }
      if (res.status !== 'match') return { ...base, speech: `I couldn't find anything called “${target}”.` }
      const a = res.best!
      if (a.kind === 'page') return { ...base, speech: `Opening ${a.title ?? a.name} in ${a.source === 'brave' ? 'Brave' : 'Chrome'}.`, resolved: `${a.title ?? a.name} (score ${res.score})`, actions: [`open ${a.ref}`] }
      return {
        ...base,
        speech: `Opening ${a.name}${a.line ? ` at line ${a.line}` : ''}.`,
        resolved: `${a.ref} (score ${res.score})`,
        actions: [`code -g ${a.ref}${a.line ? `:${a.line}:${a.column ?? 1}` : ''}`],
      }
    }
    case 'restore':
    case 'resume': {
      const point = parsed.time?.point ?? parsed.time?.to ?? null
      const ep = parsed.intent === 'resume' || !point ? latest : episodeAt(data.episodes, point)
      if (!ep) return { ...base, speech: 'I could not find an episode at that time.' }
      const s = ep.snapshot
      return {
        ...base,
        speech: `Restoring “${ep.goal}” from ${fmtDay(ep.end)} at ${fmtClock(ep.end)}.${s?.file ? ` Reopening ${basename(s.file)}${s.line ? ` at line ${s.line}` : ''}` : ''}${s?.tabs.length ? `, ${s.tabs.length} browser tab${s.tabs.length > 1 ? 's' : ''}` : ''}${s?.branch ? ` and branch ${s.branch}` : ''}.`,
        resolved: `${ep.id}${parsed.time ? ` · ${parsed.time.phrase}` : ''}`,
        actions: restoreActions(ep),
        evidence: [ep.id],
        detail: 'Dry run: these commands are shown, not executed.',
      }
    }
    case 'ask_activity':
    case 'ask_why':
    case 'ask_source': {
      const r = askDemo(parsed.normalized, data, now)
      const first = r.answer.split('\n')[0]
      return { ...base, speech: first.length > 180 ? `${first.slice(0, 177)}…` : first, detail: r.answer, evidence: r.evidence, resolved: r.evidence.join(', ') || null }
    }
    default:
      return { ...base, speech: "Sorry, I didn't catch a command. Say help to hear examples." }
  }
}
