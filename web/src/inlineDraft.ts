import { ref, watch } from 'vue'
import type { Ref } from 'vue'
import { openFreshWorkspaceDraft } from './draftSlot.ts'
import type { DraftSlot } from './draftSlot.ts'
import type { Outline } from './outline.ts'
import type { Change, Placement, Task, TaskBatch } from './model.ts'
import type { TaskWrite } from './taskUndo.ts'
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
      if (!current()) {
        opened.release()
        return
      }
      slot = opened
    }
    error.value = ''
    const input = await show(draft, label)
    if (draft.task && input instanceof HTMLTextAreaElement) input.select()
  }

  const stopCheckpoint = watch([edit, title], () => {
    const draft = edit.value
    if (!draft || !slot) return
    const label = title.value
    const trimmed = label.trim()
    if (!trimmed || trimmed === draft.task?.title) return slot.clear()
    slot.checkpoint(draft.task ? { title: label, taskId: draft.task.id, version: draft.task.version }
      : { title: label, placement: draft.placement, requestId: draft.requestId })
  }, { flush: 'sync' })

  function reset() {
    edit.value = undefined
    error.value = ''
    conflict.value = false
    composing.value = false
  }

  function leave() {
    if (!slot) return
    slot.release()
    slot = undefined
    reset()
  }

  function discard() {
    slot?.clear()
    reset()
  }

  function cancel(focus = true) {
    if (busy.value) return
    discard()
    if (focus) context.revealSelection()
  }

  function write(draft: InlineEdit, command: InlineCommand) {
    busy.value = true
    error.value = ''
    const saving = slot
    const diagram = scope.value
    const current = () => slot === saving && scope.value === diagram
    const run = (write: NonNullable<typeof writeInlineEdit>) => write(context, draft, command, current, discard)
    if (writeInlineEdit) return run(writeInlineEdit)
    return loadWriter().then(module => run(writeInlineEdit = module.writeInlineEdit), () => {
      busy.value = false
      if (current()) {
        error.value = '主题操作暂时不可用，请重试。'
        void context.revealInput(draft.key)
      }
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

  return {
    edit, title, busy, conflict, composing,
    begin, commit, cancel, leave,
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
