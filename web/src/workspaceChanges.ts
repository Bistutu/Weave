import type { Change, Snapshot } from './model.ts'

export type WorkspaceChange = Pick<Change,
  'revision' | 'projects' | 'tasks' | 'removedProject' | 'removedTask' | 'removedTasks' | 'taskPositions' | 'reload'> & {
  imageTask?: number
}

export function requiresSnapshot(change: Pick<Change, 'reload' | 'taskPositions'>) {
  return change.reload === true && !change.taskPositions?.length
}

function mergeById<T extends { id: number }>(items: T[], updates?: T[], removed?: number | number[]): T[] {
  if (!updates?.length && !removed) return items
  const edits = new Map<number, T | undefined>()
  for (const item of updates ?? []) edits.set(item.id, item)
  if (typeof removed === 'number') edits.set(removed, undefined)
  else for (const id of removed ?? []) edits.set(id, undefined)

  const ids = [...edits.keys()].sort((a, b) => a - b)
  const result: T[] = []
  let next = 0
  let previous = -Infinity
  function appendEdit() {
    const replacement = edits.get(ids[next++])
    if (replacement) result.push(replacement)
  }
  // Workspace snapshots arrive sorted by ID. Sort only the edited IDs and copy everything else.
  for (const item of items) {
    if (item.id <= previous) {
      const unordered = new Map(items.map(row => [row.id, row]))
      for (const [id, replacement] of edits) {
        if (replacement) unordered.set(id, replacement)
        else unordered.delete(id)
      }
      return [...unordered.values()].sort((a, b) => a.id - b.id)
    }
    previous = item.id
    while (next < ids.length && ids[next] < item.id) appendEdit()
    if (ids[next] === item.id) appendEdit()
    else result.push(item)
  }
  while (next < ids.length) appendEdit()
  return result
}

export function applyChange(snapshot: Snapshot, change: Change): Snapshot | undefined {
  if (change.revision <= snapshot.revision) return snapshot
  if (requiresSnapshot(change) || change.revision !== snapshot.revision + 1) return undefined
  let tasks = mergeById(snapshot.tasks, change.tasks, change.removedTasks ?? change.removedTask)
  if (change.taskPositions?.length) {
    const positions = new Map(change.taskPositions.map(({ id, position }) => [id, position]))
    // A complete task represents its final position after all adjustments in this write.
    for (const task of change.tasks ?? []) positions.delete(task.id)
    tasks = tasks.map(task => {
      const position = positions.get(task.id)
      if (position === undefined) return task
      positions.delete(task.id)
      return position === task.position ? task : { ...task, position }
    })
    if (positions.size) return undefined
  }
  const projects = mergeById(snapshot.projects, change.projects, change.removedProject)
  if (projects !== snapshot.projects) {
    projects.sort((a, b) => (a.position ?? a.id) - (b.position ?? b.id) || a.id - b.id)
  }
  return {
    format: snapshot.format,
    revision: change.revision,
    projects,
    tasks,
  }
}

export function workspaceNotice(change: Change, writes: readonly Change[] = [change]) {
  const { revision } = change
  if (writes.some(write => requiresSnapshot(write) || write.replayed)) return revision
  return {
    revision,
    changes: writes.map(({ revision, tasks, projects, removedTask, removedTasks, removedProject, imageChange, taskPositions, reload }): WorkspaceChange =>
      ({ revision, tasks, projects, removedTask, removedTasks, removedProject, imageTask: imageChange?.taskId, taskPositions, reload })),
  }
}
