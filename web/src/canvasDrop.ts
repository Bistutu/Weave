import type { Box, Point } from './layout.ts'
import { topicKey, wouldNestInItself } from './outline.ts'
import { placement } from './topicPlacement.ts'
import type { FlowLink, MindNode, MindScene, Outline } from './outline.ts'
import type { Placement, Task } from './model.ts'
import type { BranchDrop, DropIntent } from './canvasLinks.ts'
import { tText as t } from './localeText.ts'

export { openInkOverlay, releaseInkOverlay } from './canvasInkOverlay.ts'

export function dragTargetCard(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLElement>('.mind-node[data-mind-key],.mind-completed-group') : null
}

export function rowDropIntent(box: Pick<Box, 'y' | 'height'>, y: number, reorder = false): DropIntent {
  const row = (y - box.y) / box.height
  if (reorder) return row < .5 ? 'before' : 'after'
  return row < .23 ? 'before' : row > .77 ? 'after' : 'child'
}

export interface DragGesture {
  source: string
  branches: Task[]
  keys: Set<string>
}

export interface MindDragHost {
  scene: () => MindScene
  base: () => Outline
  viewport: () => HTMLElement | undefined
  visible: () => readonly MindNode[]
  faded: () => ReadonlyMap<string, number> | undefined
  poses: () => ReadonlyMap<string, Point> | undefined
  zoom: () => number
  pointAt: (x: number, y: number) => Point | undefined
  coordinates: (node: MindNode) => Point
  movingLinks: (links: FlowLink[]) => FlowLink[]
  schedule: () => void
  getDragged: () => DragGesture | undefined
  setDragged: (v: DragGesture | undefined) => void
  getDrop: () => BranchDrop | undefined
  setDropState: (v: BranchDrop | undefined) => void
  getDragPoint: () => Point | undefined
  setDragPoint: (v: Point | undefined) => void
  getPromote: () => DragPromoteState | undefined
  setPromote: (v: DragPromoteState | undefined) => void
  addOpenedForDrag: (key: string) => void
  clearOpenedForDrag: () => void
  move: (task: Task, target: Placement, branches: Task[]) => Promise<void>
}

export function canvasPointAt(el: HTMLElement | undefined, origin: Point, zoom: number, x: number, y: number, rect?: DOMRectReadOnly): Point | undefined {
  if (!el) return
  const r = rect ?? el.getBoundingClientRect()
  const left = x - r.left, top = y - r.top
  if (left < 0 || top < 0 || left > el.clientWidth || top > el.clientHeight) return
  return { x: (left + el.scrollLeft - origin.x) / zoom, y: (top + el.scrollTop - origin.y) / zoom }
}

let activeDragPan: ReturnType<typeof createDragPan> | undefined
export function resetDragPan() { activeDragPan = undefined }
export function stepDragPan(el: HTMLElement, point: Point, time: number, rect?: DOMRectReadOnly) {
  return (activeDragPan ??= createDragPan())(el, point, time, rect)
}
export function paintDragAt(
  ctx: CanvasRenderingContext2D, el: HTMLElement, origin: Point, zoom: number,
  scene: MindScene, sourceKey: string | undefined,
  preview: { point: Point; drop?: BranchDrop; promote?: DragPromoteState },
  position: (node: MindNode) => Point, dark = false, rect?: DOMRectReadOnly,
) {
  const pointer = canvasPointAt(el, origin, zoom, preview.point.x, preview.point.y, rect)
  if (pointer) paintDragPreview(ctx, scene, sourceKey, pointer, preview.drop, position, preview.promote, dark, el)
}

export function createMindDragFromRefs(
  scene: { value: MindScene },
  base: { value: Outline },
  viewport: { value: HTMLElement | undefined },
  visible: { value: readonly MindNode[] },
  faded: { value: ReadonlyMap<string, number> | undefined },
  poses: { value: ReadonlyMap<string, Point> | undefined },
  zoom: { value: number },
  camera: Pick<MindDragHost, 'coordinates' | 'movingLinks' | 'schedule'> & { pointAt?: MindDragHost['pointAt']; origin?: { value: Point } },
  dragged: { value: DragGesture | undefined },
  drop: { value: BranchDrop | undefined },
  dragPoint: { value: Point | undefined },
  promoteState: { value: DragPromoteState | undefined },
  openedForDrag: { value: Set<string> | undefined },
  move: MindDragHost['move'],
) {
  return createMindDragController({
    scene: () => scene.value, base: () => base.value, viewport: () => viewport.value,
    visible: () => visible.value, faded: () => faded.value, poses: () => poses.value,
    zoom: () => zoom.value,
    pointAt: camera.pointAt ?? ((x, y) => canvasPointAt(viewport.value, camera.origin!.value, zoom.value, x, y)),
    coordinates: camera.coordinates,
    movingLinks: camera.movingLinks, schedule: camera.schedule,
    getDragged: () => dragged.value, setDragged: v => { dragged.value = v },
    getDrop: () => drop.value, setDropState: v => { drop.value = v },
    getDragPoint: () => dragPoint.value, setDragPoint: v => { dragPoint.value = v },
    getPromote: () => promoteState.value, setPromote: v => { promoteState.value = v },
    addOpenedForDrag: k => { openedForDrag.value = new Set([...(openedForDrag.value ?? []), k]) },
    clearOpenedForDrag: () => { openedForDrag.value = undefined },
    move,
  })
}

export function createMindDragController(host: MindDragHost) {
  let revealTimer: ReturnType<typeof setTimeout> | undefined
  const tracker = createPromoteTracker(
    nextDrop => { host.setPromote(tracker.snapshot()); setDrop(nextDrop) },
    () => { host.setPromote(tracker.snapshot()); host.schedule() },
  )

  function clearPromote() {
    tracker.clear()
    if (host.getPromote()) host.setPromote(undefined)
  }

  function setDrop(next?: BranchDrop) {
    const cur = host.getDrop()
    if (cur?.key === next?.key && cur?.intent === next?.intent) return
    clearTimeout(revealTimer)
    host.setDropState(next)
    if (next?.intent !== 'child') return
    const node = host.scene().nodes.get(next.key)
    if (node?.topic.children.length && !node.children.length) {
      revealTimer = setTimeout(() => host.addOpenedForDrag(next.key), 440)
    }
  }

  function clearPreview() {
    host.setDragPoint(undefined)
    clearPromote()
    setDrop()
  }

  function stop(placing = false) {
    if (!host.getDragged()) return
    host.setDragged(undefined)
    clearPreview()
    if (!placing) host.clearOpenedForDrag()
  }

  function evaluate(point: Point, card: HTMLElement | null): BranchDrop | undefined {
    const gesture = host.getDragged()
    if (!gesture) return
    const alpha = host.faded()
    const visible = host.visible()
    const cards = alpha ? visible.filter(n => alpha.get(n.topic.key) !== 0) : visible
    const res = resolveDragMove(host.scene(), host.base(), gesture, point, card,
      host.pointAt(point.x, point.y), host.coordinates, host.zoom(), cards,
      host.poses() ? host.movingLinks : undefined, tracker)
    host.setPromote(res.promote)
    return res.drop
  }

  function handle(event: DragEvent) {
    const gesture = host.getDragged()
    if (!gesture) return
    const point = { x: event.clientX, y: event.clientY }, card = dragTargetCard(event.target)
    if (event.type === 'drop') {
      const promote = host.getPromote()
      const candidate = promote?.ready ? promote.drop : evaluate(point, card)
      event.preventDefault()
      const target = candidate && resolveBranchPlacement(host.scene(), host.base(), gesture, candidate)
      stop(Boolean(target))
      if (target) {
        const task = gesture.branches.find(branch => topicKey(branch.id) === gesture.source) ?? gesture.branches[0]
        void host.move(task, target, gesture.branches).finally(() => host.clearOpenedForDrag())
      }
      return
    }
    const candidate = evaluate(point, card)
    host.setDragPoint(point)
    setDrop(candidate)
    if (candidate || host.getPromote()) event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = (candidate || host.getPromote()) ? 'move' : 'none'
  }

  function leave(event: DragEvent) {
    if (!host.getDragged()) return
    const next = event.relatedTarget ?? document.elementFromPoint(event.clientX, event.clientY)
    if (!(next instanceof Node && host.viewport()?.contains(next))) return clearPreview()
    const card = dragTargetCard(event.target)
    if (card && card.dataset.mindKey === host.getDrop()?.key &&
        !(event.relatedTarget instanceof Node && card.contains(event.relatedTarget))) setDrop()
  }

  function refresh(point: Point) {
    if (host.getDragPoint() !== point) return
    const view = host.viewport(), card = view && dragCardAt(view, point)
    if (card === undefined) return clearPreview()
    setDrop(evaluate(point, card))
  }

  function dispose() {
    clearTimeout(revealTimer)
    clearPromote()
  }

  return { handle, leave, refresh, stop, dispose }
}

export function resolveBranchPlacement(scene: MindScene, graph: Outline, gesture: DragGesture, candidate: BranchDrop): Placement | undefined {
  const summary = scene.nodes.get(candidate.key)?.completed
  const key = (candidate.intent === 'after' ? summary?.dropAfter : summary?.first) ?? candidate.key
  if ([...gesture.keys].some(root => wouldNestInItself(graph, root, key))) return
  return placement(graph, key, candidate.intent)
}

export function resolveDragMove(
  scene: MindScene,
  graph: Outline,
  gesture: DragGesture,
  point: Point,
  card: HTMLElement | null,
  canvasPoint: Point | undefined,
  coords: (node: MindNode) => Point,
  zoom: number,
  visibleNodes: readonly MindNode[],
  routeLinks: ((links: FlowLink[]) => FlowLink[]) | undefined,
  tracker: ReturnType<typeof createPromoteTracker>,
) {
  const accepts = (candidate: BranchDrop) => Boolean(resolveBranchPlacement(scene, graph, gesture, candidate))
  const zone = canvasPoint && scene.layout === 'mind' && gesture.branches.some(t => t.parentId !== 0)
    ? rootPromoteZone(scene, canvasPoint, gesture.keys, coords, accepts, Boolean(card)) : undefined
  const promote = zone ? tracker.update(zone) : (tracker.clear(), undefined)
  if (promote?.ready) return { drop: promote.drop, promote }
  const drop = card
    ? cardBranchDrop(scene, graph, gesture, point, card)
    : canvasPoint
      ? adaptiveBranchDrop(scene, canvasPoint, 17 / zoom, visibleNodes, coords,
        scene.layout === 'mind' ? scene.incoming : undefined, accepts, routeLinks)
      : undefined
  return { drop, promote }
}

export function cardBranchDrop(
  scene: MindScene,
  graph: Outline,
  gesture: DragGesture,
  point: Point,
  card: HTMLElement,
): BranchDrop | undefined {
  const node = scene.nodes.get(card.dataset.mindKey ?? '')
  if (!node?.topic.projectId) return
  const box = card.getBoundingClientRect()
  const task = node.topic.task
  // The left side of a sibling card accepts reordering. The middle still accepts a child branch.
  const siblingEdge = task && point.x >= box.left && point.x < box.left + box.width * .4 &&
    gesture.branches.every(branch => branch.parentId === task.parentId && branch.projectId === task.projectId)
  const candidate: BranchDrop = {
    key: node.topic.key,
    intent: task || node.completed ? rowDropIntent({ y: box.top, height: box.height }, point.y, siblingEdge || !!node.completed) : 'child',
  }
  if (resolveBranchPlacement(scene, graph, gesture, candidate)) return candidate
}

export interface DragPromoteZone {
  projectId: number
  drop: BranchDrop
  slot: Box
}

export interface DragPromoteState {
  progress: number
  ready: boolean
  slot: Box
  drop: BranchDrop
  projectId: number
}

const promoteHoldMs = 650

export function beginCardResize(
  event: PointerEvent,
  el: HTMLElement,
  axis: 'x' | 'y',
  start: number,
  def: number,
  zoom: () => number,
  clamp: (v: number) => number,
  isCurrent: () => boolean,
  onResize: (size: number) => void,
  onCommit: (value: number | null) => void,
  onClear: () => void,
) {
  if (!isCurrent()) return
  startCardResize(event, el, axis, start, zoom, clamp,
    size => { if (isCurrent()) onResize(size) },
    (commit, size) => {
      onClear()
      if (commit && size !== start) onCommit(size === def ? null : size)
    })
}

export function startCardResize(
  event: PointerEvent,
  el: HTMLElement,
  axis: 'x' | 'y',
  start: number,
  zoom: () => number,
  clamp: (v: number) => number,
  onResize: (size: number) => void,
  onDone: (commit: boolean, size: number) => void,
) {
  const origin = axis === 'x' ? event.clientX : event.clientY
  let current = start
  const ac = new AbortController()
  const measure = (e: PointerEvent) => {
    if (e.pointerId !== event.pointerId) return
    const next = clamp(start + ((axis === 'x' ? e.clientX : e.clientY) - origin) / zoom())
    if (next !== current) { current = next; onResize(next) }
  }
  const finish = (commit: boolean) => (e: PointerEvent) => {
    if (e.pointerId !== event.pointerId) return
    if (commit) measure(e)
    ac.abort()
    onDone(commit, current)
  }
  el.addEventListener('pointermove', measure, { signal: ac.signal })
  el.addEventListener('pointerup', e => { e.stopPropagation(); finish(true)(e) }, { signal: ac.signal })
  el.addEventListener('pointercancel', finish(false), { signal: ac.signal })
  el.addEventListener('lostpointercapture', finish(false), { signal: ac.signal })
}

export function hideNativeDragImage(dataTransfer: DataTransfer) {
  if (typeof dataTransfer.setDragImage !== 'function') return
  const pixel = document.createElement('canvas')
  pixel.width = pixel.height = 1
  try { dataTransfer.setDragImage(pixel, 0, 0) } catch { /* synthetic DataTransfer */ }
}

export function createPromoteTracker(onReady: (drop: BranchDrop) => void, onTick: () => void) {
  let active: { zone: DragPromoteZone; startedAt: number; progress: number; ready: boolean } | undefined
  let timer: ReturnType<typeof setInterval> | undefined

  function clear() {
    if (timer !== undefined) { clearInterval(timer); timer = undefined }
    active = undefined
  }
  function snapshot(): DragPromoteState | undefined {
    return active && { progress: active.progress, ready: active.ready, slot: active.zone.slot, drop: active.zone.drop, projectId: active.zone.projectId }
  }
  function update(zone?: DragPromoteZone) {
    if (!zone) { clear(); return }
    const now = performance.now()
    const startedAt = active && active.zone.projectId === zone.projectId ? active.startedAt : now
    const progress = Math.min(1, (now - startedAt) / promoteHoldMs)
    const ready = progress >= 1
    active = { zone, startedAt, progress, ready }
    if (!ready && timer === undefined) {
      timer = setInterval(() => {
        if (!active) { clear(); return }
        const ratio = Math.min(1, (performance.now() - active.startedAt) / promoteHoldMs)
        const done = ratio >= 1
        active = { ...active, progress: ratio, ready: done }
        if (done) {
          clearInterval(timer)
          timer = undefined
          onReady(active.zone.drop)
        }
        onTick()
      }, 40)
    }
    return snapshot()
  }
  return { update, clear, snapshot }
}

function segmentDistance(point: Point, from: Point, to: Point) {
  const dx = to.x - from.x, dy = to.y - from.y
  const length = dx * dx + dy * dy
  const along = length ? Math.min(1, Math.max(0, ((point.x - from.x) * dx + (point.y - from.y) * dy) / length)) : 0
  return Math.hypot(point.x - from.x - along * dx, point.y - from.y - along * dy)
}

export function nearbyBranchDrop(point: Point, radius: number, cards: Iterable<Box & { key: string; reorder?: boolean }>,
  links: Iterable<FlowLink>, accepts: (drop: BranchDrop) => boolean): BranchDrop | undefined {
  let nearest: BranchDrop | undefined
  let distance = radius
  for (const card of cards) {
    const x = Math.max(card.x - point.x, 0, point.x - card.x - card.width)
    const y = Math.max(card.y - point.y, 0, point.y - card.y - card.height)
    const gap = Math.hypot(x, y)
    const candidate = { key: card.key, intent: rowDropIntent(card, point.y, card.reorder) }
    if (gap <= distance && accepts(candidate)) {
      nearest = candidate
      distance = gap
    }
  }
  if (nearest && distance === 0) return nearest
  for (const link of links) {
    const candidate: BranchDrop = { key: link.to.topic.key, intent: 'before' }
    if (link.style !== 'hierarchy' || !link.to.topic.task || !accepts(candidate)) continue
    for (let index = 1; index < link.points.length; index++) {
      const gap = segmentDistance(point, link.points[index - 1], link.points[index])
      if (gap <= distance) {
        nearest = candidate
        distance = gap
      }
    }
  }
  return nearest
}

export function visibleBranchDrop(point: Point, radius: number, nodes: readonly MindNode[],
  position: (node: MindNode) => Point, incoming: ReadonlyMap<string, readonly FlowLink[]> | undefined,
  accepts: (drop: BranchDrop) => boolean, routeLinks?: (links: FlowLink[]) => FlowLink[]) {
  const cards = nodes.filter(node => node.topic.task || node.completed).map(node =>
    ({ ...position(node), key: node.topic.key, width: node.width, height: node.height, reorder: !!node.completed }))
  const links = new Set<FlowLink>()
  if (incoming) for (const card of cards) {
    for (const link of incoming.get(card.key) ?? []) links.add(link)
  }
  return nearbyBranchDrop(point, radius, cards, routeLinks && links.size ? routeLinks([...links]) : links, accepts)
}

export function adaptiveBranchDrop(
  scene: MindScene,
  point: Point,
  radius: number,
  nodes: readonly MindNode[],
  position: (node: MindNode) => Point,
  incoming: ReadonlyMap<string, readonly FlowLink[]> | undefined,
  accepts: (drop: BranchDrop) => boolean,
  routeLinks?: (links: FlowLink[]) => FlowLink[],
): BranchDrop | undefined {
  const direct = visibleBranchDrop(point, radius, nodes, position, incoming, accepts, routeLinks)
  if (direct || scene.layout !== 'mind' || routeLinks) return direct

  const candidates = nodes.filter(node => (node.topic.task || node.completed) && node.rank >= 0)
  if (!candidates.length) return undefined

  // 1. Check tight vertical gap within the pointer's column for natural sibling reordering,
  // unless the pointer sits directly to the right of a different parent card at the same row.
  let colMatch: { node: MindNode; distance: number; pos: Point } | undefined
  for (const node of candidates) {
    const pos = position(node)
    if (point.x < pos.x - 16 || point.x > pos.x + node.width + 14) continue
    const dy = Math.max(pos.y - point.y, 0, point.y - pos.y - node.height)
    if (dy <= 32 && (!colMatch || dy < colMatch.distance)) colMatch = { node, distance: dy, pos }
  }
  const directLeftParent = colMatch && candidates.some(node => {
    if (!node.topic.task || node.rank !== colMatch!.node.rank - 1 || node.topic.key === colMatch!.node.parentKey) return false
    const pos = position(node)
    return point.y >= pos.y && point.y <= pos.y + node.height
  })
  if (colMatch && !directLeftParent) {
    const intent = point.y < colMatch.pos.y + colMatch.node.height / 2 ? 'before' : 'after'
    const drop: BranchDrop = { key: colMatch.node.topic.key, intent }
    if (accepts(drop)) return drop
  }

  // 2. Auto-find the best parent in the nearest column to the left of the pointer.
  let bestParent: { node: MindNode; pos: Point; score: number } | undefined
  for (const node of candidates) {
    if (!node.topic.task) continue
    const pos = position(node)
    const right = pos.x + node.width
    const dx = point.x - right
    if (dx < -10 || dx > scene.gap + node.width + 44) continue
    let bandBottom = pos.y + node.height
    for (const childKey of node.children) {
      const child = scene.nodes.get(childKey)
      if (child) bandBottom = Math.max(bandBottom, position(child).y + child.height)
    }
    const dy = Math.max(pos.y - point.y, 0, point.y - bandBottom)
    if (dy > 96) continue
    const score = dx * 0.45 + dy
    if (!bestParent || node.rank > bestParent.node.rank && dy <= 48 ||
        node.rank === bestParent.node.rank && score < bestParent.score) {
      if (accepts({ key: node.topic.key, intent: 'child' }) ||
          node.children.some(key => accepts({ key, intent: 'before' }))) {
        bestParent = { node, pos, score }
      }
    }
  }
  if (!bestParent) return undefined

  const { node: parent, pos: parentPos } = bestParent
  if (parent.children.length && point.x >= parentPos.x + parent.width + scene.gap * 0.35) {
    const children = parent.children
      .map(key => scene.nodes.get(key))
      .filter((child): child is MindNode => Boolean(child))
      .sort((a, b) => position(a).y - position(b).y)
    for (const child of children) {
      const cPos = position(child)
      if (point.y < cPos.y + child.height / 2) {
        const drop: BranchDrop = { key: child.topic.key, intent: 'before' }
        if (accepts(drop)) return drop
      }
    }
    const last = children.at(-1)
    if (last) {
      const drop: BranchDrop = { key: last.topic.key, intent: 'after' }
      if (accepts(drop)) return drop
    }
  }
  const asChild: BranchDrop = { key: parent.topic.key, intent: 'child' }
  return accepts(asChild) ? asChild : undefined
}

function maxBottom(nodes: readonly MindNode[], position: (node: MindNode) => Point, fallback: number) {
  if (!nodes.length) return fallback
  let bottom = -Infinity
  for (const node of nodes) bottom = Math.max(bottom, position(node).y + node.height)
  return bottom
}

export function rootPromoteZone(
  scene: MindScene,
  point: Point,
  sourceKeys: ReadonlySet<string>,
  position: (node: MindNode) => Point,
  accepts: (drop: BranchDrop) => boolean,
  overCard = false,
): DragPromoteZone | undefined {
  if (scene.layout !== 'mind' || scene.root.topic.task) return undefined
  const col0 = scene.columns[0]
  if (!col0 || point.x > col0.right + 12 || (overCard && point.x > col0.left + 18)) return undefined

  let projectId = 0
  let bestLaneGap = Infinity
  for (const heading of scene.headings) {
    const hPos = position(heading)
    const roots = col0.nodes.filter(node => node.topic.projectId === heading.topic.projectId)
    const top = hPos.y - 24
    const bottom = maxBottom(roots, position, hPos.y) + 120
    const gap = Math.max(top - point.y, 0, point.y - bottom)
    if (gap <= 90 && gap < bestLaneGap) {
      bestLaneGap = gap
      projectId = heading.topic.projectId
    }
  }
  if (!projectId) return undefined

  const width = col0.right - col0.left
  const siblings = col0.nodes
    .filter(node => node.topic.projectId === projectId && !sourceKeys.has(node.topic.key))
    .sort((a, b) => position(a).y - position(b).y)
  for (const sibling of siblings) {
    const sPos = position(sibling)
    if (point.y < sPos.y + sibling.height / 2) {
      const drop: BranchDrop = { key: sibling.topic.key, intent: 'before' }
      if (accepts(drop)) {
        return { projectId, drop, slot: { x: col0.left, y: sPos.y - 6, width, height: 12 } }
      }
    }
  }
  const last = siblings.at(-1)
  if (last) {
    const lPos = position(last)
    const drop: BranchDrop = { key: last.topic.key, intent: 'after' }
    if (accepts(drop)) {
      return { projectId, drop, slot: { x: col0.left, y: lPos.y + last.height + 6, width, height: 12 } }
    }
  }
  const drop: BranchDrop = { key: 'p' + projectId, intent: 'child' }
  if (!accepts(drop)) return undefined
  return { projectId, drop, slot: { x: col0.left, y: Math.max(83, point.y - 28), width, height: 56 } }
}

export function dragCardAt(view: HTMLElement, point: Point) {
  const target = view.ownerDocument.elementFromPoint(point.x, point.y)
  return view.contains(target) ? dragTargetCard(target) : undefined
}

function edgeSpeed(position: number, size: number) {
  const band = Math.min(64, size / 4)
  if (position < band) return (position / band - 1) * 1.45
  if (position > size - band) return (1 - (size - position) / band) * 1.45
  return 0
}

export function createDragPan() {
  let previous: { time: number; left: number; top: number } | undefined

  return (view: HTMLElement, point: Point, time: number, rect?: DOMRectReadOnly) => {
    const { left: x, top: y } = rect ?? view.getBoundingClientRect()
    const { clientWidth: width, clientHeight: height, scrollLeft: left, scrollTop: top } = view
    const localX = point.x - x, localY = point.y - y
    if (localX < 0 || localY < 0 || localX >= width || localY >= height) {
      previous = undefined
      return false
    }
    const maxLeft = view.scrollWidth - width, maxTop = view.scrollHeight - height
    const horizontal = edgeSpeed(localX, width), vertical = edgeSpeed(localY, height)
    if (!canAdvance(left, maxLeft, horizontal) && !canAdvance(top, maxTop, vertical)) {
      previous = undefined
      return false
    }
    const elapsed = previous ? Math.min(Math.max(0, time - previous.time), 100) : 16
    // The browser can also scroll a native drag. Supply only the part of the requested travel it hasn't covered.
    const nextLeft = advance(left, maxLeft, horizontal, left - (previous?.left ?? left))
    const nextTop = advance(top, maxTop, vertical, top - (previous?.top ?? top))
    if (nextLeft !== left || nextTop !== top) view.scrollTo(nextLeft, nextTop)
    previous = { time, left: view.scrollLeft, top: view.scrollTop }
    return canAdvance(previous.left, maxLeft, horizontal) || canAdvance(previous.top, maxTop, vertical)

    function advance(position: number, limit: number, speed: number, nativeTravel: number) {
      const direction = Math.sign(speed)
      const distance = Math.abs(speed) * elapsed - Math.max(0, direction * nativeTravel)
      return distance > 0 ? Math.min(limit, Math.max(0, position + direction * Math.ceil(distance))) : position
    }
  }
}

function canAdvance(position: number, limit: number, speed: number) {
  return speed < 0 ? position > 0 : speed > 0 && position < limit
}

function strokeAdaptiveCurve(ctx: CanvasRenderingContext2D, from: Point, to: Point, dashed: boolean) {
  const direction = to.x >= from.x ? 1 : -1
  const curve = Math.max(16, Math.min(84, Math.abs(to.x - from.x) * 0.5))
  ctx.setLineDash(dashed ? [4, 4] : [])
  ctx.beginPath()
  ctx.moveTo(from.x, from.y)
  ctx.bezierCurveTo(from.x + direction * curve, from.y, to.x - direction * curve, to.y, to.x, to.y)
  ctx.stroke()
  ctx.setLineDash([])
  ctx.beginPath()
  ctx.arc(to.x, to.y, 3, 0, 2 * Math.PI)
  ctx.fill()
}

function traceBox(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius: number) {
  ctx.beginPath()
  if (typeof ctx.roundRect === 'function') { ctx.roundRect(x, y, w, h, radius); return }
  ctx.moveTo(x, y)
  ctx.lineTo?.(x + w, y)
  ctx.lineTo?.(x + w, y + h)
  ctx.lineTo?.(x, y + h)
  ctx.closePath?.()
}

interface DragPalette {
  accent: string
  muted: string
  slotSolid: string
  slotSoft: string
  badgeBg: string
  badgeReadyBg: string
  badgeStroke: string
  badgeReadyStroke: string
  badgeInk: string
  badgeReadyInk: string
  font: string
}

const fallbackDarkDragPalette: DragPalette = {
  accent: '#7aa2e3', muted: '#5d7294',
  slotSolid: 'rgba(122, 162, 227, 0.18)', slotSoft: 'rgba(122, 162, 227, 0.1)',
  badgeBg: 'rgba(29, 34, 45, 0.94)', badgeReadyBg: '#1f395e',
  badgeStroke: '#6d95d4', badgeReadyStroke: '#7aa2e3',
  badgeInk: '#e6ebf2', badgeReadyInk: '#93b6ec',
  font: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif',
}
const fallbackLightDragPalette: DragPalette = {
  accent: '#4e69b3', muted: '#778ba8',
  slotSolid: 'rgba(78, 105, 179, 0.12)', slotSoft: 'rgba(78, 105, 179, 0.07)',
  badgeBg: 'rgba(255, 255, 255, 0.94)', badgeReadyBg: '#e8effa',
  badgeStroke: '#7796c9', badgeReadyStroke: '#324e78',
  badgeInk: '#232a2e', badgeReadyInk: '#283f62',
  font: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif',
}

function withHexAlpha(color: string, alpha: number, fallback: string): string {
  const hex = color.trim()
  if (hex.startsWith('#')) {
    const full = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex
    if (full.length === 7) {
      const r = parseInt(full.slice(1, 3), 16)
      const g = parseInt(full.slice(3, 5), 16)
      const b = parseInt(full.slice(5, 7), 16)
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return `rgba(${r}, ${g}, ${b}, ${alpha})`
    }
  }
  return color || fallback
}

export function readDragPalette(el?: Element, dark = false): DragPalette {
  const fallback = dark ? fallbackDarkDragPalette : fallbackLightDragPalette
  const host = el ?? (typeof document !== 'undefined' ? document.documentElement : undefined)
  if (!host || typeof getComputedStyle !== 'function') return fallback
  const styles = getComputedStyle(host)
  const read = (name: string) => styles.getPropertyValue(name).trim()
  const brand = read('--ui-brand')
  if (!brand) return fallback
  const accent = read('--ui-drop-line') || brand
  const surface = dark ? (read('--ui-surface-raised') || read('--ui-control') || read('--ui-paper')) : read('--ui-paper')
  return {
    accent,
    muted: read('--ui-muted') || fallback.muted,
    slotSolid: withHexAlpha(accent, dark ? 0.18 : 0.12, fallback.slotSolid),
    slotSoft: withHexAlpha(accent, dark ? 0.1 : 0.07, fallback.slotSoft),
    badgeBg: withHexAlpha(surface, 0.94, fallback.badgeBg),
    badgeReadyBg: read('--ui-selection') || fallback.badgeReadyBg,
    badgeStroke: read('--ui-drop-border') || fallback.badgeStroke,
    badgeReadyStroke: brand,
    badgeInk: read('--ui-ink') || fallback.badgeInk,
    badgeReadyInk: read('--ui-brand-strong') || brand,
    font: read('--ui-font') || fallback.font,
  }
}

let cachedBadgeLabel = ''
let cachedBadgeWidth = 0

function drawRoundedSlot(ctx: CanvasRenderingContext2D, box: Box, accent: string, solid: boolean, progress = 1, palette: DragPalette = fallbackLightDragPalette) {
  const radius = Math.min(8, box.height / 2)
  ctx.save()
  ctx.strokeStyle = accent
  ctx.fillStyle = solid ? palette.slotSolid : palette.slotSoft
  ctx.lineWidth = solid ? 1.8 : 1.4
  ctx.setLineDash(solid ? [] : [5, 4])
  traceBox(ctx, box.x, box.y, box.width, box.height, radius)
  ctx.fill()
  ctx.stroke()
  if (progress > 0 && progress < 1 && typeof ctx.fillRect === 'function') {
    ctx.setLineDash([])
    ctx.fillStyle = accent
    ctx.globalAlpha = 0.25
    ctx.fillRect(box.x, box.y, box.width * progress, box.height)
  }
  ctx.restore()
}

function drawDragBadge(ctx: CanvasRenderingContext2D, pointer: Point, title: string, promote?: DragPromoteState, palette: DragPalette = fallbackLightDragPalette) {
  const hint = promote ? ' · ' + t(promote.ready ? '松手独立为主主题' : '按住独立为主主题') : ''
  const label = (title.length > 16 ? title.slice(0, 15) + '…' : title) + hint
  ctx.save()
  ctx.font = `600 11.5px ${palette.font}`
  let textWidth: number
  if (label === cachedBadgeLabel) {
    textWidth = cachedBadgeWidth
  } else {
    textWidth = typeof ctx.measureText === 'function' ? ctx.measureText(label).width : label.length * 8
    cachedBadgeLabel = label
    cachedBadgeWidth = textWidth
  }
  const boxW = Math.min(240, textWidth + 18)
  const boxH = 26
  const x = pointer.x + 12, y = pointer.y + 12
  ctx.fillStyle = promote?.ready ? palette.badgeReadyBg : palette.badgeBg
  ctx.strokeStyle = promote?.ready ? palette.badgeReadyStroke : palette.badgeStroke
  ctx.lineWidth = 1.2
  traceBox(ctx, x, y, boxW, boxH, 6)
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = promote?.ready ? palette.badgeReadyInk : palette.badgeInk
  ctx.textBaseline = 'middle'
  if (typeof ctx.fillText === 'function') ctx.fillText(label, x + 9, y + boxH / 2, boxW - 18)
  ctx.restore()
}

export function paintDragPreview(
  ctx: CanvasRenderingContext2D,
  scene: MindScene,
  sourceKey: string | undefined,
  pointer: Point,
  drop: BranchDrop | undefined,
  position: (node: MindNode) => Point,
  promote?: DragPromoteState,
  dark = false,
  hostEl?: Element,
) {
  const source = sourceKey && scene.nodes.get(sourceKey)
  if (!source) return
  const palette = readDragPalette(hostEl, dark)
  if (promote) {
    const accent = promote.ready ? palette.accent : palette.muted
    drawRoundedSlot(ctx, promote.slot, accent, promote.ready, promote.progress, palette)
    if (!promote.ready) drawDragPreview(ctx, { ...source, ...position(source) }, pointer, false, palette)
    drawDragBadge(ctx, pointer, source.topic.title, promote, palette)
    return
  }
  const target = drop && scene.nodes.get(drop.key)
  if (target && drop) {
    const tPos = position(target)
    const accent = palette.accent
    ctx.save()
    ctx.strokeStyle = ctx.fillStyle = accent
    ctx.lineWidth = 1.7
    if (drop.intent === 'child' && target.topic.task) {
      const slotX = tPos.x + target.width + scene.gap
      const children = target.children
        .map(key => scene.nodes.get(key))
        .filter((child): child is MindNode => Boolean(child))
      const slotY = children.length ? maxBottom(children, position, tPos.y) + 12 : tPos.y
      const slot: Box = { x: slotX, y: slotY, width: source.width, height: Math.min(source.height, 60) }
      drawRoundedSlot(ctx, slot, accent, false, 1, palette)
      strokeAdaptiveCurve(ctx, { x: tPos.x + target.width + 2, y: tPos.y + target.height / 2 },
        { x: slot.x - 2, y: slot.y + slot.height / 2 }, true)
    } else if (drop.intent === 'before' || drop.intent === 'after') {
      const slotY = drop.intent === 'before' ? tPos.y - 6 : tPos.y + target.height + 6
      const parent = target.parentKey ? scene.nodes.get(target.parentKey) : undefined
      if (parent && parent.rank >= 0) {
        const pPos = position(parent)
        strokeAdaptiveCurve(ctx, { x: pPos.x + parent.width + 2, y: pPos.y + parent.height / 2 },
          { x: tPos.x - 2, y: slotY }, true)
      }
      ctx.setLineDash([])
      ctx.lineWidth = 2.2
      ctx.beginPath()
      ctx.moveTo(tPos.x, slotY)
      ctx.lineTo(tPos.x + target.width, slotY)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(tPos.x, slotY, 3, 0, 2 * Math.PI)
      ctx.fill()
      ctx.beginPath()
      ctx.arc(pointer.x, pointer.y, 3.5, 0, 2 * Math.PI)
      ctx.fill()
    } else {
      drawDragPreview(ctx, { ...source, ...position(source) }, pointer, true, palette)
    }
    ctx.restore()
    return
  }
  drawDragPreview(ctx, { ...source, ...position(source) }, pointer, Boolean(drop), palette)
}

function drawDragPreview(ctx: CanvasRenderingContext2D, source: Box, pointer: Point, accepted: boolean, palette: DragPalette) {
  const direction = pointer.x >= source.x + source.width / 2 ? 1 : -1
  const x = source.x + (direction === 1 ? source.width + 3 : -3)
  const y = source.y + source.height / 2
  const curve = Math.max(14, Math.min(92, Math.abs(pointer.x - x) / 2))
  ctx.save()
  ctx.strokeStyle = ctx.fillStyle = accepted ? palette.accent : palette.muted
  ctx.lineWidth = 1.6
  ctx.setLineDash([4, 5])
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.bezierCurveTo(x + direction * curve, y, pointer.x - direction * curve, pointer.y, pointer.x, pointer.y)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(pointer.x, pointer.y, 2.8, 0, 2 * Math.PI)
  ctx.fill()
  ctx.restore()
}
