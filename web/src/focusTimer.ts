import { send } from './api.ts'
import { tText } from './localeText.ts'
import type { Task } from './model.ts'

export type FocusTimerMode = '25m' | '50m' | 'stopwatch'

export interface FocusSessionResponse {
  revision: number
  task: Task
  focusSeconds: number
}

export const focusModes: readonly FocusTimerMode[] = ['25m', '50m', 'stopwatch']

export function focusModeSeconds(mode: FocusTimerMode): number {
  if (mode === '25m') return 1500
  if (mode === '50m') return 3000
  return 0
}

export function computeDisplaySeconds(mode: FocusTimerMode, elapsedSeconds: number): number {
  const safeElapsed = Math.max(0, Math.floor(elapsedSeconds))
  const target = focusModeSeconds(mode)
  return target > 0 ? Math.max(0, target - safeElapsed) : safeElapsed
}

export function computeProgressRatio(mode: FocusTimerMode, elapsedSeconds: number): number {
  const target = focusModeSeconds(mode)
  if (target <= 0) return 0
  return Math.max(0, Math.min(1, elapsedSeconds / target))
}

export function formatTimerClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds))
  const hours = Math.floor(safe / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  const secs = safe % 60
  const mm = String(mins).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
}

export function formatFocusDuration(
  seconds: number,
  translate: (text: string, vars?: Record<string, string | number>) => string = tText,
): string {
  const safe = Math.max(0, Math.floor(seconds))
  if (safe < 60) return translate('{count} 秒', { count: safe })
  const totalMinutes = Math.round(safe / 60)
  const hours = Math.floor(totalMinutes / 60)
  const mins = totalMinutes % 60
  if (hours === 0) return translate('{count} 分钟', { count: mins })
  if (mins === 0) return translate('{count} 小时', { count: hours })
  return translate('{hours} 小时 {mins} 分', { hours, mins })
}

export function clampFocusSeconds(seconds: number): number {
  return Math.max(1, Math.min(28800, Math.round(seconds)))
}

export function logTaskFocus(taskId: number, seconds: number, setDoing = true): Promise<FocusSessionResponse> {
  return send<FocusSessionResponse>(`v1/tasks/${taskId}/focus`, 'POST', {
    seconds: clampFocusSeconds(seconds),
    setDoing,
  })
}
