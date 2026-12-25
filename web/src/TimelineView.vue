<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import { api, message } from './api'
import { buildRescheduleDetails, projectTimelineTasks, shiftIsoDate } from './timelineLayout'
import type { TimelineBar, TimelineSpan } from './timelineLayout'
import { useTodayIso } from './todayDate'
import { toDateInputValue } from './dailyViews'
import type { Project, Task, TaskIndex } from './model'
import type { TaskDetails } from './taskUndo'
import { t } from './locale'

const rowHeight = 58
const rowOverscan = 8
const overdueChipLimit = 120

const props = defineProps<{
  tasks: readonly Task[]
  projects: ReadonlyMap<number, Project>
  index: TaskIndex
  selected: number | null
  busy: boolean
  saveDetails: (task: Task, details: TaskDetails) => Promise<unknown>
}>()

const emit = defineEmits<{
  select: [id: number]
  locate: [id: number]
}>()

const weekdayLabels = ['日', '一', '二', '三', '四', '五', '六'] as const
const todayIso = useTodayIso()
const span = ref<TimelineSpan>(14)
const anchorDate = ref(shiftIsoDate(todayIso.value, -2))
const savingId = ref<number | null>(null)
const error = ref('')
const showAllOverdue = ref(false)
const shell = ref<HTMLElement>()
const scroller = ref<HTMLElement>()
const scrollTop = ref(0)
const viewportHeight = ref(720)

const projection = computed(() =>
  projectTimelineTasks(props.tasks, props.index, anchorDate.value, span.value, todayIso.value))

const visibleOverdue = computed(() =>
  showAllOverdue.value ? projection.value.overdue : projection.value.overdue.slice(0, overdueChipLimit))
const hiddenOverdueCount = computed(() =>
  Math.max(0, projection.value.overdue.length - visibleOverdue.value.length))

const barsHeight = computed(() => projection.value.bars.length * rowHeight)
const scrollBand = computed(() => Math.floor(scrollTop.value / rowHeight) * rowHeight)
const visibleBars = computed<{ bar: TimelineBar; top: number; project?: Project }[]>(() => {
  const list = projection.value.bars
  if (!list.length) return []
  const band = scrollBand.value
  const start = Math.max(0, Math.floor(band / rowHeight) - rowOverscan)
  const end = Math.min(list.length, Math.ceil((band + viewportHeight.value) / rowHeight) + rowOverscan)
  const out: { bar: TimelineBar; top: number; project?: Project }[] = []
  for (let i = start; i < end; i++) {
    const bar = list[i]
    out.push({ bar, top: i * rowHeight, project: props.projects.get(bar.task.projectId) })
  }
  return out
})

let scrollFrame = 0
let resizeObserver: ResizeObserver | undefined
function onScroll() {
  if (!scrollFrame) {
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0
      scrollTop.value = scroller.value?.scrollTop ?? 0
    })
  }
}
onMounted(() => {
  const el = scroller.value
  if (!el) return
  const measure = () => {
    if (el.clientHeight > 0) viewportHeight.value = el.clientHeight
    scrollTop.value = el.scrollTop
  }
  resizeObserver = new ResizeObserver(measure)
  resizeObserver.observe(el)
  measure()
})
onBeforeUnmount(() => {
  cancelAnimationFrame(scrollFrame)
  resizeObserver?.disconnect()
})

const rangeLabel = computed(() => {
  const first = projection.value.days[0]
  const last = projection.value.days[projection.value.days.length - 1]
  if (!first || !last) return ''
  const start = first.date.replace(/-/g, '/')
  const end = first.date.slice(0, 4) === last.date.slice(0, 4)
    ? last.date.slice(5).replace('-', '/')
    : last.date.replace(/-/g, '/')
  return `${start} – ${end}`
})

const atToday = computed(() => anchorDate.value === shiftIsoDate(todayIso.value, -2))

function moveWindow(deltaDays: number) {
  anchorDate.value = shiftIsoDate(anchorDate.value, deltaDays)
}

function jumpToday() {
  anchorDate.value = shiftIsoDate(todayIso.value, -2)
}

async function reschedule(task: Task, patch: { dueAt?: string; deferUntil?: string }) {
  if (savingId.value !== null || props.busy) return
  savingId.value = task.id
  error.value = ''
  try {
    const full = await api.task(task.id)
    await props.saveDetails(full, buildRescheduleDetails(full, patch))
  } catch (e) {
    error.value = message(e)
  } finally {
    savingId.value = null
  }
}

function shiftTask(task: Task, deltaDays: number) {
  const due = toDateInputValue(task.dueAt)
  const defer = toDateInputValue(task.deferUntil)
  if (due) {
    const nextDue = shiftIsoDate(due, deltaDays)
    const patch: { dueAt?: string; deferUntil?: string } = { dueAt: nextDue }
    if (defer && defer > nextDue) patch.deferUntil = shiftIsoDate(defer, deltaDays)
    void reschedule(task, patch)
  } else if (defer) {
    void reschedule(task, { deferUntil: shiftIsoDate(defer, deltaDays) })
  }
}

function pickDate(task: Task, nextDate: string) {
  const due = toDateInputValue(task.dueAt)
  if (due || !toDateInputValue(task.deferUntil)) {
    void reschedule(task, { dueAt: nextDate })
  } else {
    void reschedule(task, { deferUntil: nextDate })
  }
}

function onRowKeydown(event: KeyboardEvent, id: number) {
  if (event.target !== event.currentTarget) return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    emit('select', id)
  }
}

function focusTask(id: number): boolean {
  const barIdx = projection.value.bars.findIndex(item => item.task.id === id)
  if (barIdx >= 0) {
    const el = scroller.value
    if (el) {
      const top = barIdx * rowHeight
      if (top < el.scrollTop) el.scrollTop = top
      else if (top + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, top + rowHeight - el.clientHeight)
      scrollTop.value = el.scrollTop
    }
    void nextTick(() => {
      shell.value?.querySelector<HTMLElement>(`.timeline-row[data-task="${id}"] .timeline-task-cell`)?.focus({ preventScroll: true })
    })
    return true
  }
  const overdueIdx = projection.value.overdue.findIndex(item => item.task.id === id)
  if (overdueIdx >= 0) {
    if (overdueIdx >= overdueChipLimit) showAllOverdue.value = true
    void nextTick(() => {
      shell.value?.querySelector<HTMLElement>(`.timeline-overdue-chip[data-task="${id}"]`)?.focus({ preventScroll: true })
    })
    return true
  }
  return false
}

defineExpose({ focusTask })
</script>

<template>
  <section ref="shell" class="timeline-shell" :aria-label="t('时间轴')" data-testid="timeline-view">
    <header class="timeline-header">
      <div class="timeline-controls">
        <div class="timeline-span-tabs" role="group" :aria-label="t('时间跨度')">
          <button type="button" class="timeline-span-btn" :aria-pressed="span === 14" @click="span = 14">{{ t('14 天') }}</button>
          <button type="button" class="timeline-span-btn" :aria-pressed="span === 30" @click="span = 30">{{ t('30 天') }}</button>
        </div>
        <div class="timeline-nav" role="group" :aria-label="t('切换日期区间')">
          <button type="button" class="button quiet" :aria-label="t('上一周期')" @click="moveWindow(-Math.floor(span / 2))">
            <Icon name="chevron" :size="13" class="timeline-nav-prev-icon" />
          </button>
          <button type="button" class="button quiet" :class="{ 'is-active': atToday }" @click="jumpToday">{{ t('今天') }}</button>
          <button type="button" class="button quiet" :aria-label="t('下一周期')" @click="moveWindow(Math.floor(span / 2))">
            <Icon name="chevron" :size="13" />
          </button>
        </div>
        <span class="timeline-range">{{ rangeLabel }}</span>
      </div>
      <span v-if="projection.unscheduledCount" class="timeline-unscheduled">
        {{ t('{count} 项未排期', { count: projection.unscheduledCount }) }}
      </span>
    </header>

    <div v-if="error" class="workspace-error" role="alert">
      <Icon name="blocked" :size="15" /><span>{{ error }}</span>
      <button type="button" class="icon-button" :aria-label="t('关闭提示')" @click="error = ''"><Icon name="close" :size="14" /></button>
    </div>

    <section v-if="projection.overdue.length" class="timeline-overdue" data-testid="timeline-overdue" :aria-label="t('已逾期')">
      <div class="timeline-overdue-head">
        <h3>{{ t('已逾期') }} <small>{{ projection.overdue.length }}</small></h3>
      </div>
      <div class="timeline-overdue-items">
        <div v-for="item in visibleOverdue" :key="item.task.id" class="timeline-overdue-chip"
          :class="{ selected: selected === item.task.id }" :data-task="item.task.id" role="button" tabindex="0"
          :aria-pressed="selected === item.task.id" :aria-label="item.task.title"
          @click="emit('select', item.task.id)" @keydown="onRowKeydown($event, item.task.id)">
          <Icon :name="item.state" :size="14" />
          <span class="timeline-overdue-title" :title="item.task.title">{{ item.task.title }}</span>
          <small class="timeline-overdue-date" :title="item.dueDate">{{ t('逾期 {count} 天', { count: item.overdueDays }) }}</small>
          <button type="button" class="timeline-quick-btn" data-testid="timeline-move-today"
            :disabled="busy || savingId === item.task.id"
            @click.stop="reschedule(item.task, { dueAt: todayIso })">{{ t('移至今日') }}</button>
          <button type="button" class="timeline-quick-btn"
            :disabled="busy || savingId === item.task.id"
            @click.stop="shiftTask(item.task, 1)">+1d</button>
        </div>
        <button v-if="hiddenOverdueCount > 0" type="button" class="timeline-quick-btn"
          @click="showAllOverdue = true">+{{ hiddenOverdueCount }}</button>
      </div>
    </section>

    <div ref="scroller" class="timeline-scroll" data-testid="timeline-grid" @scroll.passive="onScroll">
      <div class="timeline-table" :style="{ '--tl-days': span }">
        <div class="timeline-grid-head">
          <div class="timeline-label-col timeline-head-cell">{{ t('已排期任务') }}</div>
          <div class="timeline-days-head">
            <div v-for="day in projection.days" :key="day.date" class="timeline-day-cell"
              :data-today="day.isToday || undefined" :data-weekend="day.isWeekend || undefined">
              <span class="timeline-day-num">{{ day.monthLabel }}</span>
              <small>{{ t('周' + weekdayLabels[day.weekdayIndex]) }}</small>
            </div>
          </div>
        </div>

        <div class="timeline-rows" :style="{ height: projection.bars.length ? barsHeight + 'px' : undefined }">
          <div v-if="projection.bars.length" class="timeline-grid-bg" aria-hidden="true">
            <div v-for="day in projection.days" :key="day.date" class="timeline-track-cell"
              :data-today="day.isToday || undefined" :data-weekend="day.isWeekend || undefined"></div>
          </div>
          <div v-if="projection.bars.length && projection.todayIndex >= 0" class="timeline-today-hairline" data-testid="timeline-today-hairline"
            :style="{ '--tl-today': projection.todayIndex }" aria-hidden="true"></div>

          <div v-for="{ bar, top, project } in visibleBars" :key="bar.task.id" class="timeline-row timeline-row-virtual"
            :class="{ selected: selected === bar.task.id }" :data-task="bar.task.id" :data-state="bar.state"
            :style="{ transform: 'translateY(' + top + 'px)' }"
            data-testid="timeline-row">
            <div class="timeline-label-col timeline-task-cell" role="button" tabindex="0"
              :aria-pressed="selected === bar.task.id" :aria-label="bar.task.title"
              @click="emit('select', bar.task.id)" @keydown="onRowKeydown($event, bar.task.id)">
              <div class="timeline-task-top">
                <span class="task-state" :data-state="bar.state"><Icon :name="bar.state" :size="14" /></span>
                <span class="timeline-task-title" :title="bar.task.title">{{ bar.task.title }}</span>
                <button type="button" class="icon-button timeline-locate" :aria-label="t('在导图中定位')"
                  :title="t('在导图中定位')" @click.stop="emit('locate', bar.task.id)">
                  <Icon name="focus" :size="13" />
                </button>
              </div>
              <div class="timeline-task-actions" @click.stop>
                <span v-if="project" class="inline-project" :title="project.name">
                  <i :data-color="project.color"></i><span>{{ project.name }}</span>
                </span>
                <div class="timeline-shift-group">
                  <button type="button" class="timeline-quick-btn" data-testid="timeline-shift-prev"
                    :aria-label="t('提前 1 天')" :disabled="busy || savingId === bar.task.id"
                    @click="shiftTask(bar.task, -1)">-1d</button>
                  <button type="button" class="timeline-quick-btn" data-testid="timeline-shift-next"
                    :aria-label="t('推迟 1 天')" :disabled="busy || savingId === bar.task.id"
                    @click="shiftTask(bar.task, 1)">+1d</button>
                  <input type="date" class="timeline-date-input" data-testid="timeline-date-input"
                    :aria-label="t('调整排期日期')" :value="bar.dueDate || bar.deferDate"
                    :disabled="busy || savingId === bar.task.id"
                    @change="pickDate(bar.task, ($event.target as HTMLInputElement).value)">
                </div>
              </div>
            </div>

            <div class="timeline-track" @click="emit('select', bar.task.id)">
              <button type="button" class="timeline-bar" :data-state="bar.state"
                :class="{ 'clipped-left': bar.clippedLeft, 'clipped-right': bar.clippedRight }"
                :style="{ gridColumn: `${bar.startCol + 1} / ${bar.endCol + 2}` }"
                :title="`${bar.task.title} (${bar.startDate} → ${bar.endDate})`"
                @click.stop="emit('select', bar.task.id)">
                <span>{{ bar.task.title }}</span>
              </button>
            </div>
          </div>

          <div v-if="!projection.bars.length" class="timeline-empty" data-testid="timeline-empty">
            <span class="timeline-empty-icon" aria-hidden="true"><Icon name="timeline" :size="20" /></span>
            <p>{{ t('当前时间区间内暂无排期任务。在任务详情设置截止日期或延后日期后将自动显示。') }}</p>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style>
.timeline-shell {
  --tl-label-w: 288px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  padding: 4px 0 18px;
  gap: 12px;
  height: 100%;
}
.timeline-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--ui-line-subtle);
}
.timeline-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.timeline-span-tabs {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border-radius: 9px;
  background: var(--ui-segment-track);
}
.timeline-span-btn {
  min-height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--ui-radius-sm);
  background: transparent;
  color: var(--ui-muted);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.timeline-span-btn:hover { color: var(--ui-ink); }
.timeline-span-btn:active:not(:disabled) { transform: scale(.97); }
.timeline-span-btn[aria-pressed="true"] {
  background: var(--ui-segment-active);
  color: var(--ui-brand);
  font-weight: 600;
  box-shadow: var(--ui-shadow-xs);
}
.timeline-nav { display: inline-flex; align-items: center; gap: 4px; }
.timeline-nav .button { min-height: 28px; padding: 0 9px; border-radius: var(--ui-radius-sm); font-size: 12px; }
.timeline-nav .button.is-active { background: var(--ui-selection); color: var(--ui-brand); box-shadow: none; }
.timeline-nav-prev-icon { transform: rotate(180deg); }
.timeline-range { font-size: 12px; color: var(--ui-muted); font-variant-numeric: tabular-nums; }
.timeline-unscheduled {
  padding: 2px 8px;
  border-radius: var(--ui-radius-sm);
  background: var(--ui-control);
  font-size: 11.5px;
  font-weight: 500;
  color: var(--ui-muted);
  font-variant-numeric: tabular-nums;
}
.timeline-overdue {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid color-mix(in srgb, var(--ui-blocked) 18%, var(--ui-border-subtle));
  border-radius: var(--ui-radius-lg);
  background: color-mix(in srgb, var(--ui-tint-blocked) 52%, var(--ui-surface-subtle));
}
.timeline-overdue-head h3 {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-blocked);
}
.timeline-overdue-head small { margin-left: 4px; font-weight: 500; font-variant-numeric: tabular-nums; }
.timeline-overdue-items { display: flex; flex-wrap: wrap; gap: 6px; }
.timeline-overdue-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: 0;
  border-radius: var(--ui-radius-sm);
  background: var(--ui-surface-raised);
  box-shadow: var(--ui-shadow-xs);
  color: var(--ui-ink);
  font-size: 12px;
  cursor: pointer;
}
.timeline-overdue-chip:hover { background: var(--ui-hover); }
.timeline-overdue-chip.selected {
  background: var(--ui-selection);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--ui-brand) 45%, transparent);
}
.timeline-overdue-chip:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: -2px; }
.timeline-overdue-title { max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.timeline-overdue-date { color: var(--ui-blocked); font-size: 11px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.timeline-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--ui-border-default);
  border-radius: var(--ui-radius-lg);
  background: var(--ui-paper);
  scrollbar-width: thin;
}
.timeline-table {
  min-width: calc(var(--tl-label-w) + var(--tl-days) * 52px);
  display: flex;
  flex-direction: column;
}
.timeline-grid-head {
  position: sticky;
  top: 0;
  z-index: 4;
  display: grid;
  grid-template-columns: var(--tl-label-w) 1fr;
  border-bottom: 1px solid var(--ui-line);
  background: var(--ui-surface-subtle);
}
.timeline-label-col {
  position: sticky;
  left: 0;
  background: var(--ui-paper);
}
.timeline-head-cell {
  z-index: 5;
  display: flex;
  align-items: center;
  padding: 8px 12px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ui-muted);
  border-right: 1px solid var(--ui-line);
  background: var(--ui-surface-subtle);
}
.timeline-days-head {
  display: grid;
  grid-template-columns: repeat(var(--tl-days), minmax(52px, 1fr));
}
.timeline-day-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 6px 2px;
  border-right: 1px solid var(--ui-line-subtle);
  font-size: 11px;
  color: var(--ui-muted);
  font-variant-numeric: tabular-nums;
}
.timeline-day-cell[data-weekend="true"] { background: var(--ui-control); }
.timeline-day-cell[data-today="true"] {
  background: var(--ui-brand-wash);
  color: var(--ui-brand);
  font-weight: 600;
}
.timeline-day-num { font-size: 11.5px; }
.timeline-rows { position: relative; display: flex; flex-direction: column; }
.timeline-grid-bg {
  position: absolute;
  inset: 0 0 0 var(--tl-label-w);
  display: grid;
  grid-template-columns: repeat(var(--tl-days), minmax(52px, 1fr));
  pointer-events: none;
  z-index: 0;
}
.timeline-today-hairline {
  position: absolute;
  top: 0;
  bottom: 0;
  left: calc(var(--tl-label-w) + (100% - var(--tl-label-w)) * (var(--tl-today) + 0.5) / var(--tl-days));
  width: 1.5px;
  background: var(--ui-brand);
  opacity: .5;
  pointer-events: none;
  z-index: 1;
}
.timeline-row {
  display: grid;
  grid-template-columns: var(--tl-label-w) 1fr;
  border-bottom: 1px solid var(--ui-line-subtle);
  height: 58px;
  min-height: 58px;
  contain: layout style;
}
.timeline-row-virtual {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 2;
}
.timeline-row:hover:not(.selected) { background: color-mix(in srgb, var(--ui-hover) 40%, transparent); }
.timeline-row:hover:not(.selected) .timeline-task-cell { background: var(--ui-surface-subtle); }
.timeline-row.selected { background: var(--ui-selection); }
.timeline-row.selected .timeline-task-cell { background: var(--ui-selection); }
.timeline-task-cell {
  z-index: 3;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 5px;
  padding: 7px 10px;
  border-right: 1px solid var(--ui-line);
  min-width: 0;
  cursor: pointer;
}
.timeline-task-cell:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: -2px; }
.timeline-task-top { display: flex; align-items: center; gap: 6px; min-width: 0; }
.timeline-task-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--ui-ink);
}
.timeline-locate {
  width: 24px;
  height: 24px;
  border-radius: var(--ui-radius-sm);
  color: var(--ui-icon-muted);
  opacity: 0;
  transition: opacity var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.timeline-row:hover .timeline-locate,
.timeline-row.selected .timeline-locate,
.timeline-row:focus-within .timeline-locate { opacity: 1; }
.timeline-locate:hover { background: var(--ui-surface-raised); color: var(--ui-brand); }
.timeline-task-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  font-size: 11px;
  color: var(--ui-muted);
}
.timeline-task-actions .inline-project {
  flex: 1 1 auto;
  min-width: 0;
  max-width: 96px;
  white-space: nowrap;
  overflow: hidden;
  overflow-wrap: normal;
  gap: 5px;
}
.timeline-task-actions .inline-project > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.timeline-shift-group {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
  margin-inline-start: auto;
  opacity: .78;
  transition: opacity var(--micro-time) var(--motion-ease);
}
.timeline-row:hover .timeline-shift-group,
.timeline-row.selected .timeline-shift-group,
.timeline-row:focus-within .timeline-shift-group { opacity: 1; }
.timeline-quick-btn {
  height: 24px;
  padding: 0 6px;
  border: 1px solid var(--ui-border-subtle);
  border-radius: var(--ui-radius-xs);
  background: var(--ui-surface-subtle);
  color: var(--ui-ink-secondary);
  font-size: 10.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.timeline-quick-btn:active:not(:disabled) { transform: scale(.97); }
.timeline-row:hover .timeline-quick-btn,
.timeline-row.selected .timeline-quick-btn {
  border-color: var(--ui-border-default);
  background: var(--ui-surface-raised);
}
.timeline-overdue-chip .timeline-quick-btn {
  border-color: transparent;
  background: var(--ui-control);
}
.timeline-quick-btn:hover:not(:disabled) {
  background: var(--ui-hover);
  border-color: var(--ui-border-default);
  color: var(--ui-brand);
}
.timeline-date-input {
  height: 24px;
  min-width: 124px;
  width: 126px;
  padding: 0 6px;
  border: 1px solid var(--ui-border-subtle);
  border-radius: var(--ui-radius-xs);
  background: transparent;
  color: var(--ui-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease);
}
.timeline-row:hover .timeline-date-input,
.timeline-row.selected .timeline-date-input {
  border-color: var(--ui-border-default);
  background: var(--ui-surface-raised);
  color: var(--ui-ink);
}
.timeline-date-input:focus {
  border-color: var(--ui-focus);
  background: var(--ui-surface-raised);
  color: var(--ui-ink);
  box-shadow: var(--ui-focus-ring);
  outline: 2px solid transparent;
}
.timeline-track {
  position: relative;
  display: grid;
  grid-template-columns: repeat(var(--tl-days), minmax(52px, 1fr));
  align-items: center;
  cursor: pointer;
}
.timeline-track-cell {
  grid-row: 1;
  height: 100%;
  border-right: 1px solid var(--ui-line-subtle);
}
.timeline-track-cell[data-weekend="true"] { background: color-mix(in srgb, var(--ui-control) 55%, transparent); }
.timeline-track-cell[data-today="true"] { background: color-mix(in srgb, var(--ui-brand-wash) 45%, transparent); }
.timeline-bar {
  position: relative;
  grid-row: 1;
  z-index: 2;
  margin: 0 3px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid color-mix(in srgb, var(--state-color) 32%, var(--ui-line));
  border-left: 3px solid var(--state-color);
  border-radius: var(--ui-radius-sm);
  background: var(--card-surface, var(--ui-card-todo));
  box-shadow: var(--ui-shadow-xs);
  color: var(--ui-ink);
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color var(--micro-time) var(--motion-ease);
}
.timeline-bar:hover { border-color: var(--state-color); }
.timeline-row.selected .timeline-bar {
  box-shadow: 0 0 0 1.5px var(--ui-brand);
}
.timeline-bar.clipped-left { border-left-width: 1px; border-top-left-radius: 0; border-bottom-left-radius: 0; }
.timeline-bar.clipped-right { border-top-right-radius: 0; border-bottom-right-radius: 0; }
.timeline-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 40px 16px;
  text-align: center;
  color: var(--ui-muted);
  font-size: 13px;
}
.timeline-empty p { max-width: 380px; line-height: 1.55; text-wrap: pretty; }
.timeline-empty-icon {
  display: inline-grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: var(--ui-radius-panel);
  background: var(--ui-control);
  color: var(--ui-brand);
}
[data-motion="reduced"] .timeline-span-btn:active:not(:disabled),
[data-motion="reduced"] .timeline-quick-btn:active:not(:disabled) {
  transform: none;
}
@media (prefers-reduced-motion: reduce) {
  :root:not([data-motion="expressive"]):not([data-motion="quiet"]) .timeline-span-btn:active:not(:disabled),
  :root:not([data-motion="expressive"]):not([data-motion="quiet"]) .timeline-quick-btn:active:not(:disabled) {
    transform: none;
  }
}
@media (hover: none) {
  .timeline-locate { opacity: 1; }
  .timeline-shift-group { opacity: 1; }
}
@media (max-width: 760px) {
  .timeline-date-input { font-size: 16px; }
}
@media (max-width: 640px) {
  .timeline-shell { --tl-label-w: 224px; padding: 2px 0 14px; }
  .timeline-task-actions .inline-project { display: none; }
  .timeline-shift-group { margin-inline-start: 0; }
}
</style>
