import type { Point } from './layout'

export const minimumCanvasZoom = .25
export const maximumCanvasZoom = 1.6

export function clampCanvasZoom(value: number) {
  return Math.max(minimumCanvasZoom, Math.min(maximumCanvasZoom, value))
}

export function horizontalCanvasOrigin(contentWidth: number, viewportWidth: number, columns: number) {
  if (viewportWidth <= 0) return 0
  const room = (viewportWidth - contentWidth) / 2
  const margin = Math.max(48, Math.min(96, viewportWidth * .12))
  return Math.max(margin, columns > 2 ? room : Math.min(room, 95))
}

export function wheelZoomDelta(deltaY: number, mode: number, viewportHeight: number) {
  const unit = mode === 1 ? 16 : mode === 2 ? viewportHeight : 1
  return -deltaY * unit * .0025
}

export function anchoredScroll(scroll: Point, anchor: Point, oldOrigin: Point, origin: Point, ratio: number): Point {
  return {
    x: (scroll.x + anchor.x - oldOrigin.x) * ratio + origin.x - anchor.x,
    y: (scroll.y + anchor.y - oldOrigin.y) * ratio + origin.y - anchor.y,
  }
}
