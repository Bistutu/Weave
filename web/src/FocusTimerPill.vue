<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { message } from './api'
import {
  clampFocusSeconds,
  computeDisplaySeconds,
  computeProgressRatio,
  focusModes,
  focusModeSeconds,
  formatTimerClock,
  logTaskFocus,
} from './focusTimer'
import type { FocusSessionResponse, FocusTimerMode } from './focusTimer'
import type { Task } from './model'
import { t } from './locale'

const props = defineProps<{
  task: Task
  busy?: boolean
  inspecting?: boolean
}>()

const emit = defineEmits<{
  close: []
  logged: [FocusSessionResponse]
  jumpTask: [id: number]
}>()

const mode = ref<FocusTimerMode>('25m')
const elapsedSeconds = ref(0)
const paused = ref(false)
const logging = ref(false)
const confirmingClose = ref(false)
const error = ref('')
let timerId = 0

const targetSeconds = computed(() => focusModeSeconds(mode.value))
const finished = computed(() => targetSeconds.value > 0 && elapsedSeconds.value >= targetSeconds.value)
const displayClock = computed(() => formatTimerClock(computeDisplaySeconds(mode.value, elapsedSeconds.value)))
const progressPct = computed(() => `${Math.round(computeProgressRatio(mode.value, elapsedSeconds.value) * 100)}%`)

function modeLabel(m: FocusTimerMode) {
  if (m === '25m') return '25:00'
  if (m === '50m') return '50:00'
  return t('正计时')
}

function selectMode(next: FocusTimerMode) {
  mode.value = next
  elapsedSeconds.value = 0
  paused.value = false
  confirmingClose.value = false
  error.value = ''
}

function startTicker() {
  clearInterval(timerId)
  timerId = window.setInterval(() => {
    if (paused.value || finished.value) return
    elapsedSeconds.value++
    if (targetSeconds.value > 0 && elapsedSeconds.value >= targetSeconds.value) {
      paused.value = true
    }
  }, 1000)
}

function requestClose() {
  if (logging.value) return
  if (elapsedSeconds.value >= 60 && !confirmingClose.value) {
    confirmingClose.value = true
    return
  }
  emit('close')
}

function onEscape() {
  if (confirmingClose.value) {
    confirmingClose.value = false
    return
  }
  requestClose()
}

watch(() => props.task.id, () => {
  elapsedSeconds.value = 0
  paused.value = false
  confirmingClose.value = false
  error.value = ''
})

onMounted(startTicker)
onBeforeUnmount(() => clearInterval(timerId))

async function doneAndLog() {
  if (logging.value || props.busy) return
  logging.value = true
  confirmingClose.value = false
  error.value = ''
  try {
    const seconds = clampFocusSeconds(Math.max(1, elapsedSeconds.value))
    const res = await logTaskFocus(props.task.id, seconds, props.task.status === 'todo')
    emit('logged', res)
  } catch (e) {
    error.value = message(e)
  } finally {
    logging.value = false
  }
}
</script>

<template>
  <aside class="focus-pill" :class="{ finished, inspecting }" role="region" :aria-label="t('专注计时器')"
    data-testid="focus-timer-pill" tabindex="-1" @keydown.esc.stop.prevent="onEscape">
    <div class="focus-pill-progress" v-if="mode !== 'stopwatch'">
      <span :style="{ width: progressPct }"></span>
    </div>
    <div class="focus-pill-main">
      <div class="focus-pill-top">
        <span class="focus-pill-clock" data-testid="focus-timer-clock">{{ displayClock }}</span>
        <span v-if="finished" class="focus-pill-done-badge">{{ t('时间到') }}</span>
        <button type="button" class="focus-pill-task" :title="task.title" @click="emit('jumpTask', task.id)">
          <Icon name="timer" :size="13" />
          <span>{{ task.title }}</span>
        </button>
        <button type="button" class="icon-button focus-pill-close" :aria-label="t('取消专注')" :title="t('取消专注') + ' · Esc'"
          :disabled="logging" @click="requestClose">
          <Icon name="close" :size="14" />
        </button>
      </div>
      <div v-if="confirmingClose" class="focus-pill-confirm" role="alert">
        <span>{{ t('放弃本次专注计时？') }}</span>
        <div class="focus-pill-actions">
          <button type="button" class="button quiet focus-action-btn" @click="confirmingClose = false">{{ t('继续') }}</button>
          <button type="button" class="button primary focus-action-btn" :disabled="logging || busy" @click="doneAndLog">{{ t('保存') }}</button>
          <button type="button" class="button ghost danger-text focus-action-btn" @click="emit('close')">{{ t('放弃') }}</button>
        </div>
      </div>
      <div v-else class="focus-pill-controls">
        <div class="focus-pill-modes" role="group" :aria-label="t('计时模式')">
          <button v-for="m in focusModes" :key="m" type="button" class="focus-mode-btn"
            :aria-pressed="mode === m" @click="selectMode(m)">{{ modeLabel(m) }}</button>
        </div>
        <div class="focus-pill-actions">
          <button v-if="!finished" type="button" class="button quiet focus-action-btn" data-testid="focus-pause-btn"
            @click="paused = !paused">{{ t(paused ? '继续' : '暂停') }}</button>
          <button type="button" class="button primary focus-action-btn" data-testid="focus-log-btn"
            :disabled="logging || busy" @click="doneAndLog">
            <Icon name="check" :size="13" />{{ t(logging ? '正在记录…' : '完成并记录') }}
          </button>
        </div>
      </div>
      <p v-if="error" class="focus-pill-error" role="alert">{{ error }}</p>
    </div>
  </aside>
</template>

<style>
.focus-pill {
  position: fixed;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  z-index: 28;
  width: min(364px, calc(100vw - 24px));
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-panel);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-dialog);
  overflow: hidden;
  transition: border-color .18s ease, left .2s var(--motion-ease);
}
.focus-pill.finished {
  border-color: color-mix(in srgb, var(--ui-done) 48%, var(--ui-line));
}
@media (min-width: 761px) {
  .focus-pill.inspecting {
    left: calc(50% - var(--detail-width, 300px) / 2);
  }
}
.focus-pill-progress {
  height: 2.5px;
  background: var(--ui-line-subtle);
}
.focus-pill-progress span {
  display: block;
  height: 100%;
  background: var(--ui-brand);
  transition: width .4s ease, background-color .2s ease;
}
.focus-pill.finished .focus-pill-progress span { background: var(--ui-done); }
.focus-pill-main {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
}
.focus-pill-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.focus-pill-clock {
  flex: none;
  font-size: 18px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--ui-brand);
  letter-spacing: .02em;
}
.focus-pill.finished .focus-pill-clock { color: var(--ui-done); }
.focus-pill-done-badge {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--ui-radius-xs);
  background: var(--ui-tint-done);
  color: var(--ui-done);
  font-size: 11px;
  font-weight: 640;
  white-space: nowrap;
}
.focus-pill-task {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 4px;
  border: 0;
  border-radius: var(--ui-radius-xs);
  background: transparent;
  color: var(--ui-ink-secondary);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.focus-pill-task:hover { background: var(--ui-hover); color: var(--ui-ink); }
.focus-pill-task span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.focus-pill-close { flex: none; width: 24px; height: 24px; border-radius: var(--ui-radius-sm); color: var(--ui-muted); }
.focus-pill-controls,
.focus-pill-confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.focus-pill-confirm > span {
  font-size: 12px;
  font-weight: 560;
  color: var(--ui-ink-secondary);
}
.focus-pill-modes {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: var(--ui-radius-sm);
  background: var(--ui-control);
}
.focus-mode-btn {
  height: 24px;
  padding: 0 7px;
  border: 0;
  border-radius: var(--ui-radius-xs);
  background: transparent;
  color: var(--ui-muted);
  font-size: 11px;
  font-weight: 560;
  cursor: pointer;
}
.focus-mode-btn[aria-pressed="true"] {
  background: var(--ui-paper);
  color: var(--ui-brand);
}
.focus-pill-actions { display: inline-flex; align-items: center; gap: 5px; }
.focus-action-btn {
  min-height: 26px;
  padding: 0 9px;
  font-size: 11.5px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.focus-pill-error { margin: 0; font-size: 11.5px; color: var(--ui-danger); }
</style>
