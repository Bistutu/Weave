import type { TaskFields } from './model.ts'
import type { TaskDestination } from './taskCreation.ts'

export type TaskFormValues = Required<Pick<TaskFields, 'owner' | 'status' | 'priority' | 'markers' | 'notes' | 'link' | 'dependsOn'>> & { title: string; location: number }
export type CreationAttempt = TaskDestination & { requestId: string }
export type TaskDraft = { taskVersion: number; branchId: number; values: Partial<TaskFormValues>; creation?: CreationAttempt }
const eq = (a: readonly unknown[] = [], b: readonly unknown[] = []) => a.length === b.length && a.every((v, i) => v === b[i])

export function changedTaskFields(original: TaskFormValues, form: TaskFormValues): Partial<TaskFormValues> {
  return Object.fromEntries((Object.keys(form) as (keyof TaskFormValues)[])
    .filter(k => k === 'dependsOn' || k === 'markers' ? !eq(original[k], form[k]) : form[k] !== original[k])
    .map(k => [k, form[k]]))
}
