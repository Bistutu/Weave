import { openFreshWorkspaceDraft, workspaceDraftStorage } from './draftSlot.ts'
import type { DraftSlot, DraftStorageOptions } from './draftSlot.ts'
import type { TaskDraft } from './taskDraft.ts'

export type TaskDraftSlot = DraftSlot<TaskDraft>

const draftScope = (taskId?: number) => 'parallel.taskDraft.' + (taskId ?? 'new')

function restore(scope: string, options: DraftStorageOptions, taskId?: number) {
  return import('./taskDraftRecord.ts').then(
    recovery => recovery.restoreTaskDraft(scope, taskId, options),
    () => openFreshWorkspaceDraft<TaskDraft>(scope, options),
  )
}

export function openTaskDraft(options: DraftStorageOptions & { taskId?: number }) {
  return restore(draftScope(options.taskId), options, options.taskId)
}

function hasSavedDraft(storage: DraftStorageOptions['storage'], scope: string) {
  try {
    for (let i = 0; storage && i < storage.length; i++) {
      const k = storage.key(i)
      if (k === scope || k?.startsWith(scope + '.')) return true
    }
  } catch { /* With inaccessible storage the editor can still start a fresh draft. */ }
  return false
}

export function openWorkspaceTaskDraft(taskId?: number): Promise<TaskDraftSlot> {
  const browser = workspaceDraftStorage()
  const scope = draftScope(taskId)
  return hasSavedDraft(browser.storage, scope) ? restore(scope, browser, taskId) : openFreshWorkspaceDraft(scope, browser)
}
