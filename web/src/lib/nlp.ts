// In-browser versions of the language components designed in Section 4.9 of
// the report: spoken-form normalisation (Table 4.4), intent patterns
// (Table 4.5), relative time resolution (Table 4.6), an application registry
// (Table 4.7), fuzzy entity resolution (4.9.8) and a TF-IDF scorer matching
// the prototype's vector stand-in. They power demo mode only.

export interface TimeRange {
  from: Date
  to: Date
  point?: Date
  phrase: string
}

// ---------- Spoken-form normalisation ----------

const NUMBER_WORDS: Record<string, string> = {
  one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12', thirty: '30', fifteen: '15', 'forty five': '45',
}

export function normalizeSpoken(input: string): string {
  let s = ` ${input.toLowerCase().replace(/[?!,]/g, ' ')} `
  s = s.replace(/\b(um+|uh+|please|hey memo|ok memo)\b/g, ' ')
  s = s.replace(/\bjay double you tee\b/g, 'jwt')
  s = s.replace(/\bpost gres\b/g, 'postgres')
  s = s.replace(/\bread me\b/g, 'readme')
  s = s.replace(/\bp m\b/g, 'pm').replace(/\ba m\b/g, 'am')
  s = s.replace(/\s+dot\s+(pie|pi|p y|py)\b/g, '.py')
  s = s.replace(/\s+dot\s+jason\b/g, '.json')
  s = s.replace(/\s+dot\s+m d\b/g, '.md')
  s = s.replace(/\s+dot\s+(\w+)/g, '.$1')
  s = s.replace(/\s+underscore\s+/g, '_').replace(/\s+dash\s+/g, '-').replace(/\s+slash\s+/g, '/')
  s = s.replace(/\b(database|auth|readme) pie\b/g, '$1.py')
  for (const [w, d] of Object.entries(NUMBER_WORDS)) s = s.replace(new RegExp(`\\b${w}\\b`, 'g'), d)
  s = s.replace(/\b(\d{1,2}) 30\b/g, '$1:30').replace(/\b(\d{1,2}) 15\b/g, '$1:15').replace(/\b(\d{1,2}) 45\b/g, '$1:45')
  s = s.replace(/\bo'?clock\b/g, '')
  return s.replace(/\s+/g, ' ').trim()
}

// ---------- Time resolution ----------

const DAY_MS = 86_400_000
const startOfDay = (d: Date) => {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x
}
const withTime = (d: Date, h: number, m = 0) => {
  const x = new Date(d)
  x.setHours(h, m, 0, 0)
  return x
}

export function resolveTime(text: string, now = new Date()): TimeRange | null {
  const t = text.toLowerCase()
  const today = startOfDay(now)
  const yesterday = new Date(today.getTime() - DAY_MS)

  const ago = t.match(/(\d+)\s*(minute|hour|day)s?\s+ago/)
  if (ago) {
    const n = Number(ago[1])
    const unit = ago[2] === 'minute' ? 60_000 : ago[2] === 'hour' ? 3_600_000 : DAY_MS
    const point = new Date(now.getTime() - n * unit)
    const half = ago[2] === 'day' ? DAY_MS / 2 : unit
    return { from: new Date(point.getTime() - half), to: new Date(Math.min(now.getTime(), point.getTime() + half)), point, phrase: ago[0] }
  }

  const clock = t.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/)
  if (clock) {
    let h = Number(clock[1])
    const m = Number(clock[2] ?? 0)
    const mer = clock[3]
    if (mer === 'pm' && h < 12) h += 12
    if (mer === 'am' && h === 12) h = 0
    // A bare hour from 1 to 7 means afternoon or evening (Section 4.9.6).
    if (!mer && h >= 1 && h <= 7) h += 12
    let base = /yesterday/.test(t) ? yesterday : today
    let point = withTime(base, h, m)
    if (!/yesterday|today/.test(t) && point > now) {
      base = yesterday
      point = withTime(base, h, m)
    }
    const w = 45 * 60_000
    return { from: new Date(point.getTime() - w), to: new Date(point.getTime() + w), point, phrase: clock[0] }
  }

  if (/yesterday (evening)/.test(t)) return { from: withTime(yesterday, 17), to: withTime(yesterday, 21), phrase: 'yesterday evening' }
  if (/last night/.test(t)) return { from: withTime(yesterday, 21), to: withTime(yesterday, 23, 59), phrase: 'last night' }
  if (/yesterday/.test(t)) return { from: yesterday, to: withTime(yesterday, 23, 59), phrase: 'yesterday' }
  if (/this morning/.test(t)) return { from: withTime(today, 5), to: new Date(Math.min(now.getTime(), withTime(today, 12).getTime())), phrase: 'this morning' }
  if (/this afternoon/.test(t)) return { from: withTime(today, 12), to: new Date(Math.min(now.getTime(), withTime(today, 17).getTime())), phrase: 'this afternoon' }
  if (/this evening|tonight/.test(t)) return { from: withTime(today, 17), to: now, phrase: 'this evening' }
  if (/today/.test(t)) return { from: today, to: now, phrase: 'today' }
  if (/last week/.test(t)) {
    const dow = (today.getDay() + 6) % 7
    const monday = new Date(today.getTime() - (dow + 7) * DAY_MS)
    return { from: monday, to: new Date(monday.getTime() + 7 * DAY_MS - 60_000), phrase: 'last week' }
  }
  return null
}

// ---------- Intents ----------

export type Intent = 'open' | 'ask_activity' | 'ask_why' | 'ask_source' | 'restore' | 'resume' | 'pause' | 'resume_capture' | 'forget' | 'confirm' | 'cancel' | 'help' | 'unknown'

export interface ParsedCommand {
  intent: Intent
  target: string | null
  time: TimeRange | null
  normalized: string
  rule: string
}

const PATTERNS: [Intent, RegExp, string][] = [
  ['confirm', /^(yes|yeah|go ahead|confirm)$/, 'reply'],
  ['cancel', /^(no|cancel|never mind)$/, 'reply'],
  ['help', /^(help|what can i say|list commands)$/, 'help'],
  ['pause', /^(pause|stop) (recording|capture|memory)$|^go private$/, 'capture'],
  ['resume_capture', /^(resume|start) (recording|capture|memory)$/, 'capture'],
  ['resume', /where did i (stop|leave off)|continue where i left off|what was i in the middle of/, 'resume'],
  ['restore', /^(take me back|go back|restore my workspace|bring back my setup)(?: to| from)?\s*(.*)$/, 'restore'],
  ['forget', /^(forget|delete|erase)\s+(.*)$/, 'forget'],
  ['ask_why', /^(?:why did i (?:change|edit|modify|fix|open)|what was the reason for changing)\s+(.*)$|^why did (.*) fail/, 'why'],
  ['ask_source', /^what (?:docs|documentation|pages) did i (?:use|read)(?: for| about)?\s*(.*)$|^where did i read about\s+(.*)$/, 'source'],
  ['ask_activity', /^what did i (?:work on|do|get done)|^what was i doing|^summari[sz]e my (?:day|work|session)|^which files did i touch/, 'activity'],
  ['open', /^(?:open|launch|show me|show|pull up)\s+(.*)$/, 'open'],
]

function cleanTarget(t: string | undefined | null): string | null {
  if (!t) return null
  const s = t
    .replace(/\b(yesterday|today|this morning|this afternoon|this evening|last night|last week|at \d{1,2}(:\d{2})?\s*(am|pm)?|\d+ (minutes|hours|days) ago)\b/g, '')
    .replace(/^(the|my)\s+/, '')
    .replace(/\s+(from|on)\s*$/, '')
    .trim()
  return s || null
}

export function parseCommand(input: string, now = new Date()): ParsedCommand {
  const normalized = normalizeSpoken(input)
  const time = resolveTime(normalized, now)
  for (const [intent, re, rule] of PATTERNS) {
    const m = normalized.match(re)
    if (!m) continue
    let target: string | null = null
    if (intent === 'open') target = cleanTarget(m[1])
    if (intent === 'ask_why') target = cleanTarget(m[1] ?? m[2])
    if (intent === 'ask_source') target = cleanTarget(m[1] ?? m[2])
    if (intent === 'restore') target = cleanTarget(m[2])
    if (intent === 'forget') target = cleanTarget(m[2])
    return { intent, target, time, normalized, rule }
  }
  return { intent: 'unknown', target: null, time, normalized, rule: 'none (rejected as out of scope)' }
}

// ---------- Application registry (Table 4.7) ----------

export interface AppEntry {
  app: string
  label: string
  names: string[]
  linux: string
}

export const APP_REGISTRY: AppEntry[] = [
  { app: 'vscode', label: 'VS Code', names: ['vs code', 'code', 'visual studio code', 'editor'], linux: 'code' },
  { app: 'chrome', label: 'Chrome', names: ['chrome', 'google chrome', 'browser'], linux: 'google-chrome' },
  { app: 'brave', label: 'Brave', names: ['brave', 'brave browser'], linux: 'brave-browser' },
  { app: 'terminal', label: 'Terminal', names: ['terminal', 'shell', 'command line'], linux: 'VS Code integrated terminal in the project directory' },
]

export function matchApp(target: string): AppEntry | null {
  const t = target.toLowerCase().replace(/^the\s+/, '')
  return APP_REGISTRY.find((a) => a.names.includes(t)) ?? null
}

// ---------- Fuzzy matching ----------

function bigrams(s: string) {
  const x = ` ${s.toLowerCase()} `
  const out: string[] = []
  for (let i = 0; i < x.length - 1; i++) out.push(x.slice(i, i + 2))
  return out
}

/** Dice coefficient on character bigrams, 0..100. */
export function similarity(a: string, b: string): number {
  const A = bigrams(a)
  const B = bigrams(b)
  if (!A.length || !B.length) return 0
  const counts = new Map<string, number>()
  for (const g of A) counts.set(g, (counts.get(g) ?? 0) + 1)
  let hit = 0
  for (const g of B) {
    const c = counts.get(g) ?? 0
    if (c > 0) {
      hit++
      counts.set(g, c - 1)
    }
  }
  return Math.round((200 * hit) / (A.length + B.length))
}

export interface Candidate<T> {
  item: T
  keys: string[]
  kind: 'file' | 'page'
  lastSeen: number
}

export interface Resolution<T> {
  status: 'match' | 'ambiguous' | 'none'
  best?: T
  score?: number
  candidates: { item: T; score: number }[]
}

export function resolveEntity<T>(phrase: string, pool: Candidate<T>[], threshold = 55, margin = 6): Resolution<T> {
  const wantsPage = /\b(docs?|page|documentation)\b/.test(phrase)
  const wantsFile = /\bfile\b/.test(phrase)
  const p = phrase.replace(/\b(the|file|page|docs?|documentation)\b/g, ' ').replace(/\s+/g, ' ').trim()
  if (!p) return { status: 'none', candidates: [] }
  const scored = pool
    .map((c) => {
      let s = Math.max(...c.keys.map((k) => Math.max(similarity(p, k), k.toLowerCase().includes(p) ? 90 : 0)))
      if (wantsPage) s += c.kind === 'page' ? 6 : -8
      if (wantsFile) s += c.kind === 'file' ? 6 : -8
      return { item: c.item, score: Math.min(100, s), lastSeen: c.lastSeen }
    })
    .sort((a, b) => b.score - a.score || b.lastSeen - a.lastSeen)
  const [a, b] = scored
  if (!a || a.score < threshold) return { status: 'none', candidates: scored.slice(0, 3) }
  if (b && a.score - b.score < margin && b.score >= threshold) return { status: 'ambiguous', candidates: scored.slice(0, 3) }
  return { status: 'match', best: a.item, score: a.score, candidates: scored.slice(0, 3) }
}

// ---------- TF-IDF (the prototype's vector stand-in) ----------

const STOP = new Set('a an the i me my was were is are am did do does to of in on at for and or what why where when how which with about that this it from be been have has had work worked working doing yesterday today'.split(' '))

export const tokenize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9_.\s]/g, ' ')
    .split(/\s+/)
    .flatMap((w) => (w.includes('.') ? [w, ...w.split('.')] : [w]))
    .filter((w) => w.length > 1 && !STOP.has(w))

export function tfidfRank(query: string, docs: { id: string; text: string }[]) {
  const toks = docs.map((d) => tokenize(d.text))
  const df = new Map<string, number>()
  toks.forEach((ts) => new Set(ts).forEach((t) => df.set(t, (df.get(t) ?? 0) + 1)))
  const N = docs.length
  const vec = (ts: string[]) => {
    const tf = new Map<string, number>()
    ts.forEach((t) => tf.set(t, (tf.get(t) ?? 0) + 1))
    const v = new Map<string, number>()
    tf.forEach((c, t) => v.set(t, c * (Math.log((1 + N) / (1 + (df.get(t) ?? 0))) + 1)))
    return v
  }
  const norm = (v: Map<string, number>) => Math.sqrt([...v.values()].reduce((s, x) => s + x * x, 0)) || 1
  const q = vec(tokenize(query))
  const qn = norm(q)
  return docs
    .map((d, i) => {
      const v = vec(toks[i])
      let dot = 0
      q.forEach((w, t) => (dot += w * (v.get(t) ?? 0)))
      return { id: d.id, score: q.size ? dot / (qn * norm(v)) : 0 }
    })
    .sort((a, b) => b.score - a.score)
}
