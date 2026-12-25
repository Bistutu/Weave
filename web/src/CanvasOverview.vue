<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import type { Point } from './layout'
import type { ProjectColor } from './model'
import type { MindScene } from './outline'
import type { CameraFrame } from './useMindCamera'
import { overviewDragTop, overviewMarkAt, overviewSize as diagram, projectOverview } from './overviewGeometry'
import { isComposing } from './shortcuts'
import { t } from './locale'

const props = defineProps<{ scene: MindScene; frame: CameraFrame; origin: Point; zoom: number; extent: { width: number; height: number }; theme?: 'light' | 'dark' }>()
const emit = defineEmits<{ pan: [left: number, top: number]; close: [] }>()
const surface = ref<HTMLElement>()
const canvas = ref<HTMLCanvasElement>()
const viewfinder = ref<HTMLElement>()
const dragging = ref(false)
const overviewOrigin: Point = { x: 0, y: 0 }
const sceneWidth = computed(() => Math.max(1, props.scene.width))
const sceneHeight = computed(() => Math.max(1, props.scene.height))
const origin = computed<Point>(previous => {
  const next = props.origin
  return previous?.x === next.x && previous.y === next.y ? previous : next
})
// Project strictly in scene space so pinch-zoom and scrolling only move the CSS viewport marker (zero O(N+E) work per zoom frame).
const projection = computed(() => projectOverview(props.scene, overviewOrigin, 1, { width: sceneWidth.value, height: sceneHeight.value }))
const minimumMarker = 4
const surfaceSize = ref({ width: 184, height: 184 * diagram.height / diagram.width })
const percent = (value: number, extent: number) => 100 * value / extent + '%'
const marker = computed(() => {
  const { left, top, width: viewWidth, height: viewHeight } = props.frame
  const zoom = props.zoom || 1
  const ox = origin.value.x
  const oy = origin.value.y
  const sLeft = Math.max(0, (left - ox) / zoom)
  const sTop = Math.max(0, (top - oy) / zoom)
  const sWidth = viewWidth / zoom
  const sHeight = viewHeight / zoom
  const y = projection.value.y
  const topEdge = y(sTop)
  const { width: sw, height: sh } = surfaceSize.value
  const tx = Math.min(sLeft / sceneWidth.value * sw, Math.max(0, sw - minimumMarker))
  const ty = Math.min(topEdge / diagram.height * sh, Math.max(0, sh - minimumMarker))
  return {
    '--overview-minimum': minimumMarker + 'px',
    transform: `translate3d(${tx}px, ${ty}px, 0)`,
    width: percent(sWidth, sceneWidth.value), height: percent(Math.max(0, y(sTop + sHeight) - topEdge), diagram.height),
  }
})
const projectColors: readonly ProjectColor[] = ['violet', 'blue', 'amber', 'green', 'rose', 'slate']
const paletteCache: Partial<Record<'light' | 'dark', Record<ProjectColor, string>>> = {}
const linkInkCache: Partial<Record<'light' | 'dark', string>> = {}
let dprCleanup: (() => void) | undefined
let sizeObserver: ResizeObserver | undefined

function readProjectPalette(host: HTMLElement, themeKey: 'light' | 'dark'): Record<ProjectColor, string> {
  const cached = paletteCache[themeKey]
  if (cached) return cached
  const styles = getComputedStyle(host)
  const fallback = styles.getPropertyValue('--ui-brand').trim() || styles.getPropertyValue('--ui-muted').trim()
  const palette = {} as Record<ProjectColor, string>
  const probe = host.ownerDocument.createElement('span')
  probe.style.display = 'none'
  host.appendChild(probe)
  for (const color of projectColors) {
    probe.dataset.color = color
    palette[color] = getComputedStyle(probe).getPropertyValue('--project-dot').trim() || fallback
  }
  probe.remove()
  return paletteCache[themeKey] = palette
}

function draw() {
  const ink = canvas.value
  const host = surface.value
  if (!ink || !host) return
  const density = Math.min(2, window.devicePixelRatio || 1)
  ink.width = Math.round(diagram.width * density)
  ink.height = Math.round(diagram.height * density)
  const context = ink.getContext('2d')
  if (!context) return
  context.scale(ink.width / diagram.width, ink.height / diagram.height)
  const { x, y, marks, linkable } = projection.value
  const themeKey = props.theme === 'dark' ? 'dark' : 'light'
  const palette = readProjectPalette(host, themeKey)
  if (linkable.size) {
    const styles = getComputedStyle(ink)
    context.strokeStyle = linkInkCache[themeKey] ||= styles.getPropertyValue('--ui-ink-hierarchy').trim() || styles.getPropertyValue('--ui-line').trim()
    context.globalAlpha = .42
    context.lineWidth = .7
    context.beginPath()
    for (const { from, to, points } of props.scene.links) {
      const first = points[0]
      if (!first || !linkable.has(from.topic.key) || !linkable.has(to.topic.key)) continue
      context.moveTo(x(first.x), y(first.y))
      for (let i = 1; i < points.length; i++) context.lineTo(x(points[i].x), y(points[i].y))
    }
    context.stroke()
  }
  // Batch rects by (color, alpha) to avoid thousands of fillStyle/globalAlpha switches
  const fillBuckets = new Map<string, [number, number, number, number][]>()
  const strokeBuckets = new Map<string, [number, number, number, number][]>()
  for (let i = 0; i < marks.length; i++) {
    const m = marks[i]
    const outline = m.width > 3 && m.height > 3
    const alpha = m.center ? (outline ? .27 : .55) : .43
    const fKey = m.color + '|' + alpha
    const fb = fillBuckets.get(fKey)
    if (fb) fb.push([m.x, m.y, m.width, m.height])
    else fillBuckets.set(fKey, [[m.x, m.y, m.width, m.height]])
    if (outline) {
      const sAlpha = m.center ? .78 : .64
      const sKey = m.color + '|' + sAlpha
      const sb = strokeBuckets.get(sKey)
      if (sb) sb.push([m.x + .35, m.y + .35, m.width - .7, m.height - .7])
      else strokeBuckets.set(sKey, [[m.x + .35, m.y + .35, m.width - .7, m.height - .7]])
    }
  }
  for (const [key, rects] of fillBuckets) {
    const sep = key.indexOf('|')
    context.fillStyle = palette[key.slice(0, sep) as ProjectColor]
    context.globalAlpha = Number(key.slice(sep + 1))
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i]
      context.fillRect(r[0], r[1], r[2], r[3])
    }
  }
  context.lineWidth = .7
  for (const [key, rects] of strokeBuckets) {
    const sep = key.indexOf('|')
    context.strokeStyle = palette[key.slice(0, sep) as ProjectColor]
    context.globalAlpha = Number(key.slice(sep + 1))
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i]
      context.strokeRect(r[0], r[1], r[2], r[3])
    }
  }
}
function watchDpr() {
  dprCleanup?.()
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
  const dpr = window.devicePixelRatio || 1
  const media = window.matchMedia(`(resolution: ${dpr}dppx)`)
  const onChange = () => {
    draw()
    watchDpr()
  }
  media.addEventListener?.('change', onChange, { once: true })
  dprCleanup = () => media.removeEventListener?.('change', onChange)
}
watch(() => props.theme, () => {
  delete paletteCache.light; delete paletteCache.dark
  delete linkInkCache.light; delete linkInkCache.dark
})
// Drawing depends only on scene geometry and theme. Scrolling and zooming only move the viewport marker.
watch([projection, () => props.theme], draw, { flush: 'post' })

let gesture: { id: number; offsetX: number; grip: number; top: number; start: Point; grabbed: boolean; moved: boolean } | undefined
let scheduled = 0
let pointer: Point | undefined
const clientPoint = (event: PointerEvent) => ({ x: event.clientX, y: event.clientY })
function point(at: Point, rect: DOMRect) {
  return { x: (at.x - rect.left) * diagram.width / rect.width, y: (at.y - rect.top) * diagram.height / rect.height }
}
function flush() {
  scheduled = 0
  const at = pointer
  pointer = undefined
  if (!at || !gesture || !surface.value) return
  const rect = surface.value.getBoundingClientRect()
  const { x, y } = point(at, rect)
  const zoom = props.zoom || 1
  const ox = origin.value.x
  const oy = origin.value.y
  const left = ox + x * sceneWidth.value / diagram.width * zoom - gesture.offsetX
  const sTop = gesture.grabbed && at.y === gesture.start.y
    ? (gesture.top - oy) / zoom
    : overviewDragTop(y, gesture.grip, props.frame.height / zoom, sceneHeight.value, minimumMarker * diagram.height / rect.height, projection.value.y)
  emit('pan', left, oy + sTop * zoom)
}
function move(event: PointerEvent) {
  if (gesture?.id !== event.pointerId) return
  if (!gesture.moved && Math.hypot(event.clientX - gesture.start.x, event.clientY - gesture.start.y) < 3) return
  gesture.moved = true
  dragging.value = true
  pointer = clientPoint(event)
  if (!scheduled) scheduled = requestAnimationFrame(flush)
}
function begin(event: PointerEvent) {
  if (event.button !== 0 || gesture || !surface.value) return
  event.preventDefault()
  const start = clientPoint(event)
  const at = point(start, surface.value.getBoundingClientRect())
  const { left, top, width: viewWidth } = props.frame
  const zoom = props.zoom || 1
  // Use the displayed frame so its minimum-size edge remains draggable on tall canvases.
  const box = viewfinder.value?.getBoundingClientRect()
  const inView = !!box && event.clientX >= box.left && event.clientX <= box.right &&
    event.clientY >= box.top && event.clientY <= box.bottom
  gesture = { id: event.pointerId, start, top, grabbed: inView, moved: false,
    offsetX: inView ? origin.value.x + at.x * sceneWidth.value / diagram.width * zoom - left : viewWidth / 2,
    grip: inView ? (start.y - box.top) / box.height : .5 }
  surface.value.focus({ preventScroll: true })
  surface.value.setPointerCapture(event.pointerId)
}
function finish(event: PointerEvent) {
  if (gesture?.id !== event.pointerId) return
  if (event.type === 'pointerup') {
    move(event)
    if (!gesture.moved && surface.value) {
      const at = point(clientPoint(event), surface.value.getBoundingClientRect())
      const mark = overviewMarkAt(projection.value.marks, at)?.center
      if (mark || !gesture.grabbed) {
        const sceneCenter = mark ?? projection.value.world(at)
        const zoom = props.zoom || 1
        emit('pan', origin.value.x + sceneCenter.x * zoom - props.frame.width / 2, origin.value.y + sceneCenter.y * zoom - props.frame.height / 2)
      }
    }
  } else pointer = undefined
  cancelAnimationFrame(scheduled)
  flush()
  gesture = undefined
  dragging.value = false
}

const arrows: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
}
function onPanelKeydown(event: KeyboardEvent) {
  if (isComposing(event)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  } else if (event.key.toLowerCase() === 'm' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.repeat) {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  }
}
function useArrows(event: KeyboardEvent) {
  if (isComposing(event)) return
  const delta = arrows[event.key]
  if (!delta || event.metaKey || event.ctrlKey || event.altKey) return
  event.preventDefault()
  const { left, top, width, height } = props.frame
  emit('pan', left + delta.x * width / 2, top + delta.y * height / 2)
}

onMounted(() => {
  const el = surface.value
  if (el) {
    if (el.clientWidth > 0) {
      surfaceSize.value = { width: el.clientWidth, height: el.clientHeight || el.clientWidth * diagram.height / diagram.width }
    }
    if (typeof ResizeObserver === 'function') {
      sizeObserver = new ResizeObserver(entries => {
        const box = entries[0]?.contentRect
        if (box && box.width > 0 && box.height > 0) surfaceSize.value = { width: box.width, height: box.height }
      })
      sizeObserver.observe(el)
    }
  }
  draw()
  watchDpr()
  surface.value?.focus({ preventScroll: true })
})
onBeforeUnmount(() => {
  sizeObserver?.disconnect()
  sizeObserver = undefined
  dprCleanup?.()
  dprCleanup = undefined
  cancelAnimationFrame(scheduled)
})
</script>

<template>
  <section class="canvas-overview" :aria-label="t('小地图')" @keydown="onPanelKeydown">
    <div ref="surface" class="overview-surface" :class="{ dragging }" tabindex="0" role="group" :aria-label="t('小地图导航')"
      @keydown="useArrows" @pointerdown="begin" @pointermove="move" @pointerup="finish"
      @pointercancel="finish" @lostpointercapture="finish">
      <canvas ref="canvas" aria-hidden="true"></canvas>
      <div ref="viewfinder" class="overview-viewport" :style="marker" aria-hidden="true"></div>
    </div>
    <button type="button" class="icon-button overview-close" :aria-label="t('关闭小地图')" :title="t('关闭小地图') + ' · M'"
      @click="emit('close')"><Icon name="close" :size="12" /></button>
  </section>
</template>

<style>
.canvas-overview {
  position: absolute;
  z-index: 3;
  left: 15px;
  bottom: 15px;
  width: min(196px, calc(100% - 30px));
  padding: 6px;
  border: 0;
  border-radius: var(--ui-radius-panel);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-float);
  transform-origin: bottom left;
}
.overview-surface {
  position: relative;
  overflow: hidden;
  width: 100%;
  aspect-ratio: 192 / 116;
  border-radius: var(--ui-radius-control);
  background: var(--ui-control);
  cursor: grab;
  touch-action: none;
  user-select: none;
}
.overview-surface.dragging { cursor: grabbing; }
.overview-close {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 24px;
  height: 24px;
  border-radius: var(--ui-radius-sm);
  background: var(--ui-glass-paper);
  color: var(--ui-muted);
  opacity: .72;
  transition: opacity var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.overview-close:focus-visible { opacity: 1; }
@media (hover: hover) and (pointer: fine) {
  .canvas-overview:hover .overview-close { opacity: 1; }
  .overview-close:hover { background: var(--ui-hover); color: var(--ui-ink); }
}
@media (hover: none) { .overview-close { opacity: 1; } }
.overview-surface:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: 2px; }
.overview-surface canvas { width: 100%; height: 100%; display: block; }
.overview-viewport {
  position: absolute;
  top: 0;
  left: 0;
  min-width: var(--overview-minimum);
  min-height: var(--overview-minimum);
  border: 1px solid var(--ui-focus);
  border-radius: var(--ui-radius-xs);
  background: var(--ui-overview-frame);
  pointer-events: none;
  will-change: transform;
}
.overview-panel-enter-active {
  transition: opacity var(--popover-enter-time) var(--motion-ease), transform var(--popover-enter-time) var(--motion-ease);
}
.overview-panel-leave-active {
  transition: opacity var(--popover-exit-time) var(--motion-ease), transform var(--popover-exit-time) var(--motion-ease);
  pointer-events: none;
}
.overview-panel-enter-from, .overview-panel-leave-to { opacity: 0; transform: translateY(6px) scale(.97); }
[data-motion="reduced"] .overview-panel-enter-active, [data-motion="reduced"] .overview-panel-leave-active { transition: none; }
@media (max-width: 600px) { .canvas-overview { width: min(150px, calc(100% - 30px)); } }
</style>
