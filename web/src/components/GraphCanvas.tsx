import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationLinkDatum, type SimulationNodeDatum } from 'd3-force'
import { select } from 'd3-selection'
import { zoom as d3zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom'
import 'd3-transition'
import type { GraphEdge, GraphNode, MemoryGraph, NodeType } from '../lib/types'
import { cx } from './ui'

type SimNode = GraphNode & SimulationNodeDatum
type SimLink = SimulationLinkDatum<SimNode> & { edge: GraphEdge }

export interface GraphHandle {
  resetView: () => void
  zoomBy: (k: number) => void
  focus: (id: string) => void
}

interface Props {
  graph: MemoryGraph
  selectedId?: string | null
  onSelect?: (id: string | null) => void
  highlightNodes?: Set<string> | null
  highlightEdges?: Set<string> | null
  edgeLabels?: 'all' | 'active' | 'none'
  interactive?: boolean
  reveal?: boolean
  reducedMotion?: boolean
  className?: string
  ariaLabel?: string
  compact?: boolean
}

const RADIUS: Record<NodeType, number> = { episode: 15, project: 13, file: 11, doc: 10, commit: 9, outcome: 9, pr: 10, meeting: 10 }

const LINK_DIST: Partial<Record<GraphEdge['rel'], number>> = { NEXT: 170, CONTAINS: 120, PART_OF: 125, USED: 120 }

function tone(n: GraphNode) {
  if (n.type === 'episode') return '#63F5A6'
  if (n.type === 'doc') return '#8FE3D6'
  if (n.type === 'commit') return '#E9B460'
  if (n.type === 'outcome') return n.id.includes('fail') ? '#E5826B' : n.id.includes('fix') ? '#63F5A6' : '#8FE3D6'
  if (n.type === 'pr' || n.type === 'meeting') return '#8A93A0'
  return '#ECE8E1'
}

function NodeShape({ n, active }: { n: GraphNode; active: boolean }) {
  const c = tone(n)
  const dash = n.extension ? '3 3' : undefined
  const sw = active ? 1.8 : 1.3
  const fill = '#0C0E12'
  switch (n.type) {
    case 'episode':
      return (
        <g>
          <circle r={15} fill={fill} stroke={c} strokeWidth={sw} />
          <circle r={9.5} fill="none" stroke={c} strokeOpacity={0.45} strokeWidth={1} />
          <circle r={3.2} fill={c} />
        </g>
      )
    case 'project':
      return <rect x={-10} y={-10} width={20} height={20} transform="rotate(45)" fill={fill} stroke={c} strokeOpacity={0.8} strokeWidth={sw} />
    case 'file':
      return (
        <g>
          <path d="M-8 -11 H3 L8 -6 V11 H-8 Z" fill={fill} stroke={c} strokeWidth={sw} strokeLinejoin="round" />
          <path d="M3 -11 V-6 H8" fill="none" stroke={c} strokeWidth={1} strokeOpacity={0.6} />
          <path d="M-4.5 -1 H4.5 M-4.5 3 H2.5" stroke={c} strokeOpacity={0.5} strokeWidth={1} />
        </g>
      )
    case 'doc':
      return (
        <g>
          <circle r={10} fill={fill} stroke={c} strokeWidth={sw} strokeDasharray={dash} />
          <path d="M-5 -2.5 H5 M-5 1 H5 M-5 4.5 H2" stroke={c} strokeOpacity={0.7} strokeWidth={1} />
        </g>
      )
    case 'commit':
      return (
        <g>
          <path d="M-16 0 H-7 M7 0 H16" stroke={c} strokeWidth={1.3} />
          <circle r={7} fill={fill} stroke={c} strokeWidth={sw} />
        </g>
      )
    case 'outcome':
      if (n.id.includes('fail')) return <path d="M0 -10 L10 8 H-10 Z" fill={fill} stroke={c} strokeWidth={sw} strokeLinejoin="round" />
      return (
        <g>
          <circle r={9} fill={n.id.includes('fix') ? 'rgba(99,245,166,0.16)' : fill} stroke={c} strokeWidth={sw} />
          {n.id.includes('pass') ? <path d="M-4 0.5 L-1 3.5 L4.5 -2.5" fill="none" stroke={c} strokeWidth={1.4} /> : <circle r={2.6} fill={c} />}
        </g>
      )
    case 'pr':
      return (
        <g>
          <rect x={-11} y={-9} width={22} height={18} rx={3} fill={fill} stroke={c} strokeWidth={sw} strokeDasharray={dash} />
          <path d="M-4 -4 V4 M4 -4 V4 M-4 -4 L4 -1" stroke={c} strokeWidth={1} />
        </g>
      )
    case 'meeting':
      return (
        <g>
          <rect x={-10} y={-9} width={20} height={18} rx={2} fill={fill} stroke={c} strokeWidth={sw} strokeDasharray={dash} />
          <path d="M-10 -4 H10 M-5 -12 V-7 M5 -12 V-7" stroke={c} strokeWidth={1} />
        </g>
      )
  }
}

export const GraphCanvas = forwardRef<GraphHandle, Props>(function GraphCanvas(
  { graph, selectedId = null, onSelect, highlightNodes, highlightEdges, edgeLabels = 'active', interactive = true, reveal = false, reducedMotion = false, className, ariaLabel = 'Knowledge graph', compact = false },
  ref,
) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const simRef = useRef<Simulation<SimNode, SimLink> | null>(null)
  const nodesRef = useRef<SimNode[]>([])
  const linksRef = useRef<SimLink[]>([])
  const posCache = useRef(new Map<string, { x: number; y: number }>())
  const zoomRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null)
  const [size, setSize] = useState({ w: 800, h: 520 })
  const [transform, setTransform] = useState<ZoomTransform>(zoomIdentity)
  const [, setFrame] = useState(0)
  const [hover, setHover] = useState<string | null>(null)
  const [revealed, setRevealed] = useState(reveal && !reducedMotion ? 0 : Number.POSITIVE_INFINITY)
  const raf = useRef(0)

  // Track container size.
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => {
      const { width, height } = e.contentRect
      if (width > 0 && height > 0) setSize({ w: width, h: height })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const key = useMemo(() => graph.nodes.map((n) => n.id).join('|') + '#' + graph.edges.map((e) => e.id).join('|'), [graph])

  const fitTransform = useCallback(() => {
    const ns = nodesRef.current
    if (!ns.length) return zoomIdentity
    const xs = ns.map((n) => n.x ?? 0)
    const ys = ns.map((n) => n.y ?? 0)
    const pad = compact ? 46 : 70
    const minX = Math.min(...xs) - pad
    const maxX = Math.max(...xs) + pad
    const minY = Math.min(...ys) - pad
    const maxY = Math.max(...ys) + pad + 14
    const k = Math.min(size.w / (maxX - minX), size.h / (maxY - minY), compact ? 1.25 : 1.6)
    return zoomIdentity.translate(size.w / 2 - (k * (minX + maxX)) / 2, size.h / 2 - (k * (minY + maxY)) / 2).scale(k)
  }, [size, compact])

  // (Re)build the simulation when the graph changes.
  useEffect(() => {
    const nodes: SimNode[] = graph.nodes.map((n) => {
      const p = posCache.current.get(n.id)
      return { ...n, x: p?.x, y: p?.y }
    })
    const byId = new Map(nodes.map((n) => [n.id, n]))
    const links: SimLink[] = graph.edges.filter((e) => byId.has(e.source) && byId.has(e.target)).map((e) => ({ source: e.source, target: e.target, edge: e }))
    nodesRef.current = nodes
    linksRef.current = links
    const sim = forceSimulation<SimNode, SimLink>(nodes)
      .force('link', forceLink<SimNode, SimLink>(links).id((d) => d.id).distance((l) => LINK_DIST[l.edge.rel] ?? 110).strength(0.35))
      .force('charge', forceManyBody().strength(compact ? -800 : -900))
      .force('collide', forceCollide<SimNode>().radius((d) => RADIUS[d.type] + (compact ? 34 : 40)))
      .force('center', forceCenter(0, 0))
      .force('x', forceX(0).strength(0.04))
      .force('y', forceY(0).strength(compact ? 0.09 : 0.06))
      .stop()
    const fresh = nodes.some((n) => n.x === undefined)
    sim.tick(fresh ? 320 : 60)
    simRef.current = sim
    sim.on('tick', () => {
      cancelAnimationFrame(raf.current)
      raf.current = requestAnimationFrame(() => {
        nodesRef.current.forEach((n) => posCache.current.set(n.id, { x: n.x ?? 0, y: n.y ?? 0 }))
        setFrame((f) => f + 1)
      })
    })
    nodes.forEach((n) => posCache.current.set(n.id, { x: n.x ?? 0, y: n.y ?? 0 }))
    setFrame((f) => f + 1)
    return () => {
      sim.stop()
      cancelAnimationFrame(raf.current)
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  // Zoom and pan.
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const z = d3zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.3, 3])
      .filter((ev: Event) => {
        if (!interactive) return false
        const t = ev.target as Element
        if (t.closest('[data-node]')) return false
        return !(ev as MouseEvent).button
      })
      .on('zoom', (ev) => setTransform(ev.transform))
    zoomRef.current = z
    const sel = select(svg)
    sel.call(z)
    sel.on('dblclick.zoom', null)
    sel.call(z.transform, fitTransform())
    return () => {
      sel.on('.zoom', null)
    }
  }, [interactive, fitTransform, key])

  // Staggered reveal of relationships.
  useEffect(() => {
    if (!reveal || reducedMotion) {
      setRevealed(Number.POSITIVE_INFINITY)
      return
    }
    setRevealed(0)
    let i = 0
    const total = graph.edges.length
    const id = window.setInterval(() => {
      i += 1
      setRevealed(i)
      if (i >= total) window.clearInterval(id)
    }, 150)
    return () => window.clearInterval(id)
  }, [reveal, reducedMotion, key, graph.edges.length])

  const animateTo = useCallback(
    (t: ZoomTransform) => {
      const svg = svgRef.current
      const z = zoomRef.current
      if (!svg || !z) return
      const sel = select(svg)
      if (reducedMotion) sel.call(z.transform, t)
      else sel.transition().duration(450).call(z.transform, t)
    },
    [reducedMotion],
  )

  useImperativeHandle(ref, () => ({
    resetView: () => {
      nodesRef.current.forEach((n) => {
        n.fx = null
        n.fy = null
      })
      animateTo(fitTransform())
    },
    zoomBy: (k) => {
      const svg = svgRef.current
      const z = zoomRef.current
      if (svg && z) select(svg).transition().duration(reducedMotion ? 0 : 250).call(z.scaleBy, k)
    },
    focus: (id) => {
      const n = nodesRef.current.find((x) => x.id === id)
      if (!n) return
      const k = Math.max(transform.k, 1.15)
      animateTo(zoomIdentity.translate(size.w / 2 - k * (n.x ?? 0), size.h / 2 - k * (n.y ?? 0)).scale(k))
    },
  }))

  // Node dragging (pointer events, so it works with touch too).
  const drag = useRef<{ id: string; sx: number; sy: number; moved: boolean } | null>(null)
  const toGraph = (clientX: number, clientY: number) => {
    const r = svgRef.current!.getBoundingClientRect()
    return { x: (clientX - r.left - transform.x) / transform.k, y: (clientY - r.top - transform.y) / transform.k }
  }
  const onNodeDown = (e: RPointerEvent, id: string) => {
    e.stopPropagation()
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
    drag.current = { id, sx: e.clientX, sy: e.clientY, moved: false }
  }
  const onNodeMove = (e: RPointerEvent) => {
    const d = drag.current
    if (!d) return
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 4) return
    const n = nodesRef.current.find((x) => x.id === d.id)
    if (!n) return
    if (!d.moved) {
      d.moved = true
      simRef.current?.alphaTarget(0.25).restart()
    }
    const p = toGraph(e.clientX, e.clientY)
    n.fx = p.x
    n.fy = p.y
  }
  const onNodeUp = (e: RPointerEvent) => {
    const d = drag.current
    drag.current = null
    if (!d) return
    ;(e.target as Element).releasePointerCapture?.(e.pointerId)
    const n = nodesRef.current.find((x) => x.id === d.id)
    if (d.moved) {
      simRef.current?.alphaTarget(0)
      if (n) {
        n.fx = null
        n.fy = null
      }
    } else onSelect?.(selectedId === d.id ? null : d.id)
  }

  const nodes = nodesRef.current
  const links = linksRef.current
  const hasHL = !!(highlightNodes && highlightNodes.size)
  const activeNode = hover ?? selectedId
  const neighbourEdges = new Set(links.filter((l) => activeNode && ((l.source as SimNode).id === activeNode || (l.target as SimNode).id === activeNode)).map((l) => l.edge.id))

  return (
    <div ref={wrapRef} className={cx('relative h-full w-full touch-none select-none', className)}>
      <svg ref={svgRef} width={size.w} height={size.h} role="group" aria-label={ariaLabel} className={cx('block', interactive && 'cursor-grab active:cursor-grabbing')} onClick={(e) => e.target === svgRef.current && onSelect?.(null)}>
        <defs>
          <marker id="gm-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0 0 L10 5 L0 10 z" fill="rgba(160,174,192,0.45)" />
          </marker>
          <marker id="gm-arrow-on" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0 0 L10 5 L0 10 z" fill="#63F5A6" />
          </marker>
        </defs>
        <g transform={transform.toString()}>
          {links.map((l, i) => {
            if (i >= revealed) return null
            const s = l.source as SimNode
            const t = l.target as SimNode
            const dx = (t.x ?? 0) - (s.x ?? 0)
            const dy = (t.y ?? 0) - (s.y ?? 0)
            const len = Math.hypot(dx, dy) || 1
            const ux = dx / len
            const uy = dy / len
            const x1 = (s.x ?? 0) + ux * (RADIUS[s.type] + 3)
            const y1 = (s.y ?? 0) + uy * (RADIUS[s.type] + 3)
            const x2 = (t.x ?? 0) - ux * (RADIUS[t.type] + 5)
            const y2 = (t.y ?? 0) - uy * (RADIUS[t.type] + 5)
            const on = highlightEdges?.has(l.edge.id) || neighbourEdges.has(l.edge.id)
            const dim = hasHL && !highlightEdges?.has(l.edge.id)
            const showLabel = edgeLabels === 'all' || (edgeLabels === 'active' && on)
            const mx = (x1 + x2) / 2
            const my = (y1 + y2) / 2
            const w = l.edge.rel.length * 5.6 + 8
            return (
              <g key={l.edge.id} opacity={dim ? 0.18 : 1} style={{ transition: 'opacity 220ms' }}>
                <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={on ? '#63F5A6' : 'rgba(160,174,192,0.28)'} strokeWidth={on ? 1.4 : 1} strokeDasharray={l.edge.extension ? '3 4' : undefined} markerEnd={`url(#${on ? 'gm-arrow-on' : 'gm-arrow'})`} />
                {on && highlightEdges?.has(l.edge.id) && !reducedMotion && <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#B9FFD6" strokeWidth={1.4} className="edge-flow" opacity={0.7} />}
                {showLabel && (
                  <g transform={`translate(${mx},${my})`}>
                    <rect x={-w / 2} y={-7} width={w} height={14} rx={2} fill="#08090B" stroke={on ? 'rgba(99,245,166,0.35)' : 'rgba(160,174,192,0.16)'} />
                    <text textAnchor="middle" y={3} fontSize={8.6} fontFamily="'Geist Mono', ui-monospace, monospace" letterSpacing="0.06em" fill={on ? '#63F5A6' : '#8A93A0'}>
                      {l.edge.rel}
                    </text>
                  </g>
                )}
              </g>
            )
          })}
          {nodes.map((n, i) => {
            const sel = n.id === selectedId
            const dim = hasHL && !highlightNodes!.has(n.id) && !sel
            const show = revealed === Number.POSITIVE_INFINITY || i <= revealed + 2
            return (
              <g
                key={n.id}
                data-node
                transform={`translate(${n.x ?? 0},${n.y ?? 0})`}
                opacity={show ? (dim ? 0.25 : 1) : 0}
                style={{ transition: 'opacity 260ms', cursor: 'pointer', outline: 'none' }}
                tabIndex={0}
                role="button"
                aria-pressed={sel}
                aria-label={`${n.label}, ${n.sub ?? n.type}`}
                onPointerDown={(e) => onNodeDown(e, n.id)}
                onPointerMove={onNodeMove}
                onPointerUp={onNodeUp}
                onPointerEnter={() => setHover(n.id)}
                onPointerLeave={() => setHover((h) => (h === n.id ? null : h))}
                onFocus={() => setHover(n.id)}
                onBlur={() => setHover((h) => (h === n.id ? null : h))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelect?.(sel ? null : n.id)
                  }
                }}
              >
                {sel && !reducedMotion && <circle r={RADIUS[n.type] + 2} fill="none" stroke={tone(n)} className="ping-soft" />}
                {(sel || hover === n.id) && <circle r={RADIUS[n.type] + 7} fill="none" stroke={tone(n)} strokeOpacity={sel ? 0.55 : 0.3} strokeWidth={1} />}
                <NodeShape n={n} active={sel || hover === n.id} />
                <text y={RADIUS[n.type] + 15} textAnchor="middle" fontSize={compact ? 11 : 11.5} fontFamily="Geist, ui-sans-serif, sans-serif" fontWeight={sel ? 600 : 500} fill={sel ? '#FFFFFF' : '#D9D5CE'} style={{ paintOrder: 'stroke' }} stroke="#08090B" strokeWidth={3.5}>
                  {n.label}
                </text>
                {(sel || hover === n.id || !compact) && n.sub && (
                  <text y={RADIUS[n.type] + 27} textAnchor="middle" fontSize={8.8} fontFamily="'Geist Mono', ui-monospace, monospace" fill="#8A93A0" style={{ paintOrder: 'stroke' }} stroke="#08090B" strokeWidth={3}>
                    {n.sub}
                  </text>
                )}
              </g>
            )
          })}
        </g>
      </svg>
    </div>
  )
})
