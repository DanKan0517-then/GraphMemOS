import { useState } from 'react'
import { GraphExplorer } from '../../components/GraphExplorer'
import { DemoBadge, Empty, PageHeader } from '../../components/ui'
import { takeFocus } from '../../lib/router'
import { useStore } from '../../lib/store'

export function GraphPage() {
  const { data, isDemo, reducedMotion } = useStore()
  const [focus] = useState(() => takeFocus('graph'))
  return (
    <div className="flex h-full flex-col gap-6">
      <PageHeader eyebrow="Knowledge graph" title="How your work connects" aside={isDemo ? <DemoBadge>Sample graph</DemoBadge> : <span className="font-mono text-[11px] text-mist">derived from GET /episodes</span>}>
        Projects, files, documentation, outcomes, commits and the episodes that tie them together. Drag nodes, zoom, filter by type or relationship, and trace the path between any two artifacts.
      </PageHeader>
      {data.graph.nodes.length ? (
        <div className="h-[calc(100vh-220px)] min-h-[620px]">
          <GraphExplorer
            key={isDemo ? 'demo' : 'live'}
            graph={data.graph}
            variant="full"
            demo={isDemo}
            reducedMotion={reducedMotion}
            initialSelected={focus}
            focusEpisode={focus}
            sourceNote={isDemo ? 'Sample graph from the report’s demonstration session (Table 4.10 schema). CONTAINS, SUPPORTS and dashed nodes come from connectors added after the report.' : 'The backend exposes no graph endpoint, so this graph is built only from episode fields and snapshots returned by GET /episodes. Causal edges need a graph API.'}
          />
        </div>
      ) : (
        <Empty title="The graph is empty" body="No episodes have been loaded, so there is nothing to connect yet." />
      )}
    </div>
  )
}
