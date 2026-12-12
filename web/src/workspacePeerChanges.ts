import { statuses } from './model.ts'
import { colors } from './projectColors.ts'
import type { Project, Status, Task, TaskPosition } from './model.ts'
import { requiresSnapshot } from './workspaceChanges.ts'
import type { WorkspaceChange } from './workspaceChanges.ts'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function integer(value: unknown, minimum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

function id(value: unknown): value is number { return integer(value, 1) }

function list<T>(value: unknown, valid: (item: unknown) => item is T): value is T[] {
  if (!Array.isArray(value)) return false
  for (const item of value) if (!valid(item)) return false
  return true
}

function project(value: unknown): value is Project {
  return record(value) && id(value.id) && id(value.version) &&
    (value.position === undefined || id(value.position)) &&
    typeof value.name === 'string' && colors.some(color => color.key === value.color)
}

function task(value: unknown): value is Task {
  return record(value) && id(value.id) && id(value.projectId) && id(value.version) &&
    integer(value.parentId, 0) && Number.isSafeInteger(value.position) &&
    typeof value.title === 'string' && typeof value.owner === 'string' &&
    statuses.includes(value.status as Status) && list(value.dependsOn, id)
}

function taskPosition(value: unknown): value is TaskPosition {
  return record(value) && id(value.id) && Number.isSafeInteger(value.position)
}

function isWorkspaceChange(value: unknown): value is WorkspaceChange {
  if (!record(value) || !integer(value.revision, 0) || value.replayed) return false
  const { projects, tasks, removedProject, removedTask, removedTasks, imageTask, taskPositions, reload } = value
  return (projects === undefined || list(projects, project)) &&
    (tasks === undefined || list(tasks, task)) &&
    (taskPositions === undefined || list(taskPositions, taskPosition)) &&
    (reload === undefined || typeof reload === 'boolean') && !requiresSnapshot({ reload, taskPositions }) &&
    (removedProject === undefined || id(removedProject)) &&
    (removedTask === undefined || id(removedTask)) &&
    (removedTasks === undefined || list(removedTasks, id)) &&
    (imageTask === undefined || id(imageTask)) &&
    Boolean(projects?.length || tasks?.length || removedProject || removedTask || removedTasks?.length || imageTask || taskPositions?.length)
}

export function readWorkspaceChanges(message: unknown, revision: number): WorkspaceChange[] | undefined {
  if (!record(message) || !list(message.changes, isWorkspaceChange) || message.changes.at(-1)?.revision !== revision) return
  if (message.changes.some((change, i, changes) => i > 0 && change.revision <= changes[i - 1].revision)) return
  return message.changes
}

export function applyPeerChanges(
  message: unknown, revision: number,
  apply: (changes: readonly WorkspaceChange[]) => number | undefined,
  onImagesChanged: (task: number) => void,
) {
  const changes = readWorkspaceChanges(message, revision)
  if (!changes) return false
  const before = apply(changes)
  if (before === undefined) return false
  const affectedImages = new Set<number>()
  for (const change of changes) {
    if (change.revision > before && change.imageTask !== undefined) affectedImages.add(change.imageTask)
  }
  affectedImages.forEach(onImagesChanged)
  return true
}
