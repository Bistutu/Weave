import { send } from './api.ts'
import type { RecurrenceRule, SavedView, Task } from './model.ts'

export const recurrenceRules: readonly RecurrenceRule[] = ['', 'daily', 'weekdays', 'weekly', 'monthly']
export const recurrenceLabels: Record<RecurrenceRule, string> = {
  '': '不重复', daily: '每天', weekdays: '工作日', weekly: '每周', monthly: '每月',
}

export interface TodayViewReply {
  generatedAt: string
  projectId?: number
  revision: number
  overdue: Task[]
  dueToday: Task[]
  doing: Task[]
  review: Task[]
  readyLeaves: Task[]
  counts: {
    overdue: number
    dueToday: number
    doing: number
    review: number
    readyLeaves: number
    totalUnique: number
  }
}

export interface ReviewViewReply {
  generatedAt: string
  windowDays: number
  projectId?: number
  revision: number
  completedRecently: Task[]
  blocked: Task[]
  waiting: Task[]
  overdue: Task[]
  counts: {
    completedRecently: number
    blocked: number
    waiting: number
    overdue: number
    totalTasks: number
    doneTasks: number
    activeTasks: number
  }
}

export interface FilterViewReply {
  expr: string
  projectId?: number
  tasks: Task[]
  total: number
  revision: number
}

export interface LocalSnapshotInfo {
  name: string
  sizeBytes: number
  createdAt: string
}

export interface CreateSnapshotReply {
  snapshot: LocalSnapshotInfo
  retained: number
  pruned: number
  revision: number
}

function projectQuery(projectId?: number) {
  return projectId ? 'projectId=' + encodeURIComponent(String(projectId)) : ''
}

export const dailyApi = {
  today: (projectId?: number, signal?: AbortSignal) => {
    const q = projectQuery(projectId)
    return send<TodayViewReply>('v1/views/today' + (q ? '?' + q : ''), 'GET', undefined, signal)
  },
  review: (days = 7, projectId?: number, signal?: AbortSignal) => {
    const params = new URLSearchParams({ days: String(days) })
    if (projectId) params.set('projectId', String(projectId))
    return send<ReviewViewReply>('v1/views/review?' + params.toString(), 'GET', undefined, signal)
  },
  filter: (expr: string, projectId?: number, signal?: AbortSignal) => {
    const params = new URLSearchParams({ expr })
    if (projectId) params.set('projectId', String(projectId))
    return send<FilterViewReply>('v1/filter?' + params.toString(), 'GET', undefined, signal)
  },
  listSavedViews: (signal?: AbortSignal) =>
    send<{ views: SavedView[] }>('v1/views', 'GET', undefined, signal).then(r => r.views ?? []),
  createSavedView: (body: { name: string; query: string; projectId?: number; position?: number }) =>
    send<{ view: SavedView; revision: number }>('v1/views', 'POST', body),
  deleteSavedView: (id: number) =>
    send<{ deletedId: number; revision: number }>('v1/views/' + id, 'DELETE'),
  listSnapshots: (signal?: AbortSignal) =>
    send<{ snapshots: LocalSnapshotInfo[] }>('v1/backups/snapshots', 'GET', undefined, signal).then(r => r.snapshots ?? []),
  createSnapshot: (retain?: number) =>
    send<CreateSnapshotReply>('v1/backups/snapshot', 'POST', retain ? { retain } : {}),
}

export function toDateInputValue(iso?: string): string {
  if (!iso) return ''
  const match = iso.match(/^(\d{4}-\d{2}-\d{2})/)
  return match ? match[1] : ''
}

export function formatShortDate(iso?: string): string {
  const day = toDateInputValue(iso)
  if (!day) return ''
  return day.slice(5)
}

export function isDateOverdue(iso?: string, now = new Date()): boolean {
  const day = toDateInputValue(iso)
  if (!day) return false
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return day < `${y}-${m}-${d}`
}

export function formatSnapshotBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

export const savedViewPresets = [
  { label: '已逾期', query: 'overdue:true' },
  { label: '高优可开始', query: 'ready:true priority>=high' },
  { label: '有截止日期', query: 'has:due && !status:done' },
  { label: '循环任务', query: 'has:recurrence' },
] as const
