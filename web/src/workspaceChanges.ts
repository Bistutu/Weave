import type { Change, Project, Snapshot, Task } from './model.ts'

export type WorkspaceChange = Pick<Change,
  'revision' | 'projects' | 'tasks' | 'removedProject' | 'removedTask' | 'removedTasks' | 'taskPositions' | 'reload'> & {
  imageTask?: number
}

export function requiresSnapshot(change: Pick<Change, 'reload' | 'taskPositions'>) {
  return change.reload === true && !change.taskPositions?.length
}

export interface BatchDelta {
  changedTasks: Task[]
  removedTaskIds: number[]
}

function mergeById<T extends { id: number }>(
  items: T[],
  edits: Map<number, T | undefined>,
  positions?: Map<number, number>,
  posUpdated?: T[],
): T[] | undefined {
  if (!edits.size && !positions?.size) return items
  const ids = [...edits.keys()].sort((a, b) => a - b)
  const result: T[] = []
  let next = 0, previous = -Infinity, matched = 0, changed = false
  const appendEdit = () => { const r = edits.get(ids[next++]); if (r) result.push(r) }
  const applyPos = (item: T): T => {
    const pos = positions?.get(item.id)
    if (pos === undefined) return item
    matched++
    if (pos === (item as { position?: number }).position) return item
    const copy = { ...item, position: pos }
    posUpdated?.push(copy)
    changed = true
    return copy
  }
  for (const item of items) {
    if (item.id <= previous) {
      if (posUpdated) posUpdated.length = 0
      matched = 0
      const map = new Map(items.map(row => [row.id, row]))
      for (const [id, r] of edits) r ? map.set(id, r) : map.delete(id)
      const sorted = [...map.values()].sort((a, b) => a.id - b.id)
      if (positions?.size) {
        for (let i = 0; i < sorted.length; i++) if (!edits.has(sorted[i].id)) sorted[i] = applyPos(sorted[i])
        if (matched !== positions.size) return undefined
      }
      return sorted
    }
    previous = item.id
    while (next < ids.length && ids[next] < item.id) appendEdit()
    if (ids[next] === item.id) appendEdit()
    else result.push(positions?.size ? applyPos(item) : item)
  }
  while (next < ids.length) appendEdit()
  if (positions?.size && matched !== positions.size) return undefined
  return !edits.size && !changed ? items : result
}

export function applyChangesBatchDetailed(
  snapshot: Snapshot,
  changes: readonly Change[],
): { snapshot: Snapshot; delta: BatchDelta } | undefined {
  let revision = snapshot.revision
  const taskEdits = new Map<number, Task | undefined>()
  const taskPositions = new Map<number, number>()
  const projectEdits = new Map<number, Project | undefined>()
  let appliedAny = false

  for (const change of changes) {
    if (change.revision <= revision) continue
    if (requiresSnapshot(change) || change.revision !== revision + 1) return undefined
    revision = change.revision
    appliedAny = true
    const touched = new Set<number>()
    for (const task of change.tasks ?? []) {
      taskEdits.set(task.id, task)
      taskPositions.delete(task.id)
      touched.add(task.id)
    }
    const removed = change.removedTasks ?? change.removedTask
    for (const id of typeof removed === 'number' ? [removed] : removed ?? []) {
      taskEdits.set(id, undefined)
      taskPositions.delete(id)
      touched.add(id)
    }
    for (const { id, position } of change.taskPositions ?? []) {
      if (touched.has(id)) continue
      const edited = taskEdits.get(id)
      if (edited) { if (edited.position !== position) taskEdits.set(id, { ...edited, position }) }
      else if (!taskEdits.has(id)) taskPositions.set(id, position)
    }
    if (change.removedProject !== undefined) projectEdits.set(change.removedProject, undefined)
    for (const project of change.projects ?? []) projectEdits.set(project.id, project)
  }
  if (!appliedAny) return { snapshot, delta: { changedTasks: [], removedTaskIds: [] } }

  const changedTasks: Task[] = []
  const tasks = mergeById(snapshot.tasks, taskEdits, taskPositions, changedTasks)
  if (!tasks) return undefined
  const projects = mergeById(snapshot.projects, projectEdits)!
  if (projects !== snapshot.projects) {
    projects.sort((a, b) => (a.position ?? a.id) - (b.position ?? b.id) || a.id - b.id)
  }
  const removedTaskIds: number[] = []
  for (const [id, task] of taskEdits) {
    if (task) changedTasks.push(task)
    else removedTaskIds.push(id)
  }
  return { snapshot: { format: snapshot.format, revision, projects, tasks }, delta: { changedTasks, removedTaskIds } }
}

export function applyChangesBatch(snapshot: Snapshot, changes: readonly Change[]): Snapshot | undefined {
  return applyChangesBatchDetailed(snapshot, changes)?.snapshot
}

export function applyChange(snapshot: Snapshot, change: Change): Snapshot | undefined {
  return applyChangesBatch(snapshot, [change])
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
