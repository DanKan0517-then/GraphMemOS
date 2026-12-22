import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { AlertTriangle, CornerDownLeft, Mic, MicOff, Square, Volume2, X } from 'lucide-react'
import { DemoBadge, PageHeader, Tag, cx } from '../../components/ui'
import { clock } from '../../lib/format'
import { routeVoice, VOICE_HELP, type VoiceOutcome } from '../../lib/reasoning'
import { useStore } from '../../lib/store'

type Phase = 'idle' | 'listening' | 'processing'

interface HistoryItem {
  id: number
  at: string
  transcript: string
  outcome: VoiceOutcome
  via: 'simulated' | 'browser' | 'typed'
  backendNote?: string
}

// Minimal typing for the Web Speech API, which TypeScript's DOM lib omits.
interface SR {
  lang: string
  interimResults: boolean
  continuous: boolean
  start(): void
  stop(): void
  abort(): void
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
}
const SpeechRec: (new () => SR) | undefined = typeof window !== 'undefined' ? ((window as unknown as Record<string, unknown>).SpeechRecognition ?? (window as unknown as Record<string, unknown>).webkitSpeechRecognition) as (new () => SR) | undefined : undefined

const INTENT_TONE: Record<string, 'mem' | 'amber' | 'rust' | 'default' | 'mint'> = { unknown: 'rust', forget: 'amber', confirm: 'amber', cancel: 'default' }

export function VoicePage() {
  const { data, isDemo, api, setCapturePaused, reducedMotion } = useStore()
  const [phase, setPhase] = useState<Phase>('idle')
  const [script, setScript] = useState(VOICE_HELP[3])
  const [typed, setTyped] = useState('')
  const [preview, setPreview] = useState('')
  const [useBrowser, setUseBrowser] = useState(false)
  const [micError, setMicError] = useState<string | null>(null)
  const [pending, setPending] = useState<{ episodeId: string } | null>(null)
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [current, setCurrent] = useState<HistoryItem | null>(null)
  const seq = useRef(0)
  const timer = useRef<number | null>(null)
  const rec = useRef<SR | null>(null)
  const heard = useRef('')
  const cancelled = useRef(false)

  const handle = useCallback(
    async (transcript: string, via: HistoryItem['via']) => {
      if (!transcript.trim()) {
        setPhase('idle')
        return
      }
      setPhase('processing')
      const outcome = routeVoice(transcript, data, pending)
      let backendNote: string | undefined
      if (!isDemo) {
        try {
          const r = await api.voiceText(outcome.parsed.normalized)
          outcome.speech = r.speech || outcome.speech
          outcome.actions = r.actions
          outcome.evidence = r.evidence
          backendNote = 'Handled by POST /voice/text.'
        } catch (e) {
          backendNote = `POST /voice/text is not available (${(e as Error).message}). It is planned in the report; the parse below ran in the browser and no action was sent.`
          outcome.actions = []
        }
      }
      if (outcome.parsed.intent === 'forget' && outcome.needsConfirmation && outcome.resolved) setPending({ episodeId: outcome.resolved })
      else if (outcome.parsed.intent === 'confirm' || outcome.parsed.intent === 'cancel') setPending(null)
      if (outcome.capture === 'pause') setCapturePaused(true)
      if (outcome.capture === 'resume') setCapturePaused(false)
      const item: HistoryItem = { id: ++seq.current, at: new Date().toISOString(), transcript, outcome, via, backendNote }
      setHistory((h) => [item, ...h].slice(0, 30))
      setCurrent(item)
      setPhase('idle')
      setPreview('')
    },
    [data, pending, isDemo, api, setCapturePaused],
  )

  const stopTimer = () => {
    if (timer.current) window.clearInterval(timer.current)
    timer.current = null
  }

  const start = () => {
    if (phase !== 'idle') return
    cancelled.current = false
    setMicError(null)
    setCurrent(null)
    setPreview('')
    heard.current = ''
    if (useBrowser && SpeechRec) {
      try {
        const r = new SpeechRec()
        r.lang = 'en-US'
        r.interimResults = true
        r.continuous = true
        r.onresult = (e) => {
          const t = Array.from(e.results).map((x) => x[0].transcript).join(' ')
          heard.current = t
          setPreview(t)
        }
        r.onerror = (e) => {
          setMicError(e.error === 'not-allowed' ? 'Microphone access was refused, so nothing was recorded. Use the simulated mode or type the command instead.' : `Speech recognition error: ${e.error}`)
          setPhase('idle')
        }
        r.onend = () => {
          rec.current = null
          if (!cancelled.current && heard.current) handle(heard.current, 'browser')
          else setPhase('idle')
        }
        rec.current = r
        r.start()
        setPhase('listening')
      } catch (err) {
        setMicError(`Could not start speech recognition: ${(err as Error).message}`)
      }
      return
    }
    // Simulated: reveal the chosen script word by word while the button is held.
    const words = script.split(' ')
    let i = 0
    setPhase('listening')
    timer.current = window.setInterval(() => {
      i += 1
      setPreview(words.slice(0, i).join(' '))
      if (i >= words.length) stopTimer()
    }, reducedMotion ? 0 : 140)
  }

  const finish = () => {
    if (phase !== 'listening') return
    if (rec.current) {
      rec.current.stop()
      return
    }
    stopTimer()
    handle(script, 'simulated')
  }

  const cancel = () => {
    cancelled.current = true
    stopTimer()
    rec.current?.abort()
    rec.current = null
    setPreview('')
    setPhase('idle')
  }

  useEffect(() => {
    const fn = (e: KeyboardEvent) => e.key === 'Escape' && phase === 'listening' && cancel()
    window.addEventListener('keydown', fn)
    return () => window.removeEventListener('keydown', fn)
  })
  useEffect(() => () => { stopTimer(); rec.current?.abort() }, [])

  const submitTyped = (e: FormEvent) => {
    e.preventDefault()
    if (!typed.trim()) return
    handle(typed, 'typed')
    setTyped('')
  }

  const o = current?.outcome
  const listening = phase === 'listening'

  return (
    <div className="flex flex-col gap-6">
      <PageHeader eyebrow="Voice commands" title="Talk to your memory" aside={<><DemoBadge>Interactive demonstration</DemoBadge><Tag>voice layer: designed, not integrated</Tag></>}>
        Push to talk, speak a command, release. Speech recognition is not connected in this build, so the default mode simulates the transcript of a command you choose. The parsing, time resolution and entity matching below run for real in the browser, following report Section 4.9.
      </PageHeader>

      <div className="grid gap-6 xl:grid-cols-[380px_1fr]">
        {/* Control */}
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-col items-center gap-5 rounded-md border border-line bg-ink-1 px-5 py-8">
            <div className="relative">
              {listening && !reducedMotion && (
                <>
                  <span className="absolute inset-0 animate-ping rounded-full bg-mem/20" />
                  <span className="absolute -inset-3 rounded-full border border-mem/30" />
                </>
              )}
              <button
                onPointerDown={(e) => {
                  e.preventDefault()
                  start()
                }}
                onPointerUp={finish}
                onPointerLeave={() => listening && finish()}
                onKeyDown={(e) => {
                  if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                    e.preventDefault()
                    start()
                  }
                }}
                onKeyUp={(e) => {
                  if (e.key === ' ' || e.key === 'Enter') finish()
                }}
                aria-pressed={listening}
                aria-label={listening ? 'Recording. Release to send, Escape to cancel' : 'Hold to talk'}
                className={cx('relative flex h-28 w-28 items-center justify-center rounded-full border transition-all duration-150', listening ? 'scale-[1.04] border-mem bg-mem text-ink-0' : phase === 'processing' ? 'border-line-strong bg-ink-3 text-mist' : 'border-line-strong bg-ink-2 text-bone hover:border-mist-dim')}
              >
                {listening ? <Square size={26} fill="currentColor" /> : <Mic size={30} />}
              </button>
            </div>
            <div className="text-center" aria-live="assertive">
              <div className={cx('font-mono text-[11px] uppercase tracking-[0.14em]', listening ? 'text-mem' : 'text-mist')}>{listening ? (useBrowser ? '● Recording · microphone on' : '● Listening · simulated') : phase === 'processing' ? 'Processing…' : 'Hold to talk'}</div>
              <div className="mt-1 text-[12px] text-mist-dim">{listening ? 'Release to send · Esc to cancel' : 'Hold the button, or hold Space while it is focused'}</div>
            </div>
            {listening && (
              <button className="btn-ghost py-1.5 text-[12px]" onPointerDown={(e) => e.stopPropagation()} onClick={cancel}>
                <X size={13} /> Cancel
              </button>
            )}
            <div className="min-h-[48px] w-full rounded-sm border border-line bg-ink-0 px-3 py-2.5">
              <div className="label mb-1">Transcript preview</div>
              <div className={cx('text-[14px]', preview ? 'text-bone' : 'text-mist-dim')}>
                {preview || (listening ? '…' : 'Nothing recorded')}
                {listening && <span className="ml-0.5 inline-block h-3.5 w-px translate-y-0.5 animate-pulse bg-mem" />}
              </div>
            </div>
          </div>

          <div className="rounded-md border border-line p-4">
            <div className="label mb-2">Input</div>
            <label className="flex items-start gap-2.5 text-[13px]">
              <input type="radio" name="voice-src" checked={!useBrowser} onChange={() => setUseBrowser(false)} className="mt-1 accent-[#63F5A6]" />
              <span>
                <span className="text-bone">Simulated transcription</span>
                <span className="block text-[12px] text-mist">No microphone. Holding the button plays back the command chosen below.</span>
              </span>
            </label>
            <label className={cx('mt-2.5 flex items-start gap-2.5 text-[13px]', !SpeechRec && 'opacity-50')}>
              <input type="radio" name="voice-src" checked={useBrowser} disabled={!SpeechRec} onChange={() => setUseBrowser(true)} className="mt-1 accent-[#63F5A6]" />
              <span>
                <span className="text-bone">This browser’s speech recognition</span>
                <span className="block text-[12px] text-mist">{SpeechRec ? 'Opens the microphone only while you hold the button. Uses the browser’s recogniser, not GraphMemOS on-device STT, and may send audio to the browser vendor.' : 'Not supported in this browser.'}</span>
              </span>
            </label>
            {micError && (
              <p className="mt-3 flex gap-2 text-[12px] text-rust">
                <MicOff size={13} className="mt-0.5 shrink-0" /> {micError}
              </p>
            )}
            {!useBrowser && (
              <div className="mt-4">
                <div className="label mb-1.5">Command to simulate</div>
                <div className="flex flex-wrap gap-1.5">
                  {VOICE_HELP.map((c) => (
                    <button key={c} onClick={() => setScript(c)} className={cx('chip', script === c && 'chip-on')}>
                      {c}
                    </button>
                  ))}
                  {pending && (
                    <>
                      <button onClick={() => setScript('yes')} className={cx('chip', script === 'yes' && 'chip-on')}>yes</button>
                      <button onClick={() => setScript('no')} className={cx('chip', script === 'no' && 'chip-on')}>no</button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

          <form onSubmit={submitTyped} className="rounded-md border border-line p-4">
            <label htmlFor="voice-typed" className="label mb-1.5 block">
              Or type it
            </label>
            <div className="flex gap-2">
              <input id="voice-typed" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="open database dot py" className="field" maxLength={160} />
              <button className="btn-ghost px-2.5" disabled={!typed.trim()} aria-label="Send command">
                <CornerDownLeft size={14} />
              </button>
            </div>
            <p className="mt-1.5 text-[11.5px] text-mist-dim">Every command has a typed equivalent (report NFR8).</p>
          </form>
        </div>

        {/* Pipeline result */}
        <div className="flex min-w-0 flex-col gap-6">
          <div className="overflow-hidden rounded-md border border-line bg-ink-1">
            <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
              <span className="label">Pipeline</span>
              {pending && <Tag tone="amber">awaiting confirmation</Tag>}
            </div>
            <AnimatePresence mode="wait">
              {o ? (
                <motion.div key={current!.id} initial={reducedMotion ? false : { opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="divide-y divide-line">
                  {[
                    ['Transcript', <span key="t">{current!.transcript} <span className="font-mono text-[10.5px] text-mist-dim">· {current!.via}</span></span>],
                    ['Normalised', <span key="n" className="font-mono text-[12.5px]">{o.parsed.normalized}</span>],
                    [
                      'Intent',
                      <span key="i" className="flex flex-wrap items-center gap-2">
                        <Tag tone={INTENT_TONE[o.parsed.intent] ?? 'mem'}>{o.parsed.intent.toUpperCase()}</Tag>
                        {o.parsed.target && <span className="font-mono text-[12px] text-bone-dim">target = “{o.parsed.target}”</span>}
                        {o.parsed.time && <span className="font-mono text-[12px] text-bone-dim">time = {o.parsed.time.phrase}{o.parsed.time.point ? ` (${o.parsed.time.point.toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })})` : ''}</span>}
                        <span className="font-mono text-[10.5px] text-mist-dim">rule: {o.parsed.rule}</span>
                      </span>,
                    ],
                    ['Resolved', <span key="r" className={cx('font-mono text-[12px]', o.resolved ? 'text-mem' : 'text-mist')}>{o.resolved ?? 'Nothing to resolve'}</span>],
                  ].map(([k, v]) => (
                    <div key={k as string} className="grid grid-cols-[96px_1fr] gap-3 px-4 py-3 text-[13.5px] text-bone">
                      <span className="label pt-0.5">{k}</span>
                      <span className="min-w-0 break-words">{v}</span>
                    </div>
                  ))}
                  <div className="grid grid-cols-[96px_1fr] gap-3 bg-ink-2 px-4 py-4">
                    <span className="label flex items-start gap-1.5 pt-0.5">
                      <Volume2 size={12} /> Reply
                    </span>
                    <div className="min-w-0">
                      <p className="text-[15px] text-bone">{o.speech}</p>
                      {o.detail && o.detail !== o.speech && (
                        <div className="mt-3 border-t border-line pt-3">
                          <div className="mb-1 font-mono text-[10px] uppercase tracking-[0.1em] text-mist-dim">Full answer, shown on screen</div>
                          <p className="whitespace-pre-line text-[13px] text-bone-dim">{o.detail}</p>
                        </div>
                      )}
                      {o.actions.length > 0 && (
                        <div className="mt-3 rounded-sm border border-line bg-ink-0 px-3 py-2 font-mono text-[11.5px]">
                          <div className="mb-1 text-[10px] uppercase tracking-[0.1em] text-mist-dim">Dry run · not executed</div>
                          {o.actions.map((a) => (
                            <div key={a} className="break-all text-bone-dim">
                              <span className="text-mem">$ </span>
                              {a}
                            </div>
                          ))}
                        </div>
                      )}
                      {current!.backendNote && (
                        <p className="mt-3 flex gap-2 text-[12px] text-amber">
                          <AlertTriangle size={13} className="mt-0.5 shrink-0" /> {current!.backendNote}
                        </p>
                      )}
                      {o.needsConfirmation && (
                        <div className="mt-3 flex gap-2">
                          <button className="btn-ghost py-1.5 text-[12px]" onClick={() => handle('yes', 'typed')}>
                            Yes, forget it
                          </button>
                          <button className="btn-quiet text-[12px]" onClick={() => handle('no', 'typed')}>
                            No
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </motion.div>
              ) : (
                <motion.div key="empty" initial={false} animate={{ opacity: 1 }} className="px-5 py-10">
                  <div className="font-display text-[24px] text-bone">Hold the button to try a command.</div>
                  <p className="mt-2 max-w-[56ch] text-[13px] text-mist">You will see each stage: the transcript, its normalised form, the recognised intent and slots, what it resolved to in memory, and the reply GraphMemOS would speak.</p>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <section>
            <h2 className="label mb-3">Command history</h2>
            {history.length ? (
              <ul className="overflow-hidden rounded-md border border-line">
                {history.map((h) => (
                  <li key={h.id}>
                    <button onClick={() => setCurrent(h)} className={cx('grid w-full grid-cols-[52px_1fr_auto] items-center gap-3 border-b border-line px-3 py-2.5 text-left last:border-0', current?.id === h.id ? 'bg-white/[0.04]' : 'hover:bg-white/[0.02]')}>
                      <span className="font-mono text-[11px] text-mist">{clock(h.at)}</span>
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] text-bone">“{h.transcript}”</span>
                        <span className="block truncate text-[12px] text-mist">{h.outcome.speech}</span>
                      </span>
                      <Tag tone={INTENT_TONE[h.outcome.parsed.intent] ?? 'mem'}>{h.outcome.parsed.intent}</Tag>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rounded-md border border-dashed border-line-strong px-4 py-5 text-[13px] text-mist">No commands yet. In the real system each handled command is also written to memory as a voice_command event, without audio.</p>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
