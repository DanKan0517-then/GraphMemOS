import { useState } from 'react'
import { LayoutGroup, motion } from 'framer-motion'
import { SourceIcon, cx } from '../components/ui'
import { useStore } from '../lib/store'
import type { SourceId } from '../lib/types'

interface Step {
  id: string
  n: number
  time: string
  source: SourceId
  text: string
  phase: 'goal' | 'problem' | 'resolution' | 'result'
}

// Table 1.1 of the report, reduced to the eight steps of the story.
const STEPS: Step[] = [
  { id: 's1', n: 1, time: '6:03 PM', source: 'vscode', text: 'Opened auth.py', phase: 'goal' },
  { id: 's2', n: 2, time: '6:07 PM', source: 'chrome', text: 'Read FastAPI JWT docs', phase: 'goal' },
  { id: 's3', n: 3, time: '6:20 PM', source: 'filesystem', text: 'Changed auth.py', phase: 'goal' },
  { id: 's4', n: 4, time: '6:35 PM', source: 'terminal', text: 'Tests failed', phase: 'problem' },
  { id: 's5', n: 5, time: '6:40 PM', source: 'chrome', text: 'Opened PostgreSQL docs', phase: 'resolution' },
  { id: 's6', n: 6, time: '6:50 PM', source: 'filesystem', text: 'Changed database.py', phase: 'resolution' },
  { id: 's7', n: 7, time: '7:05 PM', source: 'git', text: 'Commit a1f9c3e', phase: 'result' },
]

const LANES: { source: SourceId; label: string; keeps: string }[] = [
  { source: 'vscode', label: 'VS Code', keeps: 'Recent files' },
  { source: 'chrome', label: 'Chrome', keeps: 'History' },
  { source: 'filesystem', label: 'Filesystem', keeps: 'Modified times' },
  { source: 'terminal', label: 'Terminal', keeps: 'Scrollback' },
  { source: 'git', label: 'Git', keeps: 'Commit log' },
]

const PHASES = [
  { key: 'goal', label: 'Goal', text: 'Implement JWT authentication for the shop API' },
  { key: 'problem', label: 'Problem', text: 'Tests failed: database connection refused during token validation' },
  { key: 'resolution', label: 'Resolution', text: 'Fixed the connection pool settings after reading the PostgreSQL docs' },
  { key: 'result', label: 'Result', text: 'Tests passed; changes committed' },
] as const

function Chip({ s, compact }: { s: Step; compact?: boolean }) {
  return (
    <motion.div layoutId={s.id} layout="position" transition={{ type: 'spring', stiffness: 260, damping: 30 }} className={cx('flex items-center gap-2 rounded-sm border border-line-strong bg-ink-3 px-2.5 py-1.5', compact && 'py-1')}>
      <span className="font-mono text-[10px] text-mist-dim">{String(s.n).padStart(2, '0')}</span>
      <SourceIcon source={s.source} size={13} className="shrink-0 text-mist" />
      <span className={cx('min-w-0 text-[12.5px] leading-snug text-bone-dim', compact ? 'line-clamp-2' : 'truncate')}>{s.text}</span>
      <span className="ml-auto shrink-0 font-mono text-[10px] text-mist-dim">{s.time}</span>
    </motion.div>
  )
}

export function Problem() {
  const { reducedMotion } = useStore()
  const [connected, setConnected] = useState(false)

  return (
    <section id="product" className="border-t border-line">
      <div className="gutter mx-auto max-w-[1360px] py-24">
        <div className="grid gap-10 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <div className="label mb-4">The problem</div>
            <h2 className="font-display text-[44px] leading-[1.02] tracking-[-0.015em] text-bone md:text-[58px]">
              Every tool remembers an action. <span className="italic text-mem">GraphMemOS connects the actions into a story.</span>
            </h2>
          </div>
          <div className="flex flex-col justify-end gap-4 text-[15px] text-bone-dim lg:col-span-6 lg:col-start-7">
            <p>Over an hour of work a developer opens a file, reads documentation, edits code, hits a failing test, researches it, fixes it and commits. Each step is logged somewhere. None of the logs say what the work was for.</p>
            <p className="text-mist">Field studies cited in the report put the cost of rebuilding that context at 15 to 30 minutes after an interruption, and find that some interrupted tasks are never resumed.</p>
          </div>
        </div>

        <div className="mt-14 flex flex-wrap items-center justify-between gap-4 border-b border-line pb-4">
          <div role="tablist" aria-label="Compare" className="inline-flex rounded border border-line-strong p-0.5">
            {[
              ['Scattered across tools', false],
              ['Connected into an episode', true],
            ].map(([label, v]) => (
              <button key={String(v)} role="tab" aria-selected={connected === v} onClick={() => setConnected(v as boolean)} className={cx('rounded-sm px-3 py-1.5 text-[12.5px] transition-colors', connected === v ? 'bg-bone text-ink-0' : 'text-mist hover:text-bone')}>
                {label as string}
              </button>
            ))}
          </div>
          <span className="font-mono text-[11px] text-mist-dim">Session from report Table 1.1 · 6:00–7:05 PM</span>
        </div>

        <LayoutGroup>
          <div className="mt-8 min-h-[360px]">
            {!connected ? (
              <div className="grid grid-cols-1 gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2 lg:grid-cols-5">
                {LANES.map((lane) => (
                  <div key={lane.source} className="flex min-w-0 flex-col gap-2 bg-ink-0 p-3 lg:min-h-[230px]">
                    <div className="mb-2 flex items-center gap-2 border-b border-line pb-2">
                      <SourceIcon source={lane.source} size={14} className="text-bone-dim" />
                      <span className="text-[13px] text-bone">{lane.label}</span>
                      <span className="ml-auto font-mono text-[10px] text-mist-dim">{lane.keeps}</span>
                    </div>
                    {STEPS.filter((s) => s.source === lane.source).map((s, i) => (
                      <div key={s.id} className="lg:mt-[var(--lane-offset)]" style={{ ['--lane-offset' as string]: `${i === 0 ? (s.n - 1) * 5 : 18}px` }}>
                        <Chip s={s} compact />
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-md border border-mem/25 bg-ink-1">
                <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3">
                  <span className="h-2 w-2 rounded-full bg-mem" />
                  <span className="font-mono text-[11px] text-mem">ep-001</span>
                  <span className="text-[13px] text-bone">One episode · seven events · five sources</span>
                  <span className="ml-auto font-mono text-[10.5px] text-mist-dim">boundary placed before the README edit 3h later</span>
                </div>
                <div className="grid gap-px bg-line md:grid-cols-4">
                  {PHASES.map((p) => (
                    <div key={p.key} className="flex flex-col gap-3 bg-ink-1 p-4">
                      <div>
                        <div className={cx('label', p.key === 'problem' ? 'text-rust' : p.key === 'result' ? 'text-amber' : 'text-mem')}>{p.label}</div>
                        <p className="mt-1.5 text-[13.5px] leading-snug text-bone">{p.text}</p>
                      </div>
                      <div className="flex flex-col gap-1.5">
                        {STEPS.filter((s) => s.phase === p.key).map((s) => (
                          <Chip key={s.id} s={s} />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <motion.div layout={!reducedMotion} className={cx('mt-6 grid gap-4 rounded-md border px-5 py-4 md:grid-cols-[auto_1fr] md:items-center', connected ? 'border-mem/25 bg-mem-soft/40' : 'border-dashed border-line-strong')}>
              <div className="flex items-center gap-3">
                <span className="font-mono text-[10px] text-mist-dim">08</span>
                <span className="font-mono text-[11px] text-mist">NEXT MORNING</span>
              </div>
              <div className="min-w-0">
                <div className="text-[15px] text-bone">“Why did I change database.py?”</div>
                {connected ? (
                  <p className="mt-1 text-[13.5px] text-bone-dim">
                    Because tests failed with a refused database connection during token validation. You fixed the pool settings after reading the PostgreSQL connection docs. <span className="font-mono text-[11px] text-mem">[ep-001]</span>
                  </p>
                ) : (
                  <p className="mt-1 text-[13.5px] text-mist">Git shows the diff. The browser shows a visit. The editor shows a recent file. Nothing links the failure to the fix or the fix to the page that explained it.</p>
                )}
              </div>
            </motion.div>
          </div>
        </LayoutGroup>
      </div>
    </section>
  )
}
