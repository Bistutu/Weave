<script lang="ts">
import { message } from './api'

export function measureMarkAnchor(view: HTMLElement | undefined, anchor: Element) {
  if (!view || !anchor.isConnected) return
  return { view: view.getBoundingClientRect(), bounds: anchor.getBoundingClientRect() }
}

export async function openMarkPopover(
  key: string,
  target: Element | Event,
  ctx: {
    active: { value: string }
    selectedKeys: { value: ReadonlySet<string> | undefined }
    diagramKey: { value: string }
    busy: { value: boolean }
    inline: { value: unknown }
    viewport: { value: HTMLElement | undefined }
    error: { value: string }
    camera: { reveal: (key: string) => Promise<unknown> }
    choose: (key: string, focus?: boolean, keepSelection?: boolean) => void
    closeMenu: () => void
  },
  markAnchor: { value: ReturnType<typeof measureMarkAnchor> },
  nextRequest: () => number,
  getRequest: () => number,
  invalidateInlineOpening: () => void,
  closeActions: () => void,
) {
  const anchor = target instanceof Element ? target : target.currentTarget as Element
  invalidateInlineOpening()
  if (markAnchor.value && key === ctx.active.value) { closeActions(); return }
  const select = key !== ctx.active.value || Boolean(ctx.selectedKeys.value && !ctx.selectedKeys.value.has(key))
  if (select) ctx.choose(key, false, ctx.selectedKeys.value?.has(key))
  else ctx.closeMenu()
  const request = nextRequest(), scope = ctx.diagramKey.value
  const current = () => request === getRequest() && key === ctx.active.value && scope === ctx.diagramKey.value && !ctx.busy.value && !ctx.inline.value
  try {
    if (select) await ctx.camera.reveal(key)
    if (!current()) return
    markAnchor.value = measureMarkAnchor(ctx.viewport.value, anchor)
  } catch (e) { if (current()) ctx.error.value = message(e) }
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { priorities, priorityLabels } from './model'
import type { Priority, Task } from './model'
import type { TaskMarks } from './taskUndo'
import { markerGroups, maxTaskMarkers, normalizeMarker, quickMarkers, toggleMarker } from './taskMarks'
import { prefersReducedMotion, trapFocusKeydown } from './focusTrap'
import { t } from './locale'

const props = defineProps<{
  anchor: { view: DOMRectReadOnly; bounds: DOMRectReadOnly }
  task: Task
  changing: boolean
}>()
const emit = defineEmits<{
  close: []
  marks: [task: Task, marks: TaskMarks]
}>()

const visible = ref(true)
let closing = false
const panel = ref<HTMLElement>()
const expanded = ref(false)
const customInput = ref('')
const events = new AbortController()
const activeMarkers = computed(() => props.task.markers ?? [])
const markerSet = computed(() => new Set(activeMarkers.value))
const atLimit = computed(() => activeMarkers.value.length >= maxTaskMarkers)
const canAddCustom = computed(() => {
  const normalized = normalizeMarker(customInput.value)
  return Boolean(normalized && !props.changing && (markerSet.value.has(normalized) || !atLimit.value))
})

function requestClose() {
  if (closing) return
  closing = true
  if (prefersReducedMotion()) emit('close')
  else visible.value = false
}

function onPopoverBeforeLeave(el: Element) {
  el.setAttribute('aria-hidden', 'true')
  el.setAttribute('inert', '')
}

function onPopoverAfterLeave() {
  if (closing) emit('close')
}

function placePopover(el?: HTMLElement) {
  const node = el ?? panel.value
  if (!node) return
  const { bounds } = props.anchor
  const width = node.offsetWidth
  const height = node.offsetHeight
  const vw = window.innerWidth
  const vh = window.innerHeight
  const left = bounds.left
  const below = bounds.bottom + 6
  const above = bounds.top - height - 6
  const openDown = below + height <= vh - 8
  const top = openDown ? below : above
  const clampedLeft = Math.max(8, Math.min(left, vw - width - 8))
  const clampedTop = Math.max(8, Math.min(top, vh - height - 8))
  node.style.left = clampedLeft + 'px'
  node.style.top = clampedTop + 'px'
  const originX = Math.max(12, Math.min(width - 12, bounds.left + bounds.width / 2 - clampedLeft))
  node.style.transformOrigin = `${Math.round(originX)}px ${openDown ? 'top' : 'bottom'}`
  node.style.setProperty('--menu-enter-y', openDown ? '-4px' : '4px')
}

function onPopoverEnter(el: Element) {
  const node = el as HTMLElement
  placePopover(node)
  node.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    requestClose()
    return
  }
  trapFocusKeydown(event, panel.value)
}

onMounted(() => {
  if (panel.value && !panel.value.style.left) {
    placePopover()
    panel.value.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  }
  const opt = { signal: events.signal }
  window.addEventListener('pointerdown', (event: PointerEvent) => {
    const target = event.target
    if (!(target instanceof Element)) return
    if (panel.value?.contains(target)) return
    if (target.closest('.mind-priority, .marker-chip, .marker-add')) return
    requestClose()
  }, { ...opt, capture: true })
  window.addEventListener('wheel', (event: WheelEvent) => {
    if (event.target instanceof Node && panel.value?.contains(event.target)) return
    requestClose()
  }, { ...opt, passive: true })
  window.addEventListener('resize', () => requestClose(), opt)
  window.addEventListener('blur', () => requestClose(), opt)
})
onBeforeUnmount(() => events.abort())
watch(expanded, () => { void nextTick(() => placePopover()) })
watch(() => props.anchor, () => {
  closing = false
  visible.value = true
  void nextTick(() => placePopover())
})

function pickPriority(priority: Priority) {
  if (props.changing || (props.task.priority ?? '') === priority) return
  emit('marks', props.task, { priority })
}

function pickMarker(emoji: string) {
  if (props.changing) return
  const next = toggleMarker(activeMarkers.value, emoji)
  if (next) emit('marks', props.task, { markers: next })
}

function submitCustom() {
  const normalized = normalizeMarker(customInput.value)
  if (!normalized || props.changing) return
  const next = toggleMarker(activeMarkers.value, normalized)
  if (!next) return
  customInput.value = ''
  emit('marks', props.task, { markers: next })
}
</script>

<template>
  <div class="ui-menu-host">
    <Teleport to="body">
      <Transition name="task-menu" appear @enter="onPopoverEnter" @before-leave="onPopoverBeforeLeave" @after-leave="onPopoverAfterLeave">
        <div v-if="visible" ref="panel" class="mark-popover" role="dialog" tabindex="-1" :aria-label="t('重要等级与表情标记')"
          @contextmenu.prevent @keydown="onKeydown">
          <div class="mark-quick-bar" role="group" :aria-label="t('快捷表情标记')">
            <button v-for="emoji in quickMarkers" :key="emoji" type="button" class="mark-emoji-btn"
              :aria-pressed="markerSet.has(emoji)" :disabled="changing || (!markerSet.has(emoji) && atLimit)"
              :aria-label="t('表情标记') + ' ' + emoji"
              :title="t('表情标记') + ' ' + emoji"
              @click="pickMarker(emoji)">{{ emoji }}</button>
            <button type="button" class="mark-expand-btn" :aria-expanded="expanded"
              :title="t(expanded ? '收起更多表情' : '更多表情')" :aria-label="t(expanded ? '收起更多表情' : '更多表情')"
              @click="expanded = !expanded">
              <Icon name="down" :size="13" :class="{ rotated: expanded }" />
            </button>
          </div>

          <div class="mark-priority-row" role="group" :aria-label="t('重要等级')">
            <span class="mark-section-label">{{ t('重要等级') }}</span>
            <div class="mark-priority-pills">
              <button type="button" class="mark-prio-btn" data-priority="none"
                :aria-pressed="!task.priority" :disabled="changing" @click="pickPriority('')">{{ t('无') }}</button>
              <button v-for="level in priorities" :key="level" type="button" class="mark-prio-btn"
                :data-priority="level" :aria-pressed="task.priority === level" :disabled="changing"
                @click="pickPriority(level)">{{ t(priorityLabels[level]) }}</button>
            </div>
          </div>

          <div v-if="expanded" class="mark-catalog">
            <div v-for="group in markerGroups" :key="group.label" class="mark-group">
              <span class="mark-group-label">{{ t(group.label) }}</span>
              <div class="mark-grid">
                <button v-for="emoji in group.items" :key="emoji" type="button" class="mark-emoji-btn"
                  :aria-pressed="markerSet.has(emoji)" :disabled="changing || (!markerSet.has(emoji) && atLimit)"
                  :aria-label="t('表情标记') + ' ' + emoji"
                  :title="t('表情标记') + ' ' + emoji"
                  @click="pickMarker(emoji)">{{ emoji }}</button>
              </div>
            </div>
            <form class="mark-custom-form" @submit.prevent="submitCustom">
              <input v-model="customInput" type="text" maxlength="16" :aria-label="t('自定义表情')"
                :placeholder="t('输入或粘贴自定义表情…')" :disabled="changing">
              <button type="submit" class="button quiet" :disabled="!canAddCustom">{{ t('添加') }}</button>
            </form>
            <p v-if="atLimit" class="mark-limit-hint" role="status">{{ t('已达上限（{max} 个），点击已选表情可移除', { max: maxTaskMarkers }) }}</p>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style>
.mark-popover {
  position: fixed;
  z-index: 40;
  width: min(286px, calc(100vw - 16px));
  max-height: calc(100dvh - 16px);
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--ui-scrollbar) transparent;
  padding: 6px;
  border: 0;
  border-radius: var(--ui-radius-lg);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-menu);
  transform-origin: top left;
  outline: 2px solid transparent;
  display: grid;
  gap: 8px;
}
.mark-popover.task-menu-enter-active {
  transition: opacity var(--popover-enter-time) var(--motion-ease), transform var(--popover-enter-time) var(--motion-ease);
}
.mark-popover.task-menu-leave-active {
  transition: opacity var(--popover-exit-time) var(--motion-ease), transform var(--popover-exit-time) var(--motion-ease);
  pointer-events: none;
}
.mark-popover.task-menu-enter-from,
.mark-popover.task-menu-leave-to {
  opacity: 0;
  transform: translate3d(0, var(--menu-enter-y, -4px), 0) scale(.97);
}
.mark-quick-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 2px;
}
.mark-emoji-btn, .mark-expand-btn {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--ui-radius-sm);
  background: transparent;
  font-size: 15px;
  line-height: 1;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.mark-emoji-btn:hover:not(:disabled), .mark-expand-btn:hover:not(:disabled) {
  background: var(--ui-hover);
}
.mark-emoji-btn:active:not(:disabled), .mark-expand-btn:active:not(:disabled) { transform: scale(.96); }
.mark-emoji-btn[aria-pressed="true"] {
  background: var(--ui-selection);
  border-color: var(--ui-brand);
  border-color: color-mix(in srgb, var(--ui-brand) 36%, transparent);
}
.mark-emoji-btn:disabled { opacity: .42; cursor: not-allowed; }
.mark-expand-btn { color: var(--ui-muted); margin-inline-start: auto; }
.mark-expand-btn svg { transition: transform var(--status-time) var(--motion-ease); }
.mark-expand-btn svg.rotated { transform: rotate(180deg); }
.mark-priority-row {
  display: grid;
  gap: 5px;
  padding-top: 7px;
  border-top: 1px solid var(--ui-line-subtle);
}
.mark-section-label, .mark-group-label {
  color: var(--ui-muted);
  font-size: 11px;
  font-weight: 600;
}
.mark-priority-pills {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 4px;
}
.mark-prio-btn {
  min-height: 26px;
  padding: 2px 4px;
  border: 1px solid transparent;
  border-radius: var(--ui-radius-sm);
  background: var(--ui-control);
  color: var(--ui-muted);
  font-size: 11.5px;
  font-weight: 600;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.mark-prio-btn:hover:not(:disabled) { background: var(--ui-hover); color: var(--ui-ink); }
.mark-prio-btn:active:not(:disabled) { transform: scale(.96); }
.mark-prio-btn[data-priority="urgent"] { color: var(--ui-prio-urgent); background: var(--ui-prio-urgent-bg); }
.mark-prio-btn[data-priority="high"] { color: var(--ui-prio-high); background: var(--ui-prio-high-bg); }
.mark-prio-btn[data-priority="medium"] { color: var(--ui-prio-medium); background: var(--ui-prio-medium-bg); }
.mark-prio-btn[data-priority="low"] { color: var(--ui-prio-low); background: var(--ui-prio-low-bg); }
.mark-prio-btn[aria-pressed="true"] {
  border-color: currentColor;
  font-weight: 600;
}
.mark-prio-btn[data-priority="none"][aria-pressed="true"] {
  background: var(--ui-selection);
  color: var(--ui-brand);
  border-color: var(--ui-brand);
  border-color: color-mix(in srgb, var(--ui-brand) 42%, transparent);
}
.mark-catalog {
  display: grid;
  gap: 8px;
  padding-top: 7px;
  border-top: 1px solid var(--ui-line-subtle);
}
.mark-group { display: grid; gap: 4px; }
.mark-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 3px;
}
.mark-grid .mark-emoji-btn { width: 100%; height: 28px; }
.mark-custom-form {
  display: flex;
  gap: 5px;
  align-items: center;
}
.mark-custom-form input {
  flex: 1;
  min-width: 0;
  height: 29px;
  padding: 0 8px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-sm);
  background-color: var(--ui-control);
  color: var(--ui-ink);
  font-size: 12px;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), box-shadow var(--micro-time) var(--motion-ease);
}
.mark-custom-form input:focus {
  outline: 2px solid transparent;
  border-color: var(--ui-focus);
  background-color: var(--ui-paper);
  box-shadow: var(--ui-focus-ring);
}
.mark-custom-form .button { min-height: 29px; padding: 0 9px; border-radius: var(--ui-radius-sm); font-size: 12px; flex: none; }
.mark-limit-hint { margin: 0; color: var(--ui-muted); font-size: 11px; text-wrap: pretty; }
[data-motion="reduced"] .mark-popover,
[data-motion="reduced"] .mark-emoji-btn,
[data-motion="reduced"] .mark-expand-btn,
[data-motion="reduced"] .mark-expand-btn svg,
[data-motion="reduced"] .mark-prio-btn {
  animation: none;
  transition: none;
}
[data-motion="reduced"] .mark-emoji-btn:active:not(:disabled),
[data-motion="reduced"] .mark-expand-btn:active:not(:disabled),
[data-motion="reduced"] .mark-prio-btn:active:not(:disabled) {
  transform: none;
}
@media (max-width: 760px) {
  .mark-custom-form input { font-size: 16px; }
}
</style>
