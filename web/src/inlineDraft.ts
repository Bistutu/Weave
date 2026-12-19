import { ref, watch } from 'vue'
import type { Ref } from 'vue'
import { openFreshWorkspaceDraft } from './draftSlot.ts'
import type { DraftSlot } from './draftSlot.ts'
import type { Outline } from './outline.ts'
import type { Change, Placement, Task, TaskBatch } from './model.ts'
import type { TaskWrite } from './taskUndo.ts'
import { t } from './locale.ts'
import type { InlineCommand } from './inlineWrites.ts'

let writeInlineEdit: typeof import('./inlineWrites.ts').writeInlineEdit | undefined

export type InlineEdit = { key: string } & (
  { task: Task; placement?: never; requestId?: never } |
  { task?: never; placement: Placement; requestId?: string }
)
export type InlineDraft = { title: string } & (
  { taskId: number; version: number } | { placement: Placement; requestId?: string }
)

type InlineStart = { edit: InlineEdit; title: string; changed?: boolean; notice?: string }

export type InlineEditorContext = {
  scope: Ref<string>
  outline: Ref<Outline>
  edit: Ref<InlineEdit | undefined>
  title: Ref<string>
  conflict: Ref<boolean>
  busy: Ref<boolean>
  error: Ref<string>
  notice: Ref<string>
  revealCompleted: (key: string) => void
  revealInput: (key: string) => Promise<HTMLElement | null | undefined>
  revealSelection: () => void
  focusTask: (id: number, focus: boolean) => void
  actions: {
    create: (batch: TaskBatch, published?: () => void) => Promise<Change>
    writeTask: (task: Task, mutation: TaskWrite) => Promise<Change | undefined>
    refresh: () => Promise<void>
  }
}

export function createInlineEditor(
  context: InlineEditorContext, draftPrefix: string, loadWriter: () => Promise<typeof import('./inlineWrites.ts')>,
) {
  const { scope, edit, title, conflict, busy, error } = context
  const composing = ref(false)
  let slot: DraftSlot<InlineDraft> | undefined

  function show(draft: InlineEdit, label: string) {
    title.value = label
    edit.value = draft
    if (draft.task) context.revealCompleted(draft.key)
    return context.revealInput(draft.key)
  }

  async function begin(draft: InlineEdit, label: string, current: () => boolean) {
    if (!slot) {
      const opened = await openFreshWorkspaceDraft<InlineDraft>(draftPrefix + scope.value)
      if (!current()) return opened.release()
      slot = opened
    }
    error.value = ''
    const input = await show(draft, label)
    if (draft.task && input instanceof HTMLTextAreaElement) input.select()
  }

  const stopCheckpoint = watch([edit, title], () => {
    const draft = edit.value
    if (!draft || !slot) return
    const label = title.value, trimmed = label.trim()
    if (!trimmed || trimmed === draft.task?.title) return slot.clear()
    slot.checkpoint({ title: label, ...(draft.task ? { taskId: draft.task.id, version: draft.task.version } : { placement: draft.placement, requestId: draft.requestId }) })
  }, { flush: 'sync' })

  const reset = () => { edit.value = undefined; error.value = ''; conflict.value = composing.value = false }
  const leave = () => { if (slot) { slot.release(); slot = undefined; reset() } }
  const discard = () => { slot?.clear(); reset() }
  const cancel = (focus = true) => { if (!busy.value) { discard(); if (focus) context.revealSelection() } }

  function write(draft: InlineEdit, command: InlineCommand) {
    busy.value = true; error.value = ''
    const saving = slot, diagram = scope.value
    const current = () => slot === saving && scope.value === diagram
    const run = (fn: NonNullable<typeof writeInlineEdit>) => fn(context, draft, command, current, discard)
    return writeInlineEdit ? run(writeInlineEdit)
      : loadWriter().then(m => run(writeInlineEdit = m.writeInlineEdit), () => {
        busy.value = false
        if (current()) { error.value = t('主题操作暂时不可用，请重试。'); void context.revealInput(draft.key) }
        return false
      })
  }

  function commit(focus = true) {
    const draft = edit.value
    if (!draft) return true
    if (busy.value || composing.value || conflict.value) return false
    const label = title.value.trim()
    if (label && label !== draft.task?.title) return write(draft, { kind: 'save', label, focus })
    cancel(focus)
    return true
  }

  function splitToNotes(selectionStart: number, selectionEnd = selectionStart, focus = true) {
    const draft = edit.value
    if (!draft) return true
    if (busy.value || composing.value || conflict.value) return false
    const raw = title.value
    let head = raw.slice(0, selectionStart).trim()
    let tail = raw.slice(selectionEnd).trim()
    if (!tail) {
      const newline = raw.indexOf('\n')
      if (newline > 0) {
        head = raw.slice(0, newline).trim()
        tail = raw.slice(newline + 1).trim()
      }
    }
    if (!head || !tail) return false
    title.value = head
    return write(draft, { kind: 'save', label: head, notes: tail, focus })
  }

  return {
    edit, title, busy, conflict, composing,
    begin, commit, splitToNotes, cancel, leave,
    async restore(opened: DraftSlot<InlineDraft>, saved: InlineStart) {
      slot?.release()
      slot = opened
      error.value = saved.notice ?? ''
      conflict.value = !!saved.changed
      await show(saved.edit, saved.title)
    },
    keepDraft() { if (edit.value && !busy.value) return write(edit.value, { kind: 'refresh' }) },
    dispose() {
      stopCheckpoint()
      leave()
    },
  }
}
