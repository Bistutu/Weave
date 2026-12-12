import type { Change, Task, TaskVersion } from './model.ts'
import type { CreationUndo, GroupPlacementUndo, SingleTaskUndo, TaskWrite } from './taskUndo.ts'

const versionsOf = (list: readonly TaskVersion[]) => list.map(({ id, version }) => ({ id, version }))

export function undoForMutation(kind: TaskWrite['kind'], before: Task, change: Change, descendants?: TaskVersion[]): SingleTaskUndo | undefined {
  if (kind === 'delete') {
    if (change.removedTask !== before.id) return
    const root = { kind: 'restore' as const, id: before.id, version: before.version + 1 }
    if (!descendants?.length) return root
    const removed = new Set(change.removedTasks)
    if (removed.size === 1 + descendants.length && removed.has(before.id) && descendants.every(task => removed.has(task.id))) {
      return { ...root, descendants: descendants.map(task => ({ ...task, version: task.version + 1 })) }
    }
    return
  }
  const after = change.tasks?.[0]
  if (after?.id !== before.id || after.version !== before.version + 1) return
  const task = { id: after.id, version: after.version }
  switch (kind) {
    case 'status':
      if (after.status !== before.status) return { ...task, kind, value: before.status }
      return
    case 'title':
      if (after.title !== before.title) return { ...task, kind, value: before.title }
      return
    case 'placement':
      if (change.previousPlacement) return { ...task, kind, value: change.previousPlacement }
      return
    case 'details': {
      const { projectId, title, status, priority, markers, owner, notes, link, dependsOn } = before
      const prev = change.previousPlacement
      if (!prev && after.projectId !== projectId) return
      return {
        ...task, kind, value: {
          projectId, title, status, owner, notes, link, dependsOn,
          ...(priority !== undefined && { priority }), ...(markers !== undefined && { markers }),
          ...(prev && { placement: { parentId: prev.parentId, beforeId: prev.beforeId, afterId: prev.afterId } }),
        },
      }
    }
  }
}

export function undoForGroupPlacement(id: number, change: Change): GroupPlacementUndo | undefined {
  if (change.previousMoves?.length && change.tasks?.some(task => task.id === id)) {
    return { kind: 'group-placement', id, moves: change.previousMoves }
  }
}

export function undoForCreation(change: Change, requestId?: string): CreationUndo | undefined {
  if (requestId && !change.replayed && change.tasks?.length) {
    const tasks = versionsOf(change.tasks)
    return { kind: 'remove-creation', requestId, id: tasks[0].id, parentId: change.tasks[0].parentId, tasks }
  }
}

export function undoForPlanCreation(change: Change, count: number, requestId?: string) {
  if (!change.replayed) return undoForCreation(change, requestId)
  // A replay reads current tasks. Undo must never remove intervening edits or a partial batch.
  if (change.tasks?.length === count && change.tasks.every(task => task.version === 1)) {
    return undoForCreation({ ...change, replayed: false }, requestId)
  }
}
