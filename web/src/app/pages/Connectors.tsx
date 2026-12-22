import { useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import { ArrowRight, Pause, Play, Plug, RefreshCw, X } from 'lucide-react'
import { DemoBadge, PageHeader, SOURCE_NAME, SourceIcon, StatusPill, Tag, cx } from '../../components/ui'
import { CONNECTORS, REPORT_STATUS_LABEL, connectorById, type ConnectorSpec } from '../../lib/connectors'
import { clock, relative } from '../../lib/format'
import { takeFocus, wsHref } from '../../lib/router'
import { useStore } from '../../lib/store'
import type { ConnectorId, MemoryEvent } from '../../lib/types'
import { ActivityFeed } from '../ActivityFeed'
import { EventInspector } from '../EventInspector'

const SECTIONS = ['Overview', 'Events captured', 'Memory connections', 'Permissions', 'Privacy', 'Status', 'Controls'] as const

function Detail({ spec, onClose }: { spec: ConnectorSpec; onClose: () => void }) {
  const { connectorStatus, connectorPaused, toggleConnector, isDemo, backend, checkBackend, liveConnectorsReported } = useStore()
  const st = connectorStatus(spec.id)
  const paused = connectorPaused[spec.id]
  const [tab, setTab] = useState<(typeof SECTIONS)[number]>('Overview')

  return (
    <div className="flex h-full min-w-0 flex-col rounded-md border border-line-strong bg-ink-1">
      <div className="flex items-start gap-3 border-b border-line px-5 py-4">
        <span className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded border', spec.report === 'not-in-report' ? 'border-dashed border-line-strong' : 'border-line-strong')}>
          <SourceIcon source={spec.id} size={19} className="text-bone" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[18px] text-bone">{spec.name}</h2>
            <StatusPill status={st.status} paused={paused} />
            <Tag tone={spec.report === 'built' || spec.report === 'real' ? 'mem' : spec.report === 'scripted' ? 'mint' : 'default'}>{REPORT_STATUS_LABEL[spec.report]}{spec.runs === 'mac' ? ' · Mac only' : ''}</Tag>
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-mist">
            {spec.category} · {spec.mechanism}
          </div>
        </div>
        <button className="btn-quiet px-1.5" onClick={onClose} aria-label="Close details">
          <X size={15} />
        </button>
      </div>
      <div className="flex flex-wrap gap-x-1 border-b border-line px-3" role="tablist" aria-label={`${spec.name} details`}>
        {SECTIONS.map((s) => (
          <button key={s} role="tab" aria-selected={tab === s} onClick={() => setTab(s)} className={cx('relative whitespace-nowrap px-2.5 py-2.5 text-[12.5px]', tab === s ? 'text-bone' : 'text-mist hover:text-bone')}>
            {s}
            {tab === s && <span className="absolute inset-x-2 bottom-0 h-px bg-mem" />}
          </button>
        ))}
      </div>
      <div className="flex-1 overflow-y-auto px-5 py-5 text-[13.5px] scroll-thin" role="tabpanel">
        {tab === 'Overview' && (
          <div className="flex flex-col gap-4">
            <p className="font-display text-[24px] leading-snug text-bone">{spec.purpose}</p>
            <p className="text-bone-dim">Observes: {spec.observes.toLowerCase()}.</p>
            <div className="rounded-sm border border-line bg-ink-0 px-3.5 py-3 text-[12.5px] text-mist">
              <span className="label mb-1 block">In the project report</span>
              {spec.reportNote}
            </div>
          </div>
        )}
        {tab === 'Events captured' && (
          <ul className="flex flex-col">
            {spec.events.map((e) => (
              <li key={e.type} className="grid grid-cols-[170px_1fr] gap-3 border-b border-line py-2.5 last:border-0">
                <span className="font-mono text-[12px] text-mem">{e.type}</span>
                <span className="text-bone-dim">{e.description}</span>
              </li>
            ))}
          </ul>
        )}
        {tab === 'Memory connections' && (
          <ul className="flex flex-col gap-2.5">
            {spec.memory.map((m) => (
              <li key={m} className="flex gap-2.5 text-bone-dim">
                <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-mem" />
                {m}
              </li>
            ))}
          </ul>
        )}
        {tab === 'Permissions' && (
          <div className="flex flex-col gap-4">
            <ul className="flex flex-col gap-2">
              {spec.permissions.map((p) => (
                <li key={p} className="flex gap-2.5 text-bone-dim">
                  <span className="mt-[9px] h-px w-2 shrink-0 bg-mist" />
                  {p}
                </li>
              ))}
            </ul>
            <p className="text-[12.5px] text-mist">A web page cannot grant these permissions or observe local applications by itself. They are granted to the connector or local agent that runs on your machine.</p>
          </div>
        )}
        {tab === 'Privacy' && (
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <div className="label mb-2 text-mem">Collected</div>
              <ul className="flex flex-col gap-1.5 text-bone-dim">
                {spec.collected.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
            <div>
              <div className="label mb-2">Excluded</div>
              <ul className="flex flex-col gap-1.5 text-mist">
                {spec.excluded.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
            <div className="sm:col-span-2 border-t border-line pt-3 text-[12.5px] text-mist">
              <span className="label mr-2">Stored</span>
              {spec.storage}
            </div>
          </div>
        )}
        {tab === 'Status' && (
          <dl className="flex flex-col">
            {[
              ['Connection', <StatusPill key="s" status={st.status} paused={paused} />],
              ['Last event', st.lastEvent ? `${clock(st.lastEvent)} · ${relative(st.lastEvent)}${isDemo ? ' (sample)' : ''}` : 'None received'],
              ['Events', st.count != null ? `${st.count}${isDemo ? ' sample events in the demo set' : ''}` : 'Not reported'],
              ['Errors', st.error ?? 'None reported'],
              ['Source of status', isDemo ? 'Demo mode: no connector is running' : liveConnectorsReported ? 'Backend GET /connectors' : 'The backend does not report connector status (no endpoint in the report’s API), so this connector is never shown as connected.'],
            ].map(([k, v]) => (
              <div key={k as string} className="grid grid-cols-[130px_1fr] gap-3 border-b border-line py-2.5 last:border-0">
                <dt className="label pt-0.5">{k}</dt>
                <dd className="text-bone-dim">{v}</dd>
              </div>
            ))}
          </dl>
        )}
        {tab === 'Controls' && (
          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap gap-2">
              {st.status === 'connected' || st.status === 'demo' ? (
                <button className="btn-ghost" onClick={() => toggleConnector(spec.id)}>
                  {paused ? <Play size={14} /> : <Pause size={14} />} {paused ? 'Resume' : 'Pause'}
                </button>
              ) : null}
              {!isDemo && (
                <button className="btn-ghost" onClick={checkBackend} disabled={backend.state === 'checking'}>
                  <RefreshCw size={14} className={backend.state === 'checking' ? 'animate-spin' : ''} /> Check again
                </button>
              )}
              {isDemo && (
                <a className="btn-quiet" href={wsHref('settings')}>
                  Connect a backend <ArrowRight size={13} />
                </a>
              )}
            </div>
            {isDemo && <p className="text-[12.5px] text-mist">In demo mode, pausing only dims this source’s sample events. It does not stop anything on your computer, because nothing is running.</p>}
            <div>
              <div className="label mb-2">To activate</div>
              <ol className="flex flex-col gap-2">
                {spec.activation.map((a, i) => (
                  <li key={a} className="grid grid-cols-[22px_1fr] gap-2 text-bone-dim">
                    <span className="font-mono text-[11px] text-mem">{i + 1}</span>
                    {a}
                  </li>
                ))}
              </ol>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** The illustrative cross-connector workflow, drawn from the sample events. */
function Convergence({ onInspect }: { onInspect: (e: MemoryEvent) => void }) {
  const { data, isDemo, reducedMotion } = useStore()
  const flow = useMemo(() => {
    const pick = (src: string, type?: string, n = 0) => data.events.filter((e) => e.source === src && (!type || e.type === type))[n]
    return [pick('terminal', 'command_finished'), pick('vscode', 'test_run'), pick('chrome', 'tab_opened', 1), pick('brave'), pick('filesystem', 'modified', 1), pick('git', 'commit_created'), pick('github')].filter(Boolean) as MemoryEvent[]
  }, [data.events])
  const context = useMemo(() => data.events.filter((e) => e.episodeId === 'ep-001' && (e.source === 'active_window' || e.source === 'calendar')), [data.events])
  const [hover, setHover] = useState<string | null>(null)

  if (!isDemo || !flow.length) {
    return <p className="rounded-md border border-dashed border-line-strong px-4 py-5 text-[13px] text-mist">The cross-connector view is built from retrieved events. The connected backend exposes no event stream, so there is nothing to draw yet.</p>
  }

  return (
    <div className="overflow-hidden rounded-md border border-line bg-ink-1">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5">
        <DemoBadge>Illustrative scenario</DemoBadge>
        <span className="text-[12.5px] text-mist">How sources converge into one episode. Not a claim that every connector exists or that these events always occur.</span>
      </div>
      <div className="overflow-x-auto px-4 py-6 scroll-thin">
        <div className="relative min-w-[880px]">
          {/* context band */}
          <div className="mb-5 flex items-center gap-3">
            <span className="label w-[90px] shrink-0">Context</span>
            <div className="flex flex-1 flex-wrap gap-2">
              {context.map((e) => (
                <button key={e.id} onClick={() => onInspect(e)} className="inline-flex items-center gap-2 rounded-sm border border-dashed border-line-strong px-2 py-1 text-[11.5px] text-mist hover:text-bone">
                  <SourceIcon source={e.source} size={12} /> {clock(e.timestamp)} · {e.summary}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-stretch">
            <span className="label w-[90px] shrink-0 self-center">Workflow</span>
            <ol className="flex flex-1 items-stretch">
              {flow.map((e, i) => (
                <li key={e.id} className="flex flex-1 items-center">
                  <motion.button
                    initial={reducedMotion ? false : { opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: i * 0.08 }}
                    onClick={() => onInspect(e)}
                    onMouseEnter={() => setHover(e.id)}
                    onMouseLeave={() => setHover(null)}
                    className={cx('flex w-full flex-col gap-1.5 rounded-sm border px-2.5 py-2 text-left transition-colors', hover === e.id ? 'border-mem/50 bg-mem-soft' : connectorById[e.source as ConnectorId]?.report === 'not-in-report' ? 'border-dashed border-line-strong bg-ink-0' : 'border-line-strong bg-ink-0')}
                  >
                    <span className="flex items-center gap-1.5 font-mono text-[10px] text-mist">
                      <SourceIcon source={e.source} size={12} className="text-bone-dim" /> {SOURCE_NAME[e.source]}
                    </span>
                    <span className="text-[12px] leading-snug text-bone">{e.summary}</span>
                    <span className="font-mono text-[10px] text-mist-dim">{clock(e.timestamp)}</span>
                  </motion.button>
                  {i < flow.length - 1 && <span className="px-1 font-mono text-[11px] text-mist-faint">→</span>}
                </li>
              ))}
            </ol>
          </div>
          <div className="mt-5 flex items-center gap-3">
            <span className="label w-[90px] shrink-0">Episode</span>
            <div className="flex-1 rounded-sm border border-mem/30 bg-mem-soft/40 px-3 py-2 text-[12.5px] text-bone">
              <span className="mr-2 font-mono text-[11px] text-mem">ep-001</span>
              Implement JWT authentication · problem: tests failed · resolved in database.py · committed a1f9c3e · PR #14
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export function ConnectorsPage() {
  const { connectorStatus, connectorPaused, toggleConnector, isDemo, backend } = useStore()
  const [open, setOpen] = useState<ConnectorId | null>(() => (takeFocus('connectors') as ConnectorId | null) ?? null)
  const [inspect, setInspect] = useState<MemoryEvent | null>(null)
  const categories = Array.from(new Set(CONNECTORS.map((c) => c.category)))
  const spec = open ? connectorById[open] : null

  return (
    <div className="flex flex-col gap-10">
      <PageHeader eyebrow="Connectors & integrations" title="Where your memory comes from" aside={isDemo ? <DemoBadge /> : <span className="font-mono text-[11px] text-mist">backend {backend.state}</span>}>
        Nine sources feed one normalised event stream. All nine are built in the GraphMemOS app; GitHub, Active Window and Calendar run on the Mac install only. A connector is shown as Connected only when a backend confirms it.
      </PageHeader>

      <div className={cx('grid gap-6', spec && 'xl:grid-cols-[1fr_520px]')}>
        <div className="flex min-w-0 flex-col gap-8">
          {categories.map((cat) => (
            <section key={cat}>
              <h2 className="label mb-2">{cat}</h2>
              <div className="overflow-hidden rounded-md border border-line">
                {CONNECTORS.filter((c) => c.category === cat).map((c) => {
                  const st = connectorStatus(c.id)
                  const paused = connectorPaused[c.id]
                  return (
                    <div key={c.id} className={cx('grid grid-cols-[36px_1fr_auto] items-center gap-3 border-b border-line px-4 py-3 last:border-0 md:grid-cols-[36px_1.2fr_1fr_auto]', open === c.id && 'bg-white/[0.03]')}>
                      <span className={cx('flex h-9 w-9 items-center justify-center rounded border', c.report === 'not-in-report' ? 'border-dashed border-line-strong text-mist' : 'border-line-strong text-bone')}>
                        <SourceIcon source={c.id} size={17} />
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] text-bone">{c.name}</span>
                          <StatusPill status={st.status} paused={paused} />
                        </div>
                        <div className="mt-0.5 truncate text-[12px] text-mist">{c.observes}</div>
                      </div>
                      <div className="hidden min-w-0 font-mono text-[11px] text-mist md:block">
                        <div>{st.lastEvent ? `last ${clock(st.lastEvent)} · ${relative(st.lastEvent)}` : 'no events received'}</div>
                        <div className="text-mist-dim">
                          {st.count != null ? `${st.count} events${isDemo ? ' · sample' : ''}` : 'count not reported'} · {REPORT_STATUS_LABEL[c.report].toLowerCase()}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {(st.status === 'demo' || st.status === 'connected') && (
                          <button className="btn-quiet hidden px-2 sm:inline-flex" onClick={() => toggleConnector(c.id)} aria-label={`${paused ? 'Resume' : 'Pause'} ${c.name}`}>
                            {paused ? <Play size={13} /> : <Pause size={13} />}
                          </button>
                        )}
                        <button className={cx('btn-ghost py-1.5 text-[12px]', open === c.id && 'border-mem/40 text-mem')} onClick={() => setOpen(open === c.id ? null : c.id)} aria-expanded={open === c.id}>
                          {st.status === 'disconnected' ? (
                            <>
                              <Plug size={13} /> Connect
                            </>
                          ) : (
                            'Details'
                          )}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
        {spec && (
          <div className="min-w-0 xl:sticky xl:top-20 xl:h-[calc(100vh-110px)]">
            <Detail key={spec.id} spec={spec} onClose={() => setOpen(null)} />
          </div>
        )}
      </div>

      <section>
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="label text-bone-dim">How the sources work together</h2>
          <span className="font-mono text-[10.5px] text-mist-dim">click any event to inspect it</span>
        </div>
        <Convergence onInspect={setInspect} />
      </section>

      <section>
        <h2 className="label mb-3 text-bone-dim">Unified activity feed</h2>
        <ActivityFeed variant="full" />
      </section>

      <section className="rounded-md border border-line bg-ink-1 p-5">
        <h2 className="label mb-3">Normalised event schema</h2>
        <p className="max-w-[72ch] text-[13px] text-bone-dim">Each connector maps its activity to one shape before it reaches the event bus: id, source, type, timestamp, project, artifact, optional title and position, and a safe attributes map. Duplicates are dropped by a hash of source, type, artifact and the timestamp rounded to the second; secrets are scrubbed before storage. Source-specific details stay in attributes rather than becoming new top-level fields.</p>
        <div className="mt-4 flex flex-wrap gap-1.5 font-mono text-[11px]">
          {['id', 'source', 'type', 'timestamp', 'project', 'artifact', 'title?', 'line?', 'column?', 'attributes{}', 'episode_id?'].map((f) => (
            <span key={f} className="rounded-sm border border-line px-1.5 py-0.5 text-mist">
              {f}
            </span>
          ))}
        </div>
      </section>
      <EventInspector event={inspect} onClose={() => setInspect(null)} />
    </div>
  )
}
