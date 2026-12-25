import { draftKey, routeLink, visibleTopics } from './outline.ts'
import { intersects } from './layout.ts'
import { pendingLinkDash } from './canvasLinks.ts'
import type { FlowLink, LineStyle, MindNode, MindScene } from './outline.ts'
import type { Box, Point } from './layout.ts'

export interface Ghost { node: MindNode; x: number; y: number; opacity: number; exitX: number; exitY?: number }
export type PaintedLink = FlowLink & { opacity?: number }

type DepartingLink = { link: FlowLink; gap: number; columnRight: number }

function entryPose(node: MindNode): Point {
  if (node.side === 'left') return { x: node.x + 22, y: node.y + 8 }
  if (node.side === 'down') return { x: node.x, y: node.y - 22 }
  return { x: node.x - 22, y: node.y + 8 }
}
function delayedEntryPose(node: MindNode): Point {
  if (node.side === 'left') return { x: node.x + 14, y: node.y }
  if (node.side === 'down') return { x: node.x, y: node.y - 14 }
  return { x: node.x - 14, y: node.y }
}
function exitTarget(node: MindNode, point: Point): { exitX: number; exitY: number } {
  if (node.side === 'left') return { exitX: point.x + 24, exitY: point.y }
  if (node.side === 'down') return { exitX: point.x, exitY: point.y - 24 }
  return { exitX: point.x - 24, exitY: point.y }
}
const exitEnd = .37

function easeBetween(progress: number, start: number, end: number) {
  const fraction = Math.min(1, Math.max(0, (progress-start)/(end-start)))
  return fraction*fraction*(3-2*fraction)
}

function easeOutBetween(progress: number, start: number, end: number) {
  const fraction = Math.min(1, Math.max(0, (progress-start)/(end-start)))
  return 1 - (1 - fraction) ** 3
}

function sweptBox(node: Box, start: Point, end: Point = node): Box {
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    width: node.width+Math.abs(start.x-end.x), height: node.height+Math.abs(start.y-end.y) }
}

type PreviousMotion = {
  poses?: ReadonlyMap<string, Point>
  faded?: ReadonlyMap<string, number>
  ghosts: Ghost[]
  delayedEntries?: ReadonlySet<string>
  departingLinks?: readonly DepartingLink[]
}

export function planCanvasMotion(previous: MindScene, next: MindScene, box: Box, offset: Point, live: PreviousMotion,
  limit: number, inView: (points: Point[], box: Box) => boolean) {
  const oldBox = { ...box, x: box.x-offset.x, y: box.y-offset.y }
  const departing = visibleTopics(previous, oldBox).slice(0, limit)
  const arriving = visibleTopics(next, box).slice(0, limit)
  const returning = new Map(live.ghosts.map(ghost => [ghost.node.topic.key, ghost]))
  const keys = new Set([...arriving, ...departing].map(node => node.topic.key))
  const from = new Map<string, Point>()
  const entries = new Map<string, number>()
  const removed: Ghost[] = []
  const arrivals: MindNode[] = []
  const layoutChanged = previous.layout !== next.layout
  const rebase = (point: Point) => ({ x: point.x+offset.x, y: point.y+offset.y })
  for (const key of [...keys].slice(0, limit)) {
    const target = next.nodes.get(key)
    if (!target?.width) continue
    const start = live.poses?.get(key) ?? previous.nodes.get(key)
    if (start) {
      const old = rebase(start)
      if (Math.abs(old.x-target.x)+Math.abs(old.y-target.y) > .5) from.set(key, old)
      const alpha = live.faded?.get(key)
      if (alpha !== undefined) {
        entries.set(key, alpha)
        if (alpha === 0 && live.delayedEntries?.has(key) && !layoutChanged) arrivals.push(target)
      }
    } else if (key !== draftKey) {
      const group = previous.foldedTasks?.get(key)
      const ghost = returning.get(key)
      const source = ghost ?? (group ? previous.nodes.get(group) : undefined)
      from.set(key, source ? rebase(source) : entryPose(target))
      entries.set(key, ghost?.opacity ?? (target.completed ? 0 : .18))
      if (!ghost && (target.topic.task || target.completed) && !layoutChanged) arrivals.push(target)
    }
  }
  // A second fold starts from the currently displayed exits as well as the live cards.
  for (const ghost of live.ghosts) {
    if (removed.length === limit) break
    if (next.nodes.has(ghost.node.topic.key) || ghost.opacity <= 0) continue
    const point = rebase(ghost)
    if (!intersects({ ...ghost.node, ...point }, box)) continue
    removed.push({ ...ghost, ...point, exitX: ghost.exitX+offset.x, exitY: (ghost.exitY ?? ghost.y)+offset.y })
  }
  for (const node of departing) {
    if (removed.length === limit) break
    const key = node.topic.key
    if (next.nodes.has(key) || key === draftKey || node.completed) continue
    const alpha = live.faded?.get(key) ?? 1
    if (alpha <= 0) continue
    const point = rebase(live.poses?.get(key) ?? node)
    const target = exitTarget(node, point)
    removed.push({ node, ...point, opacity: alpha, exitX: target.exitX, exitY: target.exitY })
  }
  if (!from.size && !entries.size && !removed.length && !layoutChanged) return

  const delayedEntries = new Set<string>()
  let waitForExits = false
  if (!layoutChanged && (arrivals.length || removed.length && from.size)) {
    // Check paths once to decide where departures, reflow, and reveals can play together.
    const arrivingKeys = new Set(arrivals.map(node => node.topic.key))
    const occupied: Box[] = []
    for (const [key, start] of from) {
      if (!arrivingKeys.has(key)) occupied.push(sweptBox(next.nodes.get(key)!, start))
    }
    const exits = removed.map(ghost => sweptBox(ghost.node, ghost, { x: ghost.exitX, y: ghost.exitY ?? ghost.y }))
    waitForExits = occupied.some(box => exits.some(exit => intersects(box, exit)))
    for (const node of arrivals) {
      const key = node.topic.key
      const path = sweptBox(node, from.get(key) ?? node)
      const crossesCard = occupied.some(box => intersects(path, box))
      // Completed summaries already wait for departures, and only need a later reveal when a row is still moving.
      const crossesExit = !node.completed && exits.some(box => intersects(path, box))
      if (!previous.foldedTasks?.has(key) && !crossesCard && !crossesExit) continue
      from.set(key, delayedEntryPose(node))
      entries.set(key, 0)
      delayedEntries.add(key)
    }
  }

  const removedKeys = new Set(removed.map(ghost => ghost.node.topic.key))
  function visibleLinks(links: FlowLink[], bounds: Box, include?: (link: FlowLink) => boolean, maximum = limit) {
    const result: FlowLink[] = []
    for (const link of links) {
      if ((!include || include(link)) && inView(link.points, bounds)) {
        result.push(link)
        if (result.length === maximum) break
      }
    }
    return result
  }
  const hasDepartingEnd = (link: FlowLink) => removedKeys.has(link.from.topic.key) || removedKeys.has(link.to.topic.key)
  const departingLinks = layoutChanged ? [] : live.departingLinks?.filter(({ link }) => hasDepartingEnd(link)).slice(0, limit) ?? []
  if (!layoutChanged && removedKeys.size && departingLinks.length < limit) {
    const links = visibleLinks(previous.links, oldBox, hasDepartingEnd, limit - departingLinks.length)
    for (const link of links) departingLinks.push({ link, gap: previous.gap, columnRight: previous.columns[link.from.rank]?.right ?? (link.from.x + link.from.width) })
  }
  const oldLinks = layoutChanged ? visibleLinks(previous.links, oldBox) : []
  const links = next.links.length > limit ? visibleLinks(next.links, box) : undefined
  return { from, entries, removed, delayedEntries, waitForExits, oldLinks, departingLinks, links, layoutChanged, offset }
}

type CanvasMotionPlan = NonNullable<ReturnType<typeof planCanvasMotion>>

export type RunningCanvasMotion = CanvasMotionPlan & {
  startedAt: number
  lastFrame: number
  elapsed: number
  duration: number
}

export function beginCanvasMotion(plan: CanvasMotionPlan, duration: number, now = performance.now()): RunningCanvasMotion {
  return { ...plan, startedAt: now, lastFrame: now, elapsed: 0, duration }
}

function routeLeftLink(from: Box, to: Box, gap: number): Point[] {
  const start: Point = { x: from.x - 2, y: from.y + from.height / 2 }
  const end: Point = { x: to.x + to.width + 2, y: to.y + to.height / 2 }
  if (Math.abs(start.y - end.y) < .1) return [start, end]
  const midX = Math.max(end.x + 5, Math.min((start.x + end.x) / 2, from.x - gap * .36))
  return [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end]
}

function routeDownLink(from: Box, to: Box): Point[] {
  const start: Point = { x: from.x + from.width / 2, y: from.y + from.height + 2 }
  const end: Point = { x: to.x + to.width / 2, y: to.y - 2 }
  if (Math.abs(start.x - end.x) < .5) return [start, end]
  const midY = start.y + (end.y - start.y) / 2
  return [start, { x: start.x, y: midY }, { x: end.x, y: midY }, end]
}

function projectedLink(link: FlowLink, from: Box, to: Box, opacity: number, gap: number, columnRight: number): PaintedLink | undefined {
  if (opacity <= 0) return
  if (link.to.side === 'down') {
    const space = to.y - (from.y + from.height) - 9
    if (space <= 0) return
    return { ...link, points: routeDownLink(from, to), opacity: opacity * Math.min(1, space / 12) }
  }
  if (link.to.side === 'left' || (link.from.side === 'center' && to.x + to.width <= from.x)) {
    const space = from.x - (to.x + to.width) - 9
    if (space <= 0) return
    return { ...link, points: routeLeftLink(from, to, gap), opacity: opacity * Math.min(1, space / 12) }
  }
  // Shorten and fade the line as the two cards meet.
  const space = to.x - from.x - from.width - 9
  if (space <= 0) return
  return {
    ...link,
    points: routeLink(from, to, Math.max(1, link.to.rank-link.from.rank), gap, columnRight+from.x-link.from.x),
    opacity: opacity*Math.min(1, space/12),
  }
}

export function movingLinks(links: FlowLink[], scene: MindScene, poses: ReadonlyMap<string, Point>,
  faded?: ReadonlyMap<string, number>): PaintedLink[] {
  const result: PaintedLink[] = []
  for (const link of links) {
    const fromKey = link.from.topic.key
    const toKey = link.to.topic.key
    const start = poses.get(fromKey)
    const end = poses.get(toKey)
    const opacity = Math.min(faded?.get(fromKey) ?? 1, faded?.get(toKey) ?? 1)
    if (!start && !end && opacity === 1) { result.push(link); continue }
    const painted = projectedLink(link, { ...link.from, ...start }, { ...link.to, ...end },
      opacity, scene.gap, scene.columns[link.from.rank]?.right ?? (link.from.x + link.from.width))
    if (painted) result.push(painted)
  }
  return result
}

export function departingLinksInMotion(motion: RunningCanvasMotion, scene: MindScene, poses: ReadonlyMap<string, Point>,
  faded: ReadonlyMap<string, number> | undefined, ghosts: Ghost[]): PaintedLink[] {
  if (!ghosts.length || !motion.departingLinks.length) return []
  const retiring = new Map(ghosts.map(ghost => [ghost.node.topic.key, ghost]))
  const endpoint = (key: string) => {
    const ghost = retiring.get(key)
    if (ghost) return { box: { ...ghost.node, x: ghost.x, y: ghost.y }, opacity: ghost.opacity }
    const node = scene.nodes.get(key)
    if (node?.width) return { box: { ...node, ...poses.get(key) }, opacity: faded?.get(key) ?? 1 }
  }
  const result: PaintedLink[] = []
  for (const { link, gap, columnRight } of motion.departingLinks) {
    const from = endpoint(link.from.topic.key)
    const to = endpoint(link.to.topic.key)
    if (!from || !to) continue
    const painted = projectedLink(link, from.box, to.box, Math.min(from.opacity, to.opacity), gap, columnRight)
    if (painted) result.push(painted)
  }
  return result
}

export function paintLeavingLinks(ctx: CanvasRenderingContext2D, motion: RunningCanvasMotion, box: Box,
  scene: MindScene, poses: ReadonlyMap<string, Point>, faded: ReadonlyMap<string, number> | undefined, ghosts: Ghost[],
  paint: (links: PaintedLink[], clip: Box) => void) {
  const progress = motion.elapsed/motion.duration
  if (progress < exitEnd && motion.oldLinks.length) {
    const { x, y } = motion.offset
    ctx.save()
    ctx.translate(x, y)
    ctx.globalAlpha = .7*(1-easeBetween(progress, 0, exitEnd))
    paint(motion.oldLinks, { ...box, x: box.x-x, y: box.y-y })
    ctx.restore()
  }
  if (motion.layoutChanged) ctx.globalAlpha = Math.min(1, .25+progress/.55)
  paint(departingLinksInMotion(motion, scene, poses, faded, ghosts), box)
}

function defaultPulseColor(): string {
  if (typeof document !== 'undefined' && typeof getComputedStyle === 'function' && document.documentElement) {
    const token = getComputedStyle(document.documentElement).getPropertyValue('--ui-ink-pulse').trim()
    if (token) return token
  }
  return '#dce7f7'
}

function tintAlpha(color: string, alpha: number) {
  const byte = Math.round(Math.min(1, Math.max(0, alpha)) * 255)
  if (color.startsWith('#') && color.length === 7) return color + byte.toString(16).padStart(2, '0')
  return color
}

function traceSpan(cards: MindNode[], traced: ReadonlySet<string>, position: (node: MindNode) => Point, view: Box) {
  let left = view.x + view.width
  let right = view.x
  for (const node of cards) {
    if (!traced.has(node.topic.key)) continue
    const { x, y } = position(node)
    if (x + node.width < view.x || x > view.x + view.width ||
        y + node.height < view.y || y > view.y + view.height) continue
    left = Math.min(left, Math.max(x, view.x))
    right = Math.max(right, Math.min(x + node.width, view.x + view.width))
  }
  return left < right ? { left, right } : { left: view.x, right: view.x + view.width }
}

function paintDirectionalBreath(
  ctx: CanvasRenderingContext2D,
  paths: Iterable<{ path: Path2D; style: LineStyle; opacity: number }>,
  span: { left: number; right: number },
  progress: number,
  bandRatio: number,
  bandMin: number,
  bandMax: number,
  peakAlpha: number,
  color: string,
) {
  const width = span.right - span.left
  const band = Math.max(bandMin, Math.min(bandMax, width * bandRatio))
  const center = span.left - band + (width + 2 * band) * progress
  const light = ctx.createLinearGradient(center - band, 0, center + band, 0)
  light.addColorStop(0, tintAlpha(color, 0))
  light.addColorStop(.5, tintAlpha(color, peakAlpha))
  light.addColorStop(1, tintAlpha(color, 0))
  ctx.save()
  ctx.strokeStyle = light
  ctx.lineWidth = 1.45
  let isDashed = false
  for (const { path, style, opacity } of paths) {
    ctx.globalAlpha = Math.sqrt(Math.max(0, opacity))
    const wantDash = style === 'pending'
    if (wantDash !== isDashed) {
      ctx.setLineDash(wantDash ? pendingLinkDash : [])
      isDashed = wantDash
    }
    ctx.stroke(path)
  }
  ctx.restore()
}

export function paintTracePulse(
  ctx: CanvasRenderingContext2D,
  paths: Iterable<{ path: Path2D; style: LineStyle; opacity: number }>,
  cards: MindNode[],
  traced: ReadonlySet<string>,
  position: (node: MindNode) => Point,
  view: Box,
  elapsed: number,
  color = defaultPulseColor(),
) {
  const duration = 620
  if (elapsed >= duration) return false
  const progress = Math.max(0, elapsed / duration)
  const eased = 1 - (1 - progress) ** 3
  const envelope = easeBetween(progress, 0, .12) * (1 - easeBetween(progress, .86, 1))
  paintDirectionalBreath(ctx, paths, traceSpan(cards, traced, position, view), eased, .065, 20, 36, .32 * envelope, color)
  return true
}

export function paintFlowStream(
  ctx: CanvasRenderingContext2D,
  paths: Iterable<{ path: Path2D; style: LineStyle; opacity: number }>,
  cards: MindNode[],
  traced: ReadonlySet<string>,
  position: (node: MindNode) => Point,
  view: Box,
  elapsed: number,
  color = defaultPulseColor(),
) {
  const duration = 460
  if (elapsed >= duration) return false
  const progress = Math.max(0, elapsed / duration)
  const eased = 1 - (1 - progress) ** 3
  const envelope = easeBetween(progress, 0, .15) * (1 - easeBetween(progress, .65, 1))
  paintDirectionalBreath(ctx, paths, traceSpan(cards, traced, position, view), eased, .14, 28, 46, .24 * envelope, color)
  return true
}

const fireworkParticles: readonly [dx: number, dy: number, color: string, delay: number][] = [
  [-28, 12, 'var(--ui-done)', 0],
  [-18, 22, 'var(--ui-doing)', 20],
  [-8, 28, 'var(--ui-review)', 10],
  [0, 30, 'var(--ui-done)', 0],
  [9, 27, 'var(--ui-waiting)', 25],
  [19, 21, 'var(--ui-doing)', 15],
  [29, 11, 'var(--ui-done)', 5],
  [-13, 14, 'var(--ui-waiting)', 30],
  [14, 13, 'var(--ui-review)', 20],
]

export function celebrateCompletion(card: Element) {
  const sparks = card.ownerDocument.createElement('span')
  sparks.className = 'completion-sparks'
  sparks.setAttribute('aria-hidden', 'true')
  for (const [dx, dy, color, delay] of fireworkParticles) {
    const dot = card.ownerDocument.createElement('i')
    if (dot === sparks) break
    dot.className = 'firework-spark'
    dot.style?.setProperty('--dx', dx + 'px')
    dot.style?.setProperty('--dy', dy + 'px')
    dot.style?.setProperty('--spark-color', color)
    dot.style?.setProperty('--spark-delay', delay + 'ms')
    sparks.append?.(dot)
  }
  card.append(sparks)
  let cleared = false
  const clear = () => {
    if (cleared) return
    cleared = true
    sparks.removeEventListener?.('animationend', onEnd)
    sparks.remove()
  }
  const onEnd = (event?: Event) => {
    if (event && event.target !== sparks) return
    clear()
  }
  sparks.addEventListener('animationend', onEnd)
  window.setTimeout(clear, 460)
}

export function alignMotionArrival(motion: RunningCanvasMotion, scene: MindScene, poses: ReadonlyMap<string, Point>,
  node: MindNode, view: Box, shifted: boolean) {
  const key = node.topic.key
  if (motion.delayedEntries.has(key) || ((!shifted || motion.from.has(key)) && intersects({ ...node, ...poses.get(key) }, view))) return false
  motion.from.set(key, entryPose(node))
  motion.entries.set(key, .18)
  // After a distant reveal, start visible arrivals together so their links share the same poses.
  for (const [key, current] of poses) {
    const target = scene.nodes.get(key)
    if (target && !motion.delayedEntries.has(key) && intersects(target, view) && !intersects({ ...target, ...current }, view)) {
      motion.from.set(key, entryPose(target))
      motion.entries.set(key, .18)
    }
  }
  return true
}

export function stepCanvasMotion(motion: RunningCanvasMotion, scene: MindScene, time: number) {
  // Smooth over a missed frame and settle within twice the duration when frames stay slow.
  const step = Math.min(24, Math.max(0, time - motion.lastFrame))
  motion.elapsed = Math.max(motion.elapsed + step, time - motion.startedAt - motion.duration)
  motion.lastFrame = Math.max(motion.lastFrame, time)
  const progress = motion.elapsed / motion.duration
  if (progress >= 1) return
  if (progress >= exitEnd && !motion.from.size && !motion.entries.size && !motion.layoutChanged) return
  const reflowStart = motion.waitForExits ? exitEnd : 0
  const reflowEnd = motion.delayedEntries.size ? (motion.waitForExits ? .76 : .62) : 1
  const reflow = easeBetween(progress, reflowStart, reflowEnd)
  const reveal = reflowEnd === 1 ? 0 : easeOutBetween(progress, reflowEnd, 1)
  const poses = new Map<string, Point>()
  for (const [key, from] of motion.from) {
    const to = scene.nodes.get(key)
    const position = motion.delayedEntries.has(key) ? reveal : reflow
    if (to) poses.set(key, { x: from.x+(to.x-from.x)*position, y: from.y+(to.y-from.y)*position })
  }
  // The outgoing titles clear the space before a new completion summary appears.
  const summary = easeOutBetween(progress, exitEnd, 1)
  const exitMove = easeOutBetween(progress, 0, exitEnd)
  const exitFade = easeBetween(progress, 0, exitEnd)
  const faded = new Map<string, number>()
  for (const [key, alpha] of motion.entries) {
    if (motion.delayedEntries.has(key)) faded.set(key, reveal)
    else if (alpha === 0 && scene.nodes.get(key)?.completed) faded.set(key, summary)
    else faded.set(key, alpha+(1-alpha)*reflow)
  }
  const ghosts = exitFade === 1 ? [] : motion.removed.map(ghost => ({
    ...ghost, opacity: ghost.opacity*(1-exitFade),
    x: ghost.x+(ghost.exitX-ghost.x)*exitMove,
    y: ghost.exitY !== undefined ? ghost.y+(ghost.exitY-ghost.y)*exitMove : ghost.y,
  }))
  return { poses, faded, ghosts }
}
