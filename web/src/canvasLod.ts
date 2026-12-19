import { taskState } from './completion.ts'
import { firstAtOrAfter } from './layout.ts'
import type { Box, Point } from './layout.ts'
import type { State, TaskIndex } from './model.ts'
import { visibleTopics } from './outline.ts'
import type { MindNode, MindScene } from './outline.ts'

export const lodZoomThreshold = .55
export const lodClickTargetZoom = .8
const minReadableFontPx = 3
const cardRadius = 8
const states: readonly State[] = ['todo', 'doing', 'waiting', 'review', 'done', 'blocked']

export interface LodPalette {
  surface: Record<State, string>
  accent: Record<State, string>
  contextSurface: string
  contextInk: string
  ink: string
  doneTitle: string
  muted: string
  line: string
  brand: string
  selection: string
  font: string
}

interface CachedCardPath {
  x: number
  y: number
  w: number
  h: number
  path: Path2D
}

const cardPaths = new WeakMap<MindNode, CachedCardPath>()

export function snapPhysical(value: number, density: number): number {
  return Math.round(value * density) / density
}

export function readLodPalette(el: Element): LodPalette {
  const styles = getComputedStyle(el)
  const read = (name: string) => styles.getPropertyValue(name).trim()
  const surface = {} as Record<State, string>
  const accent = {} as Record<State, string>
  for (const state of states) {
    surface[state] = read('--ui-card-' + state)
    accent[state] = read('--ui-' + state)
  }
  return {
    surface,
    accent,
    contextSurface: read('--ui-card-context'),
    contextInk: read('--ui-card-context-ink'),
    ink: read('--ui-ink'),
    doneTitle: read('--ui-done-title'),
    muted: read('--ui-muted'),
    line: read('--ui-line'),
    brand: read('--ui-brand'),
    selection: read('--ui-selection'),
    font: read('--ui-font') || 'system-ui, sans-serif',
  }
}

export function lodCardPath(node: MindNode, x: number, y: number, w: number, h: number): Path2D {
  const cached = cardPaths.get(node)
  if (cached && cached.x === x && cached.y === y && cached.w === w && cached.h === h) return cached.path
  const path = new Path2D()
  const r = Math.min(cardRadius, w / 2, h / 2)
  path.moveTo(x + r, y)
  path.arcTo(x + w, y, x + w, y + h, r)
  path.arcTo(x + w, y + h, x, y + h, r)
  path.arcTo(x, y + h, x, y, r)
  path.arcTo(x, y, x + w, y, r)
  path.closePath()
  cardPaths.set(node, { x, y, w, h, path })
  return path
}

export function lodTextBarWidth(title: string, available: number): number {
  if (available <= 0) return 0
  const estimated = Math.max(24, Math.min(title.length * 8.5, available))
  return Math.min(available, estimated)
}

export function paintLodNodes(
  ctx: CanvasRenderingContext2D,
  scene: MindScene,
  box: Box,
  index: TaskIndex,
  palette: LodPalette,
  options: {
    zoom: number
    density: number
    cardFontSize: number
    activeKey?: string
    tracedNodes?: ReadonlySet<string>
  },
) {
  const { zoom, density, cardFontSize, activeKey, tracedNodes } = options
  const visible = visibleTopics(scene, box)
  if (!visible.length) return
  const scale = zoom * density
  const screenFontPx = cardFontSize * zoom
  const drawText = screenFontPx >= minReadableFontPx
  let currentFont: string | undefined
  const setFont = (spec: string) => {
    if (spec === currentFont) return
    ctx.font = spec
    currentFont = spec
  }

  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'

  for (const node of visible) {
    if (!node.width || !node.height) continue
    const x = snapPhysical(node.x, scale)
    const y = snapPhysical(node.y, scale)
    const w = snapPhysical(node.width, scale)
    const h = snapPhysical(node.height, scale)

    if (node.progress) {
      if (drawText) {
        setFont(`600 ${Math.max(12, cardFontSize)}px ${palette.font}`)
        ctx.fillStyle = palette.ink
        ctx.fillText(node.topic.title, x, y + h / 2, w)
      } else {
        ctx.save()
        ctx.globalAlpha = .4
        ctx.fillStyle = palette.muted
        ctx.fillRect(x, y + h * .34, lodTextBarWidth(node.topic.title, Math.min(w, 160)), 6)
        ctx.restore()
      }
      continue
    }

    const state: State = node.completed ? 'done' : node.topic.task ? taskState(node.topic.task, index) : 'todo'
    const isActive = activeKey === node.topic.key
    const isTraced = tracedNodes?.has(node.topic.key) ?? false
    const path = lodCardPath(node, x, y, w, h)

    ctx.fillStyle = isActive ? palette.selection
      : node.topic.context ? palette.contextSurface
      : palette.surface[state]
    ctx.fill(path)

    ctx.lineWidth = isActive ? 2.2 / zoom : (isTraced ? 1.5 : 1) / zoom
    ctx.strokeStyle = isActive ? palette.brand : (isTraced ? palette.accent[state] : palette.line)
    ctx.stroke(path)

    // Left status stripe for quick visual scanning at low zoom
    const stripeW = 4
    ctx.fillStyle = palette.accent[state]
    ctx.fillRect(x + 2, y + 6, stripeW, Math.max(8, h - 12))

    const contentX = x + 13
    const contentW = Math.max(12, w - 22)
    if (drawText) {
      setFont(`600 ${cardFontSize}px ${palette.font}`)
      ctx.fillStyle = node.topic.context ? palette.contextInk
        : state === 'done' ? palette.doneTitle : palette.ink
      const label = node.completed ? `${node.completed.count}` : node.topic.title
      ctx.fillText(label, contentX, y + h * .46, contentW)
      if (node.rollup) {
        const barY = y + h - 4
        ctx.fillStyle = palette.line
        ctx.fillRect(x + 8, barY, Math.max(8, w - 16), 2)
        ctx.fillStyle = palette.accent[node.rollup.done === node.rollup.total ? 'done' : state]
        ctx.fillRect(x + 8, barY, Math.max(8, w - 16) * (node.rollup.done / node.rollup.total), 2)
      }
    } else {
      ctx.save()
      ctx.globalAlpha = .42
      ctx.fillStyle = node.topic.context ? palette.contextInk : palette.accent[state]
      const barW = lodTextBarWidth(node.topic.title, contentW)
      ctx.fillRect(contentX, y + h * .34, barW, 5)
      if (h >= 54) {
        ctx.globalAlpha = .24
        ctx.fillRect(contentX, y + h * .58, barW * .62, 4)
      }
      ctx.restore()
    }
  }
}

export function hitTestLodNode(scene: MindScene, point: Point): MindNode | undefined {
  for (const heading of scene.headings) {
    if (point.x >= heading.x && point.x <= heading.x + heading.width &&
        point.y >= heading.y && point.y <= heading.y + heading.height) return heading
  }
  const colIdx = firstAtOrAfter(scene.columns, point.x, col => col.right)
  for (let ci = colIdx; ci < scene.columns.length && scene.columns[ci].left <= point.x; ci++) {
    const col = scene.columns[ci]
    if (point.x < col.left || point.x > col.right) continue
    const nodeIdx = firstAtOrAfter(col.nodes, point.y, node => node.y + node.height)
    for (let i = nodeIdx; i < col.nodes.length; i++) {
      const node = col.nodes[i]
      if (node.y > point.y) break
      if (point.x >= node.x && point.x <= node.x + node.width && point.y >= node.y && point.y <= node.y + node.height) {
        return node
      }
    }
  }
  return undefined
}
