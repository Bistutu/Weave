import { ApiError, creationRejected, send, writeReplyUncertain } from './api.ts'
import { tText as t } from './localeText.ts'
import { prepareClipboardPlan } from './branchClipboard.ts'
import type { ClipboardPlan } from './branchClipboard.ts'
import type { Change } from './model.ts'
import type { CommitTask } from './taskHistoryReplay.ts'
import type { CreationUndo } from './taskUndo.ts'

export function undoForPlanCreation(change: Change, count: number, requestId?: string): CreationUndo | undefined {
  if (!requestId || !change.tasks?.length) return
  // A replay reads current tasks. Undo must never remove intervening edits or a partial batch.
  if (change.replayed && (change.tasks.length !== count || change.tasks.some(task => task.version !== 1))) return
  const tasks = change.tasks.map(({ id, version }) => ({ id, version }))
  return { kind: 'remove-creation', requestId, id: tasks[0].id, parentId: change.tasks[0].parentId, tasks }
}

const pending = new Map<string, string>()
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

async function pasteKey({ projectId, parentId, items }: ClipboardPlan) {
  const bytes = new TextEncoder().encode(JSON.stringify([projectId, parentId, items]))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return 'weave.clipboard-paste.v1.' + Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
}

function remember(key: string) {
  let requestId = pending.get(key)
  if (requestId) return requestId
  try {
    const saved = sessionStorage.getItem(key)
    if (saved && uuid.test(saved)) requestId = saved
  } catch { /* The in-memory attempt still covers retries in the current page. */ }
  requestId ??= crypto.randomUUID()
  pending.set(key, requestId)
  try { sessionStorage.setItem(key, requestId) } catch { /* The in-memory attempt is already recorded. */ }
  return requestId
}

export async function submitClipboardPlan(plan: ClipboardPlan) {
  const key = await pasteKey(plan)
  const requestId = remember(key)
  const finish = () => {
    if (pending.get(key) === requestId) pending.delete(key)
    try {
      if (sessionStorage.getItem(key) === requestId) sessionStorage.removeItem(key)
    } catch { /* The attempt can still be confirmed by the workspace. */ }
  }
  const write = async () => {
    const change = await send<Change>('plans', 'POST', {
      ...plan, requestId, ...(plan.projectId === 0 ? { inbox: true } : {}),
    })
    if (!Number.isSafeInteger(change.revision) || change.revision < 0 ||
        (change.tasks !== undefined && !Array.isArray(change.tasks)) ||
        (!change.replayed && change.tasks?.length !== plan.items.length)) {
      throw new ApiError(502, t('粘贴回执不完整。'))
    }
    return change
  }
  try {
    const change = await write().catch(error => {
      if (writeReplyUncertain(error)) return write()
      throw error
    })
    return { change, requestId, finish }
  } catch (error) {
    if (creationRejected(error)) finish()
    if (writeReplyUncertain(error)) {
      throw new ApiError(503, t('粘贴结果尚未确认。回到原位置再次粘贴相同内容，Weave 会核对上次提交。'))
    }
    throw error
  }
}

export async function commitClipboardPlan(text: string, { projectId, parentId }: Pick<ClipboardPlan, 'projectId' | 'parentId'>,
  commit: CommitTask) {
  const plan = prepareClipboardPlan(text, projectId, parentId)
  let submission: Awaited<ReturnType<typeof submitClipboardPlan>> | undefined
  const change = await commit(async () => {
    submission = await submitClipboardPlan(plan)
    return submission.change
  }, saved => undoForPlanCreation(saved, plan.items.length, submission?.requestId),
  (_, saved) => {
    if (!saved.replayed) return t('已粘贴 {count} 项任务', { count: plan.items.length })
    return t(saved.tasks?.length ? '已核对上次粘贴' : '已核对上次粘贴，原任务已移除')
  }, undefined, () => submission?.finish())
  if (!change) throw new ApiError(409, t('正在保存另一项任务，请稍后重试。'))
  return change
}
