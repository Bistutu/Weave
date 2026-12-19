import { nextTick } from 'vue'
import type { Ref, ShallowRef } from 'vue'
import { ApiError, message } from './api.ts'
import { tText as t } from './localeText.ts'
import type { Placement, Task } from './model.ts'
import type { MindNode, Outline } from './outline.ts'
import { topicKey, wouldNestInItself } from './outline.ts'
import type { PlanFormat } from './branchClipboard.ts'
import type { CardSize } from './preferences.ts'
import { clampCardHeight, clampCardWidth, defaultCardHeight, defaultCardWidth } from './cardWidths.ts'
import type { BranchDrop } from './canvasLinks.ts'
import type { InlineEdit } from './inlineDraft.ts'
import { readTextPaste } from './clipboardInput.ts'

export async function runCopyBranch(graph: Outline, roots: readonly Task[], format: PlanFormat,
  onNotice: (text: string) => void, onError: (text: string) => void) {
  try {
    const { writePlanClipboard } = await import('./branchClipboard.ts')
    await writePlanClipboard(graph, roots, format)
    onNotice(t('已复制分支'))
  } catch (e) {
    onError(e instanceof ApiError ? e.message : t('无法写入剪贴板。'))
  }
}

export async function runCloneBranch(
  graph: Outline,
  roots: readonly Task[],
  pastePlan: (text: string, projectId: number, parentId?: number) => Promise<void>,
  onNotice: (text: string) => void,
  onError: (text: string) => void,
) {
  try {
    const { buildBranchClonePlan } = await import('./branchClone.ts')
    const cloned = buildBranchClonePlan(graph, roots, t)
    await pastePlan(cloned.planJson, cloned.projectId, cloned.parentId)
    onNotice(t('已克隆 {count} 项任务', { count: cloned.count }))
  } catch (e) {
    onError(message(e))
  }
}

export function runBeginResize(
  event: PointerEvent,
  el: HTMLElement,
  node: MindNode,
  axis: 'x' | 'y',
  props: { cardSize: CardSize; cardHeight: number | null; cardFontSize: number },
  zoom: Ref<number>,
  resizing: ShallowRef<{ id: number; axis: 'x' | 'y'; pointer: number; pos: number; start: number; size: number } | undefined>,
  camera: {
    prepareFold: () => Promise<unknown> | undefined
    prepareDrop: () => Promise<unknown> | undefined
    dropTools: () => typeof import('./canvasDrop.ts') | undefined
  },
  onCommit: (axis: 'x' | 'y', key: string, value: number | null) => void,
) {
  const id = node.topic.task!.id
  const start = axis === 'x' ? node.width : (props.cardHeight ?? defaultCardHeight(props.cardFontSize))
  resizing.value = { id, axis, pointer: event.pointerId, pos: 0, start, size: start }
  void camera.prepareFold()
  void (camera.prepareDrop() ?? Promise.resolve()).then(() => {
    camera.dropTools()?.beginCardResize(event, el, axis, start,
      axis === 'x' ? defaultCardWidth(props.cardSize) : defaultCardHeight(props.cardFontSize),
      () => zoom.value, axis === 'x' ? clampCardWidth : clampCardHeight,
      () => resizing.value?.pointer === event.pointerId,
      size => { resizing.value = { ...resizing.value!, size } },
      val => onCommit(axis, topicKey(id), val),
      () => { resizing.value = undefined })
  })
}

export function runFallbackBranchDrag(
  event: DragEvent,
  dragged: { source: string; branches: Task[]; keys: Set<string> },
  base: Outline,
  drop: ShallowRef<BranchDrop | undefined>,
  stopDrag: (placing?: boolean) => void,
  move: (task: Task, target: Placement, branches: Task[]) => Promise<void>,
) {
  const card = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-mind-key]') : null
  const key = card?.dataset.mindKey
  const topic = key ? base.topics.get(key) : undefined
  const ok = Boolean(topic && !dragged.keys.has(key!) && !dragged.branches.some(b => wouldNestInItself(base, topicKey(b.id), key!)))
  if (event.type === 'drop') {
    event.preventDefault()
    stopDrag(ok)
    if (ok) void move(dragged.branches.find(b => topicKey(b.id) === dragged.source) ?? dragged.branches[0], { projectId: topic!.projectId, parentId: topic!.task?.id ?? 0 }, dragged.branches)
    return
  }
  drop.value = ok ? { key: key!, intent: 'child' } : undefined
  if (ok) event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = ok ? 'move' : 'none'
}

export function runFallbackDragLeave(event: DragEvent, drop: ShallowRef<BranchDrop | undefined>) {
  const card = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-mind-key]') : null
  if (card && card.dataset.mindKey === drop.value?.key && !(event.relatedTarget instanceof Node && card.contains(event.relatedTarget))) {
    drop.value = undefined
  }
}

export function runPasteBranch(
  event: Event,
  activeTask: Task | undefined,
  projectId: number,
  attachImages: (id: number, files: File[]) => void,
  pastePlan: (text: string, projectId: number, parentId?: number) => Promise<void>,
  onError: (text: string) => void,
) {
  if (event.type === 'paste' && activeTask) {
    const images = Array.from((event as ClipboardEvent).clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'))
    if (images.length) { event.preventDefault(); attachImages(activeTask.id, images); return }
  }
  const text = readTextPaste(event)
  if (!text) return
  onError('')
  void pastePlan(text, projectId, activeTask?.id).catch(e => { onError(message(e)) })
}

export async function runBeginInline(
  draft: InlineEdit,
  label: string,
  ctx: {
    viewport: Ref<HTMLElement | undefined>
    diagramKey: Ref<string>
    active: Ref<string>
    error: Ref<string>
    menuOpen: Ref<boolean>
    closeMenu: () => void
    loadOutlineProjections: () => Promise<void>
    loadInlineEditor: (current: () => boolean) => Promise<{ begin: (d: InlineEdit, l: string, c: () => boolean) => Promise<void> } | undefined>
    openPending: () => { current: () => boolean; setScope: (s: string) => void; release: () => void }
  },
) {
  const pending = ctx.openPending()
  if (ctx.menuOpen.value) ctx.closeMenu()
  const view = ctx.viewport.value
  ;(view?.querySelector<HTMLElement>('[data-mind-key="' + (draft.task ? draft.key : ctx.active.value) + '"]') ?? view)?.focus({ preventScroll: true })
  try {
    await nextTick()
    pending.setScope(ctx.diagramKey.value)
    if (!pending.current()) return
    const [editor] = await Promise.all([ctx.loadInlineEditor(pending.current), draft.placement && ctx.loadOutlineProjections()])
    if (editor && pending.current()) await editor.begin(draft, label, pending.current)
  } catch { if (pending.current()) ctx.error.value = t('暂时无法打开主题编辑，请重试。') }
  finally { pending.release() }
}
