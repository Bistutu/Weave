import { firstAtOrAfter } from './layout.ts'
import type { Box, Point } from './layout'
import { appendInkArrow, denseInkArea, linkInView } from './canvasInk.ts'
import type { InkInputs, InkRaster } from './canvasInk'
import type { CameraFrame } from './useMindCamera'
import type { FlowLink, LineStyle } from './outline'

const inkBleed = 8
type InkLink = Pick<FlowLink, 'style' | 'points'>
type Segment = { level: number; start: number; end: number }
type TipDir = 'left' | 'down' | 'up'
type InkTip = Point & { dir?: TipDir }
type EdgeInk = { horizontal: Segment[]; vertical: Segment[]; tips: InkTip[] }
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

function dedupTips(tips: InkTip[]): InkTip[] {
  if (tips.length <= 1) return tips
  tips.sort((a, b) => a.y - b.y || a.x - b.x || (a.dir ?? '').localeCompare(b.dir ?? ''))
  let used = 1
  for (let i = 1; i < tips.length; i++) {
    const prev = tips[used - 1]
    const cur = tips[i]
    if (cur.y !== prev.y || cur.x !== prev.x || cur.dir !== prev.dir) tips[used++] = cur
  }
  tips.length = used
  return tips
}

export function denseLinkInk(links: readonly InkLink[], initialView?: Box) {
  const cached = denseInkByLinks.get(links)
  if (cached) return cached
  const byStyle = new Map<LineStyle, EdgeInk>()
  for (let li = 0; li < links.length; li++) {
    const { style, points } = links[li]
    let group = byStyle.get(style)
    // Keep the full scene's paint order, including when an earlier link lies outside this view.
    if (!group) byStyle.set(style, group = { horizontal: [], vertical: [], tips: [] })
    // Include the stroke margin so merging offscreen starts keeps the pending dash phase.
    if (initialView && !linkInView(points, initialView, inkBleed)) continue
    const lastIdx = points.length - 1
    for (let i = 1; i < points.length; i++) {
      const from = points[i - 1], to = points[i]
      const trim = i === lastIdx ? 5 : 0
      if (from.y === to.y) {
        if (to.x >= from.x) {
          const end = to.x - trim
          if (end > from.x) group.horizontal.push({ level: from.y, start: from.x, end })
        } else {
          const start = to.x + trim
          if (from.x > start) group.horizontal.push({ level: from.y, start, end: from.x })
        }
      } else if (to.y >= from.y) {
        const end = to.y - trim
        if (end > from.y) group.vertical.push({ level: from.x, start: from.y, end })
      } else {
        const start = to.y + trim
        if (from.y > start) group.vertical.push({ level: from.x, start, end: from.y })
      }
    }
    if (lastIdx >= 0) {
      const end = points[lastIdx]
      const prev = lastIdx > 0 ? points[lastIdx - 1] : undefined
      const dx = prev ? end.x - prev.x : 1
      const dy = prev ? end.y - prev.y : 0
      let dir: TipDir | undefined
      if (Math.abs(dy) > Math.abs(dx)) dir = dy < 0 ? 'up' : 'down'
      else if (dx < 0) dir = 'left'
      group.tips.push(dir ? { x: end.x, y: end.y, dir } : { x: end.x, y: end.y })
    }
  }
  for (const group of byStyle.values()) {
    mergeSegments(group.horizontal)
    mergeSegments(group.vertical)
    dedupTips(group.tips)
  }
  // Only a full index can service later scroll and zoom positions.
  if (!initialView) denseInkByLinks.set(links, byStyle)
  return byStyle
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
    const fromTip = firstAtOrAfter(tips, box.y - 6, tip => tip.y)
    for (let i = fromTip; i < tips.length && tips[i].y <= bottom + 6; i++) {
      const tip = tips[i]
      if (tip.x >= box.x - 6 && tip.x <= right + 6) {
        const prev = tip.dir === 'left' ? { x: tip.x + 1, y: tip.y }
          : tip.dir === 'down' ? { x: tip.x, y: tip.y - 1 }
          : tip.dir === 'up' ? { x: tip.x, y: tip.y + 1 }
          : undefined
        appendInkArrow(arrows, tip, prev)
      }
    }
    paintGroup(ctx, style, lines, arrows)
  }
  ctx.setLineDash([])
}
