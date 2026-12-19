import type { Change, Task, TaskVersion } from './model.ts'
import type { CreationUndo, GroupPlacementUndo, SingleTaskUndo, TaskWrite } from './taskUndo.ts'

export function undoForMutation(kind: TaskWrite['kind'], before: Task, change: Change, descendants?: TaskVersion[]): SingleTaskUndo | undefined {
  if (kind === 'delete') {
    if (change.removedTask !== before.id) return
    const root = { kind: 'restore' as const, id: before.id, version: before.version + 1 }
    if (!descendants?.length) return root
    const removed = new Set(change.removedTasks)
    if (removed.size === 1 + descendants.length && removed.has(before.id) && descendants.every(t => removed.has(t.id))) {
      return { ...root, descendants: descendants.map(t => ({ ...t, version: t.version + 1 })) }
    }
    return
  }
  const after = change.tasks?.[0]
  if (after?.id !== before.id || after.version !== before.version + 1) return
  const task = { id: after.id, version: after.version }
  if (kind === 'status' || kind === 'title') {
    if (after[kind] !== before[kind]) return { ...task, kind, value: before[kind] } as SingleTaskUndo
  } else if (kind === 'placement') {
    if (change.previousPlacement) return { ...task, kind, value: change.previousPlacement }
  } else if (kind === 'details') {
    const { projectId, title, status, priority, markers, owner, notes, link, links, dueAt, deferUntil, recurrenceRule, tags, dependsOn } = before
    const prev = change.previousPlacement
    if (!prev && after.projectId !== projectId) return
    return {
      ...task, kind, value: {
        projectId, title, status, owner, notes, link, dependsOn,
        ...(priority !== undefined && { priority }), ...(markers !== undefined && { markers }),
        ...(links !== undefined && { links }), ...(dueAt !== undefined && { dueAt }),
        ...(deferUntil !== undefined && { deferUntil }), ...(recurrenceRule !== undefined && { recurrenceRule }),
        ...(tags !== undefined && { tags }),
        ...(prev && { placement: { parentId: prev.parentId, beforeId: prev.beforeId, afterId: prev.afterId } }),
      },
    }
  }
}

export function undoForGroupPlacement(id: number, change: Change): GroupPlacementUndo | undefined {
  if (change.previousMoves?.length && change.tasks?.some(t => t.id === id)) {
    return { kind: 'group-placement', id, moves: change.previousMoves }
  }
}

export function undoForCreation(change: Change, requestId?: string): CreationUndo | undefined {
  if (requestId && !change.replayed && change.tasks?.length) {
    const tasks = change.tasks.map(({ id, version }) => ({ id, version }))
    return { kind: 'remove-creation', requestId, id: tasks[0].id, parentId: change.tasks[0].parentId, tasks }
  }
}
