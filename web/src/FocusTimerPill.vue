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
let accumulatedMs = 0
let startedAt = 0

const targetSeconds = computed(() => focusModeSeconds(mode.value))
const finished = computed(() => targetSeconds.value > 0 && elapsedSeconds.value >= targetSeconds.value)
const displayClock = computed(() => formatTimerClock(computeDisplaySeconds(mode.value, elapsedSeconds.value)))
const progressRatio = computed(() => computeProgressRatio(mode.value, elapsedSeconds.value))

function modeLabel(m: FocusTimerMode) {
  if (m === '25m') return '25:00'
  if (m === '50m') return '50:00'
  return t('正计时')
}

function syncElapsed(now = Date.now()) {
  if (paused.value || finished.value || !startedAt) return
  const totalMs = accumulatedMs + Math.max(0, now - startedAt)
  const nextSeconds = Math.floor(totalMs / 1000)
  const target = targetSeconds.value
  if (target > 0 && nextSeconds >= target) {
    accumulatedMs = target * 1000
    startedAt = 0
    elapsedSeconds.value = target
    paused.value = true
    return
  }
  if (elapsedSeconds.value !== nextSeconds) elapsedSeconds.value = nextSeconds
}

function resetClock() {
  accumulatedMs = 0
  startedAt = Date.now()
  elapsedSeconds.value = 0
  paused.value = false
  confirmingClose.value = false
  error.value = ''
}

function selectMode(next: FocusTimerMode) {
  mode.value = next
  resetClock()
}

function togglePause() {
  const now = Date.now()
  if (paused.value) {
    if (finished.value) return
    startedAt = now
    paused.value = false
  } else {
    syncElapsed(now)
    if (startedAt) {
      accumulatedMs += Math.max(0, now - startedAt)
      startedAt = 0
    }
    paused.value = true
  }
}

function onVisibilityChange() {
  if (document.visibilityState === 'visible') syncElapsed()
}

function startTicker() {
  clearInterval(timerId)
  if (!startedAt && !paused.value && !finished.value) startedAt = Date.now()
  timerId = window.setInterval(() => syncElapsed(), 250)
}

function requestClose() {
  if (logging.value) return
  syncElapsed()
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

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  onEscape()
}

watch(() => props.task.id, resetClock)

onMounted(() => {
  startedAt = Date.now()
  startTicker()
  document.addEventListener('visibilitychange', onVisibilityChange)
})
onBeforeUnmount(() => {
  clearInterval(timerId)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})

async function doneAndLog() {
  if (logging.value || props.busy) return
  syncElapsed()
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
    data-testid="focus-timer-pill" tabindex="-1" @keydown="onKeydown">
    <div class="focus-pill-progress" v-if="mode !== 'stopwatch'">
      <span :style="{ transform: `scaleX(${progressRatio})` }"></span>
    </div>
    <div class="focus-pill-main">
      <div class="focus-pill-top">
        <span class="focus-pill-clock" data-testid="focus-timer-clock">{{ displayClock }}</span>
        <span v-if="finished" class="focus-pill-done-badge">{{ t('时间到') }}</span>
        <button type="button" class="focus-pill-task" :title="task.title" @click="emit('jumpTask', task.id)">
          <Icon name="timer" :size="13" />
          <span>{{ task.title }}</span>
        </button>
        <button type="button" class="icon-button focus-pill-close" :aria-label="t('取消专注')" :title="t('取消专注')"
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
            @click="togglePause">{{ t(paused ? '继续' : '暂停') }}</button>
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
  --pill-sidebar: 0px;
  --pill-detail: 0px;
  --pill-shift: calc((var(--pill-sidebar) - var(--pill-detail)) / 2);
  position: fixed;
  left: 50%;
  bottom: 16px;
  transform: translate3d(calc(-50% + var(--pill-shift)), 0, 0);
  z-index: 28;
  width: min(364px, calc(100vw - var(--pill-sidebar) - var(--pill-detail) - 24px));
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-panel);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-dialog);
  overflow: hidden;
  transition: transform var(--panel-enter-time) var(--motion-ease), border-color .18s ease;
}
.app-shell.sidebar-docked .focus-pill {
  --pill-sidebar: var(--sidebar-width, 222px);
}
.focus-pill.finished {
  border-color: var(--ui-done);
  border-color: color-mix(in srgb, var(--ui-done) 48%, var(--ui-line));
}
@media (min-width: 761px) {
  .focus-pill.inspecting {
    --pill-detail: var(--detail-width, 300px);
  }
}
.focus-pill-enter-active {
  transition: opacity var(--panel-enter-time) ease, transform var(--panel-enter-time) var(--motion-ease);
}
.focus-pill-leave-active {
  transition: opacity var(--panel-exit-time) ease, transform var(--panel-exit-time) ease;
  pointer-events: none;
}
.focus-pill-enter-from,
.focus-pill-leave-to {
  opacity: 0;
  transform: translate3d(calc(-50% + var(--pill-shift)), 12px, 0) scale(.97);
}
.focus-pill-progress {
  height: 2.5px;
  background: var(--ui-line-subtle);
  overflow: hidden;
}
.focus-pill-progress span {
  display: block;
  width: 100%;
  height: 100%;
  transform-origin: left center;
  background: var(--ui-brand);
  transition: transform .35s var(--motion-ease), background-color .2s ease;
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
  transition: background-color .14s ease, color .14s ease;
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
  transition: background-color .14s ease, color .14s ease;
}
.focus-mode-btn:hover:not([aria-pressed="true"]) { color: var(--ui-ink); }
.focus-mode-btn[aria-pressed="true"] {
  background: var(--ui-paper);
  color: var(--ui-brand);
  box-shadow: 0 1px 2px var(--ui-card-hairline);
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
[data-motion="reduced"] .focus-pill,
[data-motion="reduced"] .focus-pill-progress span,
[data-motion="reduced"] .focus-pill-enter-active,
[data-motion="reduced"] .focus-pill-leave-active,
[data-motion="reduced"] .focus-pill-task,
[data-motion="reduced"] .focus-mode-btn {
  transition: none;
}
</style>
