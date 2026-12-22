// Typed client for the GraphMemOS FastAPI service (report Table 5.2, Appendix 3).
//
// Status of each endpoint according to the report:
//   POST /run-demo-session      implemented
//   POST /ask                   implemented   { question } -> { answer, evidence, artifacts }
//   GET  /episodes              implemented   (response fields: goal, problem, resolution, result)
//   POST /restore/{episode_id}  in progress
//   POST /voice/text            planned
//   GET  /voice/apps            planned
//
// Only the /ask contract is fully specified in the report. The other response
// bodies are parsed defensively and anything unrecognised is surfaced to the
// user instead of being guessed at.

import type { ArtifactRef, Episode, Snapshot } from './types'

export const DEFAULT_BASE_URL = 'http://127.0.0.1:8765'

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly kind: 'network' | 'http' | 'timeout' | 'shape',
    public readonly status?: number,
  ) {
    super(message)
  }
}

export interface AskResponse {
  answer: string
  evidence: string[]
  artifacts: ArtifactRef[]
}

export interface RestoreResponse {
  ok: boolean | null
  actions: string[]
  raw: unknown
}

export interface VoiceTextResponse {
  ok: boolean
  intent: string
  speech: string
  detail: string
  artifacts: ArtifactRef[]
  actions: string[]
  needs_confirmation: boolean
  evidence: string[]
}

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v.length ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function parseArtifacts(v: unknown): ArtifactRef[] {
  if (!Array.isArray(v)) return []
  return v.filter(isObj).map((a) => ({
    kind: str(a.kind) ?? 'artifact',
    name: str(a.name) ?? str(a.ref) ?? 'unnamed',
    ref: str(a.ref) ?? str(a.path) ?? str(a.url) ?? undefined,
    line: num(a.line),
  }))
}

function parseSnapshot(v: unknown): Snapshot | null {
  if (!isObj(v)) return null
  const tabs = Array.isArray(v.tabs)
    ? v.tabs.map((t) => (isObj(t) ? { title: str(t.title) ?? str(t.url) ?? 'Tab', url: str(t.url) ?? '' } : { title: String(t), url: String(t) }))
    : []
  return {
    file: str(v.file),
    line: num(v.line),
    column: num(v.column),
    tabs,
    cwd: str(v.cwd),
    branch: str(v.branch),
  }
}

export function parseEpisode(v: unknown, index: number): Episode {
  if (!isObj(v)) throw new ApiError(`Episode ${index} is not an object`, 'shape')
  const id = str(v.id) ?? str(v.episode_id) ?? `episode-${index + 1}`
  const start = str(v.start) ?? str(v.start_time) ?? str(v.started_at) ?? ''
  const end = str(v.end) ?? str(v.end_time) ?? str(v.ended_at) ?? start
  const result = str(v.result)
  return {
    id,
    start,
    end,
    project: str(v.project),
    goal: str(v.goal),
    problem: str(v.problem),
    resolution: str(v.resolution),
    result,
    eventIds: Array.isArray(v.events) ? v.events.map((e) => (isObj(e) ? String(e.id ?? '') : String(e))).filter(Boolean) : [],
    snapshot: parseSnapshot(v.snapshot),
    inProgress: result?.toLowerCase() === 'in progress',
  }
}

export class GraphMemApi {
  constructor(
    public readonly baseUrl: string,
    private readonly timeoutMs = 8000,
  ) {}

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs)
    let res: Response
    try {
      res = await fetch(this.baseUrl.replace(/\/$/, '') + path, {
        ...init,
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
      })
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw new ApiError(`No response from ${this.baseUrl} after ${this.timeoutMs / 1000}s`, 'timeout')
      throw new ApiError(`Could not reach ${this.baseUrl}. Check that the backend is running and allows this origin (CORS).`, 'network')
    } finally {
      clearTimeout(timer)
    }
    if (!res.ok) {
      let detail = ''
      try {
        const body = await res.json()
        detail = isObj(body) && body.detail ? `: ${JSON.stringify(body.detail)}` : ''
      } catch {
        /* body was not JSON */
      }
      throw new ApiError(`${init?.method ?? 'GET'} ${path} returned ${res.status}${detail}`, 'http', res.status)
    }
    try {
      return (await res.json()) as T
    } catch {
      throw new ApiError(`${path} did not return JSON`, 'shape')
    }
  }

  runDemoSession() {
    return this.request<unknown>('/run-demo-session', { method: 'POST' })
  }

  async ask(question: string): Promise<AskResponse> {
    const body = await this.request<unknown>('/ask', { method: 'POST', body: JSON.stringify({ question }) })
    if (!isObj(body) || typeof body.answer !== 'string') throw new ApiError('/ask response has no "answer" field', 'shape')
    return {
      answer: body.answer,
      evidence: Array.isArray(body.evidence) ? body.evidence.map(String) : [],
      artifacts: parseArtifacts(body.artifacts),
    }
  }

  async episodes(): Promise<Episode[]> {
    const body = await this.request<unknown>('/episodes')
    const list = Array.isArray(body) ? body : isObj(body) && Array.isArray(body.episodes) ? body.episodes : null
    if (!list) throw new ApiError('/episodes did not return a list', 'shape')
    return list.map(parseEpisode)
  }

  /** In progress in the report. Success is only reported when the backend says so. */
  async restore(episodeId: string): Promise<RestoreResponse> {
    const body = await this.request<unknown>(`/restore/${encodeURIComponent(episodeId)}`, { method: 'POST' })
    const ok = isObj(body) && typeof body.ok === 'boolean' ? body.ok : null
    const actions = isObj(body) && Array.isArray(body.actions) ? body.actions.map(String) : []
    return { ok, actions, raw: body }
  }

  /** Planned (Weeks 13–14). Expect 404 on the current prototype. */
  async voiceText(text: string): Promise<VoiceTextResponse> {
    const b = await this.request<unknown>('/voice/text', { method: 'POST', body: JSON.stringify({ text }) })
    if (!isObj(b)) throw new ApiError('/voice/text returned an unexpected body', 'shape')
    return {
      ok: b.ok === true,
      intent: str(b.intent) ?? 'unknown',
      speech: str(b.speech) ?? '',
      detail: str(b.detail) ?? '',
      artifacts: parseArtifacts(b.artifacts),
      actions: Array.isArray(b.actions) ? b.actions.map(String) : [],
      needs_confirmation: b.needs_confirmation === true,
      evidence: Array.isArray(b.evidence) ? b.evidence.map(String) : [],
    }
  }
}
