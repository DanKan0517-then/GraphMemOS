import { useEffect } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { X } from 'lucide-react'
import { DemoBadge, KV, SOURCE_NAME, SourceIcon } from '../components/ui'
import { connectorById } from '../lib/connectors'
import { shortPath, stamp } from '../lib/format'
import { focusOn } from '../lib/router'
import { useStore } from '../lib/store'
import type { MemoryEvent } from '../lib/types'

export function EventInspector({ event, onClose }: { event: MemoryEvent | null; onClose: () => void }) {
  const { isDemo, data, reducedMotion } = useStore()
  useEffect(() => {
    if (!event) return
    const fn = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', fn)
    return () => window.removeEventListener('keydown', fn)
  }, [event, onClose])
  const ep = event?.episodeId ? data.episodes.find((e) => e.id === event.episodeId) : null
  const spec = event && event.source !== 'voice' ? connectorById[event.source] : null
  const json = event ? JSON.stringify({ id: event.id, timestamp: event.timestamp, source: event.source, type: event.type, project: event.project, artifact: event.artifact, title: event.title ?? null, line: event.line ?? null, column: event.column ?? null, attributes: event.attributes }, null, 2) : ''

  return (
    <AnimatePresence>
      {event && (
        <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Event details">
          <motion.button initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 bg-black/55" onClick={onClose} aria-label="Close" />
          <motion.aside
            initial={reducedMotion ? false : { x: 40, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={reducedMotion ? undefined : { x: 40, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="absolute inset-y-0 right-0 flex w-full max-w-[460px] flex-col border-l border-line-strong bg-ink-1"
            style={{ paddingTop: 'env(safe-area-inset-top, 0px)', paddingRight: 'env(safe-area-inset-right, 0px)' }}
          >
            <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
              <div className="min-w-0">
                <div className="label flex items-center gap-2">
                  <SourceIcon source={event.source} size={12} /> {SOURCE_NAME[event.source]} · {event.type}
                </div>
                <div className="mt-1.5 text-[16px] text-bone">{event.summary}</div>
                <div className="mt-1 font-mono text-[11px] text-mist">{event.id}</div>
              </div>
              <button className="btn-quiet px-1.5" onClick={onClose} aria-label="Close event details" autoFocus>
                <X size={16} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-3 scroll-thin">
              {isDemo && <DemoBadge className="mb-3">Sample event</DemoBadge>}
              <dl>
                <KV k="Time" v={stamp(event.timestamp)} mono />
                <KV k="Project" v={event.project ?? '—'} mono />
                <KV k="Artifact" v={event.artifact ? shortPath(event.artifact) : '—'} mono />
                {event.title && <KV k="Title" v={event.title} />}
                {event.line != null && <KV k="Position" v={`${event.line}:${event.column ?? 1}`} mono />}
                <KV
                  k="Episode"
                  v={
                    ep ? (
                      <button className="text-left text-mem hover:underline" onClick={() => { onClose(); focusOn('episodes', ep.id) }}>
                        {ep.id} · {ep.goal}
                      </button>
                    ) : (
                      'Not assigned'
                    )
                  }
                />
                {spec && <KV k="Connector" v={`${spec.name} · ${spec.report === 'built' ? (spec.runs === 'mac' ? 'built, Mac only' : 'built') : spec.report === 'not-in-report' ? 'proposed, not built' : spec.report === 'real' ? 'real in prototype' : 'scripted in prototype'}`} />}
              </dl>
              <div className="label mb-2 mt-5">Normalised record</div>
              <pre className="overflow-x-auto rounded-sm border border-line bg-ink-0 p-3 font-mono text-[11.5px] leading-relaxed text-bone-dim scroll-thin">{json}</pre>
              <p className="mt-3 text-[12px] text-mist">Secrets are scrubbed before an event is stored. Fields not shown here are not collected.</p>
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  )
}
