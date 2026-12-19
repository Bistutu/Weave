import { send } from './api.ts'
import type { Change, TaskLink, TaskRun } from './model.ts'

export interface TaskRunsResponse {
  taskId: number
  runs: TaskRun[]
}

export interface ReviewDecisionInput {
  action: 'approve' | 'reject'
  note?: string
  version: number
  runId?: number
  requestId?: string
}

export interface ReviewDecisionResponse extends Change {
  action: 'approve' | 'reject'
  run?: TaskRun
  unblockedTaskIds?: number[]
}

export const runStatusLabels: Record<string, string> = {
  running: '运行中',
  review: '待验收',
  approved: '已通过',
  rejected: '已打回',
  expired: '已过期',
  failed: '失败',
}

export function runStatusLabel(status: string): string {
  return runStatusLabels[status] ?? status
}

export function latestTaskRun(runs: readonly TaskRun[]): TaskRun | undefined {
  return runs[0]
}

export function shortCommitSha(sha?: string): string {
  if (!sha) return ''
  const trimmed = sha.trim()
  return trimmed.length > 10 ? trimmed.slice(0, 8) : trimmed
}

export function safeArtifactUrl(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'weave:') {
      return parsed.href
    }
    return undefined
  } catch {
    return undefined
  }
}

export function safeArtifactLinks(links?: readonly (TaskLink | string)[]): { url: string; label?: string }[] {
  if (!links?.length) return []
  const result: { url: string; label?: string }[] = []
  for (const item of links) {
    const raw = typeof item === 'string' ? item : item?.url
    const href = raw ? safeArtifactUrl(raw) : undefined
    if (href) result.push({ url: href, label: typeof item === 'string' ? undefined : item.label })
  }
  return result
}

export function fetchTaskRuns(taskId: number, signal?: AbortSignal): Promise<TaskRunsResponse> {
  return send<TaskRunsResponse>(`v1/tasks/${taskId}/runs`, 'GET', undefined, signal)
}

export function submitTaskReview(taskId: number, input: ReviewDecisionInput): Promise<ReviewDecisionResponse> {
  const payload: ReviewDecisionInput = {
    action: input.action,
    version: input.version,
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    ...(input.runId ? { runId: input.runId } : {}),
    requestId: input.requestId ?? crypto.randomUUID(),
  }
  return send<ReviewDecisionResponse>(`v1/tasks/${taskId}/review`, 'POST', payload)
}
