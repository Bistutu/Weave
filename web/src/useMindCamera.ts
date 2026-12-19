import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'
import { canvasTopInset, intersects } from './layout'
import type { Box, Point } from './layout'
import { draftKey, inlineTopicWidth, visibleTopics } from './outline'
import type { FlowLink, LineStyle, MindNode, MindScene } from './outline'
import type { MotionStyle } from './preferences'
import type { CanvasPosition, CanvasPositions } from './canvasPositions'
import { pendingLinkDash, traceLinks } from './canvasLinks'
import type { BranchDrop } from './canvasLinks'
import type { DragPromoteState } from './canvasDrop'
import { appendInkArrow, clipInkArea, denseInkArea, linkInView, linkTipOffset, openInkSurface, releaseInkSurface, retainedInkArea, sparseInkArea } from './canvasInk'
import type { InkInputs, InkRaster } from './canvasInk'
import type { LodPalette } from './canvasLod'
import type { TaskIndex } from './model'
import type { Ghost, PaintedLink, RunningCanvasMotion } from './canvasMotion'
import type { createFoldViewport } from './foldViewport'
import type { createCanvasGestures } from './canvasGestures'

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
let gestureFactory: typeof createCanvasGestures | undefined
let loadingGestures: Promise<typeof createCanvasGestures | undefined> | undefined

interface CameraInteractions {
  toolbars: () => (HTMLElement | undefined)[]
  inspecting: () => boolean
  dragSource: () => string | undefined
  hover: () => string | undefined
  navigate: () => void
  zoom: () => void
  dragPreview: () => { point: Point; drop?: BranchDrop; promote?: DragPromoteState } | undefined
  refreshDrop: (point: Point) => void
  index: () => TaskIndex
  cardFontSize: () => number
}

export function useMindCamera(scene: ComputedRef<MindScene>, selected: Ref<string>, editor: ComputedRef<string | undefined>,
  motion: () => MotionStyle, theme: () => 'light' | 'dark', scope: ComputedRef<string | null>, positions: CanvasPositions,
  controls: CameraInteractions) {
  const viewport = ref<HTMLElement>()
  const canvas = ref<HTMLCanvasElement>()
  const initialPosition = positions.get(scope.value)
  const zoom = ref(initialPosition?.zoom ?? 1)
  const hoverPulse = shallowRef<number>()
  const flowStart = shallowRef<number>()
  const pulseStart = computed(() => hoverPulse.value ?? flowStart.value)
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
  const canFlow = computed(() => Boolean(scene.value.nodes.get(selected.value)?.topic.task) &&
    (!controls.hover() || controls.hover() === selected.value) &&
    trace.value.links.length > 0 && motion() === 'expressive' && !dragging.value && !controls.dragSource())
  const inkInputs = computed<InkInputs>(() => [scene.value, origin.value, zoom.value, canvas.value])
  const tracePaths = computed(() => linkPaths(tracedLinks(trace.value.links, traceKey.value, scene.value), bounds.value))
  function originFor(target: MindScene): Point {
    const vw = cameraWidth.value
    const room = (vw - target.width * zoom.value) / 2
    const margin = Math.max(48, Math.min(96, vw * .12))
    const x = vw <= 0 ? 0 : Math.max(margin, target.columns.length > 2 ? room : Math.min(room, 95))
    return { x, y: Math.max(0, 84*(1-zoom.value), Math.min(54, (cameraHeight.value - target.height*zoom.value)*.35)) }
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
  let gestures: ReturnType<typeof createCanvasGestures> | undefined
  let transition: RunningCanvasMotion | undefined
  let retainedInk: (InkRaster & { area: CameraFrame; highlight?: typeof trace.value; density: number; lodKey?: string }) | undefined
  let denseInk: typeof import('./canvasDenseInk') | undefined
  let requestedDenseInk = false
  let lodMod: typeof import('./canvasLod') | undefined
  let loadingLod = false
  let lodPalette: LodPalette | undefined
  let dprMedia: MediaQueryList | undefined
  let dprCleanup: (() => void) | undefined

  function prepareLod() {
    if (lodMod || loadingLod) return
    loadingLod = true
    void import('./canvasLod').then(module => {
      lodMod = module
      loadingLod = false
      if (viewport.value && zoom.value < .55) { retainedInk = undefined; schedule() }
    }, () => { loadingLod = false })
  }

  function watchDpr() {
    dprCleanup?.()
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const dpr = window.devicePixelRatio || 1
    dprMedia = window.matchMedia(`(resolution: ${dpr}dppx)`)
    const onChange = () => {
      retainedInk = undefined
      schedule()
      watchDpr()
    }
    dprMedia.addEventListener?.('change', onChange, { once: true })
    dprCleanup = () => dprMedia?.removeEventListener?.('change', onChange)
  }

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
    dropTools?.resetDragPan()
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

  function initGestures(factory: typeof createCanvasGestures) {
    return gestures ??= factory({
      viewport, zoom, dragging, camera, origin, extent, scope,
      readCamera, focusedCardKey,
      setZoomFocus: key => { zoomFocus = key },
      onFoldZoomTo: offset => foldViewport.value?.zoomTo(offset),
      scrolled, schedule, navigate: controls.navigate, queueZoom,
    })
  }
  function loadGestures() {
    if (gestures) return Promise.resolve(gestures)
    if (gestureFactory) return Promise.resolve(initGestures(gestureFactory))
    return (loadingGestures ??= import('./canvasGestures').then(m => gestureFactory = m.createCanvasGestures, () => {
      loadingGestures = undefined
      return undefined
    })).then(f => f && initGestures(f))
  }

  function renderFrame(time: number) {
    const req = zoomRequest; zoomRequest = undefined
    const view = viewport.value
    if (!req || !view || req.value === zoom.value) { paint(time); return }
    const rect = view.getBoundingClientRect()
    controls.zoom()
    void loadGestures().then(g => g?.applyZoom(req.value, { x: req.point.x - rect.left, y: req.point.y - rect.top }))
      .then(applied => paint(time, Boolean(applied)))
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

  const capturePosition = (): CanvasPosition | undefined =>
    viewport.value && { left: Math.max(0, viewport.value.scrollLeft), top: Math.max(0, viewport.value.scrollTop), zoom: zoom.value }
  const rememberPosition = (key: string | null) => {
    const p = key !== null && !editor.value && !pendingPosition && capturePosition()
    if (p) positions.remember(key!, p)
  }
  const checkpointPosition = () => { clearTimeout(positionTimer); rememberPosition(scope.value) }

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
    if (transition && animator) animator.advanceSceneMotion(transition, scene.value, time, poses, faded, ghosts, finishMotion, schedule)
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
      if (dropTools.stepDragPan(el, preview.point, time)) schedule()
    } else dropTools?.resetDragPan()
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
    const lodActive = magnification < .55 && !editor.value
    if (lodActive && !lodMod) prepareLod()
    if (!data.links.length && !lodActive && !transition && !preview) {
      retainedInk = undefined
      hoverPulse.value = flowStart.value = undefined
      dropTools?.releaseInkOverlay(surface)
      releaseInkSurface(surface)
      markReady(el)
      return
    }

    const density = Math.min(2, devicePixelRatio || 1)
    const traceState = trace.value
    const tracedBranch = traceState.links.length ? traceState : undefined
    const start = hoverPulse.value
    const streamActive = flowStart.value !== undefined && canFlow.value && !document.hidden && !transition && Boolean(tracedBranch) && Boolean(animator)
    if (!streamActive && flowStart.value !== undefined) flowStart.value = undefined
    const moving = start !== undefined || preview || streamActive
    const dense = data.links.length > motionLimit
    const stable = !transition
    const cues = dense && stable && Boolean(preview || tracedBranch && (moving || controls.hover()))
    // Static hover can stay on the base until an animated interaction needs the overlay.
    if (cues && moving && !dropTools) void prepareDrop()
    const front = dropTools?.openInkOverlay(surface, view, offset, magnification, density, cues)
    // A trace only invalidates the retained bitmap when it is drawn on the base.
    const highlight = front ? undefined : tracedBranch
    const lodKey = lodActive ? `${selected.value}:${controls.cardFontSize()}:${Boolean(lodMod)}` : undefined
    const retain = stable && (front || !moving)
    const cached = retainedInk
    const reusable = retain && cached?.density === density && cached.highlight === highlight && cached.lodKey === lodKey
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
      const raster = lodActive
        ? clipInkArea(area, offset, magnification, { left: 0, top: 0, right: data.width, bottom: data.height })
        : !retain ? area : dense ? denseInkArea(area, data, offset, magnification)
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
        if (lodActive && lodMod) {
          lodPalette ??= lodMod.readLodPalette(el)
          lodMod.paintLodNodes(base, data, box, controls.index(), lodPalette, {
            zoom: magnification, density, cardFontSize: controls.cardFontSize(),
            activeKey: selected.value, tracedNodes: traceState.nodes,
          })
        }
        ctx ??= base
        if (!front && area !== view) traceClip = box
      }
      retainedInk = retain ? { area, raster, inputs, highlight, density, lodKey } : undefined
    }
    if (!ctx) return
    const traced = traceClip ? linkPaths(tracedLinks(traceState.links, traceKey.value, data), traceClip) : tracePaths.value
    paintLinkPaths(ctx, traced, true)
    ctx.globalAlpha = 1
    animator?.paintMotionEffects(ctx, traced, start, streamActive ? flowStart.value : undefined, visible.value, traceState.nodes,
      coordinates, bounds.value, time, inkColor('pulse') || undefined, Boolean(front),
      () => { hoverPulse.value = undefined }, () => { flowStart.value = undefined }, schedule)
    if (preview) dropTools?.paintDragAt(ctx, el, offset, magnification, data, controls.dragSource(), preview, coordinates, theme() === 'dark')
    markReady(el)
  }

  function movingLinks(links: FlowLink[], data = scene.value): PaintedLink[] {
    return poses.value && animator ? animator.movingLinks(links, data, poses.value, faded.value) : links
  }
  function tracedLinks(links: FlowLink[], key: string, data = scene.value): PaintedLink[] {
    return movingLinks(links, data).map(link => ({
      ...link,
      opacity: (link.opacity ?? 1) * (link.from.topic.key === key || link.to.topic.key === key ? .94 : .56),
    }))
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
        const a = points[i-1], c = points[i], b = points[i+1]
        path.arcTo(c.x, c.y, b.x, b.y, Math.min(10, (Math.abs(c.x-a.x)+Math.abs(c.y-a.y))/2, (Math.abs(b.x-c.x)+Math.abs(b.y-c.y))/2))
      }
      const prev = points.at(-2)
      const tip = linkTipOffset(end, prev)
      path.lineTo(tip.x, tip.y)
      appendInkArrow(tips, end, prev)
    }
    return groups
  }

  let inkColors: Record<string, string> | undefined
  const inkColor = (key: string) => (inkColors ??= {})[key] ||= getComputedStyle(viewport.value!).getPropertyValue('--ui-ink-' + key).trim()
  function paintLinkGroup(ctx: CanvasRenderingContext2D, style: LineStyle, path: Path2D, tips: Path2D, emphasized = false, weight = 1.15) {
    ctx.strokeStyle = ctx.fillStyle = inkColor(style + (emphasized ? '-active' : ''))
    ctx.lineWidth = weight
    ctx.setLineDash(style === 'pending' ? pendingLinkDash : [])
    ctx.stroke(path)
    ctx.fill(tips)
  }

  function paintLinkPaths(ctx: CanvasRenderingContext2D, groups: ReturnType<typeof linkPaths>, emphasized = false) {
    if (!groups.size) return
    const layerOpacity = ctx.globalAlpha
    for (const { style, opacity, path, tips } of groups.values()) {
      ctx.globalAlpha = layerOpacity*opacity
      paintLinkGroup(ctx, style, path, tips, emphasized, emphasized ? (opacity < .75 ? 1.25 : 1.45) : 1.15)
    }
    ctx.globalAlpha = layerOpacity
    ctx.setLineDash([])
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
    if (anchored) {
      const target = selector ? el.querySelector<HTMLElement>(selector) : null
      if (target) { target.focus({ preventScroll: true }); return target }
      if (selector) el.focus({ preventScroll: true })
      return
    }
    readCamera()
    const before = camera.value, { width: vw, height: vh } = before, scale = zoom.value, box = cardBox(node)
    const x = box.x*scale + origin.value.x, y = node.y*scale + origin.value.y, w = box.width*scale, h = node.height*scale
    const maxLeft = el.scrollWidth - vw
    let { left, top } = before
    if (center && node.rank < 0) left = Math.min(origin.value.x, maxLeft/2)
    else if (center || (!node.progress && (x < left+padding || x+w > left+vw-padding))) left = w+2*padding > vw ? x-padding : x+(w-vw)/2
    if (center || y < top+padding || y+h > top+vh-padding) top = y+(h-vh)/2
    left = Math.max(0, Math.min(left, maxLeft))
    if (w) {
      const view = el.getBoundingClientRect(), card = { x: view.left+x-left, width: w }
      top = Math.min(top, y - Math.max(...controls.toolbars().map(tb => canvasTopInset(card, tb?.getBoundingClientRect(), padding, view.top))))
    }
    top = Math.max(0, Math.min(top, el.scrollHeight - vh))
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

  const cancelQueuedZoom = () => (zoomRequest = undefined, ++zoomRevision)
  const setZoom = (value: number) => {
    cancelQueuedZoom()
    return loadGestures().then(g => g?.applyZoom(g.clampRoundedZoom(value)))
  }
  async function fit() {
    const el = viewport.value
    if (!el) return
    const before = scope.value, rev = cancelQueuedZoom(), tools = await import('./canvasFit').catch(() => undefined)
    if (!tools || rev !== zoomRevision || viewport.value !== el || scope.value !== before) return
    zoomFocus = undefined; foldViewport.value?.reset()
    await tools.fitViewport(el, { scene, selected, editor, zoom, setZoom, reveal, readCamera, scrolled }, focusedCardKey())
  }
  function queueZoom(delta: number, x: number, y: number) {
    if (!delta || !Number.isFinite(delta) || !gestures) return
    zoomRevision++
    const cur = zoomRequest?.value ?? zoom.value, value = gestures.nextZoomValue(cur, delta)
    if (value !== cur) { controls.navigate(); zoomRequest = { value, point: { x, y } }; schedule() }
  }
  function wheel(event: WheelEvent) {
    if (gestures) { gestures.wheel(event); return }
    if (event.ctrlKey || event.metaKey) event.preventDefault()
    void loadGestures().then(g => g?.wheel(event))
  }
  function magnification(event: Event) {
    if (gestures) gestures.magnification(event)
    else void loadGestures().then(g => g?.magnification(event))
  }
  function begin(event: PointerEvent) { gestures?.begin(event) }
  function pan(event: PointerEvent) { gestures?.pan(event) }
  function finish() { gestures?.finish() }
  function wasDrag() { return gestures?.wasDrag() ?? false }

  function holdPosition(from: string, key = from) {
    const node = scene.value.nodes.get(from)
    if (!node || !viewport.value) return
    readCamera()
    foldViewport.value?.hold(key, coordinates(node), origin.value, node.height)
  }

  function lodHitTest(clientX: number, clientY: number) {
    const el = viewport.value
    if (!el || !lodMod) return undefined
    const rect = el.getBoundingClientRect()
    const point = {
      x: (clientX - rect.left + el.scrollLeft - origin.value.x) / zoom.value,
      y: (clientY - rect.top + el.scrollTop - origin.value.y) / zoom.value,
    }
    return lodMod.hitTestLodNode(scene.value, point)
  }

  watch(scene, (next, previous) => {
    if (pendingPosition || !viewport.value || !foldViewport.value || foldViewport.value.holding()) return
    if (previous.root.topic.key !== next.root.topic.key) return
    if ((next.foldedTasks?.size ?? 0) <= (previous.foldedTasks?.size ?? 0)) return
    readCamera()
    foldViewport.value.hold(previous.root.topic.key, previous.root, originFor(previous))
  })
  watch(scene, (next, previous) => {
    if (pendingPosition) { finishMotion(); return }
    const sameRoot = previous.root.topic.key === next.root.topic.key, el = viewport.value, held = foldViewport.value?.commit(el)
    const duration = scope.value || next.layout !== previous.layout ? layoutDurations[motion()] : 0
    const widthChanged = previous.layout === next.layout && previous.cardWidth !== next.cardWidth
    if (animator) {
      animator.runSceneMotion(previous, next, held, sameRoot, widthChanged, duration, el, {
        camera, bounds, zoom, poses, faded, ghosts, originFor, readCamera, clearLinkPulse, finishMotion,
        transition: () => transition, setTransition: t => { transition = t },
      }, motionLimit, linkInView)
    } else { finishMotion(); if (held) readCamera() }
    if (!sameRoot) void reveal(next.root.topic.key, undefined, true)
    schedule()
  }, { flush: 'post' })
  watch(theme, () => {
    inkColors = lodPalette = retainedInk = undefined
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
    hoverPulse.value = flowStart.value = undefined
  }
  function playLinks() {
    if (!animator) return
    lastPulse = animator.tryPulseLinks(
      Boolean(viewport.value && !document.hidden && !dragging.value && !controls.dragSource() && motion() === 'expressive' && trace.value.links.length),
      performance.now(), lastPulse, pulseInterval, hoverPulse, schedule,
    )
  }
  function celebrateTopic(key: string) {
    if (motion() !== 'expressive') return
    if (animator) animator.celebrateCard(viewport.value, key)
    else void prepareMotion()?.then(() => animator?.celebrateCard(viewport.value, key))
  }
  watch([selected, controls.hover, canFlow], ([sel, hovered], [prevSel, previous]) => {
    if (hovered && hovered === previous && sel === prevSel && !canFlow.value) return
    if (hovered !== previous) {
      clearTimeout(pulseTimer)
      hoverPulse.value = undefined
      if (hovered) {
        flowStart.value = undefined
        if (motion() === 'expressive') pulseTimer = setTimeout(playLinks, pulseDwell)
      }
    }
    if (sel !== prevSel) {
      clearLinkPulse()
      if (canFlow.value && !document.hidden && !transition && animator) lastPulse = flowStart.value = performance.now()
    }
    schedule()
  }, { flush: 'post' })
  watch(controls.dragPreview, schedule, { flush: 'post' })

  let cameraEvents: AbortController | undefined
  onMounted(async () => {
    const el = viewport.value
    if (!el) return
    void prepareMotion()
    void loadGestures()
    watchDpr()
    readCamera()
    observer = new ResizeObserver(() => {
      schedule()
      if (editor.value && document.activeElement?.hasAttribute('data-topic-editor')) void reveal(editor.value)
      else if (controls.inspecting()) void reveal(selected.value)
    })
    observer.observe(el)
    const { signal } = cameraEvents = new AbortController()
    const on = (t: EventTarget, ev: string, fn: EventListener, passive?: boolean) => t.addEventListener(ev, fn, { signal, ...(passive !== undefined && { passive }) })
    on(el, 'wheel', wheel as EventListener, false)
    on(el, 'scroll', scrolled, true)
    on(el, 'pointerdown', begin as EventListener)
    on(el, 'pointermove', pan as EventListener)
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) on(el, name, finish)
    on(window, 'parallel:canvas-zoom', magnification)
    for (const name of ['blur', 'pagehide', 'parallel:checkpoint']) on(window, name, checkpointPosition)
    on(document, 'visibilitychange', () => { if (document.hidden) checkpointPosition() })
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
    dprCleanup?.()
    cancelAnimationFrame(frame)
    dropTools?.releaseInkOverlay(canvas.value)
  })
  return { viewport, canvas, visible, viewportX, viewportY, viewportWidth, bounds, dragging, zoom, origin, extent, poses, ghosts, faded,
    pulseStart, flowing: computed(() => flowStart.value !== undefined), coordinates, cardBox, schedule, movingLinks,
    ghostLayer: () => animator?.default,
    tracedNodes: computed(() => trace.value.nodes), playLinks, celebrateTopic, prepareDrop, dropTools: () => dropTools,
    frame: camera, panTo: (left: number, top: number) => {
      controls.navigate()
      viewport.value?.scrollTo(left, top)
    },
    reveal, fit, setZoom, wasDrag, capturePosition, restorePosition, holdPosition, prepareFold, lodHitTest }
}
