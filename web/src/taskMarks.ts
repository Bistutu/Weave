import type { Change, Task } from './model.ts'
import type { HistoryCommand, SingleTaskUndo, TaskMarks } from './taskUndo.ts'
import { tText as t } from './localeText.ts'

export const maxTaskMarkers = 8

export const quickMarkers = ['👍', '🔥', '⭐', '❤️', '💡', '⚠️', '🎯', '🎉'] as const

export interface MarkerGroup {
  label: string
  items: readonly string[]
}

export const markerGroups: readonly MarkerGroup[] = [
  {
    label: '情绪反馈',
    items: ['👍', '❤️', '🎉', '👏', '🙌', '😂', '🤔', '👀', '💯', '🙏', '✨', '💪'],
  },
  {
    label: '重要与标记',
    items: ['🔥', '⭐', '⚡', '⚠️', '❗', '❓', '✅', '❌', '📌', '🚩', '🔒', '⏳'],
  },
  {
    label: '工作场景',
    items: ['💡', '🎯', '🚀', '🛠️', '🐛', '📝', '📎', '💬', '📅', '🧪', '🎨', '📦'],
  },
]

export function normalizeMarker(raw: string): string {
  const value = raw.trim()
  if (!value || value.length > 32) return ''
  for (const ch of value) {
    const code = ch.codePointAt(0)!
    if (code < 0x20 || code === 0x7f) return ''
  }
  return Array.from(value).length <= 10 ? value : ''
}

export function toggleMarker(current: readonly string[] | undefined, raw: string): string[] | undefined {
  const marker = normalizeMarker(raw)
  if (!marker) return undefined
  const list = current ? [...current] : []
  const index = list.indexOf(marker)
  if (index >= 0) {
    list.splice(index, 1)
    return list
  }
  if (list.length >= maxTaskMarkers) return undefined
  list.push(marker)
  return list
}

export function undoForMarks(before: Task, change: Change): SingleTaskUndo | undefined {
  const after = change.tasks?.[0]
  if (after?.id !== before.id || after.version !== before.version + 1) return
  const bp = before.priority ?? '', bm = before.markers ?? [], am = after.markers ?? []
  const priorityChanged = (after.priority ?? '') !== bp
  const markersChanged = bm.length !== am.length || bm.some((m, i) => m !== am[i])
  if (!priorityChanged && !markersChanged) return
  return {
    id: after.id, version: after.version, kind: 'marks', value: {
      ...(priorityChanged ? { priority: bp } : {}),
      ...(markersChanged ? { markers: [...bm] } : {}),
    },
  }
}

export function marksFeedback(value: TaskMarks, replay?: HistoryCommand) {
  if (replay) return t(replay === 'undo' ? '已撤销标记修改' : '已重做标记修改')
  return t(value.markers !== undefined && value.priority === undefined ? '已更新表情标记' : '已更新重要等级')
}
