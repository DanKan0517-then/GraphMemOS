import { useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { ArrowDown, ArrowRight, Maximize2 } from 'lucide-react'
import { GraphCanvas, type GraphHandle } from '../components/GraphCanvas'
import { DemoBadge, SOURCE_NAME, SourceIcon, cx } from '../components/ui'
import { heroGraph } from '../lib/demo'
import { useStore } from '../lib/store'

const TYPE_LABEL: Record<string, string> = { episode: 'Episode', project: 'Project', file: 'File', doc: 'Documentation', commit: 'Git commit', outcome: 'Outcome', pr: 'Pull request', meeting: 'Meeting' }

export function Hero() {
  const { reducedMotion } = useStore()
  const [selected, setSelected] = useState<string | null>('ep-001')
  const gref = useRef<GraphHandle>(null)
  const node = heroGraph.nodes.find((n) => n.id === selected) ?? null
  const relations = useMemo(() => {
    if (!selected) return []
    return heroGraph.edges
      .filter((e) => e.source === selected || e.target === selected)
      .map((e) => {
        const out = e.source === selected
        const other = heroGraph.nodes.find((n) => n.id === (out ? e.target : e.source))!
        return { e, out, other }
      })
  }, [selected])
  const hl = useMemo(() => (selected ? new Set(relations.map((r) => r.e.id)) : null), [relations, selected])
  const hn = useMemo(() => (selected ? new Set([selected, ...relations.map((r) => r.other.id)]) : null), [relations, selected])

  const fade = (d: number) => (reducedMotion ? {} : { initial: { opacity: 0, y: 14 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.6, delay: d, ease: [0.2, 0.7, 0.2, 1] } })

  return (
    <section id="top" className="relative overflow-hidden">
      <div className="dotgrid pointer-events-none absolute inset-0 opacity-60 [mask-image:radial-gradient(ellipse_at_70%_20%,black,transparent_70%)]" />
      <div className="gutter relative mx-auto max-w-[1360px] pb-16 pt-14 md:pt-20">
        <motion.div {...fade(0)} className="font-mono text-[11px] tracking-[0.16em] text-mist">
          <span className="text-mem">●</span> LOCAL-FIRST MEMORY <span className="text-mist-faint">/</span> GRAPH + VECTOR + TIME <span className="text-mist-faint">/</span> BUILT FOR DEVELOPERS
        </motion.div>

        <div className="mt-8 grid gap-10 lg:grid-cols-12 lg:items-end">
          <motion.h1 {...fade(0.08)} className="font-display text-[clamp(56px,10.5vw,148px)] leading-[0.9] tracking-[-0.025em] text-bone lg:col-span-8">
            Your work
            <br />
            has a <em className="italic text-[#F4F1EA]">memory</em>
            <span className="text-mem">.</span>
          </motion.h1>
          <motion.div {...fade(0.18)} className="flex flex-col gap-6 lg:col-span-4 lg:pb-4">
            <p className="max-w-[46ch] text-[16px] leading-relaxed text-bone-dim">An episodic memory system that connects your developer activity, reconstructs the reasoning behind past decisions, and brings you back to where you left off.</p>
            <div className="flex flex-wrap gap-2.5">
              <a href="#explorer" className="btn-primary px-4 py-2.5">
                Explore the Memory <ArrowRight size={15} />
              </a>
              <a href="#install" className="btn-ghost px-4 py-2.5">
                Install on Your Computer <ArrowDown size={15} />
              </a>
            </div>
          </motion.div>
        </div>

        {/* Product window */}
        <motion.div {...fade(0.3)} className="relative mt-14 overflow-hidden rounded-lg border border-line-strong bg-ink-1 shadow-[0_40px_120px_-40px_rgba(0,0,0,0.9)]">
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex gap-1.5" aria-hidden>
                <span className="h-2.5 w-2.5 rounded-full bg-[#2A2F37]" />
                <span className="h-2.5 w-2.5 rounded-full bg-[#2A2F37]" />
                <span className="h-2.5 w-2.5 rounded-full bg-[#2A2F37]" />
              </div>
              <span className="truncate font-mono text-[11px] text-mist">memory / shopapi / ep-001 · 18:00 → 19:05</span>
            </div>
            <div className="flex items-center gap-2">
              <DemoBadge>Sample graph</DemoBadge>
              <button className="btn-quiet hidden px-1.5 sm:inline-flex" onClick={() => gref.current?.resetView()} aria-label="Reset graph view">
                <Maximize2 size={14} />
              </button>
            </div>
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="relative h-[380px] border-b border-line md:h-[460px] lg:border-b-0 lg:border-r">
              <div className="dotgrid absolute inset-0 opacity-40" />
              <GraphCanvas ref={gref} graph={heroGraph} selectedId={selected} onSelect={setSelected} highlightEdges={hl} highlightNodes={hn} edgeLabels="active" interactive={false} reveal reducedMotion={reducedMotion} compact ariaLabel="Sample memory graph of the JWT authentication session" />
              <div className="pointer-events-none absolute bottom-3 left-4 font-mono text-[10.5px] text-mist-dim">Click a node · drag to rearrange</div>
            </div>
            <aside className="flex min-h-[300px] flex-col" aria-live="polite">
              {node ? (
                <>
                  <div className="border-b border-line px-5 py-4">
                    <div className="label flex items-center gap-2">
                      {node.source && <SourceIcon source={node.source} size={12} />}
                      {TYPE_LABEL[node.type]}
                      {node.source && <span className="text-mist-dim">· via {SOURCE_NAME[node.source]}</span>}
                    </div>
                    <div className="mt-1.5 font-display text-[28px] leading-tight text-bone">{node.label}</div>
                    {node.sub && <div className="mt-0.5 font-mono text-[11px] text-mist">{node.sub}</div>}
                  </div>
                  <dl className="px-5 py-2">
                    {node.facts.slice(0, 4).map(([k, v]) => (
                      <div key={k} className="grid grid-cols-[84px_minmax(0,1fr)] gap-3 border-b border-line py-2 text-[12.5px] last:border-0">
                        <dt className="label pt-0.5">{k}</dt>
                        <dd className="text-bone-dim">{v}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className="mt-auto border-t border-line px-5 py-3">
                    <div className="label mb-2">Relationships</div>
                    <ul className="flex flex-col gap-1">
                      {relations.map(({ e, out, other }) => (
                        <li key={e.id}>
                          <button onClick={() => setSelected(other.id)} className="group flex w-full items-center gap-2 rounded px-1 py-1 text-left text-[12px] hover:bg-white/[0.03]">
                            <span className={cx('w-[92px] shrink-0 font-mono text-[10px] tracking-[0.06em]', 'text-mem/80')}>{out ? e.rel : `← ${e.rel}`}</span>
                            <span className="truncate text-bone-dim group-hover:text-bone">{other.label}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                </>
              ) : (
                <div className="flex flex-1 flex-col justify-center gap-2 px-6 py-10">
                  <div className="label">Inspector</div>
                  <p className="text-sm text-mist">Select a node to see what GraphMemOS remembers about it and how it connects to the rest of the session.</p>
                </div>
              )}
            </aside>
          </div>
        </motion.div>
        <p className="mt-5 max-w-[80ch] font-mono text-[11px] leading-relaxed text-mist-dim">The session above is the running example from the GraphMemOS report: a JWT authentication task in a FastAPI project, segmented into one episode by the Memory Formation Engine.</p>
      </div>
    </section>
  )
}
