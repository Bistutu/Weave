<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import Icon from './Icon.vue'
import { message } from './api'
import { inheritsCompletion, taskState, toggledCompletion } from './completion'
import { dailyApi, formatShortDate, isDateOverdue, savedViewPresets } from './dailyViews'
import type { FilterViewReply, ReviewViewReply, TodayViewReply } from './dailyViews'
import { buildSparklineGeometry, fetchVelocityAnalytics, formatCycleHours } from './velocityAnalytics'
import type { AnalyticsViewReply } from './velocityAnalytics'
import { formatFocusDuration } from './focusTimer'
import { priorityLabels, statusLabels } from './model'
import type { Project, SavedView, Status, Task, TaskIndex } from './model'
import { isComposing } from './shortcuts'
import { handleTablistKeydown, prefersReducedMotion } from './focusTrap'
import { t } from './locale'

const props = defineProps<{
  mode: 'today' | 'review'
  projectId?: number
  projects: ReadonlyMap<number, Project>
  index: TaskIndex
  selected: number | null
  busy: boolean
  revision?: number
  savedViews?: readonly SavedView[]
}>()

const emit = defineEmits<{
  select: [id: number]
  locate: [id: number]
  status: [task: Task, status: Status]
  switchMode: [mode: 'today' | 'review']
  startFocus: [id: number]
}>()

const dailyTabs = ['today', 'review'] as const
const tablistEl = ref<HTMLElement>()
const reviewDays = ref(7)
const loading = ref(false)
const error = ref('')
const todayData = shallowRef<TodayViewReply>()
const reviewData = shallowRef<ReviewViewReply>()
const analyticsData = shallowRef<AnalyticsViewReply>()
const savedViews = shallowRef<SavedView[]>(props.savedViews ? [...props.savedViews] : [])
const activeSavedId = ref<number | null>(null)
const customFilterData = shallowRef<FilterViewReply>()
const creatingView = ref(false)
const newViewName = ref('')
const newViewQuery = ref('')
const presetFilledName = ref('')
const savingView = ref(false)
const scroller = ref<HTMLElement>()
let loadAbort: AbortController | undefined
let revisionTimer = 0

async function loadViewsList() {
  try {
    savedViews.value = await dailyApi.listSavedViews()
  } catch { /* Keep primary daily views usable */ }
}

async function loadData() {
  clearTimeout(revisionTimer)
  revisionTimer = 0
  loadAbort?.abort()
  const ctrl = loadAbort = new AbortController()
  loading.value = true
  error.value = ''
  try {
    if (activeSavedId.value !== null) {
      const sv = savedViews.value.find(v => v.id === activeSavedId.value)
      if (sv) {
        const res = await dailyApi.filter(sv.query, sv.projectId ?? props.projectId, ctrl.signal)
        if (loadAbort === ctrl) customFilterData.value = res
        return
      }
      activeSavedId.value = null
    }
    if (props.mode === 'today') {
      const res = await dailyApi.today(props.projectId, ctrl.signal)
      if (loadAbort === ctrl) todayData.value = res
    } else {
      const [res, analytics] = await Promise.all([
        dailyApi.review(reviewDays.value, props.projectId, ctrl.signal),
        fetchVelocityAnalytics(reviewDays.value, props.projectId, ctrl.signal).catch(() => undefined),
      ])
      if (loadAbort === ctrl) {
        reviewData.value = res
        analyticsData.value = analytics
      }
    }
  } catch (e) {
    if (!ctrl.signal.aborted) error.value = message(e)
  } finally {
    if (loadAbort === ctrl) loading.value = false
  }
}

watch([() => props.mode, () => props.projectId, reviewDays, activeSavedId], () => {
  void loadData()
}, { immediate: true })

watch(() => props.revision, (rev, prev) => {
  if (prev === undefined || rev === prev) return
  clearTimeout(revisionTimer)
  revisionTimer = window.setTimeout(() => {
    revisionTimer = 0
    void loadData()
    if (props.savedViews === undefined) void loadViewsList()
  }, 220)
})

watch(() => props.savedViews, list => {
  if (list) savedViews.value = [...list]
  else void loadViewsList()
}, { immediate: true })

onBeforeUnmount(() => {
  clearTimeout(revisionTimer)
  loadAbort?.abort()
})

const activeSavedView = computed(() => savedViews.value.find(v => v.id === activeSavedId.value))
const sparkline = computed(() => buildSparklineGeometry(analyticsData.value?.dailyCompleted ?? [], 280, 56))
const topAnalyticsTags = computed(() => (analyticsData.value?.tagCounts ?? []).slice(0, 6))

const defaultSectionLimit = 100
const sectionLimits = ref<Record<string, number>>({})
function limitFor(key: string) {
  return sectionLimits.value[key] ?? defaultSectionLimit
}
function expandSection(key: string) {
  sectionLimits.value = { ...sectionLimits.value, [key]: limitFor(key) + 200 }
}

interface DailyRowItem {
  task: Task
  state: ReturnType<typeof taskState>
  project?: Project
  inherited: boolean
}
function enrichTasks(tasks: readonly Task[], limit: number): { items: DailyRowItem[]; total: number; hidden: number } {
  const total = tasks.length
  const count = Math.min(total, limit)
  const items: DailyRowItem[] = new Array(count)
  for (let i = 0; i < count; i++) {
    const task = tasks[i]
    const indexed = props.index.tasks.get(task.id) ?? task
    items[i] = {
      task,
      state: taskState(indexed, props.index),
      project: props.projects.get(task.projectId),
      inherited: inheritsCompletion(task, props.index),
    }
  }
  return { items, total, hidden: total - count }
}

const customFilterRows = computed(() =>
  enrichTasks(customFilterData.value?.tasks ?? [], limitFor('custom')))

const todaySections = computed(() => {
  const d = todayData.value
  if (!d) return []
  return [
    { key: 'overdue', label: t('已逾期'), tone: 'blocked', ...enrichTasks(d.overdue ?? [], limitFor('today:overdue')) },
    { key: 'dueToday', label: t('今日到期'), tone: 'waiting', ...enrichTasks(d.dueToday ?? [], limitFor('today:dueToday')) },
    { key: 'doing', label: t('进行中'), tone: 'doing', ...enrichTasks(d.doing ?? [], limitFor('today:doing')) },
    { key: 'review', label: t('待验收'), tone: 'review', ...enrichTasks(d.review ?? [], limitFor('today:review')) },
    { key: 'readyLeaves', label: t('可立即开始'), tone: 'todo', ...enrichTasks(d.readyLeaves ?? [], limitFor('today:readyLeaves')) },
  ].filter(s => s.total > 0)
})

const reviewSections = computed(() => {
  const d = reviewData.value
  if (!d) return []
  return [
    { key: 'completedRecently', label: t('近期已完成'), tone: 'done', ...enrichTasks(d.completedRecently ?? [], limitFor('review:completedRecently')) },
    { key: 'blocked', label: t('受阻任务'), tone: 'blocked', ...enrichTasks(d.blocked ?? [], limitFor('review:blocked')) },
    { key: 'waiting', label: t('等待中'), tone: 'waiting', ...enrichTasks(d.waiting ?? [], limitFor('review:waiting')) },
    { key: 'overdue', label: t('已逾期'), tone: 'blocked', ...enrichTasks(d.overdue ?? [], limitFor('review:overdue')) },
  ].filter(s => s.total > 0)
})

function openSavedView(id: number) {
  activeSavedId.value = activeSavedId.value === id ? null : id
}

function closeCreateView() {
  creatingView.value = false
  newViewName.value = ''
  newViewQuery.value = ''
  presetFilledName.value = ''
}

function onCreateViewKeydown(event: KeyboardEvent) {
  if (isComposing(event)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeCreateView()
  }
}

function onTabsKeydown(event: KeyboardEvent) {
  handleTablistKeydown(event, dailyTabs, props.mode, next => {
    activeSavedId.value = null
    emit('switchMode', next)
  }, tablistEl.value)
}

function onRowKeydown(event: KeyboardEvent, id: number) {
  if (event.target !== event.currentTarget) return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    emit('select', id)
  }
}

function applyPreset(label: string, query: string) {
  const translated = t(label)
  if (!newViewName.value.trim() || newViewName.value === presetFilledName.value) {
    newViewName.value = translated
    presetFilledName.value = translated
  }
  newViewQuery.value = query
}

function scrollToSection(key: string) {
  scroller.value?.querySelector<HTMLElement>(`[data-daily-section="${key}"]`)
    ?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' })
}

async function submitSavedView() {
  const name = newViewName.value.trim()
  const query = newViewQuery.value.trim()
  if (!name || !query || savingView.value) return
  savingView.value = true
  error.value = ''
  try {
    const res = await dailyApi.createSavedView({ name, query, projectId: props.projectId })
    savedViews.value = [...savedViews.value, res.view]
    closeCreateView()
    activeSavedId.value = res.view.id
  } catch (e) {
    error.value = message(e)
  } finally {
    savingView.value = false
  }
}

async function removeSavedView(id: number) {
  if (savingView.value) return
  savingView.value = true
  error.value = ''
  try {
    await dailyApi.deleteSavedView(id)
    savedViews.value = savedViews.value.filter(v => v.id !== id)
    if (activeSavedId.value === id) activeSavedId.value = null
  } catch (e) {
    error.value = message(e)
  } finally {
    savingView.value = false
  }
}

function toggleTaskDone(task: Task) {
  if (props.busy || inheritsCompletion(task, props.index)) return
  emit('status', task, toggledCompletion(task.status))
}
</script>

<template>
  <section class="daily-shell" :aria-label="t(mode === 'today' ? '今日焦点' : '本周回顾')" data-testid="daily-focus-view">
    <header class="daily-header">
      <div ref="tablistEl" class="daily-tabs" role="tablist" :aria-label="t('每日执行视图')" @keydown="onTabsKeydown">
        <button id="daily-tab-today" type="button" role="tab" class="daily-tab"
          :aria-selected="activeSavedId === null && mode === 'today'"
          :tabindex="mode === 'today' ? 0 : -1" aria-controls="daily-tabpanel"
          @click="activeSavedId = null; emit('switchMode', 'today')">
          <Icon name="ready" :size="15" /><span>{{ t('今日焦点') }}</span>
        </button>
        <button id="daily-tab-review" type="button" role="tab" class="daily-tab"
          :aria-selected="activeSavedId === null && mode === 'review'"
          :tabindex="mode === 'review' ? 0 : -1" aria-controls="daily-tabpanel"
          @click="activeSavedId = null; emit('switchMode', 'review')">
          <Icon name="overview" :size="15" /><span>{{ t('本周回顾') }}</span>
        </button>
      </div>
      <div class="daily-header-actions">
        <select v-if="activeSavedId === null && mode === 'review'" v-model.number="reviewDays"
          class="daily-days-select" :aria-label="t('回顾周期')">
          <option :value="7">{{ t('近 7 天') }}</option>
          <option :value="14">{{ t('近 14 天') }}</option>
          <option :value="30">{{ t('近 30 天') }}</option>
        </select>
        <button type="button" class="button quiet daily-new-view" :aria-expanded="creatingView"
          @click="creatingView ? closeCreateView() : (creatingView = true)">
          <Icon name="plus" :size="14" />{{ t('新建筛选视图') }}
        </button>
      </div>
    </header>

    <div v-if="savedViews.length || creatingView" class="daily-saved-bar">
      <div v-if="savedViews.length" class="daily-saved-pills" role="group" :aria-label="t('已保存的筛选视图')">
        <div v-for="sv in savedViews" :key="sv.id" class="daily-saved-pill" :class="{ active: activeSavedId === sv.id }">
          <button type="button" class="daily-saved-trigger" :aria-pressed="activeSavedId === sv.id"
            :title="sv.query" @click="openSavedView(sv.id)">
            <span>{{ sv.name }}</span>
          </button>
          <button type="button" class="daily-saved-delete" :aria-label="t('删除视图') + ' ' + sv.name"
            :title="t('删除视图')" @click.stop="removeSavedView(sv.id)">
            <Icon name="close" :size="11" />
          </button>
        </div>
      </div>

      <form v-if="creatingView" class="daily-create-view" @submit.prevent="submitSavedView" @keydown="onCreateViewKeydown">
        <div class="daily-create-fields">
          <input v-model="newViewName" type="text" maxlength="60" :aria-label="t('视图名称')"
            :placeholder="t('视图名称，如：高优待办')" required>
          <input v-model="newViewQuery" type="text" maxlength="300" :aria-label="t('筛选表达式')"
            :placeholder="t('筛选条件，如：ready:true priority>=high')" required>
          <button type="submit" class="button primary" :disabled="savingView || !newViewName.trim() || !newViewQuery.trim()">
            {{ t('保存视图') }}
          </button>
          <button type="button" class="button quiet" @click="closeCreateView">{{ t('取消') }}</button>
        </div>
        <div class="daily-presets">
          <span>{{ t('快捷示例：') }}</span>
          <button v-for="preset in savedViewPresets" :key="preset.query" type="button" class="daily-preset-chip"
            @click="applyPreset(preset.label, preset.query)">
            {{ t(preset.label) }}
          </button>
        </div>
      </form>
    </div>

    <div v-if="error" class="workspace-error" role="alert">
      <Icon name="blocked" :size="16" /><span>{{ error }}</span>
      <button type="button" class="text-button" @click="loadData">{{ t('重试') }}</button>
      <button type="button" class="icon-button" :aria-label="t('关闭提示')" @click="error = ''"><Icon name="close" :size="14" /></button>
    </div>

    <div id="daily-tabpanel" ref="scroller" class="daily-scroll" role="tabpanel"
      :aria-labelledby="activeSavedId === null ? 'daily-tab-' + mode : undefined"
      :aria-label="activeSavedId !== null ? (activeSavedView?.name ?? t('已保存的筛选视图')) : undefined">
      <template v-if="activeSavedView && customFilterData">
        <div class="daily-filter-banner">
          <div>
            <h2>{{ activeSavedView.name }}</h2>
            <code>{{ activeSavedView.query }}</code>
          </div>
          <div class="daily-filter-banner-end">
            <span class="daily-stat-count">{{ t('{count} 项', { count: customFilterData.total }) }}</span>
            <button type="button" class="icon-button daily-banner-close" :aria-label="t('退出筛选视图')"
              :title="t('退出筛选视图')" @click="activeSavedId = null">
              <Icon name="close" :size="14" />
            </button>
          </div>
        </div>
        <div v-if="customFilterRows.items.length" class="daily-list">
          <div v-for="{ task, state, project, inherited } in customFilterRows.items" :key="task.id" class="daily-row"
            :class="{ selected: selected === task.id }" :data-task="task.id" :data-state="state" role="button" tabindex="0"
            :aria-pressed="selected === task.id" :aria-label="task.title"
            @click="emit('select', task.id)" @keydown="onRowKeydown($event, task.id)">
            <button type="button" class="daily-check" :aria-label="t('切换完成状态') + ' ' + task.title"
              :disabled="busy || inherited" @click.stop="toggleTaskDone(task)">
              <Icon :name="state" :size="15" />
            </button>
            <div class="daily-row-main">
              <span class="daily-row-title">{{ task.title }}</span>
              <span class="daily-row-meta">
                <span v-if="state !== 'todo'" class="task-state" :data-state="state">{{ t(statusLabels[state]) }}</span>
                <span v-if="project" class="inline-project">
                  <i :data-color="project.color"></i>{{ project.name }}
                </span>
                <span v-if="task.dueAt" class="daily-due" :class="{ overdue: isDateOverdue(task.dueAt) && task.status !== 'done' }">
                  {{ formatShortDate(task.dueAt) }}
                </span>
                <span v-if="task.priority" class="board-priority" :data-priority="task.priority">{{ t(priorityLabels[task.priority]) }}</span>
                <span v-for="tag in (task.tags ?? []).slice(0, 3)" :key="tag" class="daily-tag">#{{ tag }}</span>
                <span v-if="task.owner" class="node-owner">{{ task.owner }}</span>
                <span v-if="task.activeRun" class="agent-run-dot" :data-run-status="task.activeRun.status"
                  :title="t('Agent 运行中：{name}', { name: task.activeRun.agentName })">
                  <i aria-hidden="true"></i><span>{{ task.activeRun.agentName }}</span>
                </span>
              </span>
            </div>
            <div class="daily-row-actions">
              <button v-if="state !== 'done'" type="button" class="icon-button daily-focus-btn" :aria-label="t('开始专注')"
                :title="t('开始专注')" @click.stop="emit('startFocus', task.id)">
                <Icon name="timer" :size="14" />
              </button>
              <button type="button" class="icon-button daily-locate" :aria-label="t('在导图中定位')"
                :title="t('在导图中定位')" @click.stop="emit('locate', task.id)">
                <Icon name="focus" :size="14" />
              </button>
            </div>
          </div>
          <button v-if="customFilterRows.hidden > 0" type="button" class="button quiet daily-expand-btn"
            @click="expandSection('custom')">+{{ customFilterRows.hidden }}</button>
        </div>
        <p v-else class="daily-empty">{{ t('没有符合该筛选表达式的任务') }}</p>
      </template>

      <template v-else-if="mode === 'today' && todayData">
        <div class="daily-stats">
          <button type="button" class="daily-stat" data-tone="blocked" :disabled="!todayData.counts.overdue"
            @click="scrollToSection('overdue')"><span>{{ t('已逾期') }}</span><strong>{{ todayData.counts.overdue }}</strong></button>
          <button type="button" class="daily-stat" data-tone="waiting" :disabled="!todayData.counts.dueToday"
            @click="scrollToSection('dueToday')"><span>{{ t('今日到期') }}</span><strong>{{ todayData.counts.dueToday }}</strong></button>
          <button type="button" class="daily-stat" data-tone="doing" :disabled="!todayData.counts.doing"
            @click="scrollToSection('doing')"><span>{{ t('进行中') }}</span><strong>{{ todayData.counts.doing }}</strong></button>
          <button type="button" class="daily-stat" data-tone="review" :disabled="!todayData.counts.review"
            @click="scrollToSection('review')"><span>{{ t('待验收') }}</span><strong>{{ todayData.counts.review }}</strong></button>
          <button type="button" class="daily-stat" data-tone="todo" :disabled="!todayData.counts.readyLeaves"
            @click="scrollToSection('readyLeaves')"><span>{{ t('就绪任务') }}</span><strong>{{ todayData.counts.readyLeaves }}</strong></button>
        </div>
        <template v-if="todaySections.length">
          <section v-for="sec in todaySections" :key="sec.key" class="daily-section" :data-daily-section="sec.key">
            <h3 :data-tone="sec.tone">{{ sec.label }} <small>{{ sec.total }}</small></h3>
            <div class="daily-list">
              <div v-for="{ task, state, project, inherited } in sec.items" :key="task.id" class="daily-row"
                :class="{ selected: selected === task.id }" :data-task="task.id" :data-state="state" role="button" tabindex="0"
                :aria-pressed="selected === task.id" :aria-label="task.title"
                @click="emit('select', task.id)" @keydown="onRowKeydown($event, task.id)">
                <button type="button" class="daily-check" :aria-label="t('切换完成状态') + ' ' + task.title"
                  :disabled="busy || inherited" @click.stop="toggleTaskDone(task)">
                  <Icon :name="state" :size="15" />
                </button>
                <div class="daily-row-main">
                  <span class="daily-row-title">{{ task.title }}</span>
                  <span class="daily-row-meta">
                    <span v-if="project" class="inline-project">
                      <i :data-color="project.color"></i>{{ project.name }}
                    </span>
                    <span v-if="task.dueAt" class="daily-due" :class="{ overdue: isDateOverdue(task.dueAt) && task.status !== 'done' }">
                      {{ formatShortDate(task.dueAt) }}
                    </span>
                    <span v-if="task.priority" class="board-priority" :data-priority="task.priority">{{ t(priorityLabels[task.priority]) }}</span>
                    <span v-for="tag in (task.tags ?? []).slice(0, 3)" :key="tag" class="daily-tag">#{{ tag }}</span>
                    <span v-if="task.owner" class="node-owner">{{ task.owner }}</span>
                    <span v-if="task.activeRun" class="agent-run-dot" :data-run-status="task.activeRun.status"
                      :title="t('Agent 运行中：{name}', { name: task.activeRun.agentName })">
                      <i aria-hidden="true"></i><span>{{ task.activeRun.agentName }}</span>
                    </span>
                  </span>
                </div>
                <div class="daily-row-actions">
                  <button v-if="state !== 'done'" type="button" class="icon-button daily-focus-btn" :aria-label="t('开始专注')"
                    :title="t('开始专注')" @click.stop="emit('startFocus', task.id)">
                    <Icon name="timer" :size="14" />
                  </button>
                  <button type="button" class="icon-button daily-locate" :aria-label="t('在导图中定位')"
                    :title="t('在导图中定位')" @click.stop="emit('locate', task.id)">
                    <Icon name="focus" :size="14" />
                  </button>
                </div>
              </div>
              <button v-if="sec.hidden > 0" type="button" class="button quiet daily-expand-btn"
                @click="expandSection('today:' + sec.key)">+{{ sec.hidden }}</button>
            </div>
          </section>
        </template>
        <p v-else class="daily-empty">{{ t('今日暂无待聚焦任务，一切井然有序。') }}</p>
      </template>

      <template v-else-if="mode === 'review' && reviewData">
        <div class="daily-stats">
          <button type="button" class="daily-stat" data-tone="done" :disabled="!reviewData.counts.completedRecently"
            @click="scrollToSection('completedRecently')"><span>{{ t('近期完成') }}</span><strong>{{ reviewData.counts.completedRecently }}</strong></button>
          <div class="daily-stat is-static" data-tone="todo"><span>{{ t('活跃任务') }}</span><strong>{{ reviewData.counts.activeTasks }}</strong></div>
          <button type="button" class="daily-stat" data-tone="blocked" :disabled="!reviewData.counts.blocked"
            @click="scrollToSection('blocked')"><span>{{ t('受阻') }}</span><strong>{{ reviewData.counts.blocked }}</strong></button>
          <button type="button" class="daily-stat" data-tone="waiting" :disabled="!reviewData.counts.waiting"
            @click="scrollToSection('waiting')"><span>{{ t('等待中') }}</span><strong>{{ reviewData.counts.waiting }}</strong></button>
          <button type="button" class="daily-stat" data-tone="blocked" :disabled="!reviewData.counts.overdue"
            @click="scrollToSection('overdue')"><span>{{ t('已逾期') }}</span><strong>{{ reviewData.counts.overdue }}</strong></button>
        </div>
        <section v-if="analyticsData" class="analytics-card" data-testid="weekly-analytics"
          :aria-label="t('近 {days} 天完成趋势', { days: reviewDays })">
          <div class="analytics-spark-col">
            <div class="analytics-head">
              <h3>{{ t('近 {days} 天完成趋势', { days: reviewDays }) }}</h3>
              <small>{{ t('{count} 项完成', { count: sparkline.totalCompleted }) }}</small>
            </div>
            <svg class="analytics-sparkline" viewBox="0 0 280 56" role="img"
              :aria-label="t('近 {days} 天每日完成折线图', { days: reviewDays })">
              <path v-if="sparkline.areaPath" class="analytics-area" :d="sparkline.areaPath" />
              <path v-if="sparkline.linePath" class="analytics-line" :d="sparkline.linePath" />
              <circle v-for="dot in sparkline.dots" :key="dot.date" class="analytics-dot" :cx="dot.x" :cy="dot.y"
                :r="dot.count > 0 ? 2.6 : 1.5">
                <title>{{ dot.date }}: {{ dot.count }}</title>
              </circle>
            </svg>
          </div>
          <div class="analytics-metrics">
            <div class="analytics-metric">
              <span>{{ t('平均周期') }}</span>
              <strong data-testid="analytics-avg-cycle">{{ formatCycleHours(analyticsData.avgCycleHours, t) }}</strong>
            </div>
            <div class="analytics-metric">
              <span>{{ t('累计专注') }}</span>
              <strong data-testid="analytics-total-focus">{{ analyticsData.totalFocusSeconds > 0 ? formatFocusDuration(analyticsData.totalFocusSeconds, t) : '—' }}</strong>
            </div>
            <div v-if="topAnalyticsTags.length" class="analytics-tags" data-testid="analytics-top-tags">
              <span class="analytics-tags-label">{{ t('高频标签') }}</span>
              <div class="analytics-tags-list">
                <span v-for="item in topAnalyticsTags" :key="item.tag" class="daily-tag">#{{ item.tag }} <small>{{ item.count }}</small></span>
              </div>
            </div>
          </div>
        </section>
        <template v-if="reviewSections.length">
          <section v-for="sec in reviewSections" :key="sec.key" class="daily-section" :data-daily-section="sec.key">
            <h3 :data-tone="sec.tone">{{ sec.label }} <small>{{ sec.total }}</small></h3>
            <div class="daily-list">
              <div v-for="{ task, state, project, inherited } in sec.items" :key="task.id" class="daily-row"
                :class="{ selected: selected === task.id }" :data-task="task.id" :data-state="state" role="button" tabindex="0"
                :aria-pressed="selected === task.id" :aria-label="task.title"
                @click="emit('select', task.id)" @keydown="onRowKeydown($event, task.id)">
                <button type="button" class="daily-check" :aria-label="t('切换完成状态') + ' ' + task.title"
                  :disabled="busy || inherited" @click.stop="toggleTaskDone(task)">
                  <Icon :name="state" :size="15" />
                </button>
                <div class="daily-row-main">
                  <span class="daily-row-title">{{ task.title }}</span>
                  <span class="daily-row-meta">
                    <span class="task-state" :data-state="state">{{ t(statusLabels[state]) }}</span>
                    <span v-if="project" class="inline-project">
                      <i :data-color="project.color"></i>{{ project.name }}
                    </span>
                    <span v-if="task.completedAt" class="daily-due">{{ formatShortDate(task.completedAt) }}</span>
                    <span v-else-if="task.dueAt" class="daily-due" :class="{ overdue: isDateOverdue(task.dueAt) && task.status !== 'done' }">
                      {{ formatShortDate(task.dueAt) }}
                    </span>
                    <span v-if="task.priority" class="board-priority" :data-priority="task.priority">{{ t(priorityLabels[task.priority]) }}</span>
                    <span v-for="tag in (task.tags ?? []).slice(0, 3)" :key="tag" class="daily-tag">#{{ tag }}</span>
                    <span v-if="task.owner" class="node-owner">{{ task.owner }}</span>
                  </span>
                </div>
                <div class="daily-row-actions">
                  <button v-if="state !== 'done'" type="button" class="icon-button daily-focus-btn" :aria-label="t('开始专注')"
                    :title="t('开始专注')" @click.stop="emit('startFocus', task.id)">
                    <Icon name="timer" :size="14" />
                  </button>
                  <button type="button" class="icon-button daily-locate" :aria-label="t('在导图中定位')"
                    :title="t('在导图中定位')" @click.stop="emit('locate', task.id)">
                    <Icon name="focus" :size="14" />
                  </button>
                </div>
              </div>
              <button v-if="sec.hidden > 0" type="button" class="button quiet daily-expand-btn"
                @click="expandSection('review:' + sec.key)">+{{ sec.hidden }}</button>
            </div>
          </section>
        </template>
        <p v-else class="daily-empty">{{ t('所选回顾周期内暂无记录。') }}</p>
      </template>

      <p v-else-if="loading" class="daily-empty">{{ t('正在加载…') }}</p>
    </div>
  </section>
</template>

<style>
.daily-shell {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 4px 0 18px;
  max-width: 920px;
  width: 100%;
  margin: 0 auto;
  gap: 14px;
}
.daily-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--ui-line-subtle);
}
.daily-tabs {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border-radius: 9px;
  background: var(--ui-segment-track);
}
.daily-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 4px 12px;
  border: 0;
  border-radius: var(--ui-radius-sm);
  background: transparent;
  color: var(--ui-muted);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.daily-tab:hover { color: var(--ui-ink); }
.daily-tab:active:not(:disabled) { transform: scale(.97); }
.daily-tab[aria-selected="true"] {
  background: var(--ui-segment-active);
  color: var(--ui-brand);
  font-weight: 600;
  box-shadow: var(--ui-shadow-xs);
}
.daily-header-actions { display: flex; align-items: center; gap: 8px; }
.daily-days-select {
  height: 30px;
  padding: 0 28px 0 10px;
  border: 1px solid var(--ui-border-default);
  border-radius: var(--ui-radius-control);
  background-color: var(--ui-surface-raised);
  color: var(--ui-ink);
  font-size: 12px;
  font-weight: 500;
  transition: border-color var(--micro-time) var(--motion-ease);
}
.daily-days-select:focus {
  border-color: var(--ui-focus);
  box-shadow: var(--ui-focus-ring);
  outline: 2px solid transparent;
}
.daily-new-view { min-height: 30px; padding: 0 10px; font-size: 12px; display: inline-flex; align-items: center; gap: 4px; }
.daily-saved-bar { display: grid; gap: 10px; }
.daily-saved-pills { display: flex; flex-wrap: wrap; gap: 6px; }
.daily-saved-pill {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--ui-border-default);
  border-radius: var(--ui-radius-control);
  background: var(--ui-surface-subtle);
}
.daily-saved-pill.active {
  background: var(--ui-selection);
  border-color: color-mix(in srgb, var(--ui-brand) 40%, transparent);
  color: var(--ui-brand);
}
.daily-saved-trigger {
  min-height: 28px;
  padding: 0 9px;
  border: 0;
  border-radius: calc(var(--ui-radius-control) - 1px) 0 0 calc(var(--ui-radius-control) - 1px);
  background: transparent;
  color: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.daily-saved-pill.active .daily-saved-trigger { font-weight: 600; }
.daily-saved-trigger:hover { background: var(--ui-hover); }
.daily-saved-trigger:active:not(:disabled) { transform: scale(.97); }
.daily-saved-delete {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 28px;
  border: 0;
  border-radius: 0 calc(var(--ui-radius-control) - 1px) calc(var(--ui-radius-control) - 1px) 0;
  background: transparent;
  color: var(--ui-icon-muted);
  cursor: pointer;
  transition: background-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.daily-saved-delete:hover { color: var(--ui-danger); background: var(--ui-danger-tint); }
.daily-saved-delete:active:not(:disabled) { transform: scale(.97); }
.daily-saved-trigger:focus-visible,
.daily-saved-delete:focus-visible {
  position: relative;
  z-index: 1;
}
.daily-create-view {
  display: grid;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--ui-border-subtle);
  border-radius: var(--ui-radius-lg);
  background: var(--ui-surface-subtle);
}
.daily-create-fields { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.daily-create-fields input {
  flex: 1 1 180px;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--ui-border-default);
  border-radius: var(--ui-radius-sm);
  background: var(--ui-paper);
  color: var(--ui-ink);
  font-size: 12.5px;
  transition: border-color var(--micro-time) var(--motion-ease);
}
.daily-create-fields input:focus {
  border-color: var(--ui-focus);
  box-shadow: var(--ui-focus-ring);
  outline: 2px solid transparent;
}
.daily-create-fields .button { min-height: 32px; padding: 0 12px; border-radius: var(--ui-radius-sm); font-size: 12.5px; }
.daily-presets { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 11.5px; color: var(--ui-muted); }
.daily-preset-chip {
  padding: 3px 8px;
  border: 1px solid var(--ui-border-default);
  border-radius: var(--ui-radius-sm);
  background: var(--ui-surface-raised);
  color: var(--ui-ink-secondary);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.daily-preset-chip:hover { background: var(--ui-hover); color: var(--ui-brand); }
.daily-preset-chip:active:not(:disabled) { transform: scale(.97); }
.daily-scroll { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 18px; padding-bottom: 24px; scrollbar-width: thin; }
.daily-stats {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  border: 1px solid var(--ui-border-subtle);
  border-radius: var(--ui-radius-lg);
  background: var(--ui-surface-subtle);
  overflow: hidden;
}
.daily-stat {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  padding: 11px 14px;
  border: 0;
  border-radius: 0;
  background: transparent;
  text-align: left;
  transition: background-color var(--micro-time) var(--motion-ease);
}
.daily-stat + .daily-stat {
  border-left: 1px solid var(--ui-line-subtle);
}
button.daily-stat:not(:disabled):hover {
  background: var(--ui-hover);
}
button.daily-stat:focus-visible {
  outline: 2px solid var(--ui-focus);
  outline-offset: -2px;
  z-index: 1;
}
button.daily-stat:disabled { opacity: 1; cursor: default; }
.daily-stat span { font-size: 11.5px; font-weight: 500; color: var(--ui-muted); line-height: 1.3; }
.daily-stat strong { font-size: 19px; font-weight: 600; line-height: 1.2; letter-spacing: -.02em; font-variant-numeric: tabular-nums; color: var(--ui-ink); }
.daily-stat[data-tone="blocked"] strong { color: var(--ui-blocked); }
.daily-stat[data-tone="doing"] strong { color: var(--ui-doing); }
.daily-stat[data-tone="waiting"] strong { color: var(--ui-waiting); }
.daily-stat[data-tone="review"] strong { color: var(--ui-review); }
.daily-stat[data-tone="done"] strong { color: var(--ui-done); }
button.daily-stat:disabled strong { color: var(--ui-muted); }
.daily-filter-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border: 1px solid var(--ui-border-subtle);
  border-radius: var(--ui-radius-lg);
  background: var(--ui-surface-subtle);
}
.daily-filter-banner h2 { font-size: 15px; font-weight: 600; letter-spacing: -.015em; margin: 0 0 2px; }
.daily-filter-banner code { font-family: var(--ui-font-mono); font-size: 11.5px; color: var(--ui-muted); }
.daily-filter-banner-end { display: inline-flex; align-items: center; gap: 8px; flex: none; }
.daily-banner-close { width: 26px; height: 26px; border-radius: var(--ui-radius-sm); }
.daily-stat-count { font-size: 12px; color: var(--ui-muted); font-variant-numeric: tabular-nums; }
.daily-section { display: grid; gap: 8px; }
.daily-section h3 {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 2px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-muted);
  margin: 0;
}
.daily-section h3[data-tone="blocked"] { color: var(--ui-blocked); }
.daily-section h3[data-tone="doing"] { color: var(--ui-doing); }
.daily-section h3[data-tone="waiting"] { color: var(--ui-waiting); }
.daily-section h3[data-tone="review"] { color: var(--ui-review); }
.daily-section h3[data-tone="done"] { color: var(--ui-done); }
.daily-section h3 small { font-weight: 500; font-variant-numeric: tabular-nums; color: var(--ui-muted); }
.daily-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--ui-border-subtle);
  border-radius: var(--ui-radius-lg);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-xs);
  overflow: hidden;
}
.daily-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 0;
  border-radius: 0;
  background: transparent;
  cursor: pointer;
  contain: layout style;
}
.daily-row + .daily-row {
  border-top: 1px solid var(--ui-line-subtle);
}
.daily-expand-btn {
  width: 100%;
  min-height: 32px;
  padding: 0 12px;
  border-top: 1px solid var(--ui-line-subtle);
  border-radius: 0;
  background: var(--ui-surface-subtle);
  box-shadow: none;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.daily-row:hover { background: var(--ui-surface-subtle); }
.daily-row.selected { background: var(--ui-selection); }
.daily-row.selected:hover { background: color-mix(in srgb, var(--ui-selection) 92%, var(--ui-brand)); }
.daily-row:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: -2px; }
.daily-check {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: var(--ui-radius-sm);
  background: transparent;
  color: var(--state-color, var(--ui-muted));
  cursor: pointer;
  transition: background-color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.daily-check:hover:not(:disabled) { background: var(--ui-control); }
.daily-check:active:not(:disabled) { transform: scale(.97); }
.daily-row-main { flex: 1; min-width: 0; display: grid; gap: 3px; }
.daily-row-title { font-size: 13.5px; font-weight: 500; color: var(--ui-ink); overflow-wrap: anywhere; }
.daily-row[data-state="done"] .daily-row-title { color: var(--ui-done-title); }
.daily-row-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; font-size: 11.5px; color: var(--ui-muted); }
.daily-due {
  padding: 1px 6px;
  border-radius: var(--ui-radius-xs);
  background: var(--ui-control);
  font-variant-numeric: tabular-nums;
}
.daily-due.overdue { background: var(--ui-tint-blocked); color: var(--ui-blocked); font-weight: 600; }
.daily-tag {
  padding: 1px 6px;
  border-radius: var(--ui-radius-xs);
  background: var(--ui-brand-wash);
  color: var(--ui-brand);
  font-size: 11px;
  font-weight: 500;
}
.daily-row-actions { flex: none; display: inline-flex; align-items: center; gap: 2px; }
.daily-focus-btn {
  width: 28px;
  height: 28px;
  border-radius: var(--ui-radius-sm);
  color: var(--ui-icon-muted);
  opacity: 0;
  transition: opacity var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.daily-locate {
  width: 28px;
  height: 28px;
  border-radius: var(--ui-radius-sm);
  color: var(--ui-icon-muted);
  transition: background-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.daily-row:hover .daily-focus-btn,
.daily-row.selected .daily-focus-btn,
.daily-row:focus-within .daily-focus-btn { opacity: 1; }
.daily-focus-btn:hover, .daily-locate:hover { background: var(--ui-surface-raised); color: var(--ui-ink); }
.daily-empty { text-align: center; padding: 36px 12px; color: var(--ui-muted); font-size: 13px; text-wrap: pretty; }
.analytics-card {
  display: grid;
  grid-template-columns: minmax(220px, 1.3fr) minmax(200px, 1fr);
  gap: 16px;
  padding: 12px 14px;
  border: 1px solid var(--ui-border-subtle);
  border-radius: var(--ui-radius-lg);
  background: var(--ui-surface-subtle);
}
.analytics-spark-col { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.analytics-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.analytics-head h3 { margin: 0; font-size: 12px; font-weight: 600; color: var(--ui-ink-secondary); }
.analytics-head small { font-size: 11.5px; color: var(--ui-muted); font-variant-numeric: tabular-nums; }
.analytics-sparkline { width: 100%; height: 56px; display: block; overflow: visible; }
.analytics-area { fill: color-mix(in srgb, var(--ui-brand) 12%, transparent); }
.analytics-line { fill: none; stroke: var(--ui-brand); stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.analytics-dot { fill: var(--ui-brand); }
.analytics-metrics { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 12px; align-content: start; }
.analytics-metric { display: flex; flex-direction: column; gap: 2px; }
.analytics-metric span { font-size: 11px; font-weight: 500; color: var(--ui-muted); }
.analytics-metric strong { font-size: 15px; font-weight: 600; color: var(--ui-ink); font-variant-numeric: tabular-nums; }
.analytics-tags { grid-column: 1 / -1; display: flex; flex-direction: column; gap: 5px; }
.analytics-tags-label { font-size: 11px; font-weight: 500; color: var(--ui-muted); }
.analytics-tags-list { display: flex; flex-wrap: wrap; gap: 5px; }
.analytics-tags-list .daily-tag small { margin-left: 3px; font-weight: 500; font-variant-numeric: tabular-nums; }
[data-motion="reduced"] .daily-tab:active:not(:disabled),
[data-motion="reduced"] .daily-saved-trigger:active:not(:disabled),
[data-motion="reduced"] .daily-saved-delete:active:not(:disabled),
[data-motion="reduced"] .daily-preset-chip:active:not(:disabled),
[data-motion="reduced"] .daily-check:active:not(:disabled) {
  transform: none;
}
@media (prefers-reduced-motion: reduce) {
  :root:not([data-motion="expressive"]):not([data-motion="quiet"]) .daily-tab:active:not(:disabled),
  :root:not([data-motion="expressive"]):not([data-motion="quiet"]) .daily-saved-trigger:active:not(:disabled),
  :root:not([data-motion="expressive"]):not([data-motion="quiet"]) .daily-saved-delete:active:not(:disabled),
  :root:not([data-motion="expressive"]):not([data-motion="quiet"]) .daily-preset-chip:active:not(:disabled),
  :root:not([data-motion="expressive"]):not([data-motion="quiet"]) .daily-check:active:not(:disabled) {
    transform: none;
  }
}
@media (hover: none) {
  .daily-focus-btn, .daily-locate { opacity: 1; }
}
@media (max-width: 760px) {
  .daily-create-fields input,
  .daily-days-select { font-size: 16px; }
}
@media (max-width: 640px) {
  .daily-shell { padding: 2px 0 16px; }
  .daily-stats { display: flex; flex-wrap: wrap; }
  .daily-stat {
    flex: 1 1 104px;
    padding: 10px 12px;
    border-left: 0;
    box-shadow: inset -1px 0 0 var(--ui-line-subtle), inset 0 -1px 0 var(--ui-line-subtle);
  }
  .daily-stat + .daily-stat { border-left: 0; }
  .analytics-card { grid-template-columns: 1fr; }
}
</style>
