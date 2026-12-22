import { useEffect, useRef, useState, type FormEvent } from 'react'
import { motion } from 'framer-motion'
import { AlertTriangle, ArrowUp, CircleCheck, Clock3, FileText, Globe, Loader2, Network, ScanSearch, Sparkles } from 'lucide-react'
import { DemoBadge, PageHeader, SOURCE_NAME, SourceIcon, Tag, cx } from '../../components/ui'
import { clock, dayLabel } from '../../lib/format'
import { askDemo } from '../../lib/reasoning'
import { focusOn } from '../../lib/router'
import { useStore } from '../../lib/store'
import type { AskResult, MemoryEvent, RetrievalStage } from '../../lib/types'
import { EventInspector } from '../EventInspector'

const EXAMPLES = ['What did I work on yesterday?', 'Why did I change database.py?', 'Find the session where JWT authentication failed.', 'What documentation helped resolve the database problem?', 'Show the events leading to my last commit.']

const STAGE_ICON: Record<RetrievalStage['key'], typeof Clock3> = { plan: Sparkles, temporal: Clock3, graph: Network, vector: ScanSearch, assemble: FileText }

interface Turn {
  id: number
  question: string
  status: 'pending' | 'done' | 'error'
  result?: AskResult
  error?: string
}

function Stages({ stages, reduced }: { stages: RetrievalStage[]; reduced: boolean }) {
  const [n, setN] = useState(reduced ? stages.length : 0)
  useEffect(() => {
    if (reduced) return
    let i = 0
    const id = setInterval(() => {
      i += 1
      setN(i)
      if (i >= stages.length) clearInterval(id)
    }, 160)
    return () => clearInterval(id)
  }, [stages, reduced])
  return (
    <ol className="flex flex-col gap-1 border-l border-line pl-3">
      {stages.map((s, i) => {
        const Icon = STAGE_ICON[s.key]
        return (
          <li key={i} className={cx('flex items-start gap-2 text-[12px] transition-opacity duration-200', i < n ? 'opacity-100' : 'opacity-0')}>
            <Icon size={12} className="mt-0.5 shrink-0 text-mem" />
            <span className="w-[70px] shrink-0 font-mono text-[10.5px] uppercase tracking-[0.08em] text-bone-dim">{s.label}</span>
            <span className="min-w-0 break-words font-mono text-[11px] text-mist">{s.detail}</span>
          </li>
        )
      })}
    </ol>
  )
}

export function AskPage() {
  const { data, isDemo, api, pushAsk, reducedMotion } = useStore()
  const [turns, setTurns] = useState<Turn[]>([])
  const [text, setText] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [active, setActive] = useState<number | null>(null)
  const [inspect, setInspect] = useState<MemoryEvent | null>(null)
  const seq = useRef(0)
  const endRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' })
  }, [turns, reducedMotion])

  async function ask(q: string) {
    const question = q.trim()
    if (question.length < 3) return setErr('Type a question of at least a few words.')
    if (question.length > 300) return setErr('Keep questions under 300 characters.')
    setErr(null)
    setText('')
    const id = ++seq.current
    setTurns((t) => [...t, { id, question, status: 'pending' }])
    setActive(id)
    try {
      let result: AskResult
      if (isDemo) {
        await new Promise((r) => setTimeout(r, reducedMotion ? 0 : 280))
        result = askDemo(question, data)
      } else {
        const r = await api.ask(question)
        result = { question, answer: r.answer, grounded: r.evidence.length > 0, evidence: r.evidence, eventIds: [], artifacts: r.artifacts, stages: null, origin: 'live', askedAt: new Date().toISOString() }
      }
      pushAsk(result)
      setTurns((t) => t.map((x) => (x.id === id ? { ...x, status: 'done', result } : x)))
    } catch (e) {
      setTurns((t) => t.map((x) => (x.id === id ? { ...x, status: 'error', error: (e as Error).message } : x)))
    }
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    ask(text)
  }

  const current = turns.find((t) => t.id === active)?.result ?? null
  const evEvents = current ? current.eventIds.map((id) => data.events.find((e) => e.id === id)).filter(Boolean) as MemoryEvent[] : []
  const evEpisodes = current ? current.evidence.map((id) => data.episodes.find((e) => e.id === id) ?? { id, goal: null, start: '', end: '' }) : []

  return (
    <div className="flex flex-col gap-6">
      <PageHeader eyebrow="Ask your memory" title="Questions about your past work" aside={isDemo ? <DemoBadge>Demo engine</DemoBadge> : <span className="font-mono text-[11px] text-mist">POST /ask</span>}>
        {isDemo
          ? 'Answered in your browser by a re-implementation of the report’s retrieval plan over the sample data. Every sentence is assembled from retrieved records.'
          : 'Answered by your GraphMemOS backend. Evidence shown is exactly what POST /ask returns.'}
      </PageHeader>

      <div className="grid gap-6 xl:grid-cols-[1fr_340px]">
        <div className="flex min-h-[560px] min-w-0 flex-col rounded-md border border-line bg-ink-1">
          <div className="flex-1 overflow-y-auto px-4 py-5 scroll-thin md:px-6" aria-live="polite">
            {!turns.length && (
              <div className="flex h-full flex-col justify-center gap-5 py-6">
                <div className="font-display text-[28px] leading-tight text-bone">What would you like to remember?</div>
                <div className="flex flex-col items-start gap-1.5">
                  {EXAMPLES.map((q) => (
                    <button key={q} onClick={() => ask(q)} className="group flex items-center gap-2 rounded px-2 py-1.5 text-left text-[14px] text-bone-dim hover:bg-white/[0.03] hover:text-bone">
                      <span className="text-mem opacity-60 group-hover:opacity-100">→</span> {q}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="flex flex-col gap-8">
              {turns.map((t) => (
                <div key={t.id} className="flex flex-col gap-3">
                  <div className="self-end rounded-md bg-ink-3 px-3.5 py-2 text-[14px] text-bone">{t.question}</div>
                  {t.status === 'pending' && (
                    <div className="flex items-center gap-2 font-mono text-[11.5px] text-mist">
                      <Loader2 size={13} className="animate-spin" /> Retrieving…
                    </div>
                  )}
                  {t.status === 'error' && (
                    <div className="flex items-start gap-2.5 rounded-md border border-rust/30 bg-rust-soft px-3.5 py-3 text-[13px]">
                      <AlertTriangle size={15} className="mt-0.5 shrink-0 text-rust" />
                      <div>
                        <div className="text-bone">The backend did not answer.</div>
                        <div className="mt-0.5 font-mono text-[11.5px] text-mist">{t.error}</div>
                      </div>
                    </div>
                  )}
                  {t.result && (
                    <motion.button initial={reducedMotion ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} onClick={() => setActive(t.id)} className={cx('flex flex-col gap-3 rounded-md border px-4 py-3.5 text-left transition-colors', active === t.id ? 'border-line-strong bg-ink-2' : 'border-transparent hover:border-line')}>
                      <div className="flex items-center gap-2">
                        {t.result.grounded ? (
                          <>
                            <CircleCheck size={14} className="text-mem" />
                            <span className="label text-mem">Grounded in {t.result.evidence.length} episode{t.result.evidence.length === 1 ? '' : 's'}</span>
                          </>
                        ) : (
                          <>
                            <AlertTriangle size={14} className="text-amber" />
                            <span className="label text-amber">Insufficient evidence</span>
                          </>
                        )}
                        <span className="ml-auto font-mono text-[10px] text-mist-dim">{t.result.origin === 'demo' ? 'demo engine' : 'backend'}</span>
                      </div>
                      <p className="whitespace-pre-line text-[14.5px] leading-relaxed text-bone">{t.result.answer}</p>
                      {t.result.evidence.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {t.result.evidence.map((e) => (
                            <span key={e} className="rounded-sm border border-mem/30 px-1.5 py-px font-mono text-[10.5px] text-mem">
                              [{e}]
                            </span>
                          ))}
                          {t.result.eventIds.length > 0 && <span className="font-mono text-[10.5px] text-mist">+ {t.result.eventIds.length} events</span>}
                        </div>
                      )}
                      {t.result.stages ? <Stages stages={t.result.stages} reduced={reducedMotion} /> : <span className="font-mono text-[10.5px] text-mist-dim">The backend does not report retrieval stages.</span>}
                    </motion.button>
                  )}
                </div>
              ))}
              <div ref={endRef} />
            </div>
          </div>
          <form onSubmit={onSubmit} className="border-t border-line p-3" noValidate>
            <div className="flex items-end gap-2 rounded-md border border-line-strong bg-ink-0 p-2 focus-within:border-mem/50">
              <textarea
                ref={inputRef}
                id="ask-input"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    ask(text)
                  }
                }}
                rows={1}
                maxLength={320}
                placeholder="Ask about your past work…"
                aria-label="Question"
                aria-invalid={!!err}
                aria-describedby="ask-help"
                className="max-h-32 min-h-[36px] flex-1 resize-none bg-transparent px-2 py-1.5 text-[14px] text-bone placeholder:text-mist-dim focus:outline-none"
              />
              <button type="submit" className="btn-primary h-9 w-9 shrink-0 p-0" disabled={!text.trim()} aria-label="Ask">
                <ArrowUp size={16} />
              </button>
            </div>
            <div id="ask-help" className={cx('mt-1.5 px-1 font-mono text-[10.5px]', err ? 'text-rust' : 'text-mist-dim')}>
              {err ?? 'Enter to ask · Shift+Enter for a new line · answers only cite stored records'}
            </div>
          </form>
        </div>

        <aside className="flex min-w-0 flex-col gap-4 rounded-md border border-line bg-ink-0 p-4 xl:sticky xl:top-20 xl:self-start">
          <div className="label">Evidence</div>
          {!current ? (
            <p className="text-[13px] text-mist">Select an answer to see the records it was built from.</p>
          ) : !current.grounded ? (
            <p className="text-[13px] text-mist">No records were strong enough to support an answer, so none are cited.</p>
          ) : (
            <>
              <div>
                <div className="mb-1.5 font-mono text-[10.5px] text-mist-dim">Episodes</div>
                {evEpisodes.map((ep) => (
                  <button key={ep.id} onClick={() => focusOn('episodes', ep.id)} className="flex w-full flex-col items-start border-b border-line py-2 text-left hover:bg-white/[0.02]">
                    <span className="font-mono text-[11px] text-mem">{ep.id}</span>
                    <span className="text-[13px] text-bone">{ep.goal ?? 'Episode returned by the backend'}</span>
                    {ep.start && <span className="font-mono text-[10.5px] text-mist">{dayLabel(ep.start)} {clock(ep.start)}–{clock(ep.end)}</span>}
                  </button>
                ))}
              </div>
              {evEvents.length > 0 && (
                <div>
                  <div className="mb-1.5 font-mono text-[10.5px] text-mist-dim">Timeline events</div>
                  <ul className="max-h-[260px] overflow-y-auto scroll-thin">
                    {evEvents.map((e) => (
                      <li key={e.id}>
                        <button onClick={() => setInspect(e)} className="flex w-full items-center gap-2 border-b border-line py-1.5 text-left text-[12px] hover:bg-white/[0.02]">
                          <span className="w-10 shrink-0 font-mono text-[10.5px] text-mist">{clock(e.timestamp)}</span>
                          <SourceIcon source={e.source} size={12} className="shrink-0 text-mist" />
                          <span className="truncate text-bone-dim" title={`${SOURCE_NAME[e.source]}: ${e.summary}`}>
                            {e.summary}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {current.artifacts.length > 0 && (
                <div>
                  <div className="mb-1.5 font-mono text-[10.5px] text-mist-dim">Files and documentation</div>
                  {current.artifacts.map((a) => (
                    <div key={a.name + (a.ref ?? '')} className="flex items-start gap-2 border-b border-line py-1.5 text-[12.5px]">
                      {a.kind === 'page' ? <Globe size={12} className="mt-0.5 shrink-0 text-mist" /> : <FileText size={12} className="mt-0.5 shrink-0 text-mint" />}
                      {a.ref && /^https?:/.test(a.ref) ? (
                        <a href={a.ref} target="_blank" rel="noreferrer" className="min-w-0 break-words text-bone-dim hover:text-bone">
                          {a.name}
                        </a>
                      ) : (
                        <span className="min-w-0 break-words font-mono text-[11.5px] text-bone-dim">{a.name}</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
              <Tag tone={current.origin === 'demo' ? 'mint' : 'mem'}>{current.origin === 'demo' ? 'sample records' : 'from backend'}</Tag>
            </>
          )}
        </aside>
      </div>
      <EventInspector event={inspect} onClose={() => setInspect(null)} />
    </div>
  )
}
