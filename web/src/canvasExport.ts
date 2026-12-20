import { taskState } from './completion.ts'
import type { State, TaskIndex } from './model.ts'
import type { FlowLink, LineStyle, MindNode, MindScene } from './outline.ts'

export interface ExportPalette {
  paper: string
  ink: string
  muted: string
  line: string
  brand: string
  font: string
  cards: Record<State, { bg: string; ink: string }>
  links: Record<LineStyle, string>
}

export type CanvasExportContext = Pick<
  CanvasRenderingContext2D,
  | 'save' | 'restore' | 'scale' | 'translate' | 'fillRect' | 'beginPath'
  | 'moveTo' | 'lineTo' | 'arcTo' | 'quadraticCurveTo' | 'closePath'
  | 'stroke' | 'fill' | 'setLineDash' | 'fillText'
  | 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'font' | 'textBaseline'
>

export function readExportPalette(element: Element): ExportPalette {
  const styles = getComputedStyle(element)
  const prop = (name: string) => styles.getPropertyValue(name).trim()
  const card = (state: State) => ({
    bg: prop(`--ui-card-${state}`),
    ink: prop(`--ui-${state}`),
  })
  return {
    paper: prop('--ui-paper'),
    ink: prop('--ui-ink'),
    muted: prop('--ui-muted'),
    line: prop('--ui-line'),
    brand: prop('--ui-brand'),
    font: prop('--ui-font') || 'system-ui, sans-serif',
    cards: {
      todo: card('todo'),
      doing: card('doing'),
      waiting: card('waiting'),
      review: card('review'),
      done: card('done'),
      blocked: card('blocked'),
    },
    links: {
      hierarchy: prop('--ui-ink-hierarchy'),
      resolved: prop('--ui-ink-resolved'),
      pending: prop('--ui-ink-pending'),
    },
  }
}

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function wrapTextLines(title: string, maxChars: number, maxLines: number): string[] {
  const words = Array.from(title.trim())
  if (!words.length) return ['']
  const lines: string[] = []
  let current = ''
  let width = 0
  for (const ch of words) {
    const chWidth = ch.charCodeAt(0) > 255 ? 1.8 : 1
    if (current && width + chWidth > maxChars) {
      lines.push(current)
      if (lines.length === maxLines) {
        const last = lines[maxLines - 1]
        lines[maxLines - 1] = last.length > 1 ? last.slice(0, -1) + '…' : '…'
        return lines
      }
      current = ch
      width = chWidth
    } else {
      current += ch
      width += chWidth
    }
  }
  if (current) lines.push(current)
  return lines
}

function arrowSpec(pts: readonly { x: number; y: number }[]) {
  const end = pts[pts.length - 1]
  const prev = pts[pts.length - 2]
  const dx = prev ? end.x - prev.x : 1
  const dy = prev ? end.y - prev.y : 0
  if (Math.abs(dy) > Math.abs(dx)) {
    const dir = dy < 0 ? -1 : 1
    return {
      tipX: end.x,
      tipY: end.y - dir * 4,
      p1: { x: end.x - 3, y: end.y - dir * 5.5 },
      p2: { x: end.x + 3, y: end.y - dir * 5.5 },
    }
  }
  const dir = dx < 0 ? -1 : 1
  return {
    tipX: end.x - dir * 4,
    tipY: end.y,
    p1: { x: end.x - dir * 5.5, y: end.y - 3 },
    p2: { x: end.x - dir * 5.5, y: end.y + 3 },
  }
}

function linkSvgPath(link: FlowLink): string {
  const pts = link.points
  if (pts.length < 2) return ''
  let d = `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], c = pts[i], b = pts[i + 1]
    const r = Math.min(10, (Math.abs(c.x - a.x) + Math.abs(c.y - a.y)) / 2, (Math.abs(b.x - c.x) + Math.abs(b.y - c.y)) / 2)
    if (r <= 0.5) {
      d += ` L${c.x.toFixed(1)} ${c.y.toFixed(1)}`
      continue
    }
    const dx1 = Math.sign(c.x - a.x), dy1 = Math.sign(c.y - a.y)
    const dx2 = Math.sign(b.x - c.x), dy2 = Math.sign(b.y - c.y)
    const sx = c.x - dx1 * r, sy = c.y - dy1 * r
    const ex = c.x + dx2 * r, ey = c.y + dy2 * r
    d += ` L${sx.toFixed(1)} ${sy.toFixed(1)} Q${c.x.toFixed(1)} ${c.y.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`
  }
  const arrow = arrowSpec(pts)
  d += ` L${arrow.tipX.toFixed(1)} ${arrow.tipY.toFixed(1)}`
  return d
}

function sceneBounds(scene: MindScene): { minX: number; minY: number; width: number; height: number } {
  const pad = 32
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const node of scene.nodes.values()) {
    if (!node.width || !node.height) continue
    if (node.x < minX) minX = node.x
    if (node.y < minY) minY = node.y
    if (node.x + node.width > maxX) maxX = node.x + node.width
    if (node.y + node.height > maxY) maxY = node.y + node.height
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, width: Math.max(320, scene.width), height: Math.max(200, scene.height) }
  }
  return {
    minX: Math.floor(minX - pad),
    minY: Math.floor(minY - pad),
    width: Math.ceil(maxX - minX + pad * 2),
    height: Math.ceil(maxY - minY + pad * 2),
  }
}

function visibleExportNodes(scene: MindScene): MindNode[] {
  const out: MindNode[] = []
  for (const node of scene.nodes.values()) {
    if (node.width > 0 && node.height > 0) out.push(node)
  }
  return out
}

export function renderSceneToSvg(
  scene: MindScene,
  index: TaskIndex,
  palette: ExportPalette,
  options?: { title?: string; fontSize?: number },
): string {
  const box = sceneBounds(scene)
  const fontSize = options?.fontSize ?? 14
  const fontFamily = escapeXml(palette.font)
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${box.width}" height="${box.height}" viewBox="${box.minX} ${box.minY} ${box.width} ${box.height}">`,
  ]
  if (options?.title) parts.push(`<title>${escapeXml(options.title)}</title>`)
  parts.push(`<rect x="${box.minX}" y="${box.minY}" width="${box.width}" height="${box.height}" fill="${escapeXml(palette.paper)}"/>`)

  // Links batched into one <path> per LineStyle (3 paths instead of E); keep <polygon> arrowheads for compatibility.
  const lineGroups: Record<LineStyle, string[]> = { hierarchy: [], resolved: [], pending: [] }
  const arrowParts: string[] = []
  for (const link of scene.links) {
    const d = linkSvgPath(link)
    if (!d) continue
    lineGroups[link.style].push(d)
    const color = escapeXml(palette.links[link.style])
    const end = link.points[link.points.length - 1]
    const arrow = arrowSpec(link.points)
    arrowParts.push(`<polygon points="${end.x.toFixed(1)},${end.y.toFixed(1)} ${arrow.p1.x.toFixed(1)},${arrow.p1.y.toFixed(1)} ${arrow.p2.x.toFixed(1)},${arrow.p2.y.toFixed(1)}" fill="${color}"/>`)
  }
  for (const style of ['hierarchy', 'resolved', 'pending'] as const) {
    const group = lineGroups[style]
    if (!group.length) continue
    const color = escapeXml(palette.links[style])
    const dash = style === 'pending' ? ' stroke-dasharray="4 4"' : ''
    parts.push(`<path d="${group.join(' ')}" fill="none" stroke="${color}" stroke-width="1.35" stroke-linecap="round"${dash}/>`)
  }
  for (let i = 0; i < arrowParts.length; i++) parts.push(arrowParts[i])

  // Nodes
  for (const node of visibleExportNodes(scene)) {
    if (node.progress || !node.topic.task) {
      const label = escapeXml(node.topic.title)
      parts.push(`<text x="${(node.x + 4).toFixed(1)}" y="${(node.y + Math.min(node.height - 6, 22)).toFixed(1)}" fill="${escapeXml(palette.ink)}" font-family="${fontFamily}" font-size="${fontSize + 1}" font-weight="600">${label}</text>`)
      continue
    }
    const state = taskState(node.topic.task, index)
    const colors = palette.cards[state]
    const maxChars = Math.max(8, Math.floor((node.width - 28) / (fontSize * 0.6)))
    const lines = wrapTextLines(node.topic.title, maxChars, 3)
    const lineHeight = Math.round(fontSize * 1.38)
    parts.push(`<g>`)
    parts.push(`<rect x="${node.x.toFixed(1)}" y="${node.y.toFixed(1)}" width="${node.width.toFixed(1)}" height="${node.height.toFixed(1)}" rx="8" ry="8" fill="${escapeXml(colors.bg)}" stroke="${escapeXml(palette.line)}" stroke-width="1"/>`)
    parts.push(`<circle cx="${(node.x + 14).toFixed(1)}" cy="${(node.y + 18).toFixed(1)}" r="4" fill="${escapeXml(colors.ink)}"/>`)
    const textX = (node.x + 24).toFixed(1)
    lines.forEach((line, i) => {
      const textY = (node.y + 22 + i * lineHeight).toFixed(1)
      parts.push(`<text x="${textX}" y="${textY}" fill="${escapeXml(palette.ink)}" font-family="${fontFamily}" font-size="${fontSize}">${escapeXml(line)}</text>`)
    })
    if (node.rollup && node.rollup.total > 0) {
      const ratio = Math.max(0, Math.min(1, node.rollup.done / node.rollup.total))
      const barY = (node.y + node.height - 3).toFixed(1)
      parts.push(`<rect x="${(node.x + 8).toFixed(1)}" y="${barY}" width="${Math.max(0, (node.width - 16) * ratio).toFixed(1)}" height="2" rx="1" fill="${escapeXml(palette.brand)}"/>`)
    }
    parts.push(`</g>`)
  }
  parts.push(`</svg>`)
  return parts.join('\n')
}

function drawRoundedRect(ctx: CanvasExportContext, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.lineTo(x + w - radius, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius)
  ctx.lineTo(x + w, y + h - radius)
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h)
  ctx.lineTo(x + radius, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius)
  ctx.lineTo(x, y + radius)
  ctx.quadraticCurveTo(x, y, x + radius, y)
  ctx.closePath()
}

export const maxExportCanvasDimension = 16_384
export const maxExportCanvasPixels = 64_000_000
const minReadableExportScale = 0.05

export function resolvePngExportSize(
  box: { width: number; height: number },
  requestedScale = 2,
): { scale: number; width: number; height: number; clamped: boolean } {
  const w = Math.max(1, box.width)
  const h = Math.max(1, box.height)
  const maxByDim = Math.min(maxExportCanvasDimension / w, maxExportCanvasDimension / h)
  const maxByArea = Math.sqrt(maxExportCanvasPixels / (w * h))
  const safeMax = Math.min(maxByDim, maxByArea)
  const scale = Math.min(requestedScale, safeMax)
  if (scale < minReadableExportScale) {
    throw new Error(`Canvas too large for PNG export (${Math.ceil(w)}×${Math.ceil(h)} px). Export as SVG or focus a smaller branch.`)
  }
  return {
    scale,
    width: Math.max(1, Math.min(maxExportCanvasDimension, Math.ceil(w * scale))),
    height: Math.max(1, Math.min(maxExportCanvasDimension, Math.ceil(h * scale))),
    clamped: scale < requestedScale - 1e-6,
  }
}

export function renderSceneToCanvas(
  ctx: CanvasExportContext,
  scene: MindScene,
  index: TaskIndex,
  palette: ExportPalette,
  options?: { scale?: number; fontSize?: number },
): { width: number; height: number } {
  const box = sceneBounds(scene)
  const scale = options?.scale ?? 2
  const fontSize = options?.fontSize ?? 14
  ctx.save()
  ctx.scale(scale, scale)
  ctx.translate(-box.minX, -box.minY)
  ctx.fillStyle = palette.paper
  ctx.fillRect(box.minX, box.minY, box.width, box.height)

  // Batch links by LineStyle: at most 3 strokes + 3 arrow fills instead of E draw calls
  const grouped: Record<LineStyle, FlowLink[]> = { hierarchy: [], resolved: [], pending: [] }
  for (const link of scene.links) {
    if (link.points.length >= 2) grouped[link.style].push(link)
  }
  for (const style of ['hierarchy', 'resolved', 'pending'] as const) {
    const links = grouped[style]
    if (!links.length) continue
    ctx.strokeStyle = ctx.fillStyle = palette.links[style]
    ctx.lineWidth = 1.35
    ctx.setLineDash(style === 'pending' ? [4, 4] : [])
    ctx.beginPath()
    for (const link of links) {
      const pts = link.points
      ctx.moveTo(pts[0].x, pts[0].y)
      for (let i = 1; i < pts.length - 1; i++) {
        const a = pts[i - 1], c = pts[i], b = pts[i + 1]
        const r = Math.min(10, (Math.abs(c.x - a.x) + Math.abs(c.y - a.y)) / 2, (Math.abs(b.x - c.x) + Math.abs(b.y - c.y)) / 2)
        ctx.arcTo(c.x, c.y, b.x, b.y, r)
      }
      const arrow = arrowSpec(pts)
      ctx.lineTo(arrow.tipX, arrow.tipY)
    }
    ctx.stroke()
    ctx.setLineDash([])
    ctx.beginPath()
    for (const link of links) {
      const pts = link.points
      const end = pts[pts.length - 1]
      const arrow = arrowSpec(pts)
      ctx.moveTo(end.x, end.y)
      ctx.lineTo(arrow.p1.x, arrow.p1.y)
      ctx.lineTo(arrow.p2.x, arrow.p2.y)
      ctx.closePath()
    }
    ctx.fill()
  }

  ctx.textBaseline = 'alphabetic'
  for (const node of visibleExportNodes(scene)) {
    if (node.progress || !node.topic.task) {
      ctx.fillStyle = palette.ink
      ctx.font = `600 ${fontSize + 1}px ${palette.font}`
      ctx.fillText(node.topic.title, node.x + 4, node.y + Math.min(node.height - 6, 22))
      continue
    }
    const state = taskState(node.topic.task, index)
    const colors = palette.cards[state]
    drawRoundedRect(ctx, node.x, node.y, node.width, node.height, 8)
    ctx.fillStyle = colors.bg
    ctx.fill()
    ctx.strokeStyle = palette.line
    ctx.lineWidth = 1
    ctx.stroke()

    drawRoundedRect(ctx, node.x + 10, node.y + 14, 8, 8, 4)
    ctx.fillStyle = colors.ink
    ctx.fill()

    ctx.fillStyle = palette.ink
    ctx.font = `400 ${fontSize}px ${palette.font}`
    const maxChars = Math.max(8, Math.floor((node.width - 28) / (fontSize * 0.6)))
    const lines = wrapTextLines(node.topic.title, maxChars, 3)
    const lineHeight = Math.round(fontSize * 1.38)
    lines.forEach((line, i) => {
      ctx.fillText(line, node.x + 24, node.y + 22 + i * lineHeight, node.width - 32)
    })

    if (node.rollup && node.rollup.total > 0) {
      const ratio = Math.max(0, Math.min(1, node.rollup.done / node.rollup.total))
      ctx.fillStyle = palette.brand
      ctx.fillRect(node.x + 8, node.y + node.height - 3, Math.max(0, (node.width - 16) * ratio), 2)
    }
  }
  ctx.restore()
  return { width: Math.ceil(box.width * scale), height: Math.ceil(box.height * scale) }
}

export function exportSceneSvgBlob(
  scene: MindScene,
  index: TaskIndex,
  palette: ExportPalette,
  options?: { title?: string; fontSize?: number },
): Blob {
  const svg = renderSceneToSvg(scene, index, palette, options)
  return new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
}

export function exportScenePngBlob(
  scene: MindScene,
  index: TaskIndex,
  palette: ExportPalette,
  options?: { scale?: number; fontSize?: number },
): Promise<Blob> {
  const box = sceneBounds(scene)
  const safe = resolvePngExportSize(box, options?.scale ?? 2)
  const canvas = document.createElement('canvas')
  canvas.width = safe.width
  canvas.height = safe.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return Promise.reject(new Error('Canvas 2D unavailable'))
  renderSceneToCanvas(ctx, scene, index, palette, { ...options, scale: safe.scale })
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob)
      else reject(new Error('PNG export failed'))
    }, 'image/png')
  })
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
