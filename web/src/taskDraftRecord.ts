import { priorities, statuses } from './model.ts'
import type { PriorityLevel, Status } from './model.ts'
import { openDraftSlot } from './draftStorage.ts'
import type { DraftStorageOptions } from './draftSlot.ts'
import type { CreationAttempt, TaskDraft } from './taskDraft.ts'

const limits = { title: 56_800, owner: 40, notes: 4_000, link: 2_048 }
const creationID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const integer = (v: unknown, min: number): v is number => Number.isSafeInteger(v) && (v as number) >= min

function readAttempt(v: unknown): CreationAttempt | undefined {
  if (!record(v)) return
  const { requestId, projectId, parentId } = v
  if (typeof requestId === 'string' && creationID.test(requestId) &&
    integer(projectId, 0) && integer(parentId, 0) && (projectId !== 0 || parentId === 0)) {
    return { requestId, projectId, parentId }
  }
}

function validField(k: string, v: unknown, taskId?: number) {
  if (k === 'location') return Number.isSafeInteger(v)
  if (k === 'status') return statuses.includes(v as Status)
  if (k === 'priority') return v === '' || priorities.includes(v as PriorityLevel)
  if (k === 'markers') return Array.isArray(v) && v.length <= 8 && v.every(m => typeof m === 'string' && m.length > 0 && m.length <= 32)
  if (k === 'dependsOn') return Array.isArray(v) && v.length <= 200 && v.every(id => integer(id, 1))
  return Object.hasOwn(limits, k) && typeof v === 'string' && v.length <= (k === 'title' && taskId ? 140 : limits[k as keyof typeof limits])
}

export function readTaskDraft(raw: string | null, taskId: number | undefined): { draft: TaskDraft; savedAt: number } | undefined {
  if (!raw || raw.length > 512_000) return
  try {
    const data: unknown = JSON.parse(raw)
    if (!record(data)) return
    const { taskVersion, branchId, values, savedAt } = data
    if (!integer(taskVersion, taskId ? 1 : 0) || !integer(branchId, 0) ||
      (taskId ? branchId !== 0 : taskVersion !== 0) || !record(values)) return
    const keys = Object.keys(values)
    if (!keys.length || keys.some(key => !validField(key, values[key], taskId))) return
    const creation = taskId ? undefined : readAttempt(data.creation)
    const draft: TaskDraft = { taskVersion, branchId, values }
    if (creation) draft.creation = creation
    return { draft, savedAt: integer(savedAt, 0) ? savedAt : 0 }
  } catch { /* A malformed local draft is ignored. */ }
}

export function restoreTaskDraft(scope: string, taskId: number | undefined, options: DraftStorageOptions) {
  return openDraftSlot({ ...options, scope, readDraft: raw => readTaskDraft(raw, taskId) })
}


