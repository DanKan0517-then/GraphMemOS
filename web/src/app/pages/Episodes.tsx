import { useEffect, useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import { ArrowRight, FileCode2, GitCommitHorizontal, Globe, Network, Search } from 'lucide-react'
import { DemoBadge, Empty, PageHeader, SOURCE_NAME, SourceIcon, Tag, cx } from '../../components/ui'
import { basename, clock, clockSec, dayLabel, duration, shortPath } from '../../lib/format'
import { focusOn, takeFocus, wsHref } from '../../lib/router'
import { useStore } from '../../lib/store'
import type { MemoryEvent } from '../../lib/types'
import { ActivityFeed } from '../ActivityFeed'
import { EventInspector } from '../EventInspector'

export function TimelinePage() {
  const { isDemo } = useStore()
  return (
    <div className="flex flex-col gap-6">
      <PageHeader eyebrow="Memory timeline" title="Every event, in order" aside={isDemo ? <DemoBadge /> : null}>
        The normalised event stream from all sources. Filter by time, source, project or type, and open any event to see the exact record that was stored.
      </PageHeader>
      <ActivityFeed variant="full" />
    </div>
  )
}

const PHASE = [
  ['goal', 'Goal', 'What you were trying to accomplish', 'text-bone'],
  ['problem', 'Problem', 'What went wrong or blocked progress', 'text-rust'],
  ['resolution', 'Resolution', 'How the problem was addressed', 'text-mem'],
  ['result', 'Result', 'What happened afterward', 'text-amber'],
] as const

export function EpisodesPage() {
  const { data, isDemo, live, loadLive, reducedMotion } = useStore()
  const sorted = useMemo(() => [...data.episodes].sort((a, b) => b.start.localeCompare(a.start)), [data.episodes])
  const [selectedId, setSelectedId] = useState<string | null>(() => takeFocus('episodes') ?? sorted[0]?.id ?? null)
  const [q, setQ] = useState('')
  const [inspect, setInspect] = useState<MemoryEvent | null>(null)

  useEffect(() => {
    if (!selectedId && sorted[0]) setSelectedId(sorted[0].id)
  }, [sorted, selectedId])

  const list = sorted.filter((ep) => !q || [ep.goal, ep.problem, ep.resolution, ep.result, ep.id].some((s) => s?.toLowerCase().includes(q.toLowerCase())))
  const ep = data.episodes.find((e) => e.id === selectedId) ?? null
  const evs = ep ? data.events.filter((e) => e.episodeId === ep.id).sort((a, b) => a.timestamp.localeCompare(b.timestamp)) : []
  const files = Array.from(new Set(evs.filter((e) => e.artifact && !/^https?:/.test(e.artifact) && /\.\w+$/.test(e.artifact)).map((e) => e.artifact!)))
  const docs = Array.from(new Map(evs.filter((e) => e.artifact && /^https?:/.test(e.artifact) && e.source !== 'github').map((e) => [e.artifact!, e])).values())
  const commits = evs.filter((e) => e.type === 'commit_created' || e.type === 'pull_request_opened')
  const phaseOf = (e: MemoryEvent) => {
    if (!ep) return null
    if (e.type === 'test_run' && e.attributes.outcome === 'failed') return 'problem'
    if (e.type === 'command_finished' && e.attributes.exit_code === 1) return 'problem'
    if (e.type === 'commit_created' || (e.type === 'test_run' && e.attributes.outcome === 'passed')) return 'result'
    const fail = evs.find((x) => x.type === 'test_run' && x.attributes.outcome === 'failed')
    const pass = evs.find((x) => x.type === 'test_run' && x.attributes.outcome === 'passed')
    if (fail && pass && e.timestamp > fail.timestamp && e.timestamp < pass.timestamp) return 'resolution'
    return null
  }

  if (!data.episodes.length) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader eyebrow="Episodic memory" title="Episodes" />
        <Empty title="No episodes yet" body={live.error ? `GET /episodes failed: ${live.error}` : 'The backend returned no episodes. Run POST /run-demo-session on the backend, or capture a session, then reload.'} action={!isDemo ? <button className="btn-ghost" onClick={loadLive}>Reload episodes</button> : undefined} />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader eyebrow="Episodic memory" title="The story of each session" aside={isDemo ? <DemoBadge /> : <span className="font-mono text-[11px] text-mist">from GET /episodes</span>}>
        Related events grouped into episodes, each with a goal, problem, resolution and result inferred from the evidence beneath it.
      </PageHeader>

      <div className="grid gap-6 lg:grid-cols-[300px_1fr]">
        <div className="flex min-w-0 flex-col gap-3">
          <label className="relative flex items-center">
            <Search size={13} className="pointer-events-none absolute left-2.5 text-mist" />
            <input id="episode-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search episodes" aria-label="Search episodes" className="field py-1.5 pl-8 text-[12.5px]" />
          </label>
          <ul className="overflow-hidden rounded-md border border-line" role="listbox" aria-label="Episodes">
            {list.map((x) => (
              <li key={x.id} role="option" aria-selected={x.id === selectedId}>
                <button onClick={() => setSelectedId(x.id)} className={cx('relative flex w-full flex-col gap-1 border-b border-line px-3.5 py-3 text-left last:border-0', x.id === selectedId ? 'bg-white/[0.04]' : 'hover:bg-white/[0.02]')}>
                  {x.id === selectedId && <span className="absolute bottom-0 left-0 top-0 w-px bg-mem" />}
                  <span className="flex items-center gap-2 font-mono text-[10.5px] text-mist">
                    {x.id} · {dayLabel(x.start)} {clock(x.start)}
                    {x.inProgress && <Tag tone="amber">open</Tag>}
                  </span>
                  <span className="text-[13.5px] text-bone">{x.goal ?? 'Untitled episode'}</span>
                  {x.problem && <span className="truncate text-[12px] text-rust/80">{x.problem}</span>}
                </button>
              </li>
            ))}
            {!list.length && <li className="px-3 py-4 text-[13px] text-mist">No episodes match “{q}”.</li>}
          </ul>
        </div>

        {ep && (
          <motion.article key={ep.id} initial={reducedMotion ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }} className="min-w-0">
            <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-mist">
              <span className="text-mem">{ep.id}</span>
              <span>
                {dayLabel(ep.start)} · {clock(ep.start)} → {clock(ep.end)} · {duration(ep.start, ep.end)}
              </span>
              {ep.project && <span>project {ep.project}</span>}
              <span>{ep.eventIds.length || evs.length} {(ep.eventIds.length || evs.length) === 1 ? "event" : "events"}</span>
            </div>
            <h2 className="mt-2 font-display text-[34px] leading-tight text-bone md:text-[40px]">{ep.goal ?? 'Untitled episode'}</h2>

            <div className="mt-6 grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2">
              {PHASE.map(([k, label, hint, tone]) => {
                const v = ep[k]
                return (
                  <div key={k} className="bg-ink-1 p-4">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className={cx('font-mono text-[11px] uppercase tracking-[0.14em]', tone)}>{label}</span>
                      <span className="text-[11px] text-mist-dim">{hint}</span>
                    </div>
                    <p className={cx('mt-2 text-[14.5px]', v ? 'text-bone' : 'text-mist-dim')}>{v ?? 'Nothing recorded. The engine leaves this empty rather than guessing.'}</p>
                  </div>
                )
              })}
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <button className="btn-ghost" onClick={() => focusOn('graph', ep.id)}>
                <Network size={14} /> Highlight in graph
              </button>
              <button className="btn-ghost" onClick={() => focusOn('restore', ep.id)}>
                Preview restore <ArrowRight size={14} />
              </button>
              <a className="btn-quiet" href={wsHref('ask')}>
                Ask about it
              </a>
            </div>

            <div className="mt-8 grid gap-8 xl:grid-cols-[1fr_280px]">
              <section className="min-w-0">
                <h3 className="label mb-3">Evidence · sequence of events</h3>
                {evs.length ? (
                  <ol className="relative">
                    <span className="absolute bottom-3 left-[83px] top-3 w-px bg-line-strong" aria-hidden />
                    {evs.map((e) => {
                      const ph = phaseOf(e)
                      return (
                        <li key={e.id}>
                          <button onClick={() => setInspect(e)} className="group grid w-full grid-cols-[64px_40px_1fr] items-start gap-0 py-1.5 text-left">
                            <span className="pt-1 font-mono text-[11px] tabular-nums text-mist">{clockSec(e.timestamp).slice(0, 5)}</span>
                            <span className="relative z-10 flex justify-center pt-0.5">
                              <span className={cx('flex h-[22px] w-[22px] items-center justify-center rounded-full border bg-ink-0', ph === 'problem' ? 'border-rust/60 text-rust' : ph === 'resolution' ? 'border-mem/60 text-mem' : ph === 'result' ? 'border-amber/60 text-amber' : 'border-line-strong text-mist')}>
                                <SourceIcon source={e.source} size={11} />
                              </span>
                            </span>
                            <span className="min-w-0 rounded px-2 py-1 group-hover:bg-white/[0.03]">
                              <span className="block text-[13px] text-bone">{e.summary}</span>
                              <span className="font-mono text-[10.5px] text-mist-dim">
                                {SOURCE_NAME[e.source]} · {e.type}
                                {ph && <span className={cx('ml-2', ph === 'problem' ? 'text-rust' : ph === 'resolution' ? 'text-mem' : 'text-amber')}>→ {ph}</span>}
                              </span>
                            </span>
                          </button>
                        </li>
                      )
                    })}
                  </ol>
                ) : (
                  <p className="rounded-md border border-dashed border-line-strong p-4 text-[13px] text-mist">{isDemo ? 'No events.' : 'GET /episodes does not include the underlying events. An events endpoint is needed to show them.'}</p>
                )}
              </section>
              <aside className="flex min-w-0 flex-col gap-6">
                <div>
                  <h3 className="label mb-2">Files</h3>
                  {(files.length ? files : ep.snapshot?.file ? [ep.snapshot.file] : []).map((f) => (
                    <div key={f} className="flex items-center gap-2 border-b border-line py-1.5 font-mono text-[12px] text-bone-dim">
                      <FileCode2 size={13} className="shrink-0 text-mint" />
                      <span className="truncate" title={f}>
                        {shortPath(f).replace(/^~\/[^/]+\//, '')}
                      </span>
                    </div>
                  ))}
                  {!files.length && !ep.snapshot?.file && <p className="text-[12.5px] text-mist">None recorded</p>}
                </div>
                <div>
                  <h3 className="label mb-2">Documentation</h3>
                  {(docs.length ? docs.map((d) => ({ title: d.title ?? d.artifact!, url: d.artifact!, src: d.source })) : (ep.snapshot?.tabs ?? []).map((t) => ({ title: t.title, url: t.url, src: 'chrome' as const }))).map((d) => (
                    <a key={d.url} href={d.url} target="_blank" rel="noreferrer" className="flex items-start gap-2 border-b border-line py-1.5 text-[12.5px] text-bone-dim hover:text-bone">
                      <Globe size={13} className="mt-0.5 shrink-0 text-mist" />
                      <span className="min-w-0">
                        <span className="block">{d.title}</span>
                        <span className="font-mono text-[10px] text-mist-dim">
                          {new URL(d.url).hostname} · {SOURCE_NAME[d.src]}
                        </span>
                      </span>
                    </a>
                  ))}
                  {!docs.length && !ep.snapshot?.tabs.length && <p className="text-[12.5px] text-mist">None recorded</p>}
                </div>
                <div>
                  <h3 className="label mb-2">Commits and pull requests</h3>
                  {commits.length ? (
                    commits.map((c) => (
                      <div key={c.id} className="flex items-start gap-2 border-b border-line py-1.5 text-[12.5px] text-bone-dim">
                        <GitCommitHorizontal size={13} className="mt-0.5 shrink-0 text-amber" />
                        <span className="min-w-0">
                          <span className="block">{c.summary}</span>
                          <span className="font-mono text-[10px] text-mist-dim">
                            {SOURCE_NAME[c.source]} · {clock(c.timestamp)}
                          </span>
                        </span>
                      </div>
                    ))
                  ) : (
                    <p className="text-[12.5px] text-mist">None recorded</p>
                  )}
                </div>
                {ep.snapshot && (
                  <div className="font-mono text-[11px] text-mist">
                    snapshot · {ep.snapshot.file ? `${basename(ep.snapshot.file)}:${ep.snapshot.line}:${ep.snapshot.column}` : 'no file'} · {ep.snapshot.branch ?? 'no branch'}
                  </div>
                )}
              </aside>
            </div>
          </motion.article>
        )}
      </div>
      <EventInspector event={inspect} onClose={() => setInspect(null)} />
    </div>
  )
}
