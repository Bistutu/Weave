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

const maxHistorySteps = 100

export function createTaskUndoHistory(initialRevision = -1, options: { maxSteps?: number } = {}) {
  const maxSteps = options.maxSteps ?? maxHistorySteps
  let latestRevision = initialRevision
  let clearedThrough = initialRevision
  const stacks: Record<HistoryCommand, HistoryStep[]> = { undo: [], redo: [] }
  const localWrites = new Map<number, number>()

  // Subtract only version advances acknowledged by our own reversible requests.
  // Any other write keeps its version increment and invalidates older entries for that task.
  const writes = (id: number) => localWrites.get(id) ?? 0
  const versionStamp = (id: number, version: number) => version - writes(id)
  const advance = (id: number) => localWrites.set(id, writes(id) + 1)
  const stamp = ({ id, version }: TaskVersion, archived = false): TaskVersion =>
    (advance(id), { id, version: archived ? version : versionStamp(id, version) })
  function pruneWrites() {
    if (!stacks.undo.length && !stacks.redo.length) { localWrites.clear(); return }
    if (localWrites.size <= 512) return
    const keep = new Set<number>()
    for (const s of [...stacks.undo, ...stacks.redo]) {
      if ('id' in s) keep.add(s.id)
      if ('descendants' in s && s.descendants) for (const d of s.descendants) keep.add(d.id)
      if (s.kind === 'group-placement') for (const m of s.moves) for (const t of m.tasks) keep.add(t.id)
      else if (isCreationUndo(s)) for (const t of s.tasks) keep.add(t.id)
    }
    for (const id of localWrites.keys()) if (!keep.has(id)) localWrites.delete(id)
  }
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
    replayDeletion: currentVersions,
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
        const single = inverse as SingleTaskUndo, archived = single.kind === 'restore'
        action = {
          ...single, ...stamp(single, archived),
          ...('descendants' in single && single.descendants?.length
            ? { descendants: single.descendants.map(t => stamp(t, archived)) } : {}),
        }
      }
      change.movedDescendants?.forEach(advance)
      const command = replay?.command === 'undo' ? 'redo' : 'undo'
      const entry: HistoryStep = { ...action, command, revision: replay?.revision ?? change.revision }
      stacks[command].push(entry)
      if (stacks[command].length > maxSteps) { stacks[command].shift(); pruneWrites() }
      return entry
    },
    cut(revision: number) {
      clearedThrough = Math.max(clearedThrough, revision)
      latestRevision = Math.max(latestRevision, revision)
      // A late response to an edit can cut older steps without discarding newer ones.
      for (const k of ['undo', 'redo'] as const) stacks[k] = stacks[k].filter(entry => entry.revision > revision)
      pruneWrites()
    },
  }
}
