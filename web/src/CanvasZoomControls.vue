<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { maximumCanvasZoom, minimumCanvasZoom } from './canvasZoom'
import { isComposing, shortcutLabel } from './shortcuts'
import { t } from './locale'

const props = defineProps<{ zoom: number; request?: { focus?: () => boolean }; overviewOpen?: boolean }>()
const emit = defineEmits<{ step: [number]; set: [number]; fit: []; overview: []; dismiss: [] }>()
const presets = [25, 50, 75, 100, 125, 150]
const percent = computed(() => Math.round(props.zoom * 100))
const choosing = ref(false)
const panel = ref<HTMLElement>()
const presetsMenu = ref<HTMLElement>()
const picker = ref<HTMLButtonElement>()

function closePresets() {
  choosing.value = false
  picker.value?.focus({ preventScroll: true })
}
function dismiss() {
  if (choosing.value) { closePresets(); return }
  emit('dismiss')
}
function onPanelKeydown(event: KeyboardEvent) {
  if (isComposing(event) || event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  dismiss()
}
function selectPreset(value: number) {
  closePresets()
  emit('set', value / 100)
}
function fit() {
  closePresets()
  emit('fit')
}
function onPresetsKeydown(event: KeyboardEvent) {
  if (isComposing(event)) return
  const k = event.key
  if (k === 'Tab') {
    event.preventDefault()
    event.stopPropagation()
    closePresets()
    return
  }
  if (k !== 'ArrowDown' && k !== 'ArrowUp' && k !== 'Home' && k !== 'End') return
  const list = Array.from(presetsMenu.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
  if (!list.length) return
  event.preventDefault()
  event.stopPropagation()
  const at = list.indexOf(event.target as HTMLButtonElement)
  const next = k === 'Home' ? 0
    : k === 'End' ? list.length - 1
    : at < 0 ? 0 : (at + list.length + (k === 'ArrowDown' ? 1 : -1)) % list.length
  list[next].focus({ preventScroll: true })
}
watch(choosing, (open, _, onCleanup) => {
  if (!open) return
  void nextTick(() => {
    const active = presetsMenu.value?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]:not(:disabled)')
      ?? presetsMenu.value?.querySelector<HTMLButtonElement>('button:not(:disabled)')
    active?.focus({ preventScroll: true })
  })
  function outside(event: PointerEvent) {
    if (event.target instanceof Node && !panel.value?.contains(event.target)) choosing.value = false
  }
  window.addEventListener('pointerdown', outside, true)
  onCleanup(() => window.removeEventListener('pointerdown', outside, true))
})
watch(() => props.request, req => {
  if (req?.focus) void nextTick(() => {
    if (req.focus?.()) picker.value?.focus({ preventScroll: true })
  })
})
</script>

<template>
  <div ref="panel" class="mind-zoom" :class="{ active: choosing }" role="group" :aria-label="t('画布缩放')"
    @keydown="onPanelKeydown">
    <button class="icon-button" type="button" :aria-label="t('缩小导图')" :title="t('缩小') + ' · ' + shortcutLabel('CmdOrCtrl', '-')"
      :disabled="zoom <= minimumCanvasZoom" @click="emit('step', -.15)"><Icon name="minus" :size="14" /></button>
    <button ref="picker" class="zoom-picker" type="button" :aria-label="t('选择缩放比例')" aria-describedby="canvas-zoom-percent"
      aria-haspopup="true" :aria-expanded="choosing" :aria-controls="choosing ? 'canvas-zoom-presets' : undefined" @click="choosing = !choosing">
      <output id="canvas-zoom-percent" :aria-label="t('导图缩放比例')" aria-live="off">{{ percent }}%</output><Icon name="down" :size="11" />
    </button>
    <Transition name="task-menu" @before-leave="el => el.setAttribute('inert', '')">
      <div v-if="choosing" id="canvas-zoom-presets" ref="presetsMenu" class="ui-menu ui-menu--anchored zoom-presets"
        role="group" :aria-label="t('常用缩放比例')" @contextmenu.prevent @keydown="onPresetsKeydown">
        <button v-for="value in presets" :key="value" type="button" class="ui-menu-item" :aria-pressed="percent === value" @click="selectPreset(value)">
          <span class="ui-menu-icon"><Icon v-if="percent === value" name="check" :size="13" /></span>
          <span class="ui-menu-label">{{ value }}%</span>
          <span class="ui-menu-trailing"><kbd v-if="value === 100" aria-hidden="true">{{ shortcutLabel('CmdOrCtrl', '1') }}</kbd></span>
        </button>
        <div class="ui-menu-rule" role="separator"></div>
        <button type="button" class="ui-menu-item zoom-fit" :aria-label="t('适应画布')" @click="fit">
          <span class="ui-menu-icon"><Icon name="fit" :size="14" /></span>
          <span class="ui-menu-label">{{ t('适应画布') }}</span>
          <span class="ui-menu-trailing"><kbd aria-hidden="true">{{ shortcutLabel('CmdOrCtrl', '0') }}</kbd></span>
        </button>
      </div>
    </Transition>
    <button class="icon-button" type="button" :aria-label="t('放大导图')" :title="t('放大') + ' · ' + shortcutLabel('CmdOrCtrl', '+')"
      :disabled="zoom >= maximumCanvasZoom" @click="emit('step', .15)"><Icon name="plus" :size="14" /></button>
    <span class="zoom-divider" aria-hidden="true"></span>
    <button class="icon-button" type="button" :aria-label="t('小地图')" :aria-pressed="Boolean(overviewOpen)"
      :title="t('小地图') + ' · M'" @click="emit('overview')"><Icon name="focus" :size="14" /></button>
  </div>
</template>

<style>
.mind-zoom {
  position: absolute;
  z-index: 3;
  right: 14px;
  bottom: 14px;
  display: flex;
  align-items: center;
  gap: 1px;
  padding: 2px 3px;
  border: 1px solid var(--ui-line-subtle);
  border-radius: var(--ui-radius-menu, var(--ui-radius-control));
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-menu);
  color: var(--ui-muted);
  opacity: .92;
  transition: opacity var(--status-time) ease, border-color var(--status-time) ease;
}
@supports ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  .mind-zoom {
    background: color-mix(in srgb, var(--ui-paper) 86%, transparent);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    box-shadow: 0 2px 10px color-mix(in srgb, var(--ui-ink) 5%, transparent);
  }
}
.mind-zoom:hover, .mind-zoom:focus-within, .mind-zoom.active {
  opacity: 1;
  border-color: var(--ui-line);
}
.mind-stage:has([data-drag-preview]) .mind-zoom {
  pointer-events: none;
  opacity: .2;
}
.mind-zoom > button {
  min-height: 27px;
  min-width: 27px;
  border-radius: var(--ui-radius-sm);
  color: inherit;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
.mind-zoom > .icon-button:hover:not(:disabled),
.mind-zoom > .icon-button[aria-pressed="true"] {
  background: var(--ui-hover);
  color: var(--ui-brand);
}
.zoom-divider {
  width: 1px;
  height: 15px;
  margin-inline: 2px;
  background: var(--ui-line);
}
.zoom-picker {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--ui-radius-sm);
  background: transparent;
}
.mind-zoom .zoom-picker { min-width: 56px; color: var(--ui-ink-secondary); font-weight: 560; }
.zoom-picker:hover, .zoom-picker[aria-expanded="true"] { background: var(--ui-hover); color: var(--ui-brand); }
.zoom-presets {
  right: 0;
  bottom: calc(100% + 6px);
  min-width: 150px;
  font-variant-numeric: tabular-nums;
  transform-origin: bottom right;
}
.zoom-presets.task-menu-enter-from, .zoom-presets.task-menu-leave-to { transform: translateY(4px) scale(.98); }
@media (pointer: coarse) {
  .mind-zoom > button { min-height: 34px; min-width: 34px; }
}
</style>
