<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import Icon from './Icon.vue'
import { ApiError, message } from './api'
import { clampReviewIndex, fetchActiveRuns, formatRemainingTtl, releaseTaskRun } from './agentCockpit'
import type { ActiveRunItem, ActiveRunsResponse, ReleaseRunResponse } from './agentCockpit'
import { safeArtifactLinks, shortCommitSha, submitTaskReview } from './taskRuns'
import type { ReviewDecisionResponse } from './taskRuns'
import type { TaskIndex } from './model'
import { isComposing, isEditingTarget } from './shortcuts'
import { prefersReducedMotion, trapFocusKeydown } from './focusTrap'
import { t } from './locale'

const props = defineProps<{
  index: TaskIndex
  revision?: number
  busy?: boolean
}>()

const emit = defineEmits<{
  close: []
  jumpTask: [id: number]
  reviewed: [ReviewDecisionResponse]
  released: [ReleaseRunResponse]
}>()

const visible = ref(true)
let closing = false
const drawer = ref<HTMLElement>()
const data = shallowRef<ActiveRunsResponse>()
const loading = ref(false)
const error = ref('')
const activeIdx = ref(0)
const reviewNote = ref('')
const rejectArmed = ref(false)
const actionBusy = ref('')
const fetchedAt = ref(Date.now())
const nowMs = ref(Date.now())
let abortCtrl: AbortController | undefined
let tickTimer = 0

function requestClose() {
  if (closing) return
  closing = true
  if (prefersReducedMotion()) emit('close')
  else visible.value = false
}

const running = computed(() => data.value?.running ?? [])
const pendingReview = computed(() => data.value?.pendingReview ?? [])
const activeReviewItem = computed(() => pendingReview.value[activeIdx.value])
const totalCount = computed(() => running.value.length + pendingReview.value.length)

function elapsedSinceFetch() {
  return Math.max(0, nowMs.value - fetchedAt.value)
}

function ttlFor(item: ActiveRunItem) {
  return formatRemainingTtl(item.remainingSeconds, elapsedSinceFetch())
}

function acceptanceProgress(taskId: number): { done: number; total: number } | undefined {
  const task = props.index.tasks.get(taskId)
  if (!task) return undefined
  if (task.acceptanceTotal && task.acceptanceTotal > 0) {
    return { done: task.acceptanceDone ?? 0, total: task.acceptanceTotal }
  }
  if (task.acceptanceCriteria?.length) {
    return {
      done: task.acceptanceCriteria.filter(c => c.done).length,
      total: task.acceptanceCriteria.length,
    }
  }
  return undefined
}

async function loadRuns() {
  abortCtrl?.abort()
  const ctrl = abortCtrl = new AbortController()
  loading.value = true
  error.value = ''
  try {
    const res = await fetchActiveRuns(ctrl.signal)
    if (abortCtrl !== ctrl) return
    data.value = res
    fetchedAt.value = Date.now()
    nowMs.value = fetchedAt.value
    if (activeIdx.value >= res.pendingReview.length) {
      activeIdx.value = Math.max(0, res.pendingReview.length - 1)
    }
  } catch (e) {
    if (!ctrl.signal.aborted) error.value = message(e)
  } finally {
    if (abortCtrl === ctrl) loading.value = false
  }
}

let runsDebounce = 0
watch(() => props.revision, (_rev, prev) => {
  clearTimeout(runsDebounce)
  if (prev === undefined) {
    void loadRuns()
  } else {
    runsDebounce = window.setTimeout(() => { void loadRuns() }, 250)
  }
}, { immediate: true })
watch(activeIdx, () => {
  reviewNote.value = ''
  rejectArmed.value = false
})

watch(() => running.value.length > 0, hasRunning => {
  clearInterval(tickTimer)
  if (hasRunning) {
    tickTimer = window.setInterval(() => { nowMs.value = Date.now() }, 1000)
  }
}, { immediate: true })

onMounted(() => {
  void nextTick(() => drawer.value?.focus({ preventScroll: true }))
})

onBeforeUnmount(() => {
  clearTimeout(runsDebounce)
  abortCtrl?.abort()
  clearInterval(tickTimer)
})

async function handleRelease(item: ActiveRunItem) {
  if (actionBusy.value || props.busy) return
  actionBusy.value = `release:${item.run.id}`
  error.value = ''
  try {
    const res = await releaseTaskRun(item.taskId, item.run.id)
    emit('released', res)
    await loadRuns()
  } catch (e) {
    error.value = message(e)
    if (e instanceof ApiError && e.status === 409) await loadRuns()
  } finally {
    actionBusy.value = ''
  }
}

async function handleReview(item: ActiveRunItem, action: 'approve' | 'reject') {
  if (actionBusy.value || props.busy) return
  actionBusy.value = `${action}:${item.run.id}`
  error.value = ''
  try {
    const version = props.index.tasks.get(item.taskId)?.version ?? 1
    const res = await submitTaskReview(item.taskId, {
      action,
      note: reviewNote.value,
      version,
      runId: item.run.id,
    })
    reviewNote.value = ''
    rejectArmed.value = false
    emit('reviewed', res)
    await loadRuns()
    void nextTick(() => drawer.value?.focus({ preventScroll: true }))
  } catch (e) {
    error.value = message(e)
    if (e instanceof ApiError && e.status === 409) await loadRuns()
  } finally {
    actionBusy.value = ''
  }
}

function activeNoteInput() {
  return drawer.value?.querySelector<HTMLInputElement>('[data-testid="cockpit-review-note"]') ?? null
}

function armReject() {
  rejectArmed.value = true
  void nextTick(() => {
    const input = activeNoteInput()
    input?.focus()
    input?.select()
  })
}

function submitRejectFromInput() {
  const item = activeReviewItem.value
  if (item) void handleReview(item, 'reject')
}

function onReviewCardKeydown(event: KeyboardEvent, idx: number) {
  if (isComposing(event) || event.target !== event.currentTarget) return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    activeIdx.value = idx
  }
}

function onKeydown(event: KeyboardEvent) {
  if (isComposing(event)) return
  if (trapFocusKeydown(event, drawer.value)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    if (rejectArmed.value && document.activeElement === activeNoteInput()) {
      rejectArmed.value = false
      drawer.value?.focus({ preventScroll: true })
      return
    }
    requestClose()
    return
  }
  if (isEditingTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return
  const key = event.key.toLowerCase()
  const count = pendingReview.value.length
  if (!count) return
  if (key === 'j' || event.key === 'ArrowDown') {
    event.preventDefault()
    activeIdx.value = clampReviewIndex(activeIdx.value, count, 1)
  } else if (key === 'k' || event.key === 'ArrowUp') {
    event.preventDefault()
    activeIdx.value = clampReviewIndex(activeIdx.value, count, -1)
  } else if (key === 'a') {
    event.preventDefault()
    if (activeReviewItem.value) void handleReview(activeReviewItem.value, 'approve')
  } else if (key === 'r') {
    event.preventDefault()
    if (!activeReviewItem.value) return
    if (reviewNote.value.trim()) void handleReview(activeReviewItem.value, 'reject')
    else armReject()
  }
}
</script>

<template>
  <Transition name="cockpit-slide" appear @after-leave="emit('close')">
    <div v-if="visible" class="cockpit-scrim" role="presentation" @pointerdown.self="requestClose">
      <aside ref="drawer" class="cockpit-drawer" role="dialog" aria-modal="true" tabindex="-1"
        :aria-label="t('Agent 指挥台')" data-testid="agent-cockpit-drawer" @keydown="onKeydown">
        <header class="cockpit-head">
          <div class="cockpit-title-row">
            <Icon name="cockpit" :size="17" />
            <h2>{{ t('Agent 指挥台') }}</h2>
            <span v-if="totalCount" class="cockpit-total">{{ totalCount }}</span>
          </div>
          <div class="cockpit-head-actions">
            <button type="button" class="icon-button" :disabled="loading" :aria-label="t('刷新')" :title="t('刷新')" @click="loadRuns">
              <Icon name="sync" :size="15" />
            </button>
            <button type="button" class="icon-button" :aria-label="t('关闭')" :title="t('关闭') + ' (Esc)'" @click="requestClose">
              <Icon name="close" :size="16" />
            </button>
          </div>
        </header>

      <div class="cockpit-body">
        <p v-if="error" class="cockpit-error" role="alert">{{ error }}</p>

        <section v-if="running.length" class="cockpit-section" data-testid="cockpit-running-section">
          <div class="cockpit-section-head">
            <h3>{{ t('正在执行') }} <small>{{ running.length }}</small></h3>
          </div>
          <div class="cockpit-list">
            <article v-for="item in running" :key="item.run.id" class="cockpit-card" data-testid="cockpit-running-item">
              <div class="cockpit-card-top">
                <button type="button" class="cockpit-task-link" @click="emit('jumpTask', item.taskId); emit('close')">
                  <span class="cockpit-dot" data-run-status="running"></span>
                  <span>{{ item.taskTitle }}</span>
                </button>
                <span class="cockpit-ttl" :class="{ expired: ttlFor(item).expired }" :title="t('剩余认领时间')" data-testid="cockpit-lease-ttl">
                  {{ ttlFor(item).label }}
                </span>
              </div>
              <div class="cockpit-meta">
                <span>{{ item.run.agentName }}</span>
                <span>·</span>
                <span>{{ item.projectName }}</span>
                <code v-if="item.run.branch">{{ item.run.branch }}</code>
              </div>
              <div class="cockpit-card-actions">
                <button type="button" class="button ghost cockpit-release-btn" data-testid="release-lease-btn"
                  :disabled="!!actionBusy || busy" @click="handleRelease(item)">
                  {{ t(actionBusy === `release:${item.run.id}` ? '正在释放…' : '释放认领') }}
                </button>
              </div>
            </article>
          </div>
        </section>

        <section v-if="pendingReview.length" class="cockpit-section" data-testid="cockpit-review-section">
          <div class="cockpit-section-head">
            <h3>{{ t('待验收队列') }} <small>{{ pendingReview.length }}</small></h3>
            <span class="cockpit-kbd-hint">{{ t('J/K 切换 · A 通过 · R 打回') }}</span>
          </div>
          <div class="cockpit-list">
            <article v-for="(item, idx) in pendingReview" :key="item.run.id" class="cockpit-card cockpit-review-card"
              :class="{ active: idx === activeIdx }" :data-active="idx === activeIdx"
              :aria-current="idx === activeIdx ? 'true' : undefined" tabindex="0"
              data-testid="cockpit-review-item" @click="activeIdx = idx" @keydown="onReviewCardKeydown($event, idx)">
              <div class="cockpit-card-top">
                <button type="button" class="cockpit-task-link" @click.stop="emit('jumpTask', item.taskId); emit('close')">
                  <span class="cockpit-dot" data-run-status="review"></span>
                  <span>{{ item.taskTitle }}</span>
                </button>
                <span v-if="acceptanceProgress(item.taskId)" class="cockpit-ac-badge" data-testid="cockpit-ac-progress">
                  <Icon name="check" :size="11" />
                  <span>{{ acceptanceProgress(item.taskId)!.done }}/{{ acceptanceProgress(item.taskId)!.total }}</span>
                </span>
              </div>
              <div class="cockpit-meta">
                <span>{{ item.run.agentName }}</span>
                <span>·</span>
                <span>{{ item.projectName }}</span>
                <code v-if="item.run.branch">{{ item.run.branch }}</code>
                <code v-if="item.run.commitSha">{{ shortCommitSha(item.run.commitSha) }}</code>
              </div>
              <p v-if="item.run.diffSummary" class="cockpit-summary">
                <strong>{{ t('变更摘要') }}</strong> {{ item.run.diffSummary }}
              </p>
              <p v-if="item.run.testSummary" class="cockpit-summary">
                <strong>{{ t('测试摘要') }}</strong> {{ item.run.testSummary }}
              </p>
              <div v-if="safeArtifactLinks(item.run.artifactLinks).length" class="cockpit-artifacts">
                <a v-for="(art, ai) in safeArtifactLinks(item.run.artifactLinks)" :key="art.url + ':' + ai"
                  :href="art.url" target="_blank" rel="noopener noreferrer" class="task-link" @click.stop>
                  <Icon name="external" :size="12" /><span>{{ art.label || art.url }}</span>
                </a>
              </div>
              <div v-if="idx === activeIdx" class="cockpit-triage" @click.stop>
                <form class="cockpit-note-form" @submit.prevent="submitRejectFromInput">
                  <input v-model="reviewNote" type="text" maxlength="1000"
                    class="cockpit-note-input" data-testid="cockpit-review-note"
                    :aria-label="t('验收批注')"
                    :placeholder="t(rejectArmed ? '输入打回批注，回车确认…' : '验收批注（打回修改时建议填写）…')"
                    :disabled="!!actionBusy || busy">
                </form>
                <div class="cockpit-triage-buttons">
                  <button type="button" class="button primary" data-testid="cockpit-approve-btn"
                    :disabled="!!actionBusy || busy" @click="handleReview(item, 'approve')">
                    <Icon name="check" :size="13" />
                    <span>{{ t(actionBusy === `approve:${item.run.id}` ? '正在通过…' : '通过验收') }}</span>
                    <kbd aria-hidden="true">A</kbd>
                  </button>
                  <button type="button" class="button ghost cockpit-reject-btn" data-testid="cockpit-reject-btn"
                    :disabled="!!actionBusy || busy" @click="handleReview(item, 'reject')">
                    <span>{{ t(actionBusy === `reject:${item.run.id}` ? '正在打回…' : '打回修改') }}</span>
                    <kbd aria-hidden="true">R</kbd>
                  </button>
                </div>
              </div>
            </article>
          </div>
        </section>

        <div v-if="!loading && !running.length && !pendingReview.length" class="cockpit-empty" data-testid="cockpit-empty">
          <Icon name="cockpit" :size="26" />
          <strong>{{ t('暂无运行中的 Agent 或待验收任务') }}</strong>
          <p>{{ t('当 AI 助手认领任务或提交结果时，会显示在这里。') }}</p>
        </div>
        <p v-else-if="loading && !data" class="cockpit-empty">{{ t('正在加载…') }}</p>
      </div>
      </aside>
    </div>
  </Transition>
</template>

<style>
.cockpit-scrim {
  position: fixed;
  inset: 0;
  z-index: 38;
  display: flex;
  justify-content: flex-end;
  background: var(--ui-scrim);
}
.cockpit-drawer {
  width: min(460px, 100vw);
  height: 100%;
  display: flex;
  flex-direction: column;
  border-left: 1px solid transparent;
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-dialog);
  outline: none;
}
.cockpit-slide-enter-active {
  transition: opacity var(--panel-enter-time) var(--motion-ease-drawer);
}
.cockpit-slide-leave-active {
  transition: opacity var(--panel-exit-time) var(--motion-ease-drawer);
  pointer-events: none;
}
.cockpit-slide-enter-active .cockpit-drawer {
  transition: opacity var(--panel-enter-time) var(--motion-ease-drawer), transform var(--panel-enter-time) var(--motion-ease-drawer);
}
.cockpit-slide-leave-active .cockpit-drawer {
  transition: opacity var(--panel-exit-time) var(--motion-ease-drawer), transform var(--panel-exit-time) var(--motion-ease-drawer);
}
.cockpit-slide-enter-from,
.cockpit-slide-leave-to {
  opacity: 0;
}
.cockpit-slide-enter-from .cockpit-drawer,
.cockpit-slide-leave-to .cockpit-drawer {
  opacity: .6;
  transform: translateX(16px);
}
[data-motion="reduced"] .cockpit-slide-enter-active,
[data-motion="reduced"] .cockpit-slide-leave-active,
[data-motion="reduced"] .cockpit-slide-enter-active .cockpit-drawer,
[data-motion="reduced"] .cockpit-slide-leave-active .cockpit-drawer {
  transition: none;
}
.cockpit-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 14px 14px 12px 18px;
  border-bottom: 1px solid var(--ui-line-subtle);
}
.cockpit-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--ui-ink);
}
.cockpit-title-row h2 {
  margin: 0;
  font-size: 15.5px;
  font-weight: 600;
  letter-spacing: -.015em;
}
.cockpit-total {
  padding: 1px 7px;
  border-radius: var(--ui-radius-xs);
  background: var(--ui-brand-wash);
  color: var(--ui-brand);
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.cockpit-head-actions { display: flex; align-items: center; gap: 4px; }
.cockpit-head-actions .icon-button { width: 28px; height: 28px; border-radius: var(--ui-radius-sm); color: var(--ui-muted); }
.cockpit-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 16px 18px 24px;
  display: flex;
  flex-direction: column;
  gap: 20px;
  scrollbar-width: thin;
}
.cockpit-error {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--ui-radius-sm);
  background: var(--ui-danger-tint);
  color: var(--ui-danger);
  font-size: 12px;
}
.cockpit-section { display: flex; flex-direction: column; gap: 8px; }
.cockpit-section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.cockpit-section-head h3 {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-muted);
}
.cockpit-section-head h3 small { margin-left: 4px; font-weight: 500; font-variant-numeric: tabular-nums; }
.cockpit-kbd-hint { font-size: 11px; color: var(--ui-muted); }
.cockpit-list { display: flex; flex-direction: column; gap: 8px; }
.cockpit-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 12px 13px;
  border: 1px solid var(--ui-border-subtle);
  border-radius: var(--ui-radius-lg);
  background: var(--ui-surface-subtle);
  transition: border-color var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease);
}
.cockpit-review-card {
  position: relative;
  cursor: pointer;
}
.cockpit-review-card::before {
  content: '';
  position: absolute;
  inset-block: 10px;
  inset-inline-start: 0;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: transparent;
  transition: background-color var(--micro-time) var(--motion-ease);
}
.cockpit-review-card:hover:not(.active) {
  border-color: var(--ui-border-default);
  background: var(--ui-control);
}
.cockpit-review-card.active {
  border-color: transparent;
  background: var(--ui-surface-raised);
  background: color-mix(in srgb, var(--ui-surface-raised) 86%, var(--ui-brand-wash));
  box-shadow: var(--ui-shadow-card);
}
.cockpit-review-card.active::before {
  background: var(--ui-brand);
}
.cockpit-review-card:focus-visible {
  outline: 2px solid var(--ui-focus);
  outline-offset: 2px;
}
.cockpit-card-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.cockpit-task-link {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 0;
  border: 0;
  border-radius: var(--ui-radius-xs);
  background: transparent;
  color: var(--ui-ink);
  font-size: 13.5px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  transition: color var(--micro-time) var(--motion-ease);
}
.cockpit-task-link:hover { color: var(--ui-brand); }
.cockpit-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--ui-muted);
}
.cockpit-dot[data-run-status="running"] { background: var(--ui-doing); }
.cockpit-dot[data-run-status="review"] { background: var(--ui-review); }
.cockpit-ttl {
  flex: none;
  padding: 2px 6px;
  border-radius: var(--ui-radius-xs);
  background: var(--ui-tint-doing);
  color: var(--ui-doing);
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.cockpit-ttl.expired { background: var(--ui-tint-blocked); color: var(--ui-blocked); }
.cockpit-ac-badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
  border-radius: var(--ui-radius-xs);
  background: var(--ui-tint-done);
  color: var(--ui-done);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.cockpit-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--ui-muted);
}
.cockpit-meta code {
  padding: 1px 5px;
  border-radius: var(--ui-radius-xs);
  background: var(--ui-control);
  color: var(--ui-ink-secondary);
  font-family: var(--ui-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
}
.cockpit-summary {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ui-ink-secondary);
  overflow-wrap: anywhere;
}
.cockpit-summary strong { color: var(--ui-muted); font-weight: 600; margin-right: 4px; }
.cockpit-artifacts { display: flex; flex-direction: column; gap: 3px; }
.cockpit-card-actions { display: flex; justify-content: flex-end; }
.cockpit-release-btn { min-height: 28px; padding: 0 10px; border-radius: var(--ui-radius-sm); font-size: 12px; color: var(--ui-danger); }
.cockpit-triage { display: flex; flex-direction: column; gap: 8px; padding-top: 8px; border-top: 1px solid var(--ui-line-subtle); }
.cockpit-note-form { display: flex; }
.cockpit-note-input {
  width: 100%;
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--ui-border-default);
  border-radius: var(--ui-radius-sm);
  background-color: var(--ui-surface-subtle);
  color: var(--ui-ink);
  font-size: 12px;
  transition: border-color var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease);
}
.cockpit-note-input:hover:not(:focus):not(:disabled) {
  border-color: var(--ui-border-strong);
}
.cockpit-note-input:focus {
  outline: 2px solid transparent;
  border-color: var(--ui-focus);
  background-color: var(--ui-paper);
  box-shadow: var(--ui-focus-ring);
}
.cockpit-triage-buttons { display: flex; flex-wrap: wrap; gap: 6px; }
.cockpit-triage-buttons .button {
  min-height: 30px;
  padding: 0 10px;
  border-radius: var(--ui-radius-sm);
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.cockpit-triage-buttons kbd {
  min-width: 17px;
  padding: 1px 5px;
  border: 0;
  border-radius: var(--ui-radius-xs);
  box-shadow: none;
  font-size: 10.5px;
  font-weight: 600;
  font-family: var(--ui-font);
  line-height: 1.25;
}
.cockpit-triage-buttons .button.primary kbd {
  background: rgba(255, 255, 255, .16);
  color: var(--ui-on-brand);
}
.cockpit-triage-buttons .cockpit-reject-btn kbd {
  background: var(--ui-danger-tint);
  color: var(--ui-danger);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ui-danger) 28%, transparent);
}
.cockpit-reject-btn { color: var(--ui-danger); }
.cockpit-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 44px 16px;
  text-align: center;
  color: var(--ui-muted);
  font-size: 12.5px;
}
.cockpit-empty strong { font-size: 13.5px; font-weight: 600; color: var(--ui-ink); }
.cockpit-empty p { margin: 0; line-height: 1.5; text-wrap: pretty; }
@media (max-width: 760px) {
  .cockpit-note-input { font-size: 16px; }
}
</style>
