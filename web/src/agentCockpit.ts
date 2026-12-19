import { send } from './api.ts'
import type { Change, Project, Status, Task, TaskRun } from './model.ts'

export interface ActiveRunItem {
  run: TaskRun
  taskId: number
  taskTitle: string
  taskStatus: Status
  projectId: number
  projectName: string
  remainingSeconds?: number
}

export interface ActiveRunsCounts {
  running: number
  pendingReview: number
}

export interface ActiveRunsResponse {
  generatedAt: string
  running: ActiveRunItem[]
  pendingReview: ActiveRunItem[]
  counts: ActiveRunsCounts
}

export interface ReleaseRunResponse extends Change {
  task: Task
  run: TaskRun
}

export interface TaskBacklink {
  id: number
  projectId: number
  projectName: string
  title: string
  status: Status
  excerpt: string
}

export interface TaskBacklinksResponse {
  taskId: number
  backlinks: TaskBacklink[]
}

export interface SystemVersionInfo {
  version: string
  build: string
  fts5Enabled: boolean
  schemaVersion: number
}

export const OFFICIAL_RELEASES_URL = 'https://github.com/Bistutu/Weave/releases'

export function fetchActiveRuns(signal?: AbortSignal): Promise<ActiveRunsResponse> {
  return send<ActiveRunsResponse>('v1/runs/active', 'GET', undefined, signal)
}

export function releaseTaskRun(taskId: number, runId: number, note?: string): Promise<ReleaseRunResponse> {
  const trimmed = note?.trim()
  return send<ReleaseRunResponse>(`v1/tasks/${taskId}/runs/${runId}/release`, 'POST', trimmed ? { note: trimmed } : {})
}

export function fetchTaskBacklinks(taskId: number, signal?: AbortSignal): Promise<TaskBacklinksResponse> {
  return send<TaskBacklinksResponse>(`v1/tasks/${taskId}/backlinks`, 'GET', undefined, signal)
}

export function fetchSystemVersion(signal?: AbortSignal): Promise<SystemVersionInfo> {
  return send<SystemVersionInfo>('v1/system/version', 'GET', undefined, signal)
}

export function formatRemainingTtl(remainingSeconds: number | undefined, elapsedMs: number): { seconds: number; label: string; expired: boolean } {
  if (remainingSeconds === undefined) return { seconds: 0, label: '—', expired: false }
  const left = Math.max(0, Math.floor(remainingSeconds - Math.max(0, elapsedMs) / 1000))
  const hours = Math.floor(left / 3600)
  const mins = Math.floor((left % 3600) / 60)
  const secs = left % 60
  const mm = String(mins).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  const label = hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
  return { seconds: left, label, expired: left <= 0 }
}

export function formatSystemVersionSummary(info: SystemVersionInfo): string {
  const parts = [`v${info.version} build ${info.build}`]
  if (info.fts5Enabled) parts.push('FTS5')
  parts.push(`Schema v${info.schemaVersion}`)
  return parts.join(' · ')
}

export function countActiveAgentTasks(tasks: readonly Task[], projectIndex: ReadonlyMap<number, Project>): number {
  let count = 0
  for (const task of tasks) {
    if (projectIndex.get(task.projectId)?.archived) continue
    const status = task.activeRun?.status
    if (status === 'running' || status === 'review') count++
  }
  return count
}

export function clampReviewIndex(current: number, length: number, delta: number): number {
  if (length <= 0) return 0
  return ((current + delta) % length + length) % length
}
