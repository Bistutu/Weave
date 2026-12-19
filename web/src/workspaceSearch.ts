import { send } from './api.ts'

export type SearchMatchField = 'id' | 'title' | 'notes' | 'owner' | 'markers' | 'link'

export interface SearchMatch {
  id: number
  projectId: number
  matchedIn: SearchMatchField[]
  noteExcerpt: string
}

export interface SearchResponse {
  query: string
  matches: SearchMatch[]
}

export async function searchWorkspaceTasks(
  query: string,
  projectId?: number | null,
  signal?: AbortSignal,
): Promise<ReadonlyMap<number, SearchMatch> | undefined> {
  const trimmed = query.trim()
  if (!trimmed) return new Map()
  const params = new URLSearchParams({ q: trimmed })
  if (projectId && projectId > 0) params.set('projectId', String(projectId))
  try {
    const response = await send<SearchResponse>('v1/search?' + params.toString(), 'GET', undefined, signal)
    const map = new Map<number, SearchMatch>()
    for (const match of response.matches ?? []) map.set(match.id, match)
    return map
  } catch {
    return undefined
  }
}
