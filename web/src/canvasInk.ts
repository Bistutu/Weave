import type { Box, Point } from './layout'
import type { MindScene } from './outline'
import type { CameraFrame } from './useMindCamera'

export type InkInputs = readonly [scene: MindScene, origin: Point, scale: number, canvas: HTMLCanvasElement | undefined]
export interface InkRaster {
  inputs: InkInputs
  raster?: CameraFrame
}

const inkOverscan = 768
const inkOverlap = 96
const inkPixelLimit = 10_000_000

export function linkInView(points: Point[], box: Box, bleed = 0) {
  const start = points[0], end = points.at(-1)!
  const top = Math.min(start.y, end.y)
  const bottom = points.length > 4 ? Math.max(end.y, points[2].y) : Math.max(start.y, end.y)
  return Math.max(start.x, end.x) >= box.x-bleed && Math.min(start.x, end.x) <= box.x+box.width+bleed &&
    bottom >= box.y-bleed && top <= box.y+box.height+bleed
}

export function linkTipOffset(end: Point, prev?: Point): Point {
  const dx = prev ? end.x - prev.x : 1, dy = prev ? end.y - prev.y : 0
  return Math.abs(dy) > Math.abs(dx)
    ? { x: end.x, y: end.y - (dy < 0 ? -4 : 4) }
    : { x: end.x - (dx < 0 ? -4 : 4), y: end.y }
}

export function appendInkArrow(path: Path2D, end: Point, prev?: Point) {
  const dx = prev ? end.x - prev.x : 1, dy = prev ? end.y - prev.y : 0, v = Math.abs(dy) > Math.abs(dx)
  const dir = (v ? dy : dx) < 0 ? -5 : 5
  path.moveTo(end.x, end.y)
  path.lineTo(end.x - (v ? 2.6 : dir), end.y - (v ? dir : 2.6))
  path.lineTo(end.x + (v ? 2.6 : -dir), end.y + (v ? -dir : 2.6))
  path.closePath()
}

function retainedStart(position: number, limit: number, extra: number) {
  if (!extra) return position
  const overlap = Math.min(inkOverlap, Math.floor(extra / 4))
  const stride = extra - overlap
  return Math.min(limit, Math.max(0, Math.floor((position - overlap / 2) / stride) * stride))
}

export function retainedInkArea(view: CameraFrame, scrollWidth: number, scrollHeight: number, density: number): CameraFrame {
  const { width, height, left, top } = view
  const horizontal = scrollWidth - width
  const vertical = scrollHeight - height
  // During rubber-band scrolling, keep the actual viewport as the drawing region.
  if (left < 0 || top < 0 || left > horizontal || top > vertical) return view

  const fits = (margin: number) =>
    Math.round((width + Math.min(horizontal, margin)) * density) *
    Math.round((height + Math.min(vertical, margin)) * density) <= inkPixelLimit
  let margin = inkOverscan
  if (!fits(inkOverscan)) {
    if (!fits(0)) return view
    // Leave an equal margin on both scrollable axes, using spare pixels when one axis ends sooner.
    let low = 0
    let high = inkOverscan - 1
    while (low < high) {
      const next = Math.ceil((low + high) / 2)
      if (fits(next)) low = next
      else high = next - 1
    }
    margin = low
  }
  const extraWidth = Math.min(horizontal, margin)
  const extraHeight = Math.min(vertical, margin)
  if (!extraWidth && !extraHeight) return view

  return {
    left: retainedStart(left, horizontal - extraWidth, extraWidth),
    top: retainedStart(top, vertical - extraHeight, extraHeight),
    width: width + extraWidth,
    height: height + extraHeight,
  }
}

export function sparseInkArea(area: CameraFrame, links: readonly { points: Point[] }[], origin: Point,
  zoom: number): CameraFrame | undefined {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const { points } of links) for (const { x, y } of points) {
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x)
    bottom = Math.max(bottom, y)
  }
  return clipInkArea(area, origin, zoom, { left, top, right, bottom })
}

export function clipInkArea(area: CameraFrame, origin: Point, zoom: number,
  world: { left: number; top: number; right: number; bottom: number }): CameraFrame | undefined {
  // Include the stroke caps, arrow tips and antialiasing outside the connector points.
  const padding = Math.ceil(5 * zoom) + 1
  const left = Math.max(area.left, Math.floor(origin.x + world.left * zoom) - padding)
  const top = Math.max(area.top, Math.floor(origin.y + world.top * zoom) - padding)
  const right = Math.min(area.left + area.width, Math.ceil(origin.x + world.right * zoom) + padding)
  const bottom = Math.min(area.top + area.height, Math.ceil(origin.y + world.bottom * zoom) + padding)
  if (right <= left || bottom <= top) return
  return { left, top, width: right - left, height: bottom - top }
}

export function denseInkArea(area: CameraFrame, scene: MindScene, origin: Point, zoom: number) {
  return clipInkArea(area, origin, zoom, {
    left: scene.columns[0].left, right: scene.columns.at(-1)!.left, top: 0, bottom: scene.height,
  })
}

export function releaseInkSurface(canvas: HTMLCanvasElement) {
  if (!canvas.width && !canvas.height) return
  canvas.width = canvas.height = 0
  canvas.removeAttribute('style')
}

export function openInkSurface(canvas: HTMLCanvasElement, area: CameraFrame, origin: Point, zoom: number, density: number) {
  const width = Math.round(area.width * density)
  const height = Math.round(area.height * density)
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  canvas.style.left = area.left + 'px'
  canvas.style.top = area.top + 'px'
  canvas.style.width = area.width + 'px'
  canvas.style.height = area.height + 'px'
  canvas.style.transform = ''
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.resetTransform()
  ctx.clearRect(0, 0, width, height)
  const scale = zoom * density
  ctx.setTransform(scale, 0, 0, scale, (origin.x - area.left) * density, (origin.y - area.top) * density)
  ctx.lineCap = ctx.lineJoin = 'round'
  return ctx
}
