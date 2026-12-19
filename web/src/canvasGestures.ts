import { nextTick } from 'vue'
import type { ComputedRef, Ref, ShallowRef } from 'vue'
import type { Point } from './layout.ts'
import { anchoredScroll, clampCanvasZoom, wheelZoomDelta } from './canvasZoom.ts'
import { isEditingTarget } from './shortcuts.ts'

export interface GestureCamera {
  viewport: Ref<HTMLElement | undefined>
  zoom: Ref<number>
  dragging: Ref<boolean>
  camera: ShallowRef<{ left: number; top: number; width: number; height: number }>
  origin: ComputedRef<Point>
  extent: ComputedRef<{ width: number; height: number }>
  scope: ComputedRef<string | null>
  readCamera: () => boolean | undefined
  focusedCardKey: () => string | undefined
  setZoomFocus: (key: string | undefined) => void
  onFoldZoomTo: (offset: Point) => void
  scrolled: () => void
  schedule: () => void
  navigate: () => void
  queueZoom: (delta: number, x: number, y: number) => void
}

export function createCanvasGestures(host: GestureCamera) {
  let gesture: { id: number; x: number; y: number; left: number; top: number } | undefined
  let dragged = false

  async function applyZoom(value: number, anchor?: Point) {
    const el = host.viewport.value
    if (!el || value === host.zoom.value) return
    host.readCamera()
    const { left, top, width, height } = host.camera.value
    const before = host.origin.value
    const ratio = value / host.zoom.value
    const key = host.scope.value
    host.setZoomFocus(host.focusedCardKey())
    host.zoom.value = value
    const offset = anchoredScroll({ x: left, y: top }, anchor ?? { x: width / 2, y: height / 2 }, before, host.origin.value, ratio)
    host.onFoldZoomTo(offset)
    const room = host.extent.value
    const pl = Math.max(0, Math.min(Math.round(offset.x), Math.round(room.width) - width))
    const pt = Math.max(0, Math.min(Math.round(offset.y), Math.round(room.height) - height))
    if (pl !== left || pt !== top) host.camera.value = { left: pl, top: pt, width, height }
    await nextTick()
    if (host.viewport.value !== el || host.scope.value !== key || host.zoom.value !== value) return
    el.scrollTo(offset.x, offset.y)
    host.readCamera()
    host.setZoomFocus(undefined)
    host.scrolled()
    return true
  }

  function wheel(event: WheelEvent) {
    const el = host.viewport.value
    if (!el || isEditingTarget(event.target)) return
    if (!event.ctrlKey && !event.metaKey) {
      if (event.deltaX || event.deltaY) host.navigate()
      return
    }
    event.preventDefault()
    host.queueZoom(wheelZoomDelta(event.deltaY, event.deltaMode, event.deltaMode === 2 ? el.clientHeight : 0), event.clientX, event.clientY)
  }

  function magnification(event: Event) {
    const d = (event as CustomEvent<{ delta: number; x: number; y: number }>).detail
    const el = host.viewport.value
    if (!d || !el) return
    const target = document.elementFromPoint(d.x, d.y)
    if (el.contains(target) && !isEditingTarget(target)) host.queueZoom(d.delta, d.x, d.y)
  }

  function nextZoomValue(current: number, delta: number) {
    return clampCanvasZoom(current * Math.exp(delta))
  }

  function clampRoundedZoom(value: number) {
    return clampCanvasZoom(Math.round(value * 100) / 100)
  }

  function begin(event: PointerEvent) {
    const el = host.viewport.value
    if (event.pointerType !== 'mouse' || event.button !== 0 || event.shiftKey ||
        (event.target as HTMLElement).closest('button,form,[data-mind-key],.mind-resize') || !el) return
    const { scrollLeft: left, scrollTop: top } = el
    dragged = false
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, left, top }
    el.setPointerCapture(event.pointerId)
  }

  function pan(event: PointerEvent) {
    const el = host.viewport.value
    if (!el || !gesture || gesture.id !== event.pointerId) return
    const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y
    if (!dragged) {
      if (Math.abs(dx) + Math.abs(dy) <= 5) return
      dragged = true
      host.navigate()
    }
    host.dragging.value = true
    el.scrollTo(gesture.left - dx, gesture.top - dy)
    host.schedule()
  }

  function finish() { gesture = undefined; host.dragging.value = false }
  function wasDrag() { const value = dragged; dragged = false; return value }

  return { applyZoom, wheel, magnification, nextZoomValue, clampRoundedZoom, begin, pan, finish, wasDrag }
}
