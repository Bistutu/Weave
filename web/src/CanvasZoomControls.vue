<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { maximumCanvasZoom, minimumCanvasZoom } from './canvasZoom'
import { shortcutLabel } from './shortcuts'
import { t } from './locale'

const props = defineProps<{ zoom: number; request: { focus?: () => boolean } }>()
const emit = defineEmits<{ step: [number]; set: [number]; fit: []; dismiss: [] }>()
const presets = [50, 75, 100, 125, 150]
const percent = computed(() => Math.round(props.zoom * 100))
const visible = ref(false)
const choosing = ref(false)
const panel = ref<HTMLElement>()
const picker = ref<HTMLButtonElement>()
let hovered = false
let timer = 0

function hold() { window.clearTimeout(timer) }
function hide() {
  hold()
  visible.value = false
  choosing.value = false
  hovered = false
}
function dismiss() {
  if (choosing.value) { closePresets(); return }
  hide()
  emit('dismiss')
}
function closePresets() {
  choosing.value = false
  picker.value?.focus({ preventScroll: true })
}
function selectPreset(value: number) {
  closePresets()
  emit('set', value / 100)
}
function fit() {
  closePresets()
  emit('fit')
}
function schedule() {
  hold()
  if (!visible.value || hovered || panel.value?.contains(document.activeElement)) return
  timer = window.setTimeout(hide, 1500)
}
function hover(event: PointerEvent) {
  if (event.pointerType === 'touch') return
  hovered = event.type === 'pointerenter'
  schedule()
}
watch(visible, (open, _, onCleanup) => {
  if (!open) return
  function outside(event: PointerEvent) {
    if (event.target instanceof Node && !panel.value?.contains(event.target)) hide()
  }
  window.addEventListener('pointerdown', outside, true)
  onCleanup(() => window.removeEventListener('pointerdown', outside, true))
})
watch(() => props.request, ({ focus }) => {
  visible.value = true
  schedule()
  if (focus) void nextTick(() => {
    if (focus()) picker.value?.focus({ preventScroll: true })
  })
}, { immediate: true })
onBeforeUnmount(hold)
</script>

<template>
  <Transition name="task-menu" @before-enter="el => el.removeAttribute('inert')" @before-leave="el => el.setAttribute('inert', '')">
    <div v-if="visible" ref="panel" class="mind-zoom" role="group" :aria-label="t('画布缩放')"
      @pointerenter="hover" @pointerleave="hover" @focusin="hold" @focusout="schedule" @keydown.esc.stop.prevent="dismiss">
      <button class="icon-button" type="button" :aria-label="t('缩小导图')" :title="t('缩小') + ' · ' + shortcutLabel('CmdOrCtrl', '-')"
        :disabled="zoom <= minimumCanvasZoom" @click="emit('step', -.15)"><Icon name="minus" :size="15" /></button>
      <button ref="picker" class="zoom-picker" type="button" :aria-label="t('选择缩放比例')" aria-describedby="canvas-zoom-percent"
        :aria-expanded="choosing" :aria-controls="choosing ? 'canvas-zoom-presets' : undefined" @click="choosing = !choosing">
        <output id="canvas-zoom-percent" :aria-label="t('导图缩放比例')" aria-live="off">{{ percent }}%</output><Icon name="down" :size="12" />
      </button>
      <Transition name="task-menu" @before-leave="el => el.setAttribute('inert', '')">
        <div v-if="choosing" id="canvas-zoom-presets" class="zoom-presets" role="group" :aria-label="t('常用缩放比例')">
          <button v-for="value in presets" :key="value" type="button" :aria-pressed="percent === value" @click="selectPreset(value)">
            <span>{{ value }}%</span><kbd v-if="value === 100" aria-hidden="true">{{ shortcutLabel('CmdOrCtrl', '1') }}</kbd>
          </button>
          <button type="button" class="zoom-fit" :aria-label="t('适应画布')" @click="fit">
            <span>{{ t('适应画布') }}</span><kbd aria-hidden="true">{{ shortcutLabel('CmdOrCtrl', '0') }}</kbd>
          </button>
        </div>
      </Transition>
      <button class="icon-button" type="button" :aria-label="t('放大导图')" :title="t('放大') + ' · ' + shortcutLabel('CmdOrCtrl', '+')"
        :disabled="zoom >= maximumCanvasZoom" @click="emit('step', .15)"><Icon name="plus" :size="15" /></button>
    </div>
  </Transition>
</template>

<style>
.mind-zoom {
  position: absolute;
  right: 13px;
  bottom: 13px;
  display: flex;
  align-items: center;
  padding: 2px;
  border-radius: var(--ui-radius-control);
  background: var(--ui-control);
  color: var(--ui-brand);
}
.mind-zoom button {
  min-height: 29px;
  min-width: 29px;
  color: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.zoom-picker, .zoom-presets button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--ui-radius-control);
  background: transparent;
}
.mind-zoom .zoom-picker { min-width: 62px; }
.zoom-picker:hover, .zoom-picker[aria-expanded="true"], .zoom-presets button:hover { background: var(--ui-hover); }
.zoom-presets {
  position: absolute;
  right: 0;
  bottom: calc(100% + 6px);
  display: grid;
  gap: 2px;
  min-width: 126px;
  padding: 5px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-panel);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-menu);
  transform-origin: bottom right;
}
.zoom-presets button { padding-inline: 8px; color: var(--ui-ink); }
.zoom-presets button[aria-pressed="true"] { background: var(--ui-selection); color: var(--ui-brand); }
.zoom-presets .zoom-fit { margin-top: 3px; }
.zoom-presets.task-menu-enter-from, .zoom-presets.task-menu-leave-to { transform: translateY(4px) scale(.98); }
@media (pointer: coarse) {
  .mind-zoom button { min-height: 36px; min-width: 36px; }
}
</style>
