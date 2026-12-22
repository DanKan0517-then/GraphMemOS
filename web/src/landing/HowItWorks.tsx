import { useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Clock3, Network, ScanSearch } from 'lucide-react'
import { SOURCE_NAME, SourceIcon, Tag, cx } from '../components/ui'
import { CONNECTORS } from '../lib/connectors'
import { useStore } from '../lib/store'

const STAGES = [
  {
    key: 'activity',
    name: 'Activity',
    line: 'Thin connectors observe application-level events.',
    body: 'Each connector is an independent adapter that pushes semantic events onto a shared bus. No screenshots, keystrokes or page contents are captured. The report specifies four connectors; GraphMemOS also defines interfaces for five more.',
  },
  {
    key: 'events',
    name: 'Events',
    line: 'One schema, de-duplicated, secrets scrubbed.',
    body: 'The Event Normalizer maps every source to one shape, drops duplicates by a stable hash of source, type, artifact and rounded timestamp, and replaces API keys, tokens, e-mail addresses and passwords before anything is stored.',
  },
  {
    key: 'episodes',
    name: 'Episodes',
    line: 'A composite score finds where one task ends.',
    body: 'The Memory Formation Engine scores each consecutive pair of events. When the score drops below a threshold it places a boundary, then infers Goal, Problem, Resolution and Result for the closed episode and saves a workspace snapshot.',
  },
  {
    key: 'graph',
    name: 'Knowledge graph',
    line: 'Episodes, artifacts and outcomes, linked by cause.',
    body: 'Episodes become nodes linked to the files, pages and commits they used, and to outcomes such as a test failure and the fix that resolved it. A file touched in ten episodes is one node with ten USED edges.',
  },
  {
    key: 'retrieval',
    name: 'Retrieval',
    line: 'Graph, vector and time answer different questions.',
    body: 'A planner picks the project and time window, traverses the graph from the nearest episode, ranks similar episodes by vector similarity, and fetches the exact event order from the timeline. The answer is built only from retrieved fields.',
  },
  {
    key: 'restore',
    name: 'Restored workspace',
    line: 'Back to the file, the line and the tabs.',
    body: 'Each episode keeps the open file and cursor, browser tabs, terminal directory and Git branch. Restoring switches the branch, runs code -g file:line:column, reopens the tabs and opens a terminal in the project. The restore endpoint is in progress in the prototype.',
  },
] as const

const SCORE_TERMS = [
  { w: 'w₁', name: 'Temporal', desc: 'Decays with the gap between events', inside: 3, boundary: 0 },
  { w: 'w₂', name: 'Semantic', desc: 'Similarity of event descriptions', inside: 2, boundary: 1 },
  { w: 'w₃', name: 'Project', desc: 'Same repository or folder', inside: 3, boundary: 3 },
  { w: 'w₄', name: 'File', desc: 'Same file, or files edited together', inside: 3, boundary: 0 },
  { w: 'w₅', name: 'Git', desc: 'Files that end up in the same commit', inside: 3, boundary: 0 },
]

const SAMPLE_EVENT = `{
  "id": "evt_9f2c1a",
  "timestamp": "2026-10-14T18:50:12+05:30",
  "source": "filesystem",
  "type": "modified",
  "project": "shopapi",
  "artifact": "/home/dev/shopapi/app/database.py",
  "title": null,
  "line": 17,
  "column": 5,
  "attributes": { "size_delta": 214 }
}`

function Bars({ level }: { level: number }) {
  return (
    <span className="inline-flex gap-[3px]" aria-label={['absent', 'low', 'medium', 'high'][level]}>
      {[0, 1, 2].map((i) => (
        <span key={i} className={cx('h-3 w-1.5 rounded-[1px]', i < level ? 'bg-mem' : 'bg-white/[0.07]')} />
      ))}
    </span>
  )
}

export function HowItWorks() {
  const { reducedMotion } = useStore()
  const [active, setActive] = useState(0)
  const stage = STAGES[active]
  const reportConnectors = CONNECTORS.filter((c) => c.report !== 'not-in-report')
  const extra = CONNECTORS.filter((c) => c.report === 'not-in-report')

  return (
    <section id="how" className="border-t border-line bg-ink-1">
      <div className="gutter mx-auto max-w-[1360px] py-24">
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-6">
            <div className="label mb-4">How it works</div>
            <h2 className="font-display text-[44px] leading-[1.02] tracking-[-0.015em] md:text-[56px]">From raw activity to a workspace you can step back into.</h2>
          </div>
          <p className="self-end text-[15px] text-mist lg:col-span-5 lg:col-start-8">Each stage condenses many low-level signals into fewer, more meaningful units. That is what keeps the memory small, private and fast to query.</p>
        </div>

        {/* Pipeline track */}
        <div className="mt-14 overflow-x-auto scroll-thin">
          <ol className="flex min-w-[880px] items-stretch" aria-label="Pipeline stages">
            {STAGES.map((s, i) => (
              <li key={s.key} className="flex flex-1 items-center">
                <button onClick={() => setActive(i)} aria-current={active === i ? 'step' : undefined} className={cx('group flex w-full flex-col gap-2 border-t-2 py-4 pr-4 text-left transition-colors', active === i ? 'border-mem' : i < active ? 'border-mem/30' : 'border-line-strong hover:border-mist-dim')}>
                  <span className={cx('font-mono text-[10.5px] tracking-[0.12em]', active === i ? 'text-mem' : 'text-mist-dim')}>{String(i + 1).padStart(2, '0')}</span>
                  <span className={cx('font-mono text-[12px] uppercase tracking-[0.1em]', active === i ? 'text-bone' : 'text-mist group-hover:text-bone')}>{s.name}</span>
                  <span className="text-[12.5px] leading-snug text-mist-dim">{s.line}</span>
                </button>
                {i < STAGES.length - 1 && <span className="mx-1 -mt-10 font-mono text-mist-faint">→</span>}
              </li>
            ))}
          </ol>
        </div>

        <div className="mt-6 grid gap-6 lg:grid-cols-12">
          <AnimatePresence mode="wait">
            <motion.div key={stage.key} initial={reducedMotion ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={reducedMotion ? undefined : { opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className="lg:col-span-5">
              <h3 className="font-display text-[30px] text-bone">{stage.name}</h3>
              <p className="mt-3 text-[14.5px] text-bone-dim">{stage.body}</p>
            </motion.div>
          </AnimatePresence>

          <div className="min-w-0 lg:col-span-7">
            {stage.key === 'activity' && (
              <div className="grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2">
                <div className="bg-ink-0 p-4">
                  <div className="label mb-3">In the report · 4</div>
                  <ul className="flex flex-col gap-2">
                    {reportConnectors.map((c) => (
                      <li key={c.id} className="flex items-center gap-2.5 text-[13px]">
                        <SourceIcon source={c.id} size={14} className="text-bone-dim" />
                        <span className="text-bone">{c.name}</span>
                        <Tag tone={c.report === 'real' ? 'mem' : 'default'} className="ml-auto">{c.report === 'real' ? 'real' : 'scripted'}</Tag>
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="bg-ink-0 p-4">
                  <div className="label mb-3">Proposed interfaces · 5</div>
                  <ul className="flex flex-col gap-2">
                    {extra.map((c) => (
                      <li key={c.id} className="flex items-center gap-2.5 text-[13px]">
                        <SourceIcon source={c.id} size={14} className="text-mist" />
                        <span className="text-bone-dim">{c.name}</span>
                        <Tag className="ml-auto">not built</Tag>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
            {stage.key === 'events' && (
              <div className="overflow-hidden rounded-md border border-line bg-ink-0">
                <div className="flex items-center justify-between border-b border-line px-4 py-2">
                  <span className="font-mono text-[11px] text-mist">normalised event · report Appendix 1</span>
                  <span className="flex items-center gap-1.5 font-mono text-[11px] text-mist-dim">
                    <SourceIcon source="filesystem" size={12} /> {SOURCE_NAME.filesystem}
                  </span>
                </div>
                <pre className="overflow-x-auto p-4 font-mono text-[12px] leading-relaxed text-bone-dim scroll-thin">
                  {SAMPLE_EVENT.split('\n').map((l, i) => (
                    <div key={i}>{l.replace(/"([^"]+)":/g, '$1:').includes('artifact') ? <span className="text-mint">{l}</span> : l}</div>
                  ))}
                </pre>
              </div>
            )}
            {stage.key === 'episodes' && (
              <div className="rounded-md border border-line bg-ink-0">
                <div className="border-b border-line px-4 py-3 font-mono text-[12.5px] text-bone">
                  Episode Score = <span className="text-mem">w₁</span>·Temporal + <span className="text-mem">w₂</span>·Semantic + <span className="text-mem">w₃</span>·Project + <span className="text-mem">w₄</span>·File + <span className="text-mem">w₅</span>·Git
                </div>
                <div className="overflow-x-auto scroll-thin">
                  <table className="w-full min-w-[520px] text-left text-[12.5px]">
                    <thead>
                      <tr className="border-b border-line">
                        <th className="label px-4 py-2 font-normal">Term</th>
                        <th className="label px-4 py-2 font-normal">Signal</th>
                        <th className="label px-4 py-2 font-normal">Inside JWT session</th>
                        <th className="label px-4 py-2 font-normal">At README edit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {SCORE_TERMS.map((t) => (
                        <tr key={t.name} className="border-b border-line last:border-0">
                          <td className="px-4 py-2.5 text-bone">
                            <span className="mr-2 font-mono text-mem">{t.w}</span>
                            {t.name}
                          </td>
                          <td className="px-4 py-2.5 text-mist">{t.desc}</td>
                          <td className="px-4 py-2.5">
                            <Bars level={t.inside} />
                          </td>
                          <td className="px-4 py-2.5">
                            <Bars level={t.boundary} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="border-t border-line px-4 py-3 text-[12px] text-mist">Qualitative levels from report Section 6.2: within the JWT session the temporal, file, project and Git terms stay high; at the README edit three hours later the temporal term collapses and the file and Git terms vanish, so exactly one boundary is placed.</p>
              </div>
            )}
            {stage.key === 'graph' && (
              <div className="grid gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-2">
                {[
                  ['USED', 'Episode → artifact it touched'],
                  ['CAUSED', 'Edit → test failure it led to'],
                  ['READ_TO_FIX', 'Failure → documentation read while fixing'],
                  ['RESOLVED_BY', 'Failure → change that resolved it'],
                  ['COMMITTED_AS', 'Fix → Git commit that closed the episode'],
                  ['NEXT', 'Episode → following episode in time'],
                ].map(([r, d]) => (
                  <div key={r} className="bg-ink-0 px-4 py-3">
                    <div className="font-mono text-[11.5px] tracking-[0.06em] text-mem">{r}</div>
                    <div className="mt-1 text-[13px] text-bone-dim">{d}</div>
                  </div>
                ))}
              </div>
            )}
            {stage.key === 'retrieval' && (
              <div className="grid gap-px overflow-hidden rounded-md border border-line bg-line md:grid-cols-3">
                {[
                  { icon: Clock3, name: 'Temporal', q: '“What was I doing yesterday at six?”', use: 'Exact chronology. First for activity and resume questions.' },
                  { icon: Network, name: 'Graph', q: '“Why did I change database.py?”', use: 'Causal links. First for why-questions.' },
                  { icon: ScanSearch, name: 'Vector', q: '“Where did I read about token expiry?”', use: 'Meaning, even when wording differs. First for source questions.' },
                ].map((m) => (
                  <div key={m.name} className="flex flex-col gap-2 bg-ink-0 p-4">
                    <m.icon size={16} className="text-mem" />
                    <div className="font-mono text-[12px] uppercase tracking-[0.1em] text-bone">{m.name}</div>
                    <div className="text-[13.5px] text-bone">{m.q}</div>
                    <div className="text-[12.5px] text-mist">{m.use}</div>
                  </div>
                ))}
              </div>
            )}
            {stage.key === 'restore' && (
              <div className="overflow-hidden rounded-md border border-line bg-ink-0 font-mono text-[12px]">
                <div className="border-b border-line px-4 py-2 text-mist">restore ep-001 · dry run</div>
                {['git switch feature/jwt-auth', 'code -g /home/dev/shopapi/app/database.py:17:5', 'open https://fastapi.tiangolo.com/tutorial/security/oauth2-jwt/', 'open https://www.postgresql.org/docs/current/libpq-connect.html', 'terminal: cd /home/dev/shopapi'].map((c) => (
                  <div key={c} className="flex gap-3 border-b border-line px-4 py-2 last:border-0">
                    <span className="text-mem">$</span>
                    <span className="min-w-0 break-all text-bone-dim">{c}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
