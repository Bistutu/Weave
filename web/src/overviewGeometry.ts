import { firstAtOrAfter } from './layout.ts'
import type { Box, Point } from './layout.ts'
import type { ProjectColor } from './model.ts'
import type { MindScene } from './outline.ts'

export const overviewSize = { width: 192, height: 116 }
type Miniature = Box & { color: ProjectColor; center?: Point }

export function overviewRows(height: number, headings: readonly number[]) {
  const scale = overviewSize.height / height
  if (headings.length > 1) {
    const edges = [0, ...headings.slice(1), height]
    // Keep short projects targetable at the compact panel size, with a shared budget for many projects.
    const minimum = height * Math.min(12 / overviewSize.height, .5 / headings.length)
    const points = [0]
    for (let i = 1; i < edges.length; i++) points.push(points[i - 1] + Math.max(minimum, edges[i] - edges[i - 1]))
    const total = points.at(-1)!
    if (total - height > .001) {
      const pixels = points.map(point => point / total * overviewSize.height)
      function map(value: number, from: number[], to: number[]) {
        const end = Math.max(1, Math.min(from.length - 1, firstAtOrAfter(from, value, edge => edge)))
        const start = end - 1
        const fraction = (value - from[start]) / (from[end] - from[start])
        return to[start] + fraction * (to[end] - to[start])
      }
      return { project: (y: number) => map(y, edges, pixels), world: (y: number) => map(y, pixels, edges) }
    }
  }
  return { project: (y: number) => y * scale, world: (y: number) => y / scale }
}

export function overviewDragTop(pointer: number, grip: number, visibleHeight: number, fullHeight: number, minimum: number,
  project: (y: number) => number) {
  // A grab stays at the same fraction of the displayed frame as it crosses rows of different scales.
  const handleAt = (top: number) => {
    const start = project(top)
    const size = Math.max(minimum, project(top + visibleHeight) - start)
    return Math.min(start, overviewSize.height - minimum) + grip * size
  }
  let first = 0
  let last = Math.max(0, fullHeight - visibleHeight)
  if (pointer <= handleAt(first)) return first
  if (pointer >= handleAt(last)) return last
  while (last - first > .5) {
    const middle = (first + last) / 2
    if (handleAt(middle) < pointer) first = middle
    else last = middle
  }
  return (first + last) / 2
}

export function projectOverview(scene: Pick<MindScene, 'columns' | 'headings'>, origin: Point, zoom: number,
  extent: Pick<Box, 'width' | 'height'>) {
  const rows = overviewRows(extent.height, scene.headings.map(node => origin.y + node.y * zoom))
  const xScale = overviewSize.width / extent.width
  const x = (value: number) => value * xScale
  const y = rows.project
  const marks: Miniature[] = []
  const linkable = new Set<string>()
  for (const column of scene.columns) {
    const start = marks.length
    let band: Miniature | undefined
    let projectId: number | undefined
    for (const node of column.nodes) {
      const { topic } = node
      if ((!topic.task && !node.completed) || !node.width) continue
      const left = origin.x + node.x * zoom, top = origin.y + node.y * zoom
      const width = node.width * zoom, height = node.height * zoom
      const py = y(top)
      const projectedWidth = x(width), projectedHeight = y(top + height) - py
      const color = topic.project?.color ?? 'slate'
      const individual = projectedWidth >= 1.5 && projectedHeight >= 1.5
      if (!individual && band && projectId === topic.projectId && py - band.y - band.height < 1) {
        band.width = Math.max(band.width, projectedWidth)
        band.height = py + projectedHeight - band.y
        band.center = undefined
      } else {
        const mark = { x: x(left), y: py, width: projectedWidth, height: projectedHeight,
          color: individual && node.completed ? 'green' as const : color,
          center: { x: left + width / 2, y: top + height / 2 } }
        marks.push(mark)
        if (projectedWidth > 3 && projectedHeight > 3) linkable.add(topic.key)
        band = individual ? undefined : mark
        projectId = topic.projectId
      }
    }
    for (let i = start; i < marks.length; i++) {
      const mark = marks[i]
      if (!mark.center) {
        // Leave a visible break even when neighboring projects share a color.
        const inset = Math.min(.9, mark.height * .16)
        mark.y += inset
        mark.height -= 2 * inset
      } else if (mark.width > 3 && mark.height < .8) {
        // Give an isolated branch some ink while keeping neighboring markers distinct.
        const before = i > start ? marks[i - 1].y + marks[i - 1].height : 0
        const after = marks[i + 1]?.y ?? overviewSize.height
        const extra = Math.max(0, Math.min((.8 - mark.height) / 2, (mark.y - before) / 3, (after - mark.y - mark.height) / 3))
        mark.y -= extra
        mark.height += 2 * extra
      }
    }
  }
  return { x, y, world: (at: Point) => ({ x: at.x / xScale, y: rows.world(at.y) }), marks, linkable }
}

export function overviewMarkAt(marks: readonly Miniature[], at: Point) {
  return marks.find(mark => at.x >= mark.x && at.x <= mark.x + mark.width && at.y >= mark.y && at.y <= mark.y + mark.height)
}
