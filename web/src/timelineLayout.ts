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

const isoEpochCacheLimit = 4096
const isoEpochCache = new Map<string, number>()

export function isoDateToEpochDay(isoDate: string): number {
  const cached = isoEpochCache.get(isoDate)
  if (cached !== undefined) return cached
  const y0 = Number(isoDate.slice(0, 4))
  const m0 = Number(isoDate.slice(5, 7))
  const d = Number(isoDate.slice(8, 10))
  const y = y0 - (m0 <= 2 ? 1 : 0)
  const era = Math.floor(y / 400)
  const yoe = y - era * 400
  const m = m0 > 2 ? m0 - 3 : m0 + 9
  const doy = Math.floor((153 * m + 2) / 5) + d - 1
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy
  const day = era * 146_097 + doe - 719_468
  if (isoEpochCache.size >= isoEpochCacheLimit) isoEpochCache.clear()
  isoEpochCache.set(isoDate, day)
  return day
}

export function epochDayToIsoDate(day: number): string {
  const z = day + 719_468
  const era = Math.floor(z / 146_097)
  const doe = z - era * 146_097
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365)
  const y0 = yoe + era * 400
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100))
  const mp = Math.floor((5 * doy + 2) / 153)
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1
  const m = mp < 10 ? mp + 3 : mp - 9
  const y = y0 + (m <= 2 ? 1 : 0)
  return `${y}-${m < 10 ? '0' + m : m}-${d < 10 ? '0' + d : d}`
}

export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  return epochDayToIsoDate(isoDateToEpochDay(isoDate) + deltaDays)
}

export function diffIsoDays(fromIso: string, toIso: string): number {
  return isoDateToEpochDay(toIso) - isoDateToEpochDay(fromIso)
}

export function buildTimelineDays(anchorDate: string, span: TimelineSpan, todayIso = toIsoDate(new Date())): TimelineDay[] {
  const days: TimelineDay[] = []
  const anchorEpoch = isoDateToEpochDay(anchorDate)
  for (let i = 0; i < span; i++) {
    const epoch = anchorEpoch + i
    const date = epochDayToIsoDate(epoch)
    const m = Number(date.slice(5, 7))
    const d = Number(date.slice(8, 10))
    // 1970-01-01 (epoch 0) was Thursday (4)
    const weekdayIndex = ((epoch + 4) % 7 + 7) % 7
    days.push({
      date,
      dayNum: String(d),
      monthLabel: `${m}/${d}`,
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
  const windowStartEpoch = isoDateToEpochDay(windowStart)
  const todayEpoch = isoDateToEpochDay(todayIso)
  const todayIndex = days.findIndex(day => day.isToday)
  const overdue: TimelineOverdueItem[] = []
  const bars: TimelineBar[] = []
  let unscheduledCount = 0

  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i]
    const rawDue = task.dueAt
    const rawDefer = task.deferUntil
    if (!rawDue && !rawDefer) {
      if (!index.completed.has(task.id)) unscheduledCount++
      continue
    }
    const dueDate = rawDue ? toDateInputValue(rawDue) : ''
    const deferDate = rawDefer ? toDateInputValue(rawDefer) : ''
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
        overdueDays: todayEpoch - isoDateToEpochDay(dueDate),
      })
    }
    const rawStart = deferDate || dueDate
    const rawEnd = dueDate || deferDate
    const startDate = rawStart <= rawEnd ? rawStart : rawEnd
    const endDate = rawStart <= rawEnd ? rawEnd : rawStart
    if (endDate < windowStart || startDate > windowEnd) continue
    const startOffset = isoDateToEpochDay(startDate) - windowStartEpoch
    const endOffset = isoDateToEpochDay(endDate) - windowStartEpoch
    bars.push({
      task,
      state,
      startDate,
      endDate,
      dueDate,
      deferDate,
      startCol: startOffset > 0 ? startOffset : 0,
      endCol: endOffset < span - 1 ? endOffset : span - 1,
      clippedLeft: startOffset < 0,
      clippedRight: endOffset >= span,
    })
  }

  overdue.sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.task.id - b.task.id))
  bars.sort((a, b) =>
    a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1
      : a.endDate < b.endDate ? -1 : a.endDate > b.endDate ? 1
      : a.task.id - b.task.id)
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
