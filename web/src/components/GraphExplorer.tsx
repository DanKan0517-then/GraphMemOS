import { useEffect, useMemo, useRef, useState } from 'react'
import { Crosshair, Minus, Plus, RotateCcw, Route, Search, Tags, X } from 'lucide-react'
import { GraphCanvas, type GraphHandle } from './GraphCanvas'
import { DemoBadge, SOURCE_NAME, SourceIcon, Tag, cx } from './ui'
import type { GraphEdge, MemoryGraph, NodeType, Relation } from '../lib/types'

const TYPE_LABEL: Record<NodeType, string> = { episode: 'Episodes', project: 'Projects', file: 'Files', doc: 'Docs', commit: 'Commits', outcome: 'Outcomes', pr: 'Pull requests', meeting: 'Meetings' }

function shortestPath(graph: MemoryGraph, from: string, to: string): { nodes: string[]; edges: GraphEdge[] } | null {
  const adj = new Map<string, { to: string; e: GraphEdge }[]>()
  for (const e of graph.edges) {
    ;(adj.get(e.source) ?? adj.set(e.source, []).get(e.source)!).push({ to: e.target, e })
    ;(adj.get(e.target) ?? adj.set(e.target, []).get(e.target)!).push({ to: e.source, e })
  }
  const prev = new Map<string, { from: string; e: GraphEdge }>()
  const seen = new Set([from])
  const q = [from]
  while (q.length) {
    const cur = q.shift()!
    if (cur === to) break
    for (const { to: nxt, e } of adj.get(cur) ?? []) {
      if (seen.has(nxt)) continue
      seen.add(nxt)
      prev.set(nxt, { from: cur, e })
      q.push(nxt)
    }
  }
  if (!seen.has(to)) return null
  const nodes = [to]
  const edges: GraphEdge[] = []
  let c = to
  while (c !== from) {
    const p = prev.get(c)!
    edges.unshift(p.e)
    nodes.unshift(p.from)
    c = p.from
  }
  return { nodes, edges }
}

interface Props {
  graph: MemoryGraph
  variant?: 'embed' | 'full'
  reducedMotion: boolean
  demo: boolean
  sourceNote?: string
  initialSelected?: string | null
  focusEpisode?: string | null
}

export function GraphExplorer({ graph, variant = 'full', reducedMotion, demo, sourceNote, initialSelected = null, focusEpisode = null }: Props) {
  const full = variant === 'full'
  const gref = useRef<GraphHandle>(null)
  const [selected, setSelected] = useState<string | null>(initialSelected)
  const [query, setQuery] = useState('')
  const [types, setTypes] = useState<Set<NodeType>>(() => new Set(graph.nodes.map((n) => n.type)))
  const [rels, setRels] = useState<Set<Relation>>(() => new Set(graph.edges.map((e) => e.rel)))
  const [labels, setLabels] = useState<'all' | 'active'>('active')
  const [pathFrom, setPathFrom] = useState<string | null>(null)
  const [path, setPath] = useState<{ nodes: string[]; edges: GraphEdge[] } | null>(null)
  const [episodeTrace, setEpisodeTrace] = useState<string | null>(focusEpisode)

  const allTypes = useMemo(() => Array.from(new Set(graph.nodes.map((n) => n.type))), [graph])
  const allRels = useMemo(() => Array.from(new Set(graph.edges.map((e) => e.rel))), [graph])

  useEffect(() => {
    setTypes(new Set(graph.nodes.map((n) => n.type)))
    setRels(new Set(graph.edges.map((e) => e.rel)))
  }, [graph])

  const visible: MemoryGraph = useMemo(() => {
    const nodes = graph.nodes.filter((n) => types.has(n.type))
    const ids = new Set(nodes.map((n) => n.id))
    return { nodes, edges: graph.edges.filter((e) => rels.has(e.rel) && ids.has(e.source) && ids.has(e.target)) }
  }, [graph, types, rels])

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return visible.nodes.filter((n) => [n.label, n.sub ?? '', ...n.facts.map((f) => f[1])].some((s) => s.toLowerCase().includes(q)))
  }, [query, visible])

  // Episode trace: the episode, what it used, and the nodes inside it.
  const trace = useMemo(() => {
    if (!episodeTrace) return null
    const inner = new Set([episodeTrace, ...graph.nodes.filter((n) => n.episode === episodeTrace).map((n) => n.id)])
    graph.edges.forEach((e) => {
      if (e.source === episodeTrace && (e.rel === 'USED' || e.rel === 'COMMITTED_AS')) inner.add(e.target)
    })
    const edges = new Set(graph.edges.filter((e) => inner.has(e.source) && inner.has(e.target) && e.rel !== 'CONTAINS').map((e) => e.id))
    return { nodes: inner, edges }
  }, [episodeTrace, graph])

  const hlNodes = path ? new Set(path.nodes) : trace ? trace.nodes : matches.length ? new Set(matches.map((m) => m.id)) : null
  const hlEdges = path ? new Set(path.edges.map((e) => e.id)) : trace ? trace.edges : null

  const node = graph.nodes.find((n) => n.id === selected) ?? null
  const rel = node ? graph.edges.filter((e) => e.source === node.id || e.target === node.id) : []
  const episodes = graph.nodes.filter((n) => n.type === 'episode')

  const select = (id: string | null) => {
    if (pathFrom && id && id !== pathFrom) {
      setPath(shortestPath(visible, pathFrom, id))
      setPathFrom(null)
      setEpisodeTrace(null)
    }
    setSelected(id)
  }

  const toggle = <T,>(set: Set<T>, v: T, apply: (s: Set<T>) => void) => {
    const n = new Set(set)
    if (n.has(v)) n.delete(v)
    else n.add(v)
    apply(n)
  }

  const clearHighlights = () => {
    setPath(null)
    setPathFrom(null)
    setEpisodeTrace(null)
    setQuery('')
  }

  return (
    <div className={cx('grid overflow-hidden rounded-md border border-line-strong bg-ink-1', full ? 'h-full grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_320px]' : 'grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_300px]')}>
      <div className="flex min-w-0 flex-col">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
          <label className="relative flex min-w-[180px] flex-1 items-center sm:max-w-[260px]">
            <Search size={13} className="pointer-events-none absolute left-2.5 text-mist" />
            <input id={`graph-search-${variant}`} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search nodes" aria-label="Search nodes" className="field py-1.5 pl-8 text-[12.5px]" />
            {query && (
              <button className="absolute right-1.5 text-mist hover:text-bone" onClick={() => setQuery('')} aria-label="Clear search">
                <X size={13} />
              </button>
            )}
          </label>
          {matches.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {matches.slice(0, 4).map((m) => (
                <button key={m.id} className="chip" onClick={() => { select(m.id); gref.current?.focus(m.id) }}>
                  {m.label}
                </button>
              ))}
            </div>
          )}
          {query && !matches.length && <span className="font-mono text-[11px] text-mist">No matches</span>}
          <div className="ml-auto flex items-center gap-1">
            <button className={cx('chip', labels === 'all' && 'chip-on')} onClick={() => setLabels((l) => (l === 'all' ? 'active' : 'all'))} aria-pressed={labels === 'all'} title="Relationship labels">
              <Tags size={12} /> Labels
            </button>
            <button className="btn-quiet px-1.5" onClick={() => gref.current?.zoomBy(1.25)} aria-label="Zoom in">
              <Plus size={14} />
            </button>
            <button className="btn-quiet px-1.5" onClick={() => gref.current?.zoomBy(0.8)} aria-label="Zoom out">
              <Minus size={14} />
            </button>
            <button className="btn-quiet px-1.5" onClick={() => { clearHighlights(); setSelected(null); gref.current?.resetView() }} aria-label="Reset view">
              <RotateCcw size={14} />
            </button>
          </div>
        </div>
        {/* Filters */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-3 py-2">
          <span className="label mr-1">Nodes</span>
          {allTypes.map((t) => (
            <button key={t} className={cx('chip', types.has(t) && 'chip-on')} aria-pressed={types.has(t)} onClick={() => toggle(types, t, setTypes)}>
              {TYPE_LABEL[t]}
            </button>
          ))}
          {full && (
            <>
              <span className="label ml-3 mr-1">Relations</span>
              {allRels.map((r) => (
                <button key={r} className={cx('chip text-[10px]', rels.has(r) && 'chip-on')} aria-pressed={rels.has(r)} onClick={() => toggle(rels, r, setRels)}>
                  {r}
                </button>
              ))}
            </>
          )}
        </div>
        <div className={cx('relative', full ? 'min-h-[440px] flex-1' : 'min-h-[460px] flex-1')}>
          <div className="dotgrid absolute inset-0 opacity-30" />
          {visible.nodes.length ? (
            <GraphCanvas ref={gref} graph={visible} selectedId={selected} onSelect={select} highlightNodes={hlNodes} highlightEdges={hlEdges} edgeLabels={labels} interactive reducedMotion={reducedMotion} ariaLabel="Memory knowledge graph" />
          ) : (
            <div className="absolute inset-0 flex items-center justify-center p-8 text-center text-sm text-mist">All node types are filtered out. Turn one back on above.</div>
          )}
          <div className="pointer-events-none absolute left-3 top-3 flex flex-col gap-1.5">
            {demo && <DemoBadge>Sample graph</DemoBadge>}
            {pathFrom && <span className="pointer-events-auto rounded-sm border border-mem/40 bg-ink-0/90 px-2 py-1 font-mono text-[10.5px] text-mem">Select a second node to trace the path</span>}
          </div>
          {(path || trace) && (
            <div className="absolute bottom-3 left-3 right-3 flex flex-wrap items-center gap-2 rounded-sm border border-mem/30 bg-ink-0/95 px-3 py-2 text-[12px] sm:right-auto">
              <Route size={13} className="text-mem" />
              {path ? (
                <span className="text-bone-dim">
                  Path · {path.nodes.map((id) => graph.nodes.find((n) => n.id === id)?.label).join(' → ')}
                </span>
              ) : (
                <span className="text-bone-dim">Episode trace · {graph.nodes.find((n) => n.id === episodeTrace)?.label}</span>
              )}
              <button className="ml-1 text-mist hover:text-bone" onClick={clearHighlights} aria-label="Clear highlight">
                <X size={13} />
              </button>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-3 py-2 font-mono text-[10.5px] text-mist-dim">
          <span>{visible.nodes.length} nodes · {visible.edges.length} edges</span>
          <span>Drag nodes · scroll or pinch to zoom · drag background to pan</span>
          <span className="ml-auto">Dashed = connector added after the report</span>
        </div>
      </div>

      {/* Inspector */}
      <aside className="flex min-h-[260px] min-w-0 flex-col border-t border-line lg:border-l lg:border-t-0" aria-live="polite">
        <div className="border-b border-line px-4 py-3">
          <div className="label mb-2">Trace an episode</div>
          <div className="flex flex-wrap gap-1.5">
            {episodes.map((e) => (
              <button key={e.id} className={cx('chip', episodeTrace === e.id && 'chip-on')} onClick={() => { setPath(null); setEpisodeTrace(episodeTrace === e.id ? null : e.id); setSelected(e.id) }}>
                {e.label}
              </button>
            ))}
          </div>
        </div>
        {node ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto scroll-thin">
            <div className="border-b border-line px-4 py-4">
              <div className="label flex items-center gap-2">
                {node.source && <SourceIcon source={node.source} size={12} />}
                {TYPE_LABEL[node.type].replace(/s$/, '')}
                {node.extension && <Tag className="ml-1">added after report</Tag>}
              </div>
              <div className="mt-1.5 break-words font-display text-[26px] leading-tight text-bone">{node.label}</div>
              {node.sub && <div className="mt-0.5 break-all font-mono text-[11px] text-mist">{node.sub}</div>}
              {node.source && <div className="mt-1 font-mono text-[10.5px] text-mist-dim">captured by {SOURCE_NAME[node.source]}</div>}
            </div>
            <dl className="px-4 py-1">
              {node.facts.map(([k, v]) => (
                <div key={k} className="grid grid-cols-[86px_1fr] gap-3 border-b border-line py-2 text-[12.5px] last:border-0">
                  <dt className="label pt-0.5">{k}</dt>
                  <dd className="min-w-0 break-words text-bone-dim">{v}</dd>
                </div>
              ))}
            </dl>
            <div className="border-t border-line px-4 py-3">
              <div className="label mb-2">Relationships · {rel.length}</div>
              <ul className="flex flex-col">
                {rel.map((e) => {
                  const out = e.source === node.id
                  const other = graph.nodes.find((n) => n.id === (out ? e.target : e.source))
                  return (
                    <li key={e.id}>
                      <button className="flex w-full items-center gap-2 rounded px-1 py-1 text-left text-[12px] hover:bg-white/[0.03]" onClick={() => { select(other?.id ?? null); if (other) gref.current?.focus(other.id) }}>
                        <span className="w-[104px] shrink-0 font-mono text-[10px] tracking-[0.04em] text-mem/80">{out ? `${e.rel} →` : `← ${e.rel}`}</span>
                        <span className="truncate text-bone-dim">{other?.label}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
            <div className="mt-auto flex flex-wrap gap-2 border-t border-line px-4 py-3">
              <button className={cx('btn-ghost py-1.5 text-[12px]', pathFrom === node.id && 'border-mem/50 text-mem')} onClick={() => { setPath(null); setEpisodeTrace(null); setPathFrom(pathFrom === node.id ? null : node.id) }}>
                <Route size={13} /> {pathFrom === node.id ? 'Cancel path' : 'Trace path from here'}
              </button>
              <button className="btn-quiet text-[12px]" onClick={() => gref.current?.focus(node.id)}>
                <Crosshair size={13} /> Center
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 flex-col justify-center gap-2 px-5 py-8">
            <div className="label">Inspector</div>
            <p className="text-[13px] text-mist">Select a node to inspect it. To find how two artifacts are connected, select one, choose “Trace path from here”, then select the other.</p>
          </div>
        )}
        {sourceNote && <div className="border-t border-line px-4 py-2.5 font-mono text-[10.5px] leading-relaxed text-mist-dim">{sourceNote}</div>}
      </aside>
    </div>
  )
}
