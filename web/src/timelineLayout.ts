import { taskState } from './completion.ts'
import { toDateInputValue } from './dailyViews.ts'
import type { State, Task, TaskIndex } from './model.ts'
import type { TaskDetails } from './taskUndo.ts'

export type TimelineSpan = 14 | 30

export interface TimelineDay {
  date: string
  dayNum: string
  monthLabel: string
  weekdayIndex: number
  isToday: boolean
  isWeekend: boolean
}

export interface TimelineOverdueItem {
  task: Task
  state: State
  dueDate: string
  overdueDays: number
}

export interface TimelineBar {
  task: Task
  state: State
  startDate: string
  endDate: string
  dueDate: string
  deferDate: string
  startCol: number
  endCol: number
  clippedLeft: boolean
  clippedRight: boolean
}

export interface TimelineProjection {
  days: TimelineDay[]
  todayIso: string
  todayIndex: number
  overdue: TimelineOverdueItem[]
  bars: TimelineBar[]
  unscheduledCount: number
}

export function toIsoDate(date: Date): string {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, '0')
  const d = String(date.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function localTodayIso(now = new Date()): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function parseUtcDate(isoDate: string): Date {
  const [y, m, d] = isoDate.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}

export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const dt = parseUtcDate(isoDate)
  dt.setUTCDate(dt.getUTCDate() + deltaDays)
  return toIsoDate(dt)
}

export function diffIsoDays(fromIso: string, toIso: string): number {
  return Math.round((parseUtcDate(toIso).getTime() - parseUtcDate(fromIso).getTime()) / 86_400_000)
}

export function buildTimelineDays(anchorDate: string, span: TimelineSpan, todayIso = toIsoDate(new Date())): TimelineDay[] {
  const days: TimelineDay[] = []
  for (let i = 0; i < span; i++) {
    const date = shiftIsoDate(anchorDate, i)
    const dt = parseUtcDate(date)
    const weekdayIndex = dt.getUTCDay()
    days.push({
      date,
      dayNum: String(dt.getUTCDate()),
      monthLabel: `${dt.getUTCMonth() + 1}/${dt.getUTCDate()}`,
      weekdayIndex,
      isToday: date === todayIso,
      isWeekend: weekdayIndex === 0 || weekdayIndex === 6,
    })
  }
  return days
}

export function projectTimelineTasks(
  tasks: readonly Task[],
  index: TaskIndex,
  anchorDate: string,
  span: TimelineSpan,
  todayIso = toIsoDate(new Date()),
): TimelineProjection {
  const days = buildTimelineDays(anchorDate, span, todayIso)
  const windowStart = days[0].date
  const windowEnd = days[days.length - 1].date
  const todayIndex = days.findIndex(day => day.isToday)
  const overdue: TimelineOverdueItem[] = []
  const bars: TimelineBar[] = []
  let unscheduledCount = 0

  for (const task of tasks) {
    const dueDate = toDateInputValue(task.dueAt)
    const deferDate = toDateInputValue(task.deferUntil)
    if (!dueDate && !deferDate) {
      if (!index.completed.has(task.id)) unscheduledCount++
      continue
    }
    const state = taskState(task, index)
    if (dueDate && dueDate < todayIso && state !== 'done') {
      overdue.push({
        task,
        state,
        dueDate,
        overdueDays: diffIsoDays(dueDate, todayIso),
      })
    }
    const rawStart = deferDate || dueDate
    const rawEnd = dueDate || deferDate
    const startDate = rawStart <= rawEnd ? rawStart : rawEnd
    const endDate = rawStart <= rawEnd ? rawEnd : rawStart
    if (endDate < windowStart || startDate > windowEnd) continue
    const startOffset = diffIsoDays(windowStart, startDate)
    const endOffset = diffIsoDays(windowStart, endDate)
    bars.push({
      task,
      state,
      startDate,
      endDate,
      dueDate,
      deferDate,
      startCol: Math.max(0, startOffset),
      endCol: Math.min(span - 1, endOffset),
      clippedLeft: startOffset < 0,
      clippedRight: endOffset >= span,
    })
  }

  overdue.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.task.id - b.task.id)
  bars.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate) || a.task.id - b.task.id)
  return { days, todayIso, todayIndex, overdue, bars, unscheduledCount }
}

export function buildRescheduleDetails(task: Task, patch: { dueAt?: string; deferUntil?: string }): TaskDetails {
  const links = task.links?.length ? task.links : task.link ? [{ url: task.link }] : []
  return {
    title: task.title,
    projectId: task.projectId,
    owner: task.owner,
    status: task.status,
    priority: task.priority ?? '',
    markers: task.markers ?? [],
    notes: task.notes ?? '',
    link: links[0]?.url ?? '',
    links,
    dueAt: patch.dueAt !== undefined ? patch.dueAt : (task.dueAt ?? ''),
    deferUntil: patch.deferUntil !== undefined ? patch.deferUntil : (task.deferUntil ?? ''),
    recurrenceRule: task.recurrenceRule ?? '',
    tags: task.tags ?? [],
    ...(task.acceptanceCriteria ? { acceptanceCriteria: task.acceptanceCriteria } : {}),
    dependsOn: task.dependsOn,
  }
}
