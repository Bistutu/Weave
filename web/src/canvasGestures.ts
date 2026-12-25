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

export interface PinchSample {
  distance: number
  center: Point
}

export function pinchMetrics(a: Point, b: Point): PinchSample {
  return {
    distance: Math.hypot(b.x - a.x, b.y - a.y),
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
  }
}

export function pinchZoomDelta(previousDistance: number, nextDistance: number): number {
  if (previousDistance <= 0 || nextDistance <= 0) return 0
  return Math.log(nextDistance / previousDistance)
}

export function createCanvasGestures(host: GestureCamera) {
  let gesture: { id: number; x: number; y: number; left: number; top: number } | undefined
  const touches = new Map<number, Point>()
  let lastPinchDistance = 0
  let lastGestureScale = 1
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

  function gestureStart(event: Event) {
    const g = event as Event & { scale?: number }
    if (isEditingTarget(event.target)) return
    event.preventDefault?.()
    lastGestureScale = g.scale && g.scale > 0 ? g.scale : 1
  }

  function gestureChange(event: Event) {
    const g = event as Event & { scale?: number; clientX?: number; clientY?: number }
    const el = host.viewport.value
    if (!el || isEditingTarget(event.target) || !g.scale || g.scale <= 0) return
    event.preventDefault?.()
    const delta = pinchZoomDelta(lastGestureScale, g.scale)
    lastGestureScale = g.scale
    if (!delta) return
    const rect = el.getBoundingClientRect()
    const x = typeof g.clientX === 'number' && g.clientX ? g.clientX : rect.left + rect.width / 2
    const y = typeof g.clientY === 'number' && g.clientY ? g.clientY : rect.top + rect.height / 2
    host.queueZoom(delta, x, y)
  }

  function gestureEnd() {
    lastGestureScale = 1
  }

  function nextZoomValue(current: number, delta: number) {
    return clampCanvasZoom(current * Math.exp(delta))
  }

  function clampRoundedZoom(value: number) {
    return clampCanvasZoom(Math.round(value * 100) / 100)
  }

  function activePinchPair(): [Point, Point] | undefined {
    if (touches.size !== 2) return
    const it = touches.values()
    return [it.next().value!, it.next().value!]
  }

  function begin(event: PointerEvent) {
    const el = host.viewport.value
    if (!el) return
    if (event.pointerType === 'touch') {
      if (isEditingTarget(event.target)) return
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
      const pair = activePinchPair()
      if (pair) {
        gesture = undefined
        host.dragging.value = false
        lastPinchDistance = pinchMetrics(pair[0], pair[1]).distance
      }
      return
    }
    if (event.pointerType !== 'mouse' || event.button !== 0 || event.shiftKey ||
        (event.target as HTMLElement).closest('button,form,[data-mind-key],.mind-resize')) return
    const { scrollLeft: left, scrollTop: top } = el
    dragged = false
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, left, top }
    el.setPointerCapture(event.pointerId)
  }

  function pan(event: PointerEvent) {
    const el = host.viewport.value
    if (!el) return
    if (event.pointerType === 'touch' && touches.has(event.pointerId)) {
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
      const pair = activePinchPair()
      if (pair) {
        event.preventDefault?.()
        const { distance, center } = pinchMetrics(pair[0], pair[1])
        if (lastPinchDistance > 0 && distance > 0) {
          const delta = pinchZoomDelta(lastPinchDistance, distance)
          if (Math.abs(delta) > .001) {
            dragged = true
            host.queueZoom(delta, center.x, center.y)
            lastPinchDistance = distance
          }
        } else if (distance > 0) {
          lastPinchDistance = distance
        }
      }
      return
    }
    if (!gesture || gesture.id !== event.pointerId) return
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

  function finish(event?: PointerEvent) {
    if (event && (event.pointerType === 'touch' || touches.has(event.pointerId))) {
      touches.delete(event.pointerId)
      if (touches.size < 2) lastPinchDistance = 0
      if (!gesture || gesture.id !== event.pointerId) return
    } else if (!event) {
      touches.clear()
      lastPinchDistance = 0
    }
    gesture = undefined
    host.dragging.value = false
  }
  function wasDrag() { const value = dragged; dragged = false; return value }

  return { applyZoom, wheel, magnification, gestureStart, gestureChange, gestureEnd, nextZoomValue, clampRoundedZoom, begin, pan, finish, wasDrag }
}
