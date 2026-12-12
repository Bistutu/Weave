import type { Change, Placement, Priority, Status, Task, TaskFields, TaskVersion, TopicMoveGroup } from './model.ts'

export type TaskDetails = TaskFields & { title: string; placement?: Omit<Placement, 'projectId'> }
export interface TaskMarks { priority?: Priority; markers?: string[] }
export type TaskMutation =
  { kind: 'status'; value: Status } | { kind: 'placement'; value: Placement } |
  { kind: 'title'; value: string } | { kind: 'marks'; value: TaskMarks } | { kind: 'details'; value: TaskDetails }
export type TaskWrite = TaskMutation | { kind: 'delete'; descendants?: TaskVersion[] }
export type SingleTaskUndo = (TaskWrite | { kind: 'restore'; descendants?: TaskVersion[] }) & { id: number; version: number }
export type GroupPlacementUndo = { kind: 'group-placement'; id: number; moves: TopicMoveGroup[] }
export type CreationUndo = {
  kind: 'remove-creation' | 'restore-creation'; id: number; parentId: number; requestId: string; tasks: TaskVersion[]
}
export type ImageUndo = { kind: 'images'; id: number; imageIds: number[]; attach: boolean }
export type ProjectUndo =
  { kind: 'restore-project'; id: number; version: number; taskCount: number } |
  { kind: 'archive-project'; id: number; version: number; taskCount: number }
export type TaskUndo = SingleTaskUndo | GroupPlacementUndo | CreationUndo | ImageUndo | ProjectUndo
export type HistoryCommand = 'undo' | 'redo'
export type HistoryStep = TaskUndo & { command: HistoryCommand; revision: number }

export function isCreationUndo(step: TaskUndo): step is CreationUndo {
  return step.kind === 'remove-creation' || step.kind === 'restore-creation'
}

export function createTaskUndoHistory(initialRevision = -1) {
  let latestRevision = initialRevision
  let clearedThrough = initialRevision
  const stacks: Record<HistoryCommand, HistoryStep[]> = { undo: [], redo: [] }
  const localWrites = new Map<number, number>()

  // Subtract only version advances acknowledged by our own reversible requests.
  // Any other write keeps its version increment and invalidates older entries for that task.
  const versionStamp = (id: number, version: number) => version - (localWrites.get(id) ?? 0)
  const advance = (id: number) => localWrites.set(id, (localWrites.get(id) ?? 0) + 1)
  const stamp = ({ id, version }: TaskVersion, archived = false): TaskVersion =>
    (advance(id), { id, version: archived ? version : versionStamp(id, version) })
  function currentVersions(expected: TaskVersion[], tasks: ReadonlyMap<number, Task>): TaskVersion[] | undefined {
    const current: TaskVersion[] = []
    for (const { id, version } of expected) {
      const task = tasks.get(id)
      if (!task || versionStamp(id, task.version) !== version) return
      current.push({ id, version: task.version })
    }
    return current
  }
  const get = (command: HistoryCommand) => stacks[command].at(-1)
  function discard(step: HistoryStep) {
    if (get(step.command) !== step) return false
    stacks[step.command].pop()
    return true
  }

  return {
    get,
    isCreationUndo,
    matches(entry: HistoryStep, task?: Task): task is Task {
      return 'version' in entry && task?.id === entry.id && versionStamp(task.id, task.version) === entry.version &&
        (entry.kind !== 'status' || task.status !== entry.value)
    },
    replayMoves(entry: GroupPlacementUndo, tasks: ReadonlyMap<number, Task>): TopicMoveGroup[] | undefined {
      const moves: TopicMoveGroup[] = []
      for (const move of entry.moves) {
        const current = currentVersions(move.tasks, tasks)
        if (!current) return
        moves.push({ ...move, tasks: current })
      }
      return moves
    },
    replayCreation(entry: CreationUndo, tasks: ReadonlyMap<number, Task>) {
      if (entry.kind === 'remove-creation') return currentVersions(entry.tasks, tasks)
      if (entry.tasks.every(task => !tasks.has(task.id))) return entry.tasks
    },
    replayDeletion(descendants: TaskVersion[], tasks: ReadonlyMap<number, Task>) {
      return currentVersions(descendants, tasks)
    },
    discard,
    record(change: Change, inverse: TaskUndo, replay?: HistoryStep): HistoryStep | undefined {
      // A multi-image upload may finish after a later task write has been acknowledged.
      if (change.revision <= clearedThrough || (change.revision <= latestRevision && inverse.kind !== 'images')) return
      latestRevision = Math.max(latestRevision, change.revision)
      if (replay && !discard(replay)) return
      if (!replay) stacks.redo.length = 0
      let action: TaskUndo
      if (inverse.kind === 'group-placement') {
        action = { ...inverse, moves: inverse.moves.map(move => ({ ...move, tasks: move.tasks.map(t => stamp(t)) })) }
      } else if (isCreationUndo(inverse)) {
        action = { ...inverse, tasks: inverse.tasks.map(t => stamp(t, inverse.kind === 'restore-creation')) }
      } else if (inverse.kind === 'images' || inverse.kind.includes('-')) {
        action = inverse
      } else {
        const single = inverse as SingleTaskUndo
        const archived = single.kind === 'restore'
        const root = stamp(single, archived)
        action = 'descendants' in single && single.descendants?.length
          ? { ...single, ...root, descendants: single.descendants.map(t => stamp(t, archived)) }
          : { ...single, ...root }
      }
      change.movedDescendants?.forEach(advance)
      const command = replay?.command === 'undo' ? 'redo' : 'undo'
      const entry: HistoryStep = { ...action, command, revision: replay?.revision ?? change.revision }
      stacks[command].push(entry)
      return entry
    },
    cut(revision: number) {
      clearedThrough = Math.max(clearedThrough, revision)
      latestRevision = Math.max(latestRevision, revision)
      // A late response to an edit can cut older steps without discarding newer ones.
      stacks.undo = stacks.undo.filter(entry => entry.revision > revision)
      stacks.redo = stacks.redo.filter(entry => entry.revision > revision)
      if (!stacks.undo.length && !stacks.redo.length) localWrites.clear()
    },
  }
}
