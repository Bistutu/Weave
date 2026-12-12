import type { Ref, ShallowRef } from 'vue'
import { ApiError } from './api.ts'
import { tText as t } from './localeText.ts'
import type { Task } from './model.ts'
import type { MindNode, Outline } from './outline.ts'
import { topicKey } from './outline.ts'
import type { PlanFormat } from './branchClipboard.ts'
import type { CardSize } from './preferences.ts'
import { clampCardHeight, clampCardWidth, defaultCardHeight, defaultCardWidth } from './cardWidths.ts'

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
