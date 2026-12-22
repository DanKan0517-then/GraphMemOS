import { useMemo } from 'react'
import { ArrowRight, FileCode2, GitBranch, Globe, MessageSquareText, ShieldCheck } from 'lucide-react'
import { GraphCanvas } from '../../components/GraphCanvas'
import { DemoBadge, Empty, PageHeader, SourceIcon, StatusPill, Tag, cx } from '../../components/ui'
import { CONNECTORS } from '../../lib/connectors'
import { basename, clock, dayLabel, duration, relative, shortPath } from '../../lib/format'
import { focusOn, navigate, wsHref } from '../../lib/router'
import { useStore } from '../../lib/store'
import { ActivityFeed } from '../ActivityFeed'
import { CaptureToggle } from '../Shell'

function Panel({ title, action, children, className }: { title: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cx('min-w-0', className)}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="label text-bone-dim">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

/** Events per hour across the days that have activity, with episode spans underneath. */
function FormationChart() {
  const { data } = useStore()
  const { bins, start, hours, spans } = useMemo(() => {
    if (!data.events.length) return { bins: [] as number[], start: 0, hours: 0, spans: [] as { id: string; a: number; b: number; open: boolean }[] }
    const times = data.events.map((e) => new Date(e.timestamp).getTime())
    const s = new Date(Math.min(...times))
    s.setMinutes(0, 0, 0)
    s.setHours(s.getHours() - 1)
    const end = Math.max(...times) + 3_600_000
    const h = Math.ceil((end - s.getTime()) / 3_600_000)
    const b = new Array(h).fill(0)
    times.forEach((t) => b[Math.floor((t - s.getTime()) / 3_600_000)]++)
    const sp = data.episodes.map((ep) => ({ id: ep.id, a: (new Date(ep.start).getTime() - s.getTime()) / 3_600_000, b: (new Date(ep.end).getTime() - s.getTime()) / 3_600_000, open: ep.inProgress }))
    return { bins: b, start: s.getTime(), hours: h, spans: sp }
  }, [data])
  if (!bins.length) return <div className="rounded-md border border-dashed border-line-strong p-6 text-[13px] text-mist">No events to chart.</div>
  const W = 640
  const H = 120
  const max = Math.max(...bins)
  const bw = W / hours
  const tickEvery = hours > 30 ? 6 : 3
  return (
    <div className="overflow-x-auto rounded-md border border-line bg-ink-1 p-4 scroll-thin">
      <svg viewBox={`0 0 ${W} ${H + 46}`} className="w-full min-w-[520px]" role="img" aria-label="Events per hour and the episodes they formed">
        {[0.5, 1].map((f) => (
          <line key={f} x1={0} x2={W} y1={H - f * (H - 10)} y2={H - f * (H - 10)} stroke="rgba(160,174,192,0.08)" />
        ))}
        <text x={0} y={8} fontSize={9} fill="#5E6672" fontFamily="'Geist Mono', monospace">
          {max} events/h
        </text>
        {bins.map((v, i) =>
          v ? <rect key={i} x={i * bw + 1} y={H - (v / max) * (H - 10)} width={Math.max(1, bw - 2)} height={(v / max) * (H - 10)} fill="#63F5A6" opacity={0.85} rx={1} /> : <rect key={i} x={i * bw + 1} y={H - 1} width={Math.max(1, bw - 2)} height={1} fill="rgba(160,174,192,0.15)" />,
        )}
        <line x1={0} x2={W} y1={H + 0.5} y2={H + 0.5} stroke="rgba(160,174,192,0.25)" />
        {spans.map((s) => (
          <g key={s.id}>
            <rect x={s.a * bw} y={H + 8} width={Math.max(3, (s.b - s.a) * bw)} height={6} rx={1} fill={s.open ? '#E9B460' : '#8FE3D6'} opacity={0.75} />
            <text x={s.a * bw} y={H + 26} fontSize={9} fill="#8A93A0" fontFamily="'Geist Mono', monospace">
              {s.id}
            </text>
          </g>
        ))}
        {bins.map((_, i) =>
          i % tickEvery === 0 ? (
            <text key={i} x={i * bw} y={H + 42} fontSize={9} fill="#5E6672" fontFamily="'Geist Mono', monospace">
              {new Date(start + i * 3_600_000).toLocaleTimeString(undefined, { hour: '2-digit' })}
            </text>
          ) : null,
        )}
      </svg>
    </div>
  )
}

export function Overview() {
  const store = useStore()
  const { data, isDemo, connectorStatus, connectorPaused, askHistory, capturePaused, reducedMotion, live } = store
  const episodes = useMemo(() => [...data.episodes].sort((a, b) => b.end.localeCompare(a.end)), [data.episodes])
  const latest = episodes[0]
  const files = useMemo(() => {
    const m = new Map<string, { path: string; t: string; line: number | null; source: string }>()
    for (const e of [...data.events].sort((a, b) => a.timestamp.localeCompare(b.timestamp))) {
      if (!e.artifact || /^https?:/.test(e.artifact) || !/\.\w+$/.test(e.artifact)) continue
      m.set(e.artifact, { path: e.artifact, t: e.timestamp, line: e.line ?? m.get(e.artifact)?.line ?? null, source: e.source })
    }
    return [...m.values()].sort((a, b) => b.t.localeCompare(a.t)).slice(0, 5)
  }, [data.events])

  return (
    <div className="flex flex-col gap-10">
      <PageHeader eyebrow="Overview" title={latest ? <>Where you left off</> : 'Your memory'} aside={isDemo ? <DemoBadge /> : null}>
        {latest ? 'The latest episode, what each source has captured, and how events turned into memory.' : 'Nothing has been remembered yet.'}
      </PageHeader>

      {latest ? (
        <section className="grid gap-px overflow-hidden rounded-md border border-line bg-line lg:grid-cols-[1.4fr_1fr]">
          <div className="flex flex-col gap-4 bg-ink-1 p-5 md:p-6">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-mono text-[11px] text-mem">{latest.id}</span>
              <span className="font-mono text-[11px] text-mist">
                {dayLabel(latest.start)} · {clock(latest.start)}–{clock(latest.end)} · {duration(latest.start, latest.end)}
              </span>
              {latest.inProgress && <Tag tone="amber">in progress</Tag>}
            </div>
            <h2 className="font-display text-[32px] leading-tight text-bone md:text-[38px]">{latest.goal ?? 'Untitled episode'}</h2>
            <div className="grid gap-4 text-[13px] sm:grid-cols-3">
              {(
                [
                  ['Problem', latest.problem, 'text-rust'],
                  ['Resolution', latest.resolution, 'text-mem'],
                  ['Result', latest.result, 'text-amber'],
                ] as const
              ).map(([k, v, c]) => (
                <div key={k}>
                  <div className={cx('label', c)}>{k}</div>
                  <div className={cx('mt-1', v ? 'text-bone-dim' : 'text-mist-dim')}>{v ?? 'None recorded'}</div>
                </div>
              ))}
            </div>
            <div className="mt-auto flex flex-wrap gap-2 pt-2">
              <button className="btn-primary" onClick={() => focusOn('restore', latest.id)}>
                Preview restore <ArrowRight size={14} />
              </button>
              <button className="btn-ghost" onClick={() => focusOn('episodes', latest.id)}>
                Open episode
              </button>
            </div>
          </div>
          <div className="flex flex-col bg-ink-0 p-5">
            <div className="label mb-3">Snapshot</div>
            {latest.snapshot ? (
              <ul className="flex flex-col text-[13px]">
                {latest.snapshot.file && (
                  <li className="flex items-center gap-2.5 border-b border-line py-2">
                    <FileCode2 size={14} className="text-mint" />
                    <span className="min-w-0 truncate font-mono text-[12px] text-bone">
                      {basename(latest.snapshot.file)}
                      {latest.snapshot.line && <span className="text-mist">:{latest.snapshot.line}:{latest.snapshot.column}</span>}
                    </span>
                  </li>
                )}
                {latest.snapshot.tabs.map((t) => (
                  <li key={t.url} className="flex items-center gap-2.5 border-b border-line py-2">
                    <Globe size={14} className="text-mist" />
                    <span className="truncate text-bone-dim">{t.title}</span>
                  </li>
                ))}
                {latest.snapshot.branch && (
                  <li className="flex items-center gap-2.5 border-b border-line py-2">
                    <GitBranch size={14} className="text-amber" />
                    <span className="font-mono text-[12px] text-bone-dim">{latest.snapshot.branch}</span>
                  </li>
                )}
                {latest.snapshot.cwd && <li className="py-2 font-mono text-[11.5px] text-mist">cwd {shortPath(latest.snapshot.cwd)}</li>}
              </ul>
            ) : (
              <p className="text-[13px] text-mist">This episode has no stored snapshot.</p>
            )}
          </div>
        </section>
      ) : (
        <Empty title={isDemo ? 'No episodes' : 'No episodes from the backend yet'} body={live.error ? `GET /episodes failed: ${live.error}` : 'Run the demo session on the backend (POST /run-demo-session) or start capturing activity.'} action={<a className="btn-ghost" href={wsHref('settings')}>Open settings</a>} />
      )}

      <Panel
        title="Sources"
        action={
          <a href={wsHref('connectors')} className="font-mono text-[11px] text-mist hover:text-bone">
            Manage →
          </a>
        }
      >
        <div className="flex flex-wrap gap-2">
          {CONNECTORS.map((c) => {
            const s = connectorStatus(c.id)
            return (
              <button key={c.id} onClick={() => focusOn('connectors', c.id)} className="group inline-flex items-center gap-2.5 rounded-sm border border-line bg-ink-1 py-1.5 pl-2.5 pr-2 transition-colors hover:border-line-strong">
                <SourceIcon source={c.id} size={14} className="text-bone-dim" />
                <span className="text-[12.5px] text-bone">{c.name}</span>
                {s.count != null && <span className="font-mono text-[10.5px] text-mist-dim">{s.count}</span>}
                <StatusPill status={s.status} paused={connectorPaused[c.id]} />
              </button>
            )
          })}
        </div>
        {isDemo && <p className="mt-2 font-mono text-[10.5px] text-mist-dim">Counts are sample events in the demo dataset, not measured capture.</p>}
      </Panel>

      <div className="grid gap-10 xl:grid-cols-[1.35fr_1fr]">
        <Panel title="Live activity" action={<a href={wsHref('timeline')} className="font-mono text-[11px] text-mist hover:text-bone">Timeline →</a>}>
          <ActivityFeed variant="compact" limit={8} />
        </Panel>
        <div className="flex min-w-0 flex-col gap-10">
          <Panel title="Recent episodes" action={<a href={wsHref('episodes')} className="font-mono text-[11px] text-mist hover:text-bone">All →</a>}>
            <ul className="overflow-hidden rounded-md border border-line">
              {episodes.slice(0, 4).map((ep) => (
                <li key={ep.id}>
                  <button onClick={() => focusOn('episodes', ep.id)} className="flex w-full items-start gap-3 border-b border-line px-3 py-3 text-left last:border-0 hover:bg-white/[0.025]">
                    <span className={cx('mt-1.5 h-2 w-2 shrink-0 rounded-full', ep.inProgress ? 'bg-amber' : ep.problem ? 'bg-mem' : 'bg-mist-dim')} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] text-bone">{ep.goal}</span>
                      <span className="font-mono text-[10.5px] text-mist">
                        {ep.id} · {dayLabel(ep.start)} {clock(ep.start)} · {ep.eventIds.length} {ep.eventIds.length === 1 ? "event" : "events"}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
              {!episodes.length && <li className="px-3 py-4 text-[13px] text-mist">No episodes.</li>}
            </ul>
          </Panel>
          <Panel title="Recently accessed files">
            {files.length ? (
              <ul className="overflow-hidden rounded-md border border-line">
                {files.map((f) => (
                  <li key={f.path} className="flex items-center gap-3 border-b border-line px-3 py-2 last:border-0">
                    <FileCode2 size={14} className="shrink-0 text-mist" />
                    <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-bone">
                      {shortPath(f.path).replace('~/shopapi/', '')}
                      {f.line && <span className="text-mist">:{f.line}</span>}
                    </span>
                    <span className="font-mono text-[10.5px] text-mist-dim">{relative(f.t)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[13px] text-mist">{isDemo ? 'No files.' : 'File activity needs an events endpoint, which the backend does not expose.'}</p>
            )}
          </Panel>
        </div>
      </div>

      <Panel title="Memory formation · events per hour and the episodes they formed">
        <FormationChart />
      </Panel>

      <div className="grid gap-10 lg:grid-cols-2">
        <Panel title="Graph preview" action={<a href={wsHref('graph')} className="font-mono text-[11px] text-mist hover:text-bone">Explore →</a>}>
          <button onClick={() => navigate(wsHref('graph'))} className="relative block h-[300px] w-full overflow-hidden rounded-md border border-line bg-ink-1 text-left" aria-label="Open the knowledge graph">
            <div className="dotgrid absolute inset-0 opacity-30" />
            <div className="pointer-events-none absolute inset-0">
              <GraphCanvas graph={data.graph} interactive={false} edgeLabels="none" reducedMotion={reducedMotion} compact ariaLabel="Graph preview" />
            </div>
            <span className="absolute bottom-2 left-3 font-mono text-[10.5px] text-mist-dim">
              {data.graph.nodes.length} nodes · {data.graph.edges.length} edges
            </span>
          </button>
        </Panel>
        <div className="flex min-w-0 flex-col gap-10">
          <Panel title="Recent questions" action={<a href={wsHref('ask')} className="font-mono text-[11px] text-mist hover:text-bone">Ask →</a>}>
            {askHistory.length ? (
              <ul className="overflow-hidden rounded-md border border-line">
                {askHistory.slice(0, 4).map((a) => (
                  <li key={a.askedAt} className="flex items-center gap-3 border-b border-line px-3 py-2.5 last:border-0">
                    <MessageSquareText size={14} className="shrink-0 text-mist" />
                    <span className="min-w-0 flex-1 truncate text-[13px] text-bone">{a.question}</span>
                    <Tag tone={a.grounded ? 'mem' : 'amber'}>{a.grounded ? `${a.evidence.length} cited` : 'no evidence'}</Tag>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="rounded-md border border-dashed border-line-strong p-4">
                <p className="text-[13px] text-mist">No questions asked in this session yet.</p>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {['What did I work on yesterday?', 'Why did I change database.py?'].map((q) => (
                    <a key={q} href={wsHref('ask')} className="chip">
                      {q}
                    </a>
                  ))}
                </div>
              </div>
            )}
          </Panel>
          <Panel title="Privacy and capture">
            <div className="flex flex-col gap-3 rounded-md border border-line bg-ink-1 p-4">
              <div className="flex flex-wrap items-center gap-3">
                <ShieldCheck size={16} className={capturePaused ? 'text-amber' : 'text-mem'} />
                <span className="text-[13.5px] text-bone">{capturePaused ? 'Capture is paused' : isDemo ? 'Nothing is being captured from this page' : 'Capture state is managed by the backend'}</span>
                <span className="ml-auto">
                  <CaptureToggle />
                </span>
              </div>
              <ul className="grid gap-1.5 font-mono text-[11px] text-mist sm:grid-cols-2">
                <li>Storage · local only</li>
                <li>Microphone · off (push-to-talk)</li>
                <li>Secret filter · before storage</li>
                <li>Raw audio · never stored</li>
              </ul>
            </div>
          </Panel>
        </div>
      </div>
    </div>
  )
}
