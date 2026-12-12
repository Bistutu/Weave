import { tText as t } from './localeText.ts'
import type { InlineDraft, InlineEdit } from './inlineDraft.ts'
import { openWorkspaceDraft } from './draftStorage.ts'
import type { DraftSlot } from './draftSlot.ts'
import { draftKey, projectKey, topicKey, workspaceKey, wouldNestInItself } from './outline.ts'
import { placement } from './topicPlacement.ts'
import type { Outline } from './outline.ts'

export function resolveStartDraft(
  graph: Outline, action: 'before' | 'after' | 'child', key: string,
  branch: number | null, hasResults: boolean,
  createTask: () => void, clearBranch: () => void, clearFilters: () => void,
): InlineEdit | undefined {
  const target = graph.topics.get(key)
  if (!target) return
  let where = placement(graph, key, action)
  if (!where && target.projectId) {
    where = placement(graph, key, 'child')
    const first = graph.topics.get(target.children[0])?.task?.id
    if (where && action === 'before' && first) where.beforeId = first
  }
  if (!where) {
    if (key === workspaceKey) createTask()
    return
  }
  if (branch && target.task?.id === branch && action !== 'child') clearBranch()
  if (hasResults) clearFilters()
  return { key: draftKey, placement: where }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function id(value: unknown, minimum = 1): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

export function readInlineDraft(raw: string | null): { draft: InlineDraft; savedAt: number } | undefined {
  if (!raw || raw.length > 2_048) return
  try {
    const data: unknown = JSON.parse(raw)
    if (!record(data) || typeof data.title !== 'string' || !data.title.trim() || data.title.length > 140) return
    const { title, taskId, version, placement, requestId } = data
    const savedAt = id(data.savedAt, 0) ? data.savedAt : 0
    if (id(taskId) && id(version)) return { draft: { title, taskId, version }, savedAt }
    if (!record(placement)) return
    const { projectId, parentId, beforeId, afterId } = placement
    if (!id(projectId) || !id(parentId, 0) || (beforeId !== undefined && !id(beforeId)) ||
        (afterId !== undefined && !id(afterId)) || (beforeId && afterId)) return
    if (requestId !== undefined && (typeof requestId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(requestId))) return
    return { draft: { title, placement: { projectId, parentId, beforeId, afterId }, requestId }, savedAt }
  } catch { /* A malformed checkpoint cannot be resumed. */ }
}

export function resolveInlineDraft(graph: Outline, draft: InlineDraft): InlineEdit | undefined {
  if ('taskId' in draft) {
    const key = topicKey(draft.taskId)
    const task = graph.topics.get(key)?.task
    if (task && wouldNestInItself(graph, graph.root, key)) return { key, task }
    return
  }
  const { placement, requestId } = draft
  const key = placement.parentId ? topicKey(placement.parentId) : projectKey(placement.projectId)
  if (graph.topics.has(key) && wouldNestInItself(graph, graph.root, key)) {
    return { key: draftKey, placement, requestId }
  }
}

export function restoreInlineDraft(graph: Outline, slot: DraftSlot<InlineDraft>) {
  const saved = slot.restored
  if (!saved) return
  const edit = resolveInlineDraft(graph, saved)
  if (!edit) return
  if (saved.title.trim() === edit.task?.title) {
    slot.clear()
    return
  }
  const changed = edit.task && 'version' in saved && edit.task.version !== saved.version
  if (changed) edit.task = { ...edit.task!, version: saved.version }
  const notice = changed ? t('主题已在另一窗口更新。') : edit.requestId ? t('提交待确认，按回车重试。') : ''
  return { edit, title: saved.title, changed: Boolean(changed), notice }
}

export function openSavedInlineDraft(scope: string, current?: () => boolean) {
  return openWorkspaceDraft({
    scope,
    readDraft: raw => current?.() === false ? undefined : readInlineDraft(raw),
  })
}

export async function resumeInlineDraft(
  scope: string, currentGraph: () => Outline | undefined,
  adopt: (slot: DraftSlot<InlineDraft>, draft: NonNullable<ReturnType<typeof restoreInlineDraft>>) => Promise<void>,
) {
  // Validate after the lock arrives, before claiming the window's saved-draft bookmark.
  const slot = await openSavedInlineDraft(scope, () => Boolean(currentGraph()))
  let adopted = false
  try {
    const graph = currentGraph()
    const draft = graph && restoreInlineDraft(graph, slot)
    if (!draft) return
    adopted = true
    await adopt(slot, draft)
  } finally {
    if (!adopted) slot.release()
  }
}

export async function runResumeInline(
  scope: string,
  current: () => boolean,
  loadProjections: () => Promise<void>,
  loadEditor: () => Promise<{ restore: (slot: DraftSlot<InlineDraft>, draft: NonNullable<ReturnType<typeof restoreInlineDraft>>) => Promise<void> } | undefined>,
  getGraph: () => Outline,
  onError: (text: string) => void,
  onFinally: () => void,
) {
  try {
    const [, editor] = await Promise.all([loadProjections(), loadEditor()])
    if (editor && current()) await resumeInlineDraft(scope, () => current() ? getGraph() : undefined, editor.restore)
  } catch { if (current()) onError(t('暂时无法恢复主题草稿，请重试。')) }
  finally { onFinally() }
}
