import { nextTick } from 'vue'
import { ApiError, api, creationRejected, message } from './api.ts'
import { tText as t } from './localeText.ts'
import { projectKey, topicKey, wouldNestInItself } from './outline.ts'
import { placement } from './topicPlacement.ts'
import type { Outline } from './outline.ts'
import type { Placement } from './model.ts'
import type { InlineEdit, InlineEditorContext } from './inlineDraft.ts'

export type InlineCommand = { kind: 'save'; label: string; notes?: string; focus: boolean } | { kind: 'refresh' }

function currentPlacement(graph: Outline, saved: Placement) {
  const key = saved.parentId ? topicKey(saved.parentId) : projectKey(saved.projectId)
  if (!wouldNestInItself(graph, graph.root, key)) return
  const destination = placement(graph, key, 'child')
  if (!destination) return
  const anchor = saved.beforeId ?? saved.afterId
  return anchor && graph.topics.get(topicKey(anchor))?.parentKey === key
    ? { ...destination, beforeId: saved.beforeId, afterId: saved.afterId }
    : destination
}

async function saveInlineEdit(
  { actions, outline, edit, error, conflict, notice, focusTask }:
    Pick<InlineEditorContext, 'actions' | 'outline' | 'edit' | 'error' | 'conflict' | 'notice' | 'focusTask'>,
  { draft, label, notes, focus, current, finish }: {
    draft: InlineEdit; label: string; notes?: string; focus: boolean; current: () => boolean; finish: () => void
  },
): Promise<boolean> {
  // Once a request is sent, keep its exact destination for the creation receipt.
  const destination = draft.placement && (draft.requestId ? draft.placement : currentPlacement(outline.value, draft.placement))
  if (!draft.task && !destination) {
    error.value = t('原分支当前不可用，草稿已保留。')
    return false
  }
  const requestId = draft.task ? undefined : draft.requestId ?? crypto.randomUUID()
  if (!draft.task && destination && requestId && !draft.requestId) edit.value = { ...draft, placement: destination, requestId }
  try {
    let change
    if (draft.task && notes) {
      const full = await api.task(draft.task.id)
      if (!current()) return false
      const merged = full.notes ? full.notes + '\n' + notes : notes
      change = await actions.writeTask(full, {
        kind: 'details',
        value: {
          projectId: full.projectId, title: label, status: full.status, owner: full.owner,
          priority: full.priority ?? '', markers: full.markers ?? [], notes: merged, link: full.link ?? '',
          dependsOn: full.dependsOn,
        },
      })
    } else if (draft.task) {
      change = await actions.writeTask(draft.task, { kind: 'title', value: label })
    } else {
      change = await actions.create({
        ...destination!, titles: [label], status: 'todo', owner: '', dependsOn: [],
        ...(notes ? { notes } : {}), requestId,
      }, () => {
        if (current()) finish()
      })
    }
    if (!change) return false
    if (!current()) return true
    if (edit.value) finish()
    const task = change.tasks?.[0]
    if (task) {
      if (notes) notice.value = t('已将后半段拆分到备注')
      else if (!draft.task) notice.value = t(change.replayed ? '已回到原主题' : '主题已创建')
      await nextTick()
      if (current()) focusTask(task.id, focus)
    }
    if (change.replayed && !task) notice.value = t('已核对提交记录，原主题已移除')
    return true
  } catch (e) {
    if (!current()) return false
    error.value = message(e)
    const rejected = creationRejected(e)
    if (!draft.task && requestId && rejected) edit.value = { ...draft, requestId: undefined }
    conflict.value = e instanceof ApiError && (e.status === 409 || e.status === 404) && (Boolean(draft.task) || rejected)
    return false
  }
}

async function refreshInlineEdit(draft: InlineEdit, { actions, outline }: Pick<InlineEditorContext, 'actions' | 'outline'>) {
  await actions.refresh()
  if (draft.task) return { ...draft, task: await api.task(draft.task.id) }
  if (draft.placement && !draft.requestId) {
    const target = currentPlacement(outline.value, draft.placement)
    if (target) return { ...draft, placement: target }
  }
  return draft
}

export async function writeInlineEdit(
  context: InlineEditorContext, draft: InlineEdit, command: InlineCommand, current: () => boolean, finish: () => void,
) {
  try {
    if (!current()) return false
    if (command.kind === 'save') {
      const { label, notes, focus } = command
      return await saveInlineEdit(context, { draft, label, notes, focus, current, finish })
    }
    const refreshed = await refreshInlineEdit(draft, context)
    if (!current() || context.edit.value !== draft) return false
    context.edit.value = refreshed
    context.error.value = ''
    context.conflict.value = false
    return true
  } catch (e) {
    if (current()) context.error.value = message(e)
    return false
  } finally {
    context.busy.value = false
    const edit = context.edit.value
    if (command.kind === 'refresh' && current() && edit) void context.revealInput(edit.key)
  }
}
