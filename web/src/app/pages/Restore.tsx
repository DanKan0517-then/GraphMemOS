import { useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { AlertTriangle, CircleCheck, FileCode2, GitBranch, Globe, History, Info, Loader2, SquareTerminal, X } from 'lucide-react'
import { DemoBadge, Empty, PageHeader, Tag, cx } from '../../components/ui'
import { basename, clock, dayLabel, shortPath } from '../../lib/format'
import { episodeAt, restoreActions } from '../../lib/reasoning'
import { takeFocus } from '../../lib/router'
import { useStore } from '../../lib/store'

type Outcome = { kind: 'dry-run'; actions: string[] } | { kind: 'confirmed'; actions: string[] } | { kind: 'unconfirmed'; raw: unknown } | { kind: 'error'; message: string }

const toLocalInput = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

export function RestorePage() {
  const { data, isDemo, api, reducedMotion } = useStore()
  const sorted = useMemo(() => [...data.episodes].sort((a, b) => b.end.localeCompare(a.end)), [data.episodes])
  const [mode, setMode] = useState<'episode' | 'time'>('episode')
  const [epId, setEpId] = useState<string | null>(() => takeFocus('restore') ?? sorted[0]?.id ?? null)
  const [when, setWhen] = useState(() => (sorted[0] ? toLocalInput(new Date(new Date(sorted[sorted.length - 1].start).getTime() + 30 * 60_000)) : toLocalInput(new Date())))
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  const byTime = useMemo(() => {
    const d = new Date(when)
    return Number.isNaN(d.getTime()) ? null : episodeAt(data.episodes, d)
  }, [when, data.episodes])
  const ep = mode === 'episode' ? data.episodes.find((e) => e.id === epId) ?? null : byTime
  const actions = ep ? restoreActions(ep) : []
  const timeInvalid = mode === 'time' && Number.isNaN(new Date(when).getTime())

  async function run() {
    if (!ep) return
    setConfirming(false)
    setOutcome(null)
    if (isDemo) {
      setOutcome({ kind: 'dry-run', actions })
      return
    }
    setBusy(true)
    try {
      const r = await api.restore(ep.id)
      setOutcome(r.ok === true ? { kind: 'confirmed', actions: r.actions.length ? r.actions : actions } : { kind: 'unconfirmed', raw: r.raw })
    } catch (e) {
      setOutcome({ kind: 'error', message: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  if (!data.episodes.length) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader eyebrow="Workspace restoration" title="Go back to a moment" />
        <Empty title="Nothing to restore" body="Restoration works from episode snapshots, and no episodes are loaded." />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader eyebrow="Workspace restoration" title="Go back to a moment" aside={isDemo ? <DemoBadge>Preview only</DemoBadge> : <Tag tone="amber">POST /restore · in progress</Tag>}>
        Pick an episode or a time. GraphMemOS shows exactly what it would reopen before anything changes. A preview never touches your workspace.
      </PageHeader>

      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <div className="flex min-w-0 flex-col gap-4">
          <div role="tablist" aria-label="Choose by" className="inline-flex self-start rounded border border-line-strong p-0.5">
            {(
              [
                ['episode', 'By episode'],
                ['time', 'By time'],
              ] as const
            ).map(([m, l]) => (
              <button key={m} role="tab" aria-selected={mode === m} onClick={() => { setMode(m); setOutcome(null) }} className={cx('rounded-sm px-3 py-1.5 text-[12.5px]', mode === m ? 'bg-white/[0.08] text-bone' : 'text-mist hover:text-bone')}>
                {l}
              </button>
            ))}
          </div>
          {mode === 'episode' ? (
            <ul className="overflow-hidden rounded-md border border-line">
              {sorted.map((e) => (
                <li key={e.id}>
                  <button onClick={() => { setEpId(e.id); setOutcome(null) }} aria-pressed={e.id === epId} className={cx('relative flex w-full flex-col gap-0.5 border-b border-line px-3.5 py-3 text-left last:border-0', e.id === epId ? 'bg-white/[0.04]' : 'hover:bg-white/[0.02]')}>
                    {e.id === epId && <span className="absolute bottom-0 left-0 top-0 w-px bg-mem" />}
                    <span className="font-mono text-[10.5px] text-mist">
                      {e.id} · ended {dayLabel(e.end)} {clock(e.end)}
                    </span>
                    <span className="text-[13.5px] text-bone">{e.goal}</span>
                    {!e.snapshot && <span className="font-mono text-[10.5px] text-amber">no snapshot</span>}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="rounded-md border border-line p-4">
              <label htmlFor="restore-time" className="label mb-2 block">
                Take me back to
              </label>
              <input id="restore-time" type="datetime-local" value={when} onChange={(e) => { setWhen(e.target.value); setOutcome(null) }} className="field font-mono" aria-invalid={timeInvalid} />
              <div className="mt-3 flex flex-wrap gap-1.5">
                {sorted
                  .slice()
                  .reverse()
                  .map((e) => (
                    <button key={e.id} className="chip" onClick={() => setWhen(toLocalInput(new Date(new Date(e.start).getTime() + (new Date(e.end).getTime() - new Date(e.start).getTime()) / 2)))}>
                      {clock(e.start)} {dayLabel(e.start).toLowerCase()}
                    </button>
                  ))}
              </div>
              <p className="mt-3 text-[12px] text-mist">{timeInvalid ? 'Enter a valid date and time.' : byTime ? `Resolves to ${byTime.id}: the episode covering that moment, or the last one that ended before it.` : 'No episode had started by then.'}</p>
            </div>
          )}
        </div>

        <div className="min-w-0">
          {ep ? (
            <div className="overflow-hidden rounded-md border border-line-strong bg-ink-1">
              <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3">
                <History size={15} className="text-mem" />
                <span className="text-[14px] text-bone">{ep.goal}</span>
                <span className="font-mono text-[11px] text-mist">
                  {ep.id} · snapshot at {clock(ep.end)} {dayLabel(ep.end).toLowerCase()}
                </span>
                <Tag className="ml-auto">preview</Tag>
              </div>
              {ep.snapshot ? (
                <div className="grid gap-px bg-line md:grid-cols-2">
                  <div className="bg-ink-1 p-5">
                    <div className="label mb-2 flex items-center gap-1.5">
                      <FileCode2 size={12} /> Editor
                    </div>
                    {ep.snapshot.file ? (
                      <>
                        <div className="font-mono text-[14px] text-bone">{basename(ep.snapshot.file)}</div>
                        <div className="mt-0.5 font-mono text-[11.5px] text-mist">{shortPath(ep.snapshot.file)}</div>
                        <div className="mt-3 inline-flex items-center gap-2 rounded-sm border border-mem/30 bg-mem-soft px-2 py-1 font-mono text-[11.5px] text-mem">
                          line {ep.snapshot.line ?? '?'} · column {ep.snapshot.column ?? '?'}
                        </div>
                      </>
                    ) : (
                      <p className="text-[13px] text-mist">No file recorded</p>
                    )}
                  </div>
                  <div className="bg-ink-1 p-5">
                    <div className="label mb-2 flex items-center gap-1.5">
                      <Globe size={12} /> Browser tabs · {ep.snapshot.tabs.length}
                    </div>
                    {ep.snapshot.tabs.length ? (
                      ep.snapshot.tabs.map((t) => (
                        <div key={t.url} className="border-b border-line py-1.5 last:border-0">
                          <div className="text-[13px] text-bone-dim">{t.title}</div>
                          <div className="truncate font-mono text-[10.5px] text-mist-dim">{t.url}</div>
                        </div>
                      ))
                    ) : (
                      <p className="text-[13px] text-mist">No tabs recorded</p>
                    )}
                  </div>
                  <div className="bg-ink-1 p-5">
                    <div className="label mb-2 flex items-center gap-1.5">
                      <SquareTerminal size={12} /> Terminal
                    </div>
                    <div className="font-mono text-[13px] text-bone-dim">{ep.snapshot.cwd ? shortPath(ep.snapshot.cwd) : 'Not recorded'}</div>
                  </div>
                  <div className="bg-ink-1 p-5">
                    <div className="label mb-2 flex items-center gap-1.5">
                      <GitBranch size={12} /> Git branch
                    </div>
                    <div className="font-mono text-[13px] text-amber">{ep.snapshot.branch ?? 'Not recorded'}</div>
                  </div>
                </div>
              ) : (
                <div className="p-6 text-[13px] text-mist">This episode has no workspace snapshot, so it cannot be restored.</div>
              )}
              {actions.length > 0 && (
                <div className="border-t border-line bg-ink-0 px-5 py-4">
                  <div className="label mb-2">Commands that would be issued</div>
                  <ul className="font-mono text-[12px]">
                    {actions.map((a) => (
                      <li key={a} className="flex gap-2 py-0.5">
                        <span className="text-mem">$</span>
                        <span className="min-w-0 break-all text-bone-dim">{a}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3 border-t border-line px-5 py-4">
                <button className="btn-primary" disabled={!ep.snapshot || busy} onClick={() => setConfirming(true)}>
                  {busy ? <Loader2 size={14} className="animate-spin" /> : <History size={14} />} Restore workspace…
                </button>
                <span className="text-[12px] text-mist">{isDemo ? 'Demo mode runs a dry run only.' : 'Sends POST /restore/' + ep.id + ' to the backend.'}</span>
              </div>
            </div>
          ) : (
            <Empty title="No episode at that time" body="Pick a later time, or choose an episode from the list." />
          )}

          <AnimatePresence>
            {outcome && (
              <motion.div initial={reducedMotion ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} role="status" className={cx('mt-4 flex items-start gap-3 rounded-md border px-4 py-3.5 text-[13px]', outcome.kind === 'confirmed' ? 'border-mem/35 bg-mem-soft' : outcome.kind === 'error' ? 'border-rust/35 bg-rust-soft' : 'border-line-strong bg-ink-1')}>
                {outcome.kind === 'confirmed' ? <CircleCheck size={16} className="mt-0.5 text-mem" /> : outcome.kind === 'error' ? <AlertTriangle size={16} className="mt-0.5 text-rust" /> : <Info size={16} className="mt-0.5 text-mint" />}
                <div className="min-w-0">
                  {outcome.kind === 'dry-run' && (
                    <>
                      <div className="text-bone">Dry run complete. Nothing was restored.</div>
                      <div className="mt-0.5 text-mist">Demo mode has no backend and a web page cannot open your editor or switch branches. With the backend connected, these {outcome.actions.length} commands would be sent to the restoration module.</div>
                    </>
                  )}
                  {outcome.kind === 'confirmed' && (
                    <>
                      <div className="text-bone">The backend confirmed the restoration.</div>
                      <div className="mt-0.5 font-mono text-[11.5px] text-mist">{outcome.actions.join(' · ')}</div>
                    </>
                  )}
                  {outcome.kind === 'unconfirmed' && (
                    <>
                      <div className="text-bone">The backend responded but did not confirm the restoration.</div>
                      <pre className="mt-1 max-h-32 overflow-auto font-mono text-[11px] text-mist scroll-thin">{JSON.stringify(outcome.raw, null, 2)}</pre>
                    </>
                  )}
                  {outcome.kind === 'error' && (
                    <>
                      <div className="text-bone">Restoration did not run.</div>
                      <div className="mt-0.5 font-mono text-[11.5px] text-mist">{outcome.message}</div>
                      <div className="mt-1 text-mist">The report lists this endpoint as in progress, so it may not exist on your backend yet.</div>
                    </>
                  )}
                </div>
                <button className="ml-auto text-mist hover:text-bone" onClick={() => setOutcome(null)} aria-label="Dismiss">
                  <X size={14} />
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {confirming && ep && (
        <div className="fixed inset-0 z-50 flex items-end justify-center p-4 sm:items-center" role="alertdialog" aria-modal="true" aria-labelledby="restore-title" aria-describedby="restore-desc">
          <button className="absolute inset-0 bg-black/60" onClick={() => setConfirming(false)} aria-label="Cancel" />
          <div className="relative w-full max-w-[460px] rounded-md border border-line-strong bg-ink-2 p-5 shadow-2xl">
            <h2 id="restore-title" className="font-display text-[26px] text-bone">
              Restore “{ep.goal}”?
            </h2>
            <div id="restore-desc" className="mt-3 flex flex-col gap-2 text-[13px] text-bone-dim">
              <p>This can change your current workspace:</p>
              <ul className="flex flex-col gap-1.5 pl-1">
                {ep.snapshot?.branch && (
                  <li className="flex gap-2">
                    <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber" />
                    <span>
                      Switches Git to <span className="break-all font-mono text-amber">{ep.snapshot.branch}</span>. Uncommitted changes may block the switch.
                    </span>
                  </li>
                )}
                {ep.snapshot?.file && <li className="flex gap-2"><span className="w-[13px] shrink-0 text-center text-mist">·</span> Opens {basename(ep.snapshot.file)} at line {ep.snapshot.line}.</li>}
                {!!ep.snapshot?.tabs.length && <li className="flex gap-2"><span className="w-[13px] shrink-0 text-center text-mist">·</span> Opens {ep.snapshot.tabs.length} browser tab{ep.snapshot.tabs.length > 1 ? 's' : ''}.</li>}
                {ep.snapshot?.cwd && <li className="flex gap-2"><span className="w-[13px] shrink-0 text-center text-mist">·</span> Opens a terminal in {shortPath(ep.snapshot.cwd)}.</li>}
              </ul>
              {isDemo && <p className="mt-1 rounded-sm border border-dashed border-mint/30 px-2.5 py-2 text-[12px] text-mint">Demo mode: this runs as a dry run and changes nothing.</p>}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button className="btn-ghost" onClick={() => setConfirming(false)} autoFocus>
                Cancel
              </button>
              <button className="btn-primary" onClick={run}>
                {isDemo ? 'Run dry run' : 'Restore'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
