import type { Snapshot, Task } from './model'
import { tText as t } from './localeText.ts'

const storageKey = 'weave.ui-session'

export function readSession() {
  if (typeof window === 'undefined') return
  const launch = location.hash.match(/^#weave-session=([a-f0-9]{128})$/i)?.[1]
  if (launch) history.replaceState(history.state, '', location.pathname + location.search)
  try {
    if (launch) sessionStorage.setItem(storageKey, launch)
    return launch ?? sessionStorage.getItem(storageKey)
  } catch { return launch }
}

const session = readSession()
const uiSessionKey = session?.slice(0, 64)

export function workspaceResourceURL(path: string, activeSession = session) {
  if (!activeSession || !path.startsWith('/api/')) return path
  const separator = path.includes('?') ? '&' : '?'
  return path + separator + 'resourceKey=' + activeSession.slice(64)
}

export class ApiError extends Error {
  readonly status: number
  readonly code?: string

  constructor(status: number, message: string, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function request(path: string, method = 'GET', body?: unknown, signal = AbortSignal.timeout(12_000),
  headers?: Record<string, string>) {
  const file = body instanceof File
  const authorized = uiSessionKey ? { ...headers, 'X-Weave-UI-Session': uiSessionKey } : headers
  return fetch('/api/' + path, {
    method,
    headers: body ? { ...authorized, 'Content-Type': file ? 'application/octet-stream' : 'application/json' } : authorized,
    body: file ? body : body ? JSON.stringify(body) : undefined,
    signal,
  })
}

export async function readJSON<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new ApiError(response.status, data?.error ?? t('读取本地数据失败，请重试。'), data?.code)
  return data
}

export async function send<T>(path: string, method?: string, body?: unknown, signal?: AbortSignal,
  headers?: Record<string, string>): Promise<T> {
  return readJSON<T>(await request(path, method, body, signal, headers))
}

function readSnapshot(): Promise<Snapshot>
function readSnapshot(knownRevision: number | undefined): Promise<Snapshot | undefined>
async function readSnapshot(knownRevision?: number) {
  const query = knownRevision === undefined ? '' : '?knownRevision=' + knownRevision
  const response = await request('workspace' + query)
  if (knownRevision !== undefined && response.status === 204) return undefined
  return readJSON<Snapshot>(response)
}

export function message(error: unknown) {
  return error instanceof ApiError ? error.message : t('暂时无法连接 Weave，请确认应用仍在运行。')
}

export function creationRejected(error: unknown) {
  return error instanceof ApiError && (error.status === 422 || (error.status === 409 && error.code !== 'creation_conflict'))
}

export function writeReplyUncertain(error: unknown) {
  return !(error instanceof ApiError) || error.status < 400 || error.status === 408 || error.status >= 500
}

export const api = {
  snapshot: readSnapshot,
  task: (id: number) => send<Task>('tasks/' + id),
}
