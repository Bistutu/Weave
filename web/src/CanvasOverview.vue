<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import type { Point } from './layout'
import type { ProjectColor } from './model'
import type { MindScene } from './outline'
import type { CameraFrame } from './useMindCamera'
import { overviewDragTop, overviewMarkAt, overviewSize as diagram, projectOverview } from './overviewGeometry'
import { t } from './locale'

const props = defineProps<{ scene: MindScene; frame: CameraFrame; origin: Point; zoom: number; extent: { width: number; height: number }; theme?: 'light' | 'dark' }>()
const emit = defineEmits<{ pan: [left: number, top: number]; close: [] }>()
const surface = ref<HTMLElement>()
const canvas = ref<HTMLCanvasElement>()
const viewfinder = ref<HTMLElement>()
const dragging = ref(false)
const width = computed(() => Math.max(1, props.frame.width, props.extent.width))
const height = computed(() => Math.max(1, props.frame.height, props.extent.height))
const origin = computed<Point>(previous => {
  const next = props.origin
  return previous?.x === next.x && previous.y === next.y ? previous : next
})
const projection = computed(() => projectOverview(props.scene, origin.value, props.zoom, { width: width.value, height: height.value }))
const minimumMarker = 4
const percent = (value: number, extent: number) => 100 * value / extent + '%'
const marker = computed(() => {
  const { left, top, width: viewWidth, height: viewHeight } = props.frame
  const y = projection.value.y
  const topEdge = y(top)
  return {
    '--overview-minimum': minimumMarker + 'px',
    '--overview-x': percent(left, width.value), '--overview-y': percent(topEdge, diagram.height),
    width: percent(viewWidth, width.value), height: percent(y(top + viewHeight) - topEdge, diagram.height),
  }
})
const projectInk: Record<'light' | 'dark', Record<ProjectColor, string>> = {
  light: { violet: '#8c75c2', blue: '#5a81bf', amber: '#bd8553', green: '#5d9a76', rose: '#bd7391', slate: '#7b8e9b' },
  dark: { violet: '#a38ad6', blue: '#6c9ce0', amber: '#d0945c', green: '#62b588', rose: '#ce7f9d', slate: '#8698ab' },
}
function draw() {
  const ink = canvas.value
  if (!ink) return
  const density = Math.min(2, window.devicePixelRatio || 1)
  ink.width = Math.round(diagram.width * density)
  ink.height = Math.round(diagram.height * density)
  const context = ink.getContext('2d')
  if (!context) return
  context.scale(ink.width / diagram.width, ink.height / diagram.height)
  const { x, y, marks, linkable } = projection.value
  const { x: ox, y: oy } = origin.value
  const { zoom } = props
  const palette = projectInk[props.theme === 'dark' ? 'dark' : 'light']
  if (linkable.size) {
    context.strokeStyle = getComputedStyle(ink).getPropertyValue('--ui-ink-hierarchy').trim() || '#a8b7cc'
    context.globalAlpha = .42
    context.lineWidth = .7
    context.beginPath()
    for (const { from, to, points } of props.scene.links) {
      const first = points[0]
      if (!first || !linkable.has(from.topic.key) || !linkable.has(to.topic.key)) continue
      context.moveTo(x(ox + first.x * zoom), y(oy + first.y * zoom))
      for (let i = 1; i < points.length; i++) context.lineTo(x(ox + points[i].x * zoom), y(oy + points[i].y * zoom))
    }
    context.stroke()
  }
  for (const { x: left, y: top, width: w, height: h, color, center } of marks) {
    const outline = w > 3 && h > 3
    context.fillStyle = palette[color]
    context.globalAlpha = center ? (outline ? .27 : .55) : .43
    context.fillRect(left, top, w, h)
    if (outline) {
      context.globalAlpha = center ? .78 : .64
      context.strokeStyle = context.fillStyle
      context.lineWidth = .7
      context.strokeRect(left + .35, top + .35, w - .7, h - .7)
    }
  }
}
// Drawing depends on layout, size and theme. Scrolling only moves the viewport marker.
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
  const left = x * width.value / diagram.width - gesture.offsetX
  const top = gesture.grabbed && at.y === gesture.start.y ? gesture.top :
    overviewDragTop(y, gesture.grip, props.frame.height, height.value, minimumMarker * diagram.height / rect.height, projection.value.y)
  emit('pan', left, top)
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
  // Use the displayed frame so its minimum-size edge remains draggable on tall canvases.
  const box = viewfinder.value?.getBoundingClientRect()
  const inView = !!box && event.clientX >= box.left && event.clientX <= box.right &&
    event.clientY >= box.top && event.clientY <= box.bottom
  gesture = { id: event.pointerId, start, top, grabbed: inView, moved: false,
    offsetX: inView ? at.x * width.value / diagram.width - left : viewWidth / 2,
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
        const center = mark ?? projection.value.world(at)
        emit('pan', center.x - props.frame.width / 2, center.y - props.frame.height / 2)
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
function useArrows(event: KeyboardEvent) {
  const delta = arrows[event.key]
  if (!delta || event.metaKey || event.ctrlKey || event.altKey) return
  event.preventDefault()
  const { left, top, width, height } = props.frame
  emit('pan', left + delta.x * width / 2, top + delta.y * height / 2)
}

onMounted(() => {
  draw()
  surface.value?.focus({ preventScroll: true })
})
onBeforeUnmount(() => cancelAnimationFrame(scheduled))
</script>

<template>
  <section class="canvas-overview" :aria-label="t('小地图')" @keydown.esc.stop.prevent="emit('close')"
    @keydown.m.exact.stop.prevent="!$event.isComposing && !$event.repeat && emit('close')">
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
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-panel);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-menu);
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
  width: 22px;
  height: 22px;
  border-radius: var(--ui-radius-xs);
  background: color-mix(in srgb, var(--ui-paper) 90%, transparent);
  color: var(--ui-muted);
  opacity: .68;
  transition: opacity .14s ease, background-color .14s ease, color .14s ease;
}
.canvas-overview:hover .overview-close, .overview-close:focus-visible { opacity: 1; }
.overview-close:hover { background: var(--ui-hover); color: var(--ui-ink); }
@media (hover: none) { .overview-close { opacity: 1; } }
.canvas-overview:has(.overview-surface:focus-visible) { border-color: var(--ui-focus); }
.overview-surface:focus-visible { outline: none; }
.overview-surface canvas { width: 100%; height: 100%; display: block; }
.overview-viewport {
  position: absolute;
  left: min(var(--overview-x), calc(100% - var(--overview-minimum)));
  top: min(var(--overview-y), calc(100% - var(--overview-minimum)));
  min-width: var(--overview-minimum);
  min-height: var(--overview-minimum);
  border: 1px solid var(--ui-focus);
  border-radius: var(--ui-radius-xs);
  background: var(--ui-overview-frame);
  pointer-events: none;
}
.overview-panel-enter-active, .overview-panel-leave-active {
  transition: opacity var(--panel-enter-time) var(--motion-ease), transform var(--panel-enter-time) var(--motion-ease);
}
.overview-panel-leave-active { transition-duration: var(--panel-exit-time); }
.overview-panel-enter-from, .overview-panel-leave-to { opacity: 0; transform: translateY(6px); }
[data-motion="reduced"] .overview-panel-enter-active, [data-motion="reduced"] .overview-panel-leave-active { transition: none; }
@media (max-width: 600px) { .canvas-overview { width: min(150px, calc(100% - 30px)); } }
</style>
