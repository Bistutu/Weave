<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { message } from './api'
import {
  clampFocusSeconds,
  computeDisplaySeconds,
  computeProgressRatio,
  focusModes,
  formatTimerClock,
  logTaskFocus,
} from './focusTimer'
import type { FocusSessionResponse, FocusTimerMode } from './focusTimer'
import type { Task } from './model'
import { t } from './locale'

const props = defineProps<{
  task: Task
  busy?: boolean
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
const error = ref('')
let timerId = 0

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
  error.value = ''
}

function startTicker() {
  clearInterval(timerId)
  timerId = window.setInterval(() => {
    if (!paused.value) elapsedSeconds.value++
  }, 1000)
}

watch(() => props.task.id, () => {
  elapsedSeconds.value = 0
  paused.value = false
  error.value = ''
})

onMounted(startTicker)
onBeforeUnmount(() => clearInterval(timerId))

async function doneAndLog() {
  if (logging.value || props.busy) return
  logging.value = true
  error.value = ''
  try {
    const seconds = clampFocusSeconds(Math.max(1, elapsedSeconds.value))
    const res = await logTaskFocus(props.task.id, seconds, true)
    emit('logged', res)
  } catch (e) {
    error.value = message(e)
  } finally {
    logging.value = false
  }
}
</script>

<template>
  <aside class="focus-pill" role="region" :aria-label="t('专注计时器')" data-testid="focus-timer-pill">
    <div class="focus-pill-progress" v-if="mode !== 'stopwatch'">
      <span :style="{ width: progressPct }"></span>
    </div>
    <div class="focus-pill-main">
      <div class="focus-pill-top">
        <span class="focus-pill-clock" data-testid="focus-timer-clock">{{ displayClock }}</span>
        <button type="button" class="focus-pill-task" :title="task.title" @click="emit('jumpTask', task.id)">
          <Icon name="timer" :size="13" />
          <span>{{ task.title }}</span>
        </button>
        <button type="button" class="icon-button focus-pill-close" :aria-label="t('取消专注')" :title="t('取消专注')"
          @click="emit('close')">
          <Icon name="close" :size="14" />
        </button>
      </div>
      <div class="focus-pill-controls">
        <div class="focus-pill-modes" role="group" :aria-label="t('计时模式')">
          <button v-for="m in focusModes" :key="m" type="button" class="focus-mode-btn"
            :aria-pressed="mode === m" @click="selectMode(m)">{{ modeLabel(m) }}</button>
        </div>
        <div class="focus-pill-actions">
          <button type="button" class="button quiet focus-action-btn" data-testid="focus-pause-btn"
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
  right: 20px;
  bottom: 18px;
  z-index: 28;
  width: min(356px, calc(100vw - 24px));
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-panel);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-dialog);
  overflow: hidden;
}
.focus-pill-progress {
  height: 2px;
  background: var(--ui-line-subtle);
}
.focus-pill-progress span {
  display: block;
  height: 100%;
  background: var(--ui-brand);
  transition: width .4s ease;
}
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
.focus-pill-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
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
