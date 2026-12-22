import { useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { ChevronRight, RefreshCw, Search, X } from 'lucide-react'
import { Empty, SOURCE_NAME, SourceIcon, Tag, cx } from '../components/ui'
import { basename, clockSec, dayLabel } from '../lib/format'
import { wsHref } from '../lib/router'
import { useStore } from '../lib/store'
import type { MemoryEvent, SourceId } from '../lib/types'
import { EventInspector } from './EventInspector'

type Range = 'all' | 'today' | 'yesterday' | '24h'
const RANGES: [Range, string][] = [
  ['all', 'All time'],
  ['today', 'Today'],
  ['yesterday', 'Yesterday'],
  ['24h', 'Last 24 h'],
]

const ALL_SOURCES: SourceId[] = ['terminal', 'vscode', 'chrome', 'brave', 'filesystem', 'git', 'github', 'active_window', 'calendar', 'voice']

function inRange(iso: string, r: Range) {
  if (r === 'all') return true
  const t = new Date(iso).getTime()
  const now = new Date()
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  if (r === 'today') return t >= today.getTime()
  if (r === 'yesterday') return t >= today.getTime() - 86_400_000 && t < today.getTime()
  return t >= now.getTime() - 86_400_000
}

export function EventRow({ e, onInspect, showEpisode = true }: { e: MemoryEvent; onInspect: (e: MemoryEvent) => void; showEpisode?: boolean }) {
  const { connectorPaused } = useStore()
  const paused = e.source !== 'voice' && connectorPaused[e.source]
  return (
    <button onClick={() => onInspect(e)} className={cx('group grid w-full grid-cols-[64px_22px_1fr_auto] items-center gap-3 border-b border-line px-3 py-2.5 text-left transition-colors hover:bg-white/[0.025] sm:grid-cols-[76px_22px_110px_1fr_auto]', paused && 'opacity-50')}>
      <span className="font-mono text-[11px] tabular-nums text-mist">{clockSec(e.timestamp)}</span>
      <SourceIcon source={e.source} size={14} className="text-bone-dim" />
      <span className="hidden truncate font-mono text-[10.5px] text-mist-dim sm:block">{e.type}</span>
      <span className="min-w-0">
        <span className="block truncate text-[13px] text-bone">{e.summary}</span>
        <span className="mt-0.5 flex items-center gap-2 truncate font-mono text-[10.5px] text-mist-dim">
          <span className="sm:hidden">{e.type} ·</span>
          {SOURCE_NAME[e.source]}
          {e.project && ` · ${e.project}`}
          {e.artifact && !/^https?:/.test(e.artifact) && /\.\w+$/.test(e.artifact) && ` · ${basename(e.artifact)}`}
        </span>
      </span>
      <span className="flex items-center gap-2">
        {showEpisode && e.episodeId && <span className="hidden font-mono text-[10.5px] text-mem/70 md:inline">{e.episodeId}</span>}
        <ChevronRight size={14} className="text-mist-faint group-hover:text-mist" />
      </span>
    </button>
  )
}

interface Props {
  variant: 'compact' | 'full'
  limit?: number
  initialSource?: SourceId | null
}

export function ActivityFeed({ variant, limit, initialSource = null }: Props) {
  const { data, isDemo, live, loadLive, reducedMotion } = useStore()
  const full = variant === 'full'
  const [range, setRange] = useState<Range>('all')
  const [sources, setSources] = useState<Set<SourceId>>(() => new Set(initialSource ? [initialSource] : []))
  const [project, setProject] = useState('all')
  const [type, setType] = useState('all')
  const [q, setQ] = useState('')
  const [inspect, setInspect] = useState<MemoryEvent | null>(null)
  const [refreshedAt, setRefreshedAt] = useState(() => new Date())

  const projects = useMemo(() => Array.from(new Set(data.events.map((e) => e.project).filter(Boolean))) as string[], [data.events])
  const types = useMemo(() => Array.from(new Set(data.events.map((e) => e.type))).sort(), [data.events])

  const filtered = useMemo(() => {
    const qq = q.trim().toLowerCase()
    return [...data.events]
      .filter((e) => inRange(e.timestamp, range))
      .filter((e) => !sources.size || sources.has(e.source))
      .filter((e) => project === 'all' || e.project === project)
      .filter((e) => type === 'all' || e.type === type)
      .filter((e) => !qq || [e.summary, e.artifact ?? '', e.title ?? '', e.type].some((s) => s.toLowerCase().includes(qq)))
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
  }, [data.events, range, sources, project, type, q])

  const shown = limit ? filtered.slice(0, limit) : filtered
  const groups = useMemo(() => {
    const g: { day: string; items: MemoryEvent[] }[] = []
    for (const e of shown) {
      const d = dayLabel(e.timestamp)
      if (!g.length || g[g.length - 1].day !== d) g.push({ day: d, items: [] })
      g[g.length - 1].items.push(e)
    }
    return g
  }, [shown])

  const toggleSource = (s: SourceId) =>
    setSources((prev) => {
      const n = new Set(prev)
      if (n.has(s)) n.delete(s)
      else n.add(s)
      return n
    })
  const activeFilters = range !== 'all' || sources.size > 0 || project !== 'all' || type !== 'all' || q !== ''

  const refresh = () => {
    if (!isDemo) loadLive()
    setRefreshedAt(new Date())
  }

  if (!isDemo && !data.events.length) {
    return (
      <Empty
        title="No event stream on this backend"
        body={
          <>
            The report’s API (Table 5.2) has no endpoint that lists raw events, so the timeline cannot be filled from the backend yet. {live.episodes.length ? `${live.episodes.length} episodes were loaded from GET /episodes.` : live.error ? `GET /episodes failed: ${live.error}` : ''}
          </>
        }
        action={
          <a href={wsHref('episodes')} className="btn-ghost">
            View episodes
          </a>
        }
      />
    )
  }

  return (
    <div className="min-w-0">
      {full ? (
        <div className="flex flex-col gap-3 pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <div role="radiogroup" aria-label="Time range" className="inline-flex rounded border border-line-strong p-0.5">
              {RANGES.map(([r, l]) => (
                <button key={r} role="radio" aria-checked={range === r} onClick={() => setRange(r)} className={cx('rounded-sm px-2.5 py-1 text-[12px]', range === r ? 'bg-white/[0.08] text-bone' : 'text-mist hover:text-bone')}>
                  {l}
                </button>
              ))}
            </div>
            <select id="feed-project" aria-label="Project" value={project} onChange={(e) => setProject(e.target.value)} className="field w-auto py-1.5 text-[12px]">
              <option value="all">All projects</option>
              {projects.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <select id="feed-type" aria-label="Event type" value={type} onChange={(e) => setType(e.target.value)} className="field w-auto py-1.5 text-[12px]">
              <option value="all">All event types</option>
              {types.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <label className="relative flex min-w-[160px] flex-1 items-center sm:max-w-[240px]">
              <Search size={13} className="pointer-events-none absolute left-2.5 text-mist" />
              <input id="feed-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter events" aria-label="Filter events" className="field py-1.5 pl-8 text-[12px]" />
            </label>
            <button onClick={refresh} className="btn-quiet ml-auto text-[12px]" title={isDemo ? 'Demo data is static; refresh re-reads it' : 'Reload from the backend'}>
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="label mr-1">Sources</span>
            {ALL_SOURCES.map((s) => {
              const count = data.events.filter((e) => e.source === s).length
              return (
                <button key={s} onClick={() => toggleSource(s)} aria-pressed={sources.has(s)} className={cx('chip', sources.has(s) && 'chip-on')}>
                  <SourceIcon source={s} size={12} /> {SOURCE_NAME[s]}
                  <span className="text-mist-dim">{count}</span>
                </button>
              )
            })}
            {activeFilters && (
              <button className="btn-quiet text-[11.5px]" onClick={() => { setRange('all'); setSources(new Set()); setProject('all'); setType('all'); setQ('') }}>
                <X size={12} /> Clear filters
              </button>
            )}
          </div>
          <div className="flex items-center gap-3 font-mono text-[10.5px] text-mist-dim">
            <span>
              {filtered.length} of {data.events.length} events
            </span>
            <span>· loaded {refreshedAt.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })} · no live stream connected</span>
          </div>
        </div>
      ) : null}

      <div className="overflow-clip rounded-md border border-line">
        {!shown.length ? (
          <div className="px-5 py-10 text-center">
            <div className="text-[14px] text-bone">No events match these filters.</div>
            <div className="mt-1 text-[12.5px] text-mist">Widen the time range or clear a source filter.</div>
          </div>
        ) : (
          groups.map((g) => (
            <div key={g.day}>
              <div className="sticky top-12 z-10 flex items-center justify-between border-b border-line bg-ink-1/95 px-3 py-1.5 backdrop-blur">
                <span className="label">{g.day}</span>
                <span className="font-mono text-[10px] text-mist-dim">{g.items.length} {g.items.length === 1 ? "event" : "events"}</span>
              </div>
              <AnimatePresence initial={false}>
                {g.items.map((e) => (
                  <motion.div key={e.id} layout={!reducedMotion} initial={reducedMotion ? false : { opacity: 0 }} animate={{ opacity: 1 }} exit={reducedMotion ? undefined : { opacity: 0 }} transition={{ duration: 0.18 }}>
                    <EventRow e={e} onInspect={setInspect} />
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>
          ))
        )}
        {limit && filtered.length > limit && (
          <a href={wsHref('timeline')} className="flex items-center justify-between px-3 py-2.5 text-[12px] text-mist hover:bg-white/[0.02] hover:text-bone">
            <span>{filtered.length - limit} more events</span>
            <span className="text-mem">Open timeline →</span>
          </a>
        )}
      </div>
      {isDemo && <div className="mt-2 flex items-center gap-2 font-mono text-[10.5px] text-mist-dim"><Tag tone="mint">sample</Tag> Events from Terminal, Brave, GitHub, Active Window and Calendar are illustrative; those connectors are not built.</div>}
      <EventInspector event={inspect} onClose={() => setInspect(null)} />
    </div>
  )
}
