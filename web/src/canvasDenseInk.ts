import { firstAtOrAfter } from './layout.ts'
import type { Box, Point } from './layout'
import { appendInkArrow, denseInkArea, linkInView } from './canvasInk.ts'
import type { InkInputs, InkRaster } from './canvasInk'
import type { CameraFrame } from './useMindCamera'
import type { FlowLink, LineStyle } from './outline'

const inkBleed = 8
type InkLink = Pick<FlowLink, 'style' | 'points'>
type Segment = { level: number; start: number; end: number }
type EdgeInk = { horizontal: Segment[]; vertical: Segment[]; tips: Point[] }
const denseInkByLinks = new WeakMap<readonly InkLink[], ReadonlyMap<LineStyle, EdgeInk>>()

export function zoomInkTransform(raster: CameraFrame, visible: CameraFrame, shift: Point, scale: number) {
  if (scale < .8 || scale > 1.25) return
  const left = shift.x + raster.left * scale
  const top = shift.y + raster.top * scale
  // The cropped bitmap includes a stroke margin. Allow one CSS pixel for rounding it.
  if (left > visible.left + 1 || top > visible.top + 1 ||
      left + raster.width * scale < visible.left + visible.width - 1 ||
      top + raster.height * scale < visible.top + visible.height - 1) return
  return { x: left - raster.left, y: top - raster.top, scale }
}

export function reuseZoomInk({ inputs: previous, raster }: InkRaster, inputs: InkInputs, view: CameraFrame) {
  const [scene, origin, zoom, canvas] = inputs
  const [previousScene, previousOrigin, previousZoom, previousCanvas] = previous
  if (!raster || !canvas || scene !== previousScene || canvas !== previousCanvas) return false
  const visible = denseInkArea(view, scene, origin, zoom)
  if (!visible) return false
  const scale = zoom / previousZoom
  const shift = { x: origin.x - previousOrigin.x * scale, y: origin.y - previousOrigin.y * scale }
  const transform = zoomInkTransform(raster, visible, shift, scale)
  if (!transform) return false
  canvas.style.transform = `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`
  return true
}

function mergeSegments(segments: Segment[]) {
  segments.sort((a, b) => a.level - b.level || a.start - b.start)
  let used = 0
  for (const segment of segments) {
    const previous = segments[used-1]
    if (previous && previous.level === segment.level && previous.end >= segment.start) {
      previous.end = Math.max(previous.end, segment.end)
    } else segments[used++] = segment
  }
  segments.length = used
}

export function denseLinkInk(links: readonly InkLink[], initialView?: Box) {
  const cached = denseInkByLinks.get(links)
  if (cached) return cached
  const byStyle = new Map<LineStyle, Omit<EdgeInk, 'tips'> & { tips: Map<string, Point> }>()
  for (const { style, points } of links) {
    let group = byStyle.get(style)
    // Keep the full scene's paint order, including when an earlier link lies outside this view.
    if (!group) byStyle.set(style, group = { horizontal: [], vertical: [], tips: new Map() })
    // Include the stroke margin so merging offscreen starts keeps the pending dash phase.
    if (initialView && !linkInView(points, initialView, inkBleed)) continue
    for (let i = 1; i < points.length; i++) {
      const from = points[i-1], to = points[i]
      if (from.y === to.y) {
        const end = to.x - (i === points.length-1 ? 5 : 0)
        if (end > from.x) group.horizontal.push({ level: from.y, start: from.x, end })
      } else {
        group.vertical.push({ level: from.x, start: Math.min(from.y, to.y), end: Math.max(from.y, to.y) })
      }
    }
    const end = points.at(-1)!
    group.tips.set(end.x + ',' + end.y, end)
  }
  const result = new Map<LineStyle, EdgeInk>()
  for (const [style, { horizontal, vertical, tips }] of byStyle) {
    mergeSegments(horizontal)
    mergeSegments(vertical)
    result.set(style, { horizontal, vertical, tips: [...tips.values()].sort((a, b) => a.y - b.y) })
  }
  // Only a full index can service later scroll and zoom positions.
  if (!initialView) denseInkByLinks.set(links, result)
  return result
}

export function appendInkSegments(path: Pick<Path2D, 'moveTo' | 'lineTo'>, segments: readonly Segment[], box: Box, vertical = false) {
  const level = vertical ? box.x : box.y
  const limit = level + (vertical ? box.width : box.height)
  const from = vertical ? box.y : box.x
  const to = from + (vertical ? box.height : box.width)
  const first = firstAtOrAfter(segments, level, segment => segment.level)
  for (let i = first; i < segments.length && segments[i].level <= limit; i++) {
    const { level, start, end } = segments[i]
    if (end < from || start > to) continue
    const begin = Math.max(start, from-inkBleed)
    const finish = Math.min(end, to+inkBleed)
    path.moveTo(vertical ? level : begin, vertical ? begin : level)
    path.lineTo(vertical ? level : finish, vertical ? finish : level)
  }
}

export function paintDenseInk(ctx: CanvasRenderingContext2D, links: readonly InkLink[], box: Box, clipFirstPaint: boolean,
  paintGroup: (ctx: CanvasRenderingContext2D, style: LineStyle, path: Path2D, tips: Path2D) => void) {
  const right = box.x + box.width
  const bottom = box.y + box.height
  for (const [style, { horizontal, vertical, tips }] of denseLinkInk(links, clipFirstPaint ? box : undefined)) {
    const lines = new Path2D()
    const arrows = new Path2D()
    appendInkSegments(lines, horizontal, box)
    appendInkSegments(lines, vertical, box, true)
    const fromTip = firstAtOrAfter(tips, box.y, tip => tip.y)
    for (let i = fromTip; i < tips.length && tips[i].y <= bottom; i++) {
      if (tips[i].x >= box.x && tips[i].x <= right+6) appendInkArrow(arrows, tips[i])
    }
    paintGroup(ctx, style, lines, arrows)
  }
  ctx.setLineDash([])
}
