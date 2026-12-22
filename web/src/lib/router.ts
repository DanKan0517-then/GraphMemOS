import { useEffect, useState } from 'react'

// Hash routing with bare tokens (e.g. #ws-graph), so links work on static
// hosts that only pass plain anchors through.

export type WorkspacePage = 'overview' | 'timeline' | 'episodes' | 'graph' | 'ask' | 'restore' | 'voice' | 'connectors' | 'settings'

export const WORKSPACE_PAGES: WorkspacePage[] = ['overview', 'timeline', 'episodes', 'graph', 'ask', 'restore', 'voice', 'connectors', 'settings']

export interface Route {
  area: 'landing' | 'workspace'
  page: WorkspacePage
  section: string | null
}

export function parseHash(hash: string): Route {
  const h = hash.replace(/^#/, '')
  if (h.startsWith('ws')) {
    const page = h.slice(3) as WorkspacePage
    return { area: 'workspace', page: WORKSPACE_PAGES.includes(page) ? page : 'overview', section: null }
  }
  return { area: 'landing', page: 'overview', section: h || null }
}

export const wsHref = (page: WorkspacePage) => `#ws-${page}`

export function navigate(hash: string) {
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'))
  else location.hash = hash
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseHash(location.hash))
  useEffect(() => {
    const fn = () => setRoute(parseHash(location.hash))
    window.addEventListener('hashchange', fn)
    return () => window.removeEventListener('hashchange', fn)
  }, [])
  return route
}

/** One-shot selection handed between pages (e.g. "show this episode in the graph"). */
let pendingFocus: { page: WorkspacePage; id: string } | null = null
export function focusOn(page: WorkspacePage, id: string) {
  pendingFocus = { page, id }
  navigate(wsHref(page))
}
export function takeFocus(page: WorkspacePage): string | null {
  if (pendingFocus?.page !== page) return null
  const id = pendingFocus.id
  pendingFocus = null
  return id
}
