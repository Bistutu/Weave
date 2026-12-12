import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import { canvasTopInset, intersects } from './layout'
import type { Box, Point } from './layout'
import { draftKey, inlineTopicWidth, visibleTopics } from './outline'
import type { FlowLink, LineStyle, MindNode, MindScene } from './outline'
import type { MotionStyle } from './preferences'
import type { CanvasPosition, CanvasPositions } from './canvasPositions'
import { anchoredScroll, clampCanvasZoom, horizontalCanvasOrigin, wheelZoomDelta } from './canvasZoom'
import { pendingLinkDash, traceLinks } from './canvasLinks'
import type { BranchDrop } from './canvasLinks'
import type { DragPromoteState } from './canvasDrop'
import { appendInkArrow, denseInkArea, linkInView, openInkSurface, releaseInkSurface, retainedInkArea, sparseInkArea } from './canvasInk'
import type { InkInputs, InkRaster } from './canvasInk'
import type { Ghost, PaintedLink, RunningCanvasMotion } from './canvasMotion'
import type { createFoldViewport } from './foldViewport'

const motionLimit = 240
const pulseDwell = 600
const pulseInterval = 6000
const visibleRowStep = 320
const layoutDurations = { expressive: 320, quiet: 160, reduced: 0 }
export interface CameraFrame { left: number; top: number; width: number; height: number }
const padding = 20
const taskOrder = (node: MindNode) => node.topic.task?.id ?? (node.topic.key === draftKey ? Number.MAX_SAFE_INTEGER : 0)

let animator: typeof import('./canvasMotion.vue') | undefined
let loadingMotion: Promise<void> | undefined
let dropTools: typeof import('./canvasDrop') | undefined
let loadingDrop: Promise<void> | undefined

interface CameraInteractions {
  toolbars: () => (HTMLElement | undefined)[]
  inspecting: () => boolean
  dragSource: () => string | undefined
  hover: () => string | undefined
  navigate: () => void
  zoom: () => void
  dragPreview: () => { point: Point; drop?: BranchDrop; promote?: DragPromoteState } | undefined
  refreshDrop: (point: Point) => void
}

export function useMindCamera(scene: ComputedRef<MindScene>, selected: Ref<string>, editor: ComputedRef<string | undefined>,
  motion: () => MotionStyle, theme: () => 'light' | 'dark', scope: ComputedRef<string | null>, positions: CanvasPositions,
  controls: CameraInteractions) {
  const viewport = ref<HTMLElement>()
  const canvas = ref<HTMLCanvasElement>()
  const initialPosition = positions.get(scope.value)
  const zoom = ref(initialPosition?.zoom ?? 1)
  const pulseStart = shallowRef<number>()
  let pulseTimer = 0
  let lastPulse = -Infinity
  const camera = shallowRef<CameraFrame>({ left: 0, top: 0, width: 0, height: 0 })
  const poses = shallowRef<ReadonlyMap<string, Point>>()
  const faded = shallowRef<ReadonlyMap<string, number>>()
  const ghosts = shallowRef<Ghost[]>([])
  let zoomFocus: string | undefined
  const dragging = ref(false)
  const foldViewport = shallowRef<ReturnType<typeof createFoldViewport>>()
  const cameraWidth = computed(() => camera.value.width)
  const cameraHeight = computed(() => camera.value.height)
  const origin = computed(() => originFor(scene.value))
  const viewportX = computed(() => (camera.value.left - origin.value.x) / zoom.value)
  const viewportY = computed(() => (camera.value.top - origin.value.y) / zoom.value)
  const viewportWidth = computed(() => cameraWidth.value / zoom.value)
  const viewportHeight = computed(() => cameraHeight.value / zoom.value)
  const contentExtent = computed(() => ({
    width: scene.value.width * zoom.value + 2 * origin.value.x,
    height: scene.value.height * zoom.value + origin.value.y,
  }))
  const extent = computed(() => foldViewport.value?.extent.value ?? contentExtent.value)
  const bounds = computed<Box>(() => ({
    x: viewportX.value, y: viewportY.value, width: viewportWidth.value, height: viewportHeight.value,
  }))
  const visibleTop = computed(() => Math.floor((viewportY.value - 44) / visibleRowStep) * visibleRowStep)
  const traceKey = computed(() => controls.hover() ?? selected.value)
  const trace = computed(() => traceLinks(scene.value, traceKey.value))
  const flowing = computed(() => Boolean(scene.value.nodes.get(selected.value)?.topic.task) &&
    (!controls.hover() || controls.hover() === selected.value) &&
    trace.value.links.length > 0 && motion() !== 'reduced' && !dragging.value && !controls.dragSource())
  const inkInputs = computed<InkInputs>(() => [scene.value, origin.value, zoom.value, canvas.value])
  const tracePaths = computed(() => linkPaths(movingLinks(trace.value.links, scene.value), bounds.value))
  function originFor(target: MindScene): Point {
    return { x: horizontalCanvasOrigin(target.width * zoom.value, cameraWidth.value, target.columns.length),
      y: Math.max(0, 51*(1-zoom.value), Math.min(54, (cameraHeight.value - target.height*zoom.value)*.35)) }
  }

  function focusedCardKey() {
    return document.activeElement?.closest('.mind-mark')?.querySelector<HTMLElement>('[data-mind-key]')?.dataset.mindKey
  }

  const visible = computed<MindNode[]>(previous => {
    // Keep the same card window while scrolling within a row band, with room for the next band.
    const extended = { x: viewportX.value-28, y: visibleTop.value, width: viewportWidth.value+56,
      height: viewportHeight.value+88+visibleRowStep }
    const live = poses.value
    const positioned = visibleTopics(scene.value, extended)
    const result = live ? positioned.filter(node => !live.has(node.topic.key)) : positioned
    if (live) for (const [key, point] of live) {
      const node = scene.value.nodes.get(key)
      if (!node?.width) continue
      const box = node.progress ? { ...node, x: extended.x, y: point.y, width: extended.width } : { ...node, ...point }
      if (intersects(box, extended)) result.push(node)
    }
    // Keep the interaction card mounted, including controls next to the focused tree item.
    const key = editor.value ?? controls.dragSource() ?? zoomFocus ?? focusedCardKey()
    const interaction = scene.value.nodes.get(key ?? '')
    if (interaction && !result.includes(interaction)) result.push(interaction)
    // Keep the relative DOM order stable while geometry changes so a focused card stays mounted.
    result.sort((a, b) => a.topic.projectId-b.topic.projectId || taskOrder(a)-taskOrder(b))
    if (previous?.length === result.length && result.every((node, index) => node === previous[index])) return previous
    return result
  })

  let observer: ResizeObserver | undefined
  let frame = 0
  let zoomRevision = 0
  let zoomRequest: { value: number; point: Point } | undefined
  let positionTimer = 0
  let pendingPosition: CanvasPosition | undefined
  let gesture: { id: number; x: number; y: number; left: number; top: number } | undefined
  let dragged = false
  let transition: RunningCanvasMotion | undefined
  let retainedInk: (InkRaster & { area: CameraFrame; highlight?: typeof trace.value; density: number }) | undefined
  let denseInk: typeof import('./canvasDenseInk') | undefined
  let requestedDenseInk = false
  let dragPan: ReturnType<typeof import('./canvasDrop').createDragPan> | undefined

  function prepareDenseInk() {
    if (requestedDenseInk) return
    requestedDenseInk = true
    void import('./canvasDenseInk').then(module => { denseInk = module }, () => undefined)
  }

  function prepareMotion() {
    if (motion() === 'reduced' || animator) return
    return loadingMotion ??= import('./canvasMotion.vue').then(module => { animator = module },
      () => { loadingMotion = undefined })
  }

  function prepareFold() {
    const moving = prepareMotion()
    if (foldViewport.value) return moving
    return Promise.all([moving, import('./foldViewport').then(module => {
      if (viewport.value) foldViewport.value ??= module.createFoldViewport(scene, camera, zoom, origin, contentExtent)
    }, () => undefined)])
  }

  function prepareDrop() {
    dragPan = undefined
    if (dropTools) return
    return loadingDrop ??= import('./canvasDrop').then(module => {
      dropTools = module
      const preview = controls.dragPreview()
      if (preview) controls.refreshDrop(preview.point)
      if (viewport.value) schedule()
    }, () => { loadingDrop = undefined })
  }

  function finishMotion() {
    transition = undefined
    poses.value = undefined
    faded.value = undefined
    ghosts.value = []
  }

  function schedule() { if (!frame) frame = requestAnimationFrame(renderFrame) }

  function renderFrame(time: number) {
    const request = zoomRequest
    zoomRequest = undefined
    const view = viewport.value
    if (!request || !view || request.value === zoom.value) { paint(time); return }
    const rect = view.getBoundingClientRect()
    const at = { x: request.point.x - rect.left, y: request.point.y - rect.top }
    controls.zoom()
    // Scroll and redraw the connectors after Vue has committed the new canvas scale.
    void applyZoom(request.value, at).then(applied => paint(time, applied))
  }

  function readCamera() {
    const el = viewport.value
    if (!el) return
    const current = camera.value
    const { scrollLeft: left, scrollTop: top, clientWidth: width, clientHeight: height } = el
    if (left !== current.left || top !== current.top || width !== current.width || height !== current.height) {
      camera.value = { left, top, width, height }
      foldViewport.value?.sync(current)
      return true
    }
  }

  function capturePosition(): CanvasPosition | undefined {
    const el = viewport.value
    if (el) return { left: Math.max(0, el.scrollLeft), top: Math.max(0, el.scrollTop), zoom: zoom.value }
  }

  function rememberPosition(key: string | null) {
    if (key === null || editor.value || pendingPosition) return
    const position = capturePosition()
    if (position) positions.remember(key, position)
  }

  function checkpointPosition() {
    clearTimeout(positionTimer)
    rememberPosition(scope.value)
  }

  function scrolled() {
    // Start warming the index while the initial bitmap still covers the viewport.
    if (!requestedDenseInk && retainedInk?.inputs[0] === scene.value && scene.value.links.length > motionLimit) {
      prepareDenseInk()
    }
    schedule()
    clearTimeout(positionTimer)
    if (scope.value !== null) positionTimer = setTimeout(checkpointPosition, 200)
  }

  function restorePosition(position: CanvasPosition) {
    pendingPosition = position
    foldViewport.value?.reset()
    zoom.value = position.zoom
    void nextTick(() => {
      if (pendingPosition !== position) return
      pendingPosition = undefined
      viewport.value?.scrollTo(position.left, position.top)
      readCamera()
      schedule()
    })
  }

  watch(scope, (key, previous) => {
    cancelQueuedZoom()
    zoomFocus = undefined
    clearTimeout(positionTimer)
    rememberPosition(previous)
    foldViewport.value?.reset()
    const position = positions.get(key)
    if (position) restorePosition(position)
    else pendingPosition = undefined
  })

  function advanceMotion(time: number) {
    if (!transition || !animator) return
    const frame = animator.stepCanvasMotion(transition, scene.value, time)
    if (!frame) { finishMotion(); return }
    poses.value = frame.poses
    faded.value = frame.faded
    ghosts.value = frame.ghosts
    schedule()
  }

  function markReady(el: HTMLElement) {
    if (el.dataset.ready) return
    el.dataset.ready = 'true'
    performance.mark('parallel-mind-ready')
  }

  function paint(time: number, zooming = false) {
    frame = 0
    const el = viewport.value, surface = canvas.value, preview = controls.dragPreview()
    if (el && preview && dropTools) {
      dragPan ??= dropTools.createDragPan()
      if (dragPan(el, preview.point, time)) schedule()
    } else dragPan = undefined
    const moved = (!zooming || preview) && readCamera()
    const view = camera.value, { width, height, left, top } = view
    if (!el || !surface || !width || !height) return
    const movingLayout = Boolean(transition)
    advanceMotion(time)
    if (preview && dropTools && (moved || movingLayout)) {
      void nextTick(() => controls.refreshDrop(preview.point))
    }

    const inputs = inkInputs.value
    const [data, offset, magnification] = inputs
    if (!data.links.length && !transition && !preview) {
      retainedInk = undefined
      pulseStart.value = undefined
      dropTools?.releaseInkOverlay(surface)
      releaseInkSurface(surface)
      markReady(el)
      return
    }

    const density = Math.min(2, devicePixelRatio || 1)
    const traceState = trace.value
    const tracedBranch = traceState.links.length ? traceState : undefined
    const start = pulseStart.value
    const streamActive = flowing.value && !document.hidden && !transition && Boolean(tracedBranch) && Boolean(animator)
    const moving = start !== undefined || preview || streamActive
    const dense = data.links.length > motionLimit
    const stable = !transition
    const cues = dense && stable && Boolean(preview || tracedBranch && (moving || controls.hover()))
    // Static hover can stay on the base until an animated interaction needs the overlay.
    if (cues && moving && !dropTools) void prepareDrop()
    const front = dropTools?.openInkOverlay(surface, view, offset, magnification, density, cues)
    // A trace only invalidates the retained bitmap when it is drawn on the base.
    const highlight = front ? undefined : tracedBranch
    const retain = stable && (front || !moving)
    const cached = retainedInk
    const reusable = retain && cached?.density === density && cached.highlight === highlight
    if (zooming && !front && dense && reusable && denseInk?.reuseZoomInk(cached, inputs, view)) {
      // The next frame without a zoom request restores sharp ink at the new scale.
      schedule()
      return
    }

    const covers = cached && cached.area.left <= left && cached.area.left+cached.area.width >= left+width &&
      cached.area.top <= top && cached.area.top+cached.area.height >= top+height
    const reused = reusable && covers && cached.inputs === inputs
    let ctx = front
    let traceClip: Box | undefined
    if (!reused) {
      // A first view can paint immediately. Build the dense index when this scene next needs a new drawing area.
      if (dense && cached?.inputs[0] === data && (!covers || cached.inputs[2] !== magnification)) prepareDenseInk()
      const area = retain && (!zooming || dense)
        ? retainedInkArea(view, el.scrollWidth, el.scrollHeight, density) : view
      // A completion summary can be narrower than its column, so include the full first column.
      const raster = !retain ? area : dense ? denseInkArea(area, data, offset, magnification)
        : sparseInkArea(area, data.links, offset, magnification)
      if (!raster) {
        releaseInkSurface(surface)
        markReady(el)
      } else {
        const box = area === view ? bounds.value : {
          x: (area.left-offset.x)/magnification, y: (area.top-offset.y)/magnification,
          width: area.width/magnification, height: area.height/magnification,
        }
        const base = openInkSurface(surface, raster, offset, magnification, density)
        if (!base) return
        if (transition && animator && poses.value) {
          animator.paintLeavingLinks(base, transition, box, data, poses.value, faded.value, ghosts.value,
            (links, clip) => paintLinkPaths(base, linkPaths(links, clip)))
        }
        if (dense && denseInk && !transition?.links) {
          denseInk.paintDenseInk(base, data.links, box, Boolean(retain && cached?.inputs[0] !== data), paintLinkGroup)
        } else paintLinkPaths(base, linkPaths(movingLinks(transition?.links ?? data.links, data), box))
        ctx ??= base
        if (!front && area !== view) traceClip = box
      }
      retainedInk = retain ? { area, raster, inputs, highlight, density } : undefined
    }
    if (!ctx) return
    const traced = traceClip ? linkPaths(movingLinks(traceState.links, data), traceClip) : tracePaths.value
    paintLinkPaths(ctx, traced, true)
    ctx.globalAlpha = 1
    if (start !== undefined) {
      if (traced.size && animator?.paintTracePulse(ctx, traced.values(), visible.value, traceState.nodes,
        coordinates, bounds.value, time - start)) schedule()
      else {
        pulseStart.value = undefined
        if (front) schedule()
      }
    }
    if (streamActive && traced.size) {
      animator!.paintFlowStream(ctx, traced.values(), time, theme() === 'dark')
      schedule()
    }
    if (preview && dropTools) {
      const pointer = pointAt(preview.point.x, preview.point.y)
      if (pointer) dropTools.paintDragPreview(ctx, data, controls.dragSource(), pointer, preview.drop, coordinates, preview.promote, theme() === 'dark')
    }
    markReady(el)
  }

  function movingLinks(links: FlowLink[], data = scene.value) {
    return poses.value && animator ? animator.movingLinks(links, data, poses.value, faded.value) : links
  }

  function linkPaths(links: PaintedLink[], box: Box) {
    const groups = new Map<string, { style: LineStyle; opacity: number; path: Path2D; tips: Path2D }>()
    for (const link of links) {
      const points = link.points
      if (!linkInView(points, box)) continue
      const opacity = link.opacity === undefined ? 1 : Math.round(link.opacity*16)/16
      if (!opacity) continue
      const key = opacity === 1 ? link.style : link.style+opacity
      const start = points[0]
      const end = points.at(-1)!
      let group = groups.get(key)
      if (!group) {
        group = { style: link.style, opacity, path: new Path2D(), tips: new Path2D() }
        groups.set(key, group)
      }
      const { path, tips } = group
      path.moveTo(start.x, start.y)
      for (let i = 1; i < points.length-1; i++) {
        const a = points[i-1]
        const corner = points[i]
        const b = points[i+1]
        const incoming = Math.abs(corner.x-a.x) + Math.abs(corner.y-a.y)
        const outgoing = Math.abs(b.x-corner.x) + Math.abs(b.y-corner.y)
        path.arcTo(corner.x, corner.y, b.x, b.y, Math.min(10, incoming/2, outgoing/2))
      }
      path.lineTo(end.x-4, end.y)
      appendInkArrow(tips, end)
    }
    return groups
  }

  let inkColors: Record<string, string> | undefined
  function paintLinkGroup(ctx: CanvasRenderingContext2D, style: LineStyle, path: Path2D, tips: Path2D, emphasized = false) {
    const key = style + (emphasized ? '-active' : '')
    ctx.strokeStyle = ctx.fillStyle = (inkColors ??= {})[key] ||= getComputedStyle(viewport.value!).getPropertyValue('--ui-ink-' + key).trim()
    ctx.lineWidth = emphasized ? 1.8 : 1.25
    ctx.setLineDash(style === 'pending' ? pendingLinkDash : [])
    ctx.stroke(path)
    ctx.fill(tips)
  }

  function paintLinkPaths(ctx: CanvasRenderingContext2D, groups: ReturnType<typeof linkPaths>, emphasized = false) {
    if (!groups.size) return
    const layerOpacity = ctx.globalAlpha
    for (const { style, opacity, path, tips } of groups.values()) {
      ctx.globalAlpha = layerOpacity*opacity
      paintLinkGroup(ctx, style, path, tips, emphasized)
    }
    ctx.globalAlpha = layerOpacity
    ctx.setLineDash([])
  }

  function pointAt(x: number, y: number): Point | undefined {
    const el = viewport.value
    if (!el) return
    const rect = el.getBoundingClientRect()
    const left = x - rect.left, top = y - rect.top
    if (left < 0 || top < 0 || left > el.clientWidth || top > el.clientHeight) return
    return { x: (left + el.scrollLeft - origin.value.x) / zoom.value,
      y: (top + el.scrollTop - origin.value.y) / zoom.value }
  }

  function coordinates(node: MindNode) { return poses.value?.get(node.topic.key) ?? node }

  function cardBox(node: MindNode) {
    if (node.topic.key !== editor.value || node.width >= inlineTopicWidth) return node
    // Borrow space from the canvas and the gaps around the card.
    const { columns, gap } = scene.value
    const right = (columns[node.rank + 1]?.left ??
      (Math.max(extent.value.width, camera.value.width) - origin.value.x) / zoom.value) - 8
    const x = Math.max(0, node.x - gap + 8, Math.min(node.x, right - inlineTopicWidth))
    return { x, width: Math.min(inlineTopicWidth, right - x) }
  }

  async function reveal(key: string, selector?: string, center = false, anchored = false) {
    await nextTick()
    const el = viewport.value
    const node = scene.value.nodes.get(key)
    if (!el || !node) return
    if (anchored && selector) {
      const target = el.querySelector<HTMLElement>(selector)
      if (target) { target.focus({ preventScroll: true }); return }
    }
    readCamera()
    const before = camera.value
    const { width: viewWidth, height: viewHeight } = before
    const scale = zoom.value
    const box = cardBox(node)
    const x = box.x*scale + origin.value.x
    const y = node.y*scale + origin.value.y
    const width = box.width*scale
    const height = node.height*scale
    const maxLeft = el.scrollWidth-viewWidth
    let { left, top } = before
    if (center && node.rank < 0) {
      left = Math.min(origin.value.x, maxLeft/2)
    } else if (center || (!node.progress && (x < left+padding || x+width > left+viewWidth-padding))) {
      left = width+2*padding > viewWidth ? x-padding : x + (width-viewWidth)/2
    }
    if (center || y < top+padding || y+height > top+viewHeight-padding) {
      top = y + (height-viewHeight)/2
    }
    left = Math.max(0, Math.min(left, maxLeft))
    if (width) {
      const view = el.getBoundingClientRect()
      const card = { x: view.left+x-left, width }
      const inset = Math.max(...controls.toolbars().map(toolbar =>
        canvasTopInset(card, toolbar?.getBoundingClientRect(), padding, view.top)))
      top = Math.min(top, y-inset)
    }
    top = Math.max(0, Math.min(top, el.scrollHeight-viewHeight))
    if (left !== before.left || top !== before.top) {
      el.scrollTo(left, top)
      readCamera()
    }
    schedule()
    if (selector) {
      if (animator && transition && poses.value &&
        animator.alignMotionArrival(transition, scene.value, poses.value, node, bounds.value, before !== camera.value)) {
        advanceMotion(performance.now())
      }
      await nextTick()
      const target = el.querySelector<HTMLElement>(selector)
      target?.focus({ preventScroll: true })
      return target
    }
  }

  async function applyZoom(value: number, anchor?: Point) {
    const el = viewport.value
    if (!el || value === zoom.value) return
    readCamera()
    const { left, top, width, height } = camera.value
    const pivot = anchor ?? { x: width / 2, y: height / 2 }
    const before = origin.value
    const ratio = value / zoom.value
    const key = scope.value
    zoomFocus = focusedCardKey()
    zoom.value = value
    const offset = anchoredScroll({ x: left, y: top }, pivot, before, origin.value, ratio)
    foldViewport.value?.zoomTo(offset)
    const room = extent.value
    const projectedLeft = Math.max(0, Math.min(Math.round(offset.x), Math.round(room.width) - width))
    const projectedTop = Math.max(0, Math.min(Math.round(offset.y), Math.round(room.height) - height))
    if (projectedLeft !== left || projectedTop !== top) {
      camera.value = { left: projectedLeft, top: projectedTop, width, height }
    }
    await nextTick()
    if (viewport.value !== el || scope.value !== key || zoom.value !== value) return
    el.scrollTo(offset.x, offset.y)
    readCamera()
    zoomFocus = undefined
    scrolled()
    return true
  }

  function cancelQueuedZoom() {
    zoomRequest = undefined
    return ++zoomRevision
  }

  function setZoom(value: number) {
    cancelQueuedZoom()
    return applyZoom(clampCanvasZoom(Math.round(value * 100) / 100))
  }

  async function fit() {
    const el = viewport.value
    if (!el) return
    const before = scope.value
    const revision = cancelQueuedZoom()
    const tools = await import('./canvasFit').catch(() => undefined)
    if (!tools || revision !== zoomRevision || viewport.value !== el || scope.value !== before ||
        !el.clientWidth || !el.clientHeight) return
    zoomFocus = undefined
    foldViewport.value?.reset()
    await tools.fitViewport(el, { scene, selected, editor, zoom, setZoom, reveal, readCamera, scrolled }, focusedCardKey())
  }

  function wheel(event: WheelEvent) {
    if (!viewport.value || editingField(event.target)) return
    if (!event.ctrlKey && !event.metaKey) {
      if (event.deltaX || event.deltaY) controls.navigate()
      return
    }
    event.preventDefault()
    const pageHeight = event.deltaMode === 2 ? viewport.value.clientHeight : 0
    queueZoom(wheelZoomDelta(event.deltaY, event.deltaMode, pageHeight), event.clientX, event.clientY)
  }

  function editingField(target: EventTarget | null) {
    return target instanceof Element && target.closest('input, textarea, select, [contenteditable]')
  }

  function magnification(event: Event) {
    const detail = (event as CustomEvent<{ delta: number; x: number; y: number }>).detail
    if (!detail || !viewport.value) return
    const target = document.elementFromPoint(detail.x, detail.y)
    if (!viewport.value.contains(target) || editingField(target)) return
    queueZoom(detail.delta, detail.x, detail.y)
  }

  function queueZoom(delta: number, x: number, y: number) {
    if (!delta || !Number.isFinite(delta)) return
    zoomRevision++
    const current = zoomRequest?.value ?? zoom.value
    const value = clampCanvasZoom(current * Math.exp(delta))
    if (value !== current) {
      controls.navigate()
      zoomRequest = { value, point: { x, y } }
      schedule()
    }
  }

  function begin(event: PointerEvent) {
    if (event.pointerType !== 'mouse' || event.button !== 0 ||
        (event.target as HTMLElement).closest('button,form,[data-mind-key],.mind-resize') || !viewport.value) return
    const { scrollLeft: left, scrollTop: top } = viewport.value
    dragged = false
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, left, top }
    viewport.value.setPointerCapture(event.pointerId)
  }
  function pan(event: PointerEvent) {
    const el = viewport.value
    if (!el || !gesture || gesture.id !== event.pointerId) return
    const dx = event.clientX-gesture.x, dy = event.clientY-gesture.y
    if (!dragged) {
      if (Math.abs(dx)+Math.abs(dy) <= 5) return
      dragged = true
      controls.navigate()
    }
    dragging.value = true
    el.scrollTo(gesture.left-dx, gesture.top-dy)
    schedule()
  }
  function finish() { gesture = undefined; dragging.value = false }
  function wasDrag() { const value = dragged; dragged = false; return value }

  function holdPosition(from: string, key = from) {
    const node = scene.value.nodes.get(from)
    if (!node || !viewport.value) return
    readCamera()
    foldViewport.value?.hold(key, coordinates(node))
  }

  watch(scene, (next, previous) => {
    if (pendingPosition) {
      finishMotion()
      return
    }
    const sameRoot = previous.root.topic.key === next.root.topic.key
    const el = viewport.value
    const held = foldViewport.value?.commit(el)
    const duration = scope.value || next.layout !== previous.layout ? layoutDurations[motion()] : 0
    // Apply a width change with the new column positions, so growing cards never cross a neighboring column.
    const widthChanged = previous.layout === next.layout && previous.cardWidth !== next.cardWidth
    if (sameRoot && !widthChanged && duration && el && animator) {
      const before = held?.frame ?? camera.value
      const oldOffset = held?.origin ?? originFor(previous)
      readCamera()
      const started = animator.startSceneMotion(previous, next, bounds.value, duration,
        before, camera.value, oldOffset, originFor(next), zoom.value,
        { poses: poses.value, faded: faded.value, ghosts: ghosts.value, transition }, motionLimit, linkInView)
      if (started) {
        transition = started.transition
        clearLinkPulse()
        poses.value = started.plan.from
        faded.value = started.plan.entries
        ghosts.value = started.plan.removed
      } else finishMotion()
    } else {
      finishMotion()
      // In-place updates can measure the new viewport in the scheduled paint.
      if (held) readCamera()
    }
    if (!sameRoot) {
      const root = next.root.topic.key
      void reveal(root, undefined, true)
    }
    schedule()
  }, { flush: 'post' })
  watch(theme, () => {
    inkColors = retainedInk = undefined
    schedule()
  }, { flush: 'post' })
  watch(motion, () => {
    void prepareMotion()
    finishMotion()
    clearLinkPulse()
    schedule()
  })
  function clearLinkPulse() {
    clearTimeout(pulseTimer)
    pulseStart.value = undefined
  }
  function playLinks() {
    const now = performance.now()
    if (!animator || !viewport.value || document.hidden || dragging.value || controls.dragSource() ||
        motion() !== 'expressive' || now - lastPulse < pulseInterval || !trace.value.links.length) return
    lastPulse = pulseStart.value = now
    schedule()
  }
  function celebrateTopic(key: string) {
    if (motion() === 'reduced') return
    const run = () => {
      const card = viewport.value?.querySelector('[data-mind-key="' + key + '"]')
      if (card) animator?.celebrateCompletion(card)
    }
    if (animator) run()
    else void prepareMotion()?.then(run)
  }
  watch([selected, controls.hover, flowing], ([, hovered], [, previous]) => {
    if (hovered && hovered === previous && !flowing.value) return
    if (hovered !== previous) {
      clearLinkPulse()
      if (hovered && motion() === 'expressive') pulseTimer = setTimeout(playLinks, pulseDwell)
    }
    schedule()
  }, { flush: 'post' })
  watch(controls.dragPreview, schedule, { flush: 'post' })

  let cameraEvents: AbortController | undefined
  onMounted(async () => {
    const el = viewport.value
    if (!el) return
    void prepareMotion()
    readCamera()
    observer = new ResizeObserver(() => {
      schedule()
      if (editor.value && document.activeElement?.hasAttribute('data-topic-editor')) void reveal(editor.value)
      else if (controls.inspecting()) void reveal(selected.value)
    })
    observer.observe(el)
    const { signal } = cameraEvents = new AbortController()
    el.addEventListener('wheel', wheel, { passive: false, signal })
    el.addEventListener('scroll', scrolled, { passive: true, signal })
    el.addEventListener('pointerdown', begin, { signal })
    el.addEventListener('pointermove', pan, { signal })
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(name, finish, { signal })
    window.addEventListener('parallel:canvas-zoom', magnification, { signal })
    for (const name of ['blur', 'pagehide', 'parallel:checkpoint']) window.addEventListener(name, checkpointPosition, { signal })
    document.addEventListener('visibilitychange', () => { if (document.hidden) checkpointPosition() }, { signal })
    if (initialPosition) restorePosition(initialPosition)
    else await reveal(scene.value.nodes.has(selected.value) ? selected.value : scene.value.root.topic.key, undefined, true)
  })
  onBeforeUnmount(() => {
    checkpointPosition()
    clearLinkPulse()
    pendingPosition = undefined
    cancelQueuedZoom()
    observer?.disconnect()
    cameraEvents?.abort()
    cancelAnimationFrame(frame)
    dropTools?.releaseInkOverlay(canvas.value)
  })
  return { viewport, canvas, visible, viewportX, viewportY, viewportWidth, dragging, zoom, origin, extent, poses, ghosts, faded,
    pulseStart, flowing, coordinates, cardBox, schedule, movingLinks,
    ghostLayer: () => animator?.default,
    tracedNodes: computed(() => trace.value.nodes), pointAt, playLinks, celebrateTopic, prepareDrop, dropTools: () => dropTools,
    frame: camera, panTo: (left: number, top: number) => {
      controls.navigate()
      viewport.value?.scrollTo(left, top)
    },
    reveal, fit, setZoom, wasDrag, capturePosition, restorePosition, holdPosition, prepareFold }
}
