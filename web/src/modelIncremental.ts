import type { State, Task, TaskIndex } from './model.ts'
import { hasCardMarkers, hasCardPreview } from './cardWidths.ts'
import {
  getIndexInternalState,
  isActiveAgentStatus,
  indexTasksWithRevs,
  pushMapArray,
  setIndexInternalState,
} from './model.ts'

function removeFromNumberArray(map: Map<number, number[]>, key: number, value: number) {
  const list = map.get(key)
  if (!list) return
  const idx = list.indexOf(value)
  if (idx < 0) return
  if (list.length === 1) map.delete(key)
  else list.splice(idx, 1)
}

function removeTaskFromArray(map: Map<number, Task[]>, key: number, taskId: number) {
  const list = map.get(key)
  if (!list) return
  const idx = list.findIndex(item => item.id === taskId)
  if (idx < 0) return
  if (list.length === 1) map.delete(key)
  else list.splice(idx, 1)
}

function sameNumberArray(a: readonly number[], b: readonly number[]) {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

function sameStringArray(a?: readonly string[], b?: readonly string[]) {
  if (a === b) return true
  const la = a?.length ?? 0, lb = b?.length ?? 0
  if (la !== lb) return false
  for (let i = 0; i < la; i++) if (a![i] !== b![i]) return false
  return true
}

export function indexTasksIncremental(
  previous: TaskIndex | undefined,
  nextTasks: Task[],
  changedTasks: readonly Task[],
  removedIds: readonly number[] = [],
): TaskIndex {
  const prevState = previous && getIndexInternalState(previous)
  if (!previous || !prevState) {
    return indexTasksWithRevs(nextTasks, {
      structureRev: (previous?.structureRev ?? 0) + 1,
      geometryRev: (previous?.geometryRev ?? previous?.structureRev ?? 0) + 1,
      completionRev: (previous?.completionRev ?? 0) + 1,
      depsRev: (previous?.depsRev ?? 0) + 1,
      metaRev: (previous?.metaRev ?? 0) + 1,
      contentRev: (previous?.contentRev ?? 0) + 1,
    })
  }
  const touchCount = changedTasks.length + removedIds.length
  if (touchCount === 0) {
    prevState.tasksRef = nextTasks
    return previous
  }
  if (touchCount > Math.max(64, nextTasks.length * 0.15)) {
    return indexTasksWithRevs(nextTasks, {
      structureRev: (previous.structureRev ?? 1) + 1,
      geometryRev: (previous.geometryRev ?? previous.structureRev ?? 1) + 1,
      completionRev: (previous.completionRev ?? 1) + 1,
      depsRev: (previous.depsRev ?? 1) + 1,
      metaRev: (previous.metaRev ?? 1) + 1,
      contentRev: (previous.contentRev ?? 1) + 1,
    })
  }

  const removedSet = new Set<number>(removedIds)
  const changedMap = new Map<number, Task>()
  for (const t of changedTasks) if (!removedSet.has(t.id)) changedMap.set(t.id, t)

  let structureChanged = false, geometryChanged = false, completionChanged = false, depsChanged = false
  let metaChanged = false, contentChanged = false, countsChanged = false, projectCountsChanged = false
  const oldTasks = new Map<number, Task | undefined>()
  const affectedCountIds = new Set<number>()
  const affectedDepIds = new Set<number>()
  const completionSeeds: number[] = []
  const uncompleteSeeds: number[] = []
  const { branches, activeAgentIds, counts } = prevState
  const { tasks: byId, completed, dependents, pending } = previous

  const oldEffectiveState = new Map<number, State>()
  const snapshotOldState = (id: number) => {
    if (oldEffectiveState.has(id)) return
    const prev = byId.get(id)
    if (!prev) return
    oldEffectiveState.set(id, completed.has(id) ? 'done' : pending.has(id) ? 'blocked' : prev.status)
    affectedCountIds.add(id)
  }
  const prevProjectDeltas = new Map<number, number>()
  const addProjectDelta = (pid: number, delta: number) => {
    if (!delta) return
    prevProjectDeltas.set(pid, (prevProjectDeltas.get(pid) ?? 0) + delta)
    projectCountsChanged = true
    countsChanged = true
  }

  for (const id of removedSet) {
    const old = byId.get(id)
    if (!old) continue
    oldTasks.set(id, old)
    snapshotOldState(id)
    addProjectDelta(old.projectId, -1)
    structureChanged = geometryChanged = metaChanged = contentChanged = true
    if (old.parentId && old.status !== 'done') removeFromNumberArray(branches, old.parentId, id)
    if (completed.has(id)) {
      completionChanged = depsChanged = true
      if (completed.get(id) === id) uncompleteSeeds.push(id)
    }
    if (old.dependsOn.length || dependents.has(id)) {
      depsChanged = true
      affectedDepIds.add(id)
    }
    activeAgentIds.delete(id)
    byId.delete(id)
  }

  for (const [id, next] of changedMap) {
    const old = byId.get(id)
    if (old === next) continue
    oldTasks.set(id, old)
    if (!old) {
      structureChanged = geometryChanged = metaChanged = contentChanged = countsChanged = true
      affectedCountIds.add(id)
      addProjectDelta(next.projectId, 1)
      if (next.parentId && next.status !== 'done') pushMapArray(branches, next.parentId, id)
      if (next.status === 'done') { completionChanged = depsChanged = true; completionSeeds.push(id) }
      else if (next.parentId && completed.has(next.parentId)) completionChanged = depsChanged = true
      if (next.dependsOn.length) { depsChanged = true; affectedDepIds.add(id) }
      if (isActiveAgentStatus(next.activeRun?.status)) activeAgentIds.add(id)
      byId.set(id, next)
      continue
    }

    const parentMoved = old.parentId !== next.parentId
    const projectMoved = old.projectId !== next.projectId
    const statusChanged = old.status !== next.status
    const doneFlipped = (old.status === 'done') !== (next.status === 'done')
    const dependsChanged = !sameNumberArray(old.dependsOn, next.dependsOn)
    const runChanged = old.activeRun?.status !== next.activeRun?.status

    if (parentMoved || projectMoved || old.position !== next.position) structureChanged = geometryChanged = true
    if (old.title !== next.title || hasCardPreview(old) !== hasCardPreview(next) || hasCardMarkers(old) !== hasCardMarkers(next)) {
      geometryChanged = true
    }
    if (projectMoved) { addProjectDelta(old.projectId, -1); addProjectDelta(next.projectId, 1); metaChanged = true }
    if (statusChanged || old.owner !== next.owner || old.priority !== next.priority || runChanged) metaChanged = true
    if (old.title !== next.title || old.owner !== next.owner || old.priority !== next.priority ||
        old.notes !== next.notes || old.noteSnippet !== next.noteSnippet ||
        !sameStringArray(old.markers, next.markers) || !sameStringArray(old.tags, next.tags)) contentChanged = true
    if (runChanged) {
      if (isActiveAgentStatus(next.activeRun?.status)) activeAgentIds.add(id)
      else activeAgentIds.delete(id)
    }
    if (statusChanged || doneFlipped || parentMoved || dependsChanged) snapshotOldState(id)
    if (parentMoved || doneFlipped) {
      if (old.parentId && old.status !== 'done') removeFromNumberArray(branches, old.parentId, id)
      if (next.parentId && next.status !== 'done') pushMapArray(branches, next.parentId, id)
    }
    if (doneFlipped || (parentMoved && next.status !== 'done')) {
      completionChanged = depsChanged = true
      if (next.status === 'done') completionSeeds.push(id)
      else uncompleteSeeds.push(id)
    }
    if (dependsChanged) { depsChanged = true; affectedDepIds.add(id) }
    byId.set(id, next)
  }

  const completionFlipped = new Set<number>()
  if (completionChanged) {
    const queue: number[] = []
    for (const rootId of uncompleteSeeds) {
      const prevOwner = completed.get(rootId)
      if (prevOwner === undefined || byId.get(rootId)?.status === 'done') continue
      completed.delete(rootId)
      snapshotOldState(rootId)
      completionFlipped.add(rootId)
      queue.length = 0
      queue.push(rootId)
      for (let qi = 0; qi < queue.length; qi++) {
        const kids = branches.get(queue[qi])
        if (!kids) continue
        for (const childId of kids) {
          const childOwner = completed.get(childId)
          if ((childOwner === rootId || childOwner === prevOwner) && byId.get(childId)?.status !== 'done') {
            snapshotOldState(childId)
            completed.delete(childId)
            completionFlipped.add(childId)
            queue.push(childId)
          }
        }
      }
    }
    const propagateOwner = (seedId: number, owner: number) => {
      queue.length = 0
      queue.push(seedId)
      for (let qi = 0; qi < queue.length; qi++) {
        const kids = branches.get(queue[qi])
        if (!kids) continue
        for (const childId of kids) {
          const childTask = byId.get(childId)
          if (!childTask || childTask.status === 'done') continue
          if (!completed.has(childId)) { snapshotOldState(childId); completionFlipped.add(childId) }
          if (completed.get(childId) !== owner) { completed.set(childId, owner); queue.push(childId) }
        }
      }
    }
    for (const seedId of completionSeeds) {
      if (!byId.has(seedId)) continue
      if (!completed.has(seedId)) { snapshotOldState(seedId); completionFlipped.add(seedId) }
      completed.set(seedId, seedId)
      propagateOwner(seedId, seedId)
    }
    for (const id of uncompleteSeeds) {
      const task = byId.get(id)
      const parentOwner = task && task.status !== 'done' && task.parentId ? completed.get(task.parentId) : undefined
      if (parentOwner !== undefined) {
        if (!completed.has(id)) { snapshotOldState(id); completionFlipped.add(id) }
        completed.set(id, parentOwner)
        propagateOwner(id, parentOwner)
      }
    }
    for (const [id, task] of changedMap) {
      if (oldTasks.get(id) || task.status === 'done' || !task.parentId) continue
      const parentOwner = completed.get(task.parentId)
      if (parentOwner !== undefined) { completed.set(id, parentOwner); completionFlipped.add(id) }
    }
  }

  if (depsChanged) {
    for (const id of affectedDepIds) {
      const old = oldTasks.get(id), next = byId.get(id)
      if (old) for (const depId of old.dependsOn) removeTaskFromArray(dependents, depId, id)
      if (next) {
        for (const depId of next.dependsOn) if (byId.has(depId)) pushMapArray(dependents, depId, next)
      } else {
        pending.delete(id)
        const down = dependents.get(id)
        if (down) {
          for (const d of down) { snapshotOldState(d.id); affectedDepIds.add(d.id) }
          dependents.delete(id)
        }
      }
    }
    for (const [id, next] of changedMap) {
      if (affectedDepIds.has(id)) continue
      for (const depId of next.dependsOn) {
        const list = dependents.get(depId)
        const idx = list ? list.findIndex(item => item.id === id) : -1
        if (idx >= 0) list![idx] = next
      }
    }
    for (const [id] of changedMap) {
      if (!completionFlipped.has(id)) continue
      const down = dependents.get(id)
      if (down) for (const d of down) { snapshotOldState(d.id); affectedDepIds.add(d.id) }
    }
    for (const id of completionFlipped) {
      affectedDepIds.add(id)
      const down = dependents.get(id)
      if (down) for (const d of down) { snapshotOldState(d.id); affectedDepIds.add(d.id) }
    }
    for (const id of affectedDepIds) {
      const task = byId.get(id)
      if (!task) { pending.delete(id); continue }
      snapshotOldState(id)
      if (completed.has(id)) { pending.delete(id); continue }
      let unfinished: Task[] | undefined
      for (const depId of task.dependsOn) {
        const dep = byId.get(depId)
        if (dep && !completed.has(depId)) (unfinished ??= []).push(dep)
      }
      if (unfinished) pending.set(id, unfinished)
      else pending.delete(id)
    }
  } else {
    for (const [id, next] of changedMap) {
      for (const depId of next.dependsOn) {
        const list = dependents.get(depId)
        const i = list ? list.findIndex(item => item.id === id) : -1
        if (i >= 0) list![i] = next
      }
      const down = dependents.get(id)
      if (down) for (const d of down) {
        const p = pending.get(d.id)
        const i = p ? p.findIndex(item => item.id === id) : -1
        if (i >= 0) p![i] = next
      }
    }
  }

  let { ready, blocked } = counts
  for (const id of affectedCountIds) {
    const oldState = oldEffectiveState.get(id)
    if (oldState === 'todo') { ready--; countsChanged = true }
    else if (oldState === 'blocked') { blocked--; countsChanged = true }
    const next = byId.get(id)
    if (next) {
      const nextState: State = completed.has(id) ? 'done' : pending.has(id) ? 'blocked' : next.status
      if (nextState === 'todo') { ready++; countsChanged = true }
      else if (nextState === 'blocked') { blocked++; countsChanged = true }
    }
  }
  let nextProjectsMap = counts.projects
  if (projectCountsChanged) {
    nextProjectsMap = new Map(counts.projects)
    for (const [pid, delta] of prevProjectDeltas) {
      const val = (nextProjectsMap.get(pid) ?? 0) + delta
      if (val <= 0) nextProjectsMap.delete(pid)
      else nextProjectsMap.set(pid, val)
    }
  }
  const nextCounts = countsChanged || counts.all !== nextTasks.length
    ? { all: nextTasks.length, ready, blocked, projects: nextProjectsMap }
    : counts

  const result: TaskIndex = {
    tasks: byId, completed, dependents, pending,
    structureRev: (previous.structureRev ?? 1) + (structureChanged ? 1 : 0),
    geometryRev: (previous.geometryRev ?? previous.structureRev ?? 1) + (geometryChanged ? 1 : 0),
    completionRev: (previous.completionRev ?? 1) + (completionChanged ? 1 : 0),
    depsRev: (previous.depsRev ?? 1) + (depsChanged ? 1 : 0),
    metaRev: (previous.metaRev ?? 1) + (metaChanged ? 1 : 0),
    contentRev: (previous.contentRev ?? 1) + (contentChanged ? 1 : 0),
  }
  setIndexInternalState(result, {
    branches, activeAgentIds, counts: nextCounts, tasksRef: nextTasks,
    changedTasks: [...changedMap.values()],
    removedIds: removedIds.length ? [...removedSet] : undefined,
  })
  return result
}
