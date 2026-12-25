import { taskState } from './completion.ts'
import { firstAtOrAfter } from './layout.ts'
import type { Box, Point } from './layout.ts'
import type { State, TaskIndex } from './model.ts'
import { visibleTopics } from './outline.ts'
import type { MindNode, MindScene } from './outline.ts'

export const lodZoomThreshold = .55
export const lodClickTargetZoom = .8
const minReadableFontPx = 6
const minRoundedRadiusPx = 1.5
const minBorderCardHeightPx = 18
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

function appendRoundedRect(path: Path2D, x: number, y: number, w: number, h: number) {
  const r = Math.min(cardRadius, w / 2, h / 2)
  path.moveTo(x + r, y)
  path.arcTo(x + w, y, x + w, y + h, r)
  path.arcTo(x + w, y + h, x, y + h, r)
  path.arcTo(x, y + h, x, y, r)
  path.arcTo(x, y, x + w, y, r)
  path.closePath()
}

function pushRect(map: Map<string, number[]>, color: string, x: number, y: number, w: number, h: number) {
  let list = map.get(color)
  if (!list) map.set(color, list = [])
  list.push(x, y, w, h)
}

function paintRectMap(ctx: CanvasRenderingContext2D, map: Map<string, number[]>) {
  for (const [color, coords] of map) {
    ctx.fillStyle = color
    for (let i = 0; i < coords.length; i += 4) {
      ctx.fillRect(coords[i], coords[i + 1], coords[i + 2], coords[i + 3])
    }
  }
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
  const roundedDefault = cardRadius * zoom >= minRoundedRadiusPx
  let currentFont: string | undefined
  const setFont = (spec: string) => {
    if (spec === currentFont) return
    ctx.font = spec
    currentFont = spec
  }

  const fillPaths = new Map<string, Path2D>()
  const fillRects = new Map<string, number[]>()
  const borderPaths = new Map<string, Path2D>()
  const tracedBorders = new Map<string, Path2D>()
  const tracedRects = new Map<string, number[]>()
  let activeNode: { node: MindNode; x: number; y: number; w: number; h: number; rounded: boolean } | undefined
  const stripesByColor = new Map<string, number[]>()
  const primaryBars = new Map<string, number[]>()
  const secondaryBars = new Map<string, number[]>()
  const textItems: { x: number; y: number; w: number; h: number; label: string; color: string; heading: boolean; barColor?: string; barRatio?: number }[] = []

  for (let i = 0; i < visible.length; i++) {
    const node = visible[i]
    if (!node.width || !node.height) continue
    const x = snapPhysical(node.x, scale)
    const y = snapPhysical(node.y, scale)
    const w = snapPhysical(node.width, scale)
    const h = snapPhysical(node.height, scale)

    if (node.progress) {
      if (drawText) {
        textItems.push({ x, y, w, h, label: node.topic.title, color: palette.ink, heading: true })
      } else {
        pushRect(primaryBars, palette.muted, x, y + h * .34, lodTextBarWidth(node.topic.title, Math.min(w, 160)), 6)
      }
      continue
    }

    const state: State = node.completed ? 'done' : node.topic.task ? taskState(node.topic.task, index) : 'todo'
    const isActive = activeKey === node.topic.key
    const isTraced = !isActive && (tracedNodes?.has(node.topic.key) ?? false)
    const rounded = roundedDefault && Math.min(w, h) * .5 * zoom >= minRoundedRadiusPx
    const showBaseBorder = !isActive && !isTraced && h * zoom >= minBorderCardHeightPx

    const fillColor = isActive ? palette.selection
      : node.topic.context ? palette.contextSurface
      : palette.surface[state]
    if (rounded) {
      let fillGroup = fillPaths.get(fillColor)
      if (!fillGroup) fillPaths.set(fillColor, fillGroup = new Path2D())
      appendRoundedRect(fillGroup, x, y, w, h)
      if (showBaseBorder) borderPaths.set(fillColor, fillGroup)
    } else {
      pushRect(fillRects, fillColor, x, y, w, h)
    }

    if (isActive) {
      activeNode = { node, x, y, w, h, rounded }
    } else if (isTraced) {
      const borderColor = palette.accent[state]
      if (rounded) {
        let tracedGroup = tracedBorders.get(borderColor)
        if (!tracedGroup) tracedBorders.set(borderColor, tracedGroup = new Path2D())
        appendRoundedRect(tracedGroup, x, y, w, h)
      } else {
        pushRect(tracedRects, borderColor, x, y, w, h)
      }
    }

    pushRect(stripesByColor, palette.accent[state], x + 2, y + 6, 4, Math.max(8, h - 12))

    const contentX = x + 13
    const contentW = Math.max(12, w - 22)
    if (drawText && w * zoom >= 24) {
      const label = node.completed ? `${node.completed.count}` : node.topic.title
      const color = node.topic.context ? palette.contextInk
        : state === 'done' ? palette.doneTitle : palette.ink
      const rollup = node.rollup
      textItems.push({
        x: contentX, y, w: contentW, h, label, color, heading: false,
        barColor: rollup ? palette.accent[rollup.done === rollup.total ? 'done' : state] : undefined,
        barRatio: rollup ? rollup.done / rollup.total : undefined,
      })
    } else if (!drawText) {
      const barColor = node.topic.context ? palette.contextInk : palette.accent[state]
      const barW = lodTextBarWidth(node.topic.title, contentW)
      pushRect(primaryBars, barColor, contentX, y + h * .34, barW, 5)
      if (h >= 54) {
        pushRect(secondaryBars, barColor, contentX, y + h * .58, barW * .62, 4)
      }
    }
  }

  for (const [color, path] of fillPaths) {
    ctx.fillStyle = color
    ctx.fill(path)
  }
  if (fillRects.size) paintRectMap(ctx, fillRects)
  if (borderPaths.size) {
    ctx.lineWidth = 1 / zoom
    ctx.strokeStyle = palette.line
    for (const path of borderPaths.values()) ctx.stroke(path)
  }
  if (tracedBorders.size || tracedRects.size) {
    ctx.lineWidth = 1.5 / zoom
    for (const [color, path] of tracedBorders) {
      ctx.strokeStyle = color
      ctx.stroke(path)
    }
    for (const [color, coords] of tracedRects) {
      ctx.strokeStyle = color
      for (let i = 0; i < coords.length; i += 4) ctx.strokeRect(coords[i], coords[i + 1], coords[i + 2], coords[i + 3])
    }
  }
  if (activeNode) {
    ctx.lineWidth = 2.2 / zoom
    ctx.strokeStyle = palette.brand
    if (activeNode.rounded) ctx.stroke(lodCardPath(activeNode.node, activeNode.x, activeNode.y, activeNode.w, activeNode.h))
    else ctx.strokeRect(activeNode.x, activeNode.y, activeNode.w, activeNode.h)
  }
  if (stripesByColor.size) paintRectMap(ctx, stripesByColor)

  if (primaryBars.size || secondaryBars.size) {
    const prevAlpha = ctx.globalAlpha
    if (primaryBars.size) {
      ctx.globalAlpha = .42
      paintRectMap(ctx, primaryBars)
    }
    if (secondaryBars.size) {
      ctx.globalAlpha = .24
      paintRectMap(ctx, secondaryBars)
    }
    ctx.globalAlpha = prevAlpha
  }

  if (textItems.length) {
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    const headingFont = `600 ${Math.max(12, cardFontSize)}px ${palette.font}`
    const cardFont = `600 ${cardFontSize}px ${palette.font}`
    for (let i = 0; i < textItems.length; i++) {
      const item = textItems[i]
      setFont(item.heading ? headingFont : cardFont)
      ctx.fillStyle = item.color
      ctx.fillText(item.label, item.x, item.y + item.h * (item.heading ? .5 : .46), item.w)
      if (item.barColor !== undefined && item.barRatio !== undefined) {
        const bx = item.x - 5
        const bw = Math.max(8, item.w + 6)
        const by = item.y + item.h - 4
        ctx.fillStyle = palette.line
        ctx.fillRect(bx, by, bw, 2)
        ctx.fillStyle = item.barColor
        ctx.fillRect(bx, by, bw * item.barRatio, 2)
      }
    }
  }
}

export function paintLodOverlay(
  ctx: CanvasRenderingContext2D,
  scene: MindScene,
  box: Box,
  index: TaskIndex,
  palette: LodPalette,
  options: {
    zoom: number
    density: number
    activeKey?: string
    tracedNodes?: ReadonlySet<string>
  },
) {
  const { zoom, density, activeKey, tracedNodes } = options
  const scale = zoom * density
  const roundedDefault = cardRadius * zoom >= minRoundedRadiusPx
  const right = box.x + box.width
  const bottom = box.y + box.height

  if (tracedNodes?.size) {
    const tracedBorders = new Map<string, Path2D>()
    const tracedRects = new Map<string, number[]>()
    for (const key of tracedNodes) {
      if (key === activeKey) continue
      const node = scene.nodes.get(key)
      if (!node || !node.width || !node.height || node.progress) continue
      if (node.x + node.width < box.x || node.x > right || node.y + node.height < box.y || node.y > bottom) continue
      const x = snapPhysical(node.x, scale), y = snapPhysical(node.y, scale)
      const w = snapPhysical(node.width, scale), h = snapPhysical(node.height, scale)
      const state: State = node.completed ? 'done' : node.topic.task ? taskState(node.topic.task, index) : 'todo'
      const borderColor = palette.accent[state]
      if (roundedDefault && Math.min(w, h) * .5 * zoom >= minRoundedRadiusPx) {
        let group = tracedBorders.get(borderColor)
        if (!group) tracedBorders.set(borderColor, group = new Path2D())
        appendRoundedRect(group, x, y, w, h)
      } else {
        pushRect(tracedRects, borderColor, x, y, w, h)
      }
    }
    if (tracedBorders.size || tracedRects.size) {
      ctx.lineWidth = 1.5 / zoom
      for (const [color, path] of tracedBorders) {
        ctx.strokeStyle = color
        ctx.stroke(path)
      }
      for (const [color, coords] of tracedRects) {
        ctx.strokeStyle = color
        for (let i = 0; i < coords.length; i += 4) ctx.strokeRect(coords[i], coords[i + 1], coords[i + 2], coords[i + 3])
      }
    }
  }

  if (!activeKey) return
  const active = scene.nodes.get(activeKey)
  if (!active || !active.width || !active.height || active.progress) return
  if (active.x + active.width < box.x || active.x > right || active.y + active.height < box.y || active.y > bottom) return
  const x = snapPhysical(active.x, scale), y = snapPhysical(active.y, scale)
  const w = snapPhysical(active.width, scale), h = snapPhysical(active.height, scale)
  const rounded = roundedDefault && Math.min(w, h) * .5 * zoom >= minRoundedRadiusPx
  const prevAlpha = ctx.globalAlpha
  ctx.fillStyle = palette.selection
  ctx.strokeStyle = palette.brand
  ctx.lineWidth = 2.2 / zoom
  if (rounded) {
    const path = lodCardPath(active, x, y, w, h)
    ctx.globalAlpha = .28
    ctx.fill(path)
    ctx.globalAlpha = prevAlpha
    ctx.stroke(path)
  } else {
    ctx.globalAlpha = .28
    ctx.fillRect(x, y, w, h)
    ctx.globalAlpha = prevAlpha
    ctx.strokeRect(x, y, w, h)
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
