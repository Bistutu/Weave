<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import Icon from './Icon.vue'
import { inheritsCompletion, taskState, toggledCompletion } from './completion'
import { t } from './locale'
import { priorityLabels, statusLabels } from './model'
import type { Change, Project, State, Status, Task, TaskBatch, TaskIndex } from './model'
import { topicKey } from './outline'
import type { Outline } from './outline'
import { buildOutlineRowIndex, flattenOutlineRows, nextOutlineKey, toggleOutlineCollapsed } from './outlineView'
import type { OutlineRow } from './outlineView'
import { isComposing } from './shortcuts'
import type { TaskWrite } from './taskUndo'

const rowStride = 38
const rowOverscan = 10

const props = defineProps<{
  graph: Outline
  index: TaskIndex
  projects: ReadonlyMap<number, Project>
  visibleTasks?: readonly Task[]
  selected: number | null
  busy: boolean
  create: (batch: TaskBatch, published?: () => void) => Promise<Change>
  writeTask: (task: Task, mutation: TaskWrite) => Promise<Change | undefined>
}>()

const emit = defineEmits<{
  select: [id: number | null]
  details: [id: number]
  locate: [id: number]
  status: [task: Task, status: Status]
}>()

const scroller = ref<HTMLElement>()
const tree = ref<HTMLElement>()
const scrollTop = ref(0)
const viewportHeight = ref(760)
const collapsed = shallowRef<ReadonlySet<string>>(new Set())
const activeKey = ref<string>(props.selected ? topicKey(props.selected) : '')
const editing = shallowRef<
  | { mode: 'rename'; task: Task; key: string }
  | { mode: 'create'; anchorKey: string; projectId: number; parentId: number; afterId?: number; depth: number }
>()
const draftTitle = ref('')
const draftInput = ref<HTMLInputElement | HTMLInputElement[]>()
const focusDraftInput = (select = false) => {
  void nextTick(() => {
    const raw = draftInput.value
    const el = Array.isArray(raw) ? raw[0] : raw
    el?.focus({ preventScroll: true })
    if (select) el?.select()
  })
}
const saving = ref(false)
const inlineError = ref('')

const visibleSet = computed(() => props.visibleTasks ? new Set(props.visibleTasks.map(item => item.id)) : undefined)
const rows = computed(() => flattenOutlineRows(props.graph, props.index, collapsed.value, visibleSet.value))
const rowIndex = computed(() => buildOutlineRowIndex(rows.value))

const draftAnchorIndex = computed(() => {
  const cur = editing.value
  if (cur?.mode !== 'create') return -1
  return rowIndex.value.get(cur.anchorKey) ?? -1
})
const totalHeight = computed(() => (rows.value.length + (draftAnchorIndex.value >= 0 ? 1 : 0)) * rowStride)
const draftTop = computed(() => draftAnchorIndex.value >= 0 ? (draftAnchorIndex.value + 1) * rowStride : -1)

interface VisibleOutlineEntry {
  row: OutlineRow
  top: number
  state?: State
  inherited: boolean
  isDraftAnchor: boolean
}

const scrollBand = computed(() => Math.floor(scrollTop.value / rowStride) * rowStride)
const visibleRows = computed<VisibleOutlineEntry[]>(() => {
  const list = rows.value
  if (!list.length) return []
  const draftIdx = draftAnchorIndex.value
  const band = scrollBand.value
  const start = Math.max(0, Math.floor(band / rowStride) - rowOverscan)
  const end = Math.min(list.length, Math.ceil((band + viewportHeight.value) / rowStride) + rowOverscan)
  const keep = new Set<number>()
  const activeIdx = rowIndex.value.get(activeKey.value)
  if (activeIdx !== undefined && (activeIdx < start || activeIdx >= end)) keep.add(activeIdx)
  if (draftIdx >= 0 && (draftIdx < start || draftIdx >= end)) keep.add(draftIdx)
  const editKey = editing.value?.mode === 'rename' ? editing.value.key : undefined
  if (editKey) {
    const ei = rowIndex.value.get(editKey)
    if (ei !== undefined && (ei < start || ei >= end)) keep.add(ei)
  }
  const indices: number[] = []
  for (const idx of keep) if (idx < start) indices.push(idx)
  indices.sort((a, b) => a - b)
  for (let i = start; i < end; i++) indices.push(i)
  const tail: number[] = []
  for (const idx of keep) if (idx >= end) tail.push(idx)
  tail.sort((a, b) => a - b)
  for (const idx of tail) indices.push(idx)

  const out: VisibleOutlineEntry[] = new Array(indices.length)
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i]
    const row = list[idx]
    const top = (draftIdx >= 0 && idx > draftIdx ? idx + 1 : idx) * rowStride
    const task = row.task
    out[i] = {
      row,
      top,
      state: task ? taskState(task, props.index) : undefined,
      inherited: task ? inheritsCompletion(task, props.index) : false,
      isDraftAnchor: idx === draftIdx,
    }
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

watch(() => props.selected, id => {
  if (id) activeKey.value = topicKey(id)
}, { immediate: true })

watch(rows, list => {
  if (!list.length) return
  if (!activeKey.value || !rowIndex.value.has(activeKey.value)) {
    activeKey.value = list[0].key
  }
}, { immediate: true })

function revealRowIndex(idx: number) {
  const el = scroller.value
  if (!el || idx < 0) return
  const draftIdx = draftAnchorIndex.value
  const top = (draftIdx >= 0 && idx > draftIdx ? idx + 1 : idx) * rowStride
  const bottom = top + rowStride
  if (top < el.scrollTop) el.scrollTop = top
  else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, bottom - el.clientHeight)
  scrollTop.value = el.scrollTop
}

function focusRow(key: string) {
  activeKey.value = key
  const idx = rowIndex.value.get(key)
  const row = idx !== undefined ? rows.value[idx] : undefined
  if (row?.task) emit('select', row.task.id)
  if (idx !== undefined) revealRowIndex(idx)
  void nextTick(() => {
    const el = tree.value?.querySelector<HTMLElement>(`[data-outline-key="${key}"]`)
    el?.focus({ preventScroll: true })
  })
}

function focusTask(id: number) {
  const key = topicKey(id)
  if (!rowIndex.value.has(key)) {
    // Expand ancestors if hidden inside collapsed parent
    const next = new Set(collapsed.value)
    let cursor = props.graph.topics.get(key)
    while (cursor?.parentKey) {
      next.delete(cursor.parentKey)
      cursor = props.graph.topics.get(cursor.parentKey)
    }
    collapsed.value = next
  }
  focusRow(key)
  return true
}

function toggleFold(key: string) {
  collapsed.value = toggleOutlineCollapsed(collapsed.value, key)
}

function openCreate(row: OutlineRow, relation: 'child' | 'sibling') {
  if (props.busy || saving.value) return
  inlineError.value = ''
  const projectId = row.projectId
  if (!projectId) return
  if (relation === 'child') {
    if (row.collapsed) collapsed.value = toggleOutlineCollapsed(collapsed.value, row.key)
    editing.value = {
      mode: 'create',
      anchorKey: row.key,
      projectId,
      parentId: row.task?.id ?? 0,
      depth: row.depth + 1,
    }
  } else {
    editing.value = {
      mode: 'create',
      anchorKey: row.key,
      projectId,
      parentId: row.task?.parentId ?? 0,
      afterId: row.task?.id,
      depth: row.task ? row.depth : row.depth + 1,
    }
  }
  draftTitle.value = ''
  focusDraftInput()
}

function openRename(row: OutlineRow) {
  if (!row.task || props.busy || saving.value) return
  inlineError.value = ''
  editing.value = { mode: 'rename', task: row.task, key: row.key }
  draftTitle.value = row.task.title
  focusDraftInput(true)
}

function cancelEdit() {
  const target = editing.value?.mode === 'rename' ? editing.value.key : editing.value?.anchorKey
  editing.value = undefined
  draftTitle.value = ''
  inlineError.value = ''
  if (target) focusRow(target)
}

async function commitEdit() {
  const current = editing.value
  if (!current || saving.value) return
  const title = draftTitle.value.trim()
  if (!title) {
    cancelEdit()
    return
  }
  saving.value = true
  inlineError.value = ''
  try {
    if (current.mode === 'rename') {
      if (title !== current.task.title) {
        await props.writeTask(current.task, { kind: 'title', value: title })
      }
      editing.value = undefined
      focusRow(current.key)
    } else {
      const change = await props.create({
        projectId: current.projectId,
        parentId: current.parentId,
        ...(current.afterId ? { afterId: current.afterId } : {}),
        owner: '',
        status: 'todo',
        dependsOn: [],
        titles: [title],
      })
      const created = change.tasks?.[0]
      editing.value = undefined
      if (created) focusTask(created.id)
      else focusRow(current.anchorKey)
    }
  } catch (error) {
    inlineError.value = error instanceof Error ? error.message : t('保存失败，请重试。')
  } finally {
    saving.value = false
  }
}

function onInputKeydown(event: KeyboardEvent) {
  if (isComposing(event)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancelEdit()
  } else if (event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    void commitEdit()
  }
}

function onRowKeydown(event: KeyboardEvent, row: OutlineRow) {
  if (event.defaultPrevented || isComposing(event) || editing.value) return
  if (event.metaKey || event.ctrlKey || event.altKey) return
  const k = event.key
  if (k === 'ArrowUp' || k === 'ArrowDown' || k === 'Home' || k === 'End' || k === 'ArrowLeft' || k === 'ArrowRight') {
    event.preventDefault()
    const step = nextOutlineKey(rows.value, row.key, k, rowIndex.value)
    if (step.toggleKey) toggleFold(step.toggleKey)
    else if (step.focusKey) focusRow(step.focusKey)
    return
  }
  if (k === ' ' && row.hasChildren) {
    event.preventDefault()
    toggleFold(row.key)
    return
  }
  if (k === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    openCreate(row, row.kind === 'task' ? 'sibling' : 'child')
    return
  }
  if (k === 'Tab' && !event.shiftKey) {
    event.preventDefault()
    openCreate(row, 'child')
    return
  }
  if (k === 'F2' && row.task) {
    event.preventDefault()
    openRename(row)
    return
  }
  const lower = k.toLowerCase()
  if (lower === 'd' && row.task && !props.busy && !inheritsCompletion(row.task, props.index)) {
    event.preventDefault()
    emit('status', row.task, toggledCompletion(row.task.status))
  } else if (lower === 'i' && row.task) {
    event.preventDefault()
    emit('details', row.task.id)
  }
}

defineExpose({ focusTask })
</script>

<template>
  <section ref="scroller" class="outline-view" data-testid="outline-view" :aria-label="t('大纲')" @scroll.passive="onScroll">
    <div class="outline-sheet">
      <div v-if="inlineError" class="outline-error" role="alert">{{ inlineError }}</div>
      <div v-if="rows.length" ref="tree" class="outline-tree outline-tree-virtual" :style="{ height: totalHeight + 'px' }" role="tree" :aria-label="t('任务大纲')">
        <div v-for="{ row, top, state, inherited } in visibleRows" :key="row.key"
          class="outline-row outline-row-virtual" :class="[`is-${row.kind}`, { selected: row.task ? selected === row.task.id : activeKey === row.key }]"
          :style="{ '--outline-depth': row.depth, transform: 'translateY(' + top + 'px)' }"
          :data-outline-key="row.key"
          :data-task="row.task?.id"
          :data-state="state"
          role="treeitem"
          :aria-level="row.depth + 1"
          :aria-expanded="row.hasChildren ? !row.collapsed : undefined"
          :aria-selected="row.task ? selected === row.task.id : activeKey === row.key"
          :tabindex="activeKey === row.key ? 0 : -1"
          @click="row.task ? (activeKey = row.key, emit('select', row.task.id)) : (activeKey = row.key)"
          @dblclick="row.task && openRename(row)"
          @keydown="onRowKeydown($event, row)">
          <button v-if="row.hasChildren" type="button" class="outline-fold" tabindex="-1"
            :aria-label="t(row.collapsed ? '展开' : '折叠') + ' ' + (row.task?.title ?? row.project?.name ?? '')"
            @click.stop="toggleFold(row.key)">
            <Icon name="chevron" :size="13" :class="{ open: !row.collapsed }" />
          </button>
          <span v-else class="outline-fold-spacer" aria-hidden="true"></span>

          <template v-if="row.kind === 'project' && row.project">
            <span class="project-glyph" :data-color="row.project.color"><Icon name="project" :size="13" /></span>
            <span class="outline-project-name">{{ row.project.name }}</span>
            <span v-if="row.rollup" class="outline-rollup">{{ row.rollup.done }}/{{ row.rollup.total }}</span>
            <span class="outline-row-actions">
              <button type="button" class="icon-button" tabindex="-1" :aria-label="t('添加子任务')" :title="t('添加子任务') + ' · Tab'"
                @click.stop="openCreate(row, 'child')"><Icon name="plus" :size="14" /></button>
            </span>
          </template>

          <template v-else-if="row.task && state">
            <button type="button" class="outline-check" tabindex="-1"
              :data-state="state"
              :disabled="busy || inherited"
              :aria-label="t('标为{status}', { status: t(statusLabels[toggledCompletion(row.task.status)]) }) + ' ' + row.task.title"
              @click.stop="emit('status', row.task, toggledCompletion(row.task.status))">
              <Icon :name="state" :size="15" />
            </button>

            <form v-if="editing?.mode === 'rename' && editing.key === row.key" class="outline-inline-form" @submit.prevent="commitEdit">
              <input ref="draftInput" v-model="draftTitle" type="text" maxlength="140"
                :aria-label="t('编辑标题')" :disabled="saving"
                @keydown="onInputKeydown" @blur="commitEdit">
            </form>
            <span v-else class="outline-title" :class="{ done: state === 'done' }" :title="row.task.title">{{ row.task.title }}</span>

            <span class="outline-meta">
              <span v-if="row.task.activeRun" class="agent-run-dot" :data-run-status="row.task.activeRun.status"
                :title="t('Agent 运行中：{name}', { name: row.task.activeRun.agentName })">
                <i aria-hidden="true"></i><span>{{ row.task.activeRun.agentName }}</span>
              </span>
              <span v-if="state !== 'todo'" class="outline-state-pill" :data-state="state">
                {{ t(statusLabels[state]) }}
              </span>
              <span v-if="row.task.priority" class="outline-priority" :data-priority="row.task.priority">
                {{ t(priorityLabels[row.task.priority]) }}
              </span>
              <span v-if="row.rollup" class="outline-rollup" :title="t('已完成 {done} / {total} 项子任务', { done: row.rollup.done, total: row.rollup.total })">
                {{ row.rollup.done }}/{{ row.rollup.total }}
              </span>
              <span v-if="row.task.owner" class="outline-owner">{{ row.task.owner }}</span>
            </span>

            <span class="outline-row-actions">
              <button type="button" class="icon-button" tabindex="-1" :aria-label="t('添加子任务')" :title="t('添加子任务') + ' · Tab'"
                @click.stop="openCreate(row, 'child')"><Icon name="plus" :size="14" /></button>
              <button type="button" class="icon-button" tabindex="-1" :aria-label="t('打开任务详情')" :title="t('打开任务详情') + ' · I'"
                @click.stop="emit('details', row.task.id)"><Icon name="panel" :size="14" /></button>
              <button type="button" class="icon-button" tabindex="-1" :aria-label="t('在导图中定位')" :title="t('在导图中定位')"
                @click.stop="emit('locate', row.task.id)"><Icon name="focus" :size="14" /></button>
            </span>
          </template>
        </div>

        <div v-if="editing?.mode === 'create' && draftTop >= 0" class="outline-row outline-row-virtual is-draft"
          :style="{ '--outline-depth': editing.depth, transform: 'translateY(' + draftTop + 'px)' }">
          <span class="outline-fold-spacer" aria-hidden="true"></span>
          <span class="outline-draft-dot" aria-hidden="true"><Icon name="todo" :size="14" /></span>
          <form class="outline-inline-form" @submit.prevent="commitEdit">
            <input ref="draftInput" v-model="draftTitle" type="text" maxlength="140"
              :aria-label="t('新任务标题')" :placeholder="t('输入任务标题后按回车创建…')" :disabled="saving"
              @keydown="onInputKeydown" @blur="commitEdit">
          </form>
        </div>
      </div>
      <div v-else class="outline-empty">
        <p>{{ t('当前范围暂无可显示的大纲条目。') }}</p>
      </div>
    </div>
  </section>
</template>

<style>
.outline-view {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  padding: 58px 24px 48px;
  background: var(--ui-paper);
  scrollbar-width: thin;
}
.outline-sheet {
  max-width: 820px;
  margin: 0 auto;
}
.outline-error {
  margin-bottom: 12px;
  padding: 8px 12px;
  border-radius: var(--ui-radius-control);
  background: var(--ui-danger-tint);
  color: var(--ui-danger);
  font-size: 12.5px;
}
.outline-tree {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.outline-tree-virtual {
  position: relative;
  display: block;
}
.outline-row {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  min-height: 36px;
  padding: 5px 10px 5px calc(10px + var(--outline-depth, 0) * 24px);
  border-radius: var(--ui-radius-card);
  color: var(--ui-ink);
  cursor: default;
  contain: layout style;
  transition: background-color .12s ease;
}
.outline-row-virtual {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
}
.outline-row.is-project {
  font-weight: 600;
  color: var(--ui-ink);
}
.outline-row.is-project:first-child { margin-top: 0; }
.outline-row:hover { background: var(--ui-hover); }
.outline-row.selected { background: var(--ui-selection); }
.outline-row:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: -2px; }
.outline-fold {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: var(--ui-radius-xs);
  background: transparent;
  color: var(--ui-muted);
  cursor: pointer;
}
.outline-fold:hover { background: var(--ui-control); color: var(--ui-ink); }
.outline-fold svg { transition: transform .15s var(--motion-ease); }
.outline-fold svg.open { transform: rotate(90deg); }
.outline-fold-spacer { flex: none; width: 20px; height: 20px; }
.outline-check {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: var(--ui-radius-xs);
  background: transparent;
  color: var(--state-color, var(--ui-muted));
  cursor: pointer;
}
.outline-check[data-state="todo"] { color: var(--ui-todo); }
.outline-check[data-state="doing"] { color: var(--ui-doing); }
.outline-check[data-state="waiting"] { color: var(--ui-waiting); }
.outline-check[data-state="review"] { color: var(--ui-review); }
.outline-check[data-state="done"] { color: var(--ui-done); }
.outline-check[data-state="blocked"] { color: var(--ui-blocked); }
.outline-check:disabled { opacity: .55; cursor: default; }
.outline-project-name { flex: 1; min-width: 0; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.outline-title {
  flex: 1;
  min-width: 0;
  font-size: 14px;
  line-height: 1.45;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.outline-title.done { color: var(--ui-done-title); text-decoration: line-through; text-decoration-color: var(--ui-line); }
.outline-meta {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.outline-state-pill {
  padding: 1px 6px;
  border-radius: var(--ui-radius-xs);
  font-size: 11px;
  font-weight: 500;
}
.outline-state-pill[data-state="doing"] { background: var(--ui-tint-doing); color: var(--ui-doing); }
.outline-state-pill[data-state="waiting"] { background: var(--ui-tint-waiting); color: var(--ui-waiting); }
.outline-state-pill[data-state="review"] { background: var(--ui-tint-review); color: var(--ui-review); }
.outline-state-pill[data-state="done"] { background: var(--ui-tint-done); color: var(--ui-done); }
.outline-state-pill[data-state="blocked"] { background: var(--ui-tint-blocked); color: var(--ui-blocked); }
.outline-priority {
  padding: 1px 6px;
  border-radius: var(--ui-radius-xs);
  font-size: 11px;
  font-weight: 550;
}
.outline-priority[data-priority="urgent"] { background: var(--ui-prio-urgent-bg); color: var(--ui-prio-urgent); }
.outline-priority[data-priority="high"] { background: var(--ui-prio-high-bg); color: var(--ui-prio-high); }
.outline-priority[data-priority="medium"] { background: var(--ui-prio-medium-bg); color: var(--ui-prio-medium); }
.outline-priority[data-priority="low"] { background: var(--ui-prio-low-bg); color: var(--ui-prio-low); }
.outline-rollup {
  font-size: 11px;
  color: var(--ui-muted);
  font-variant-numeric: tabular-nums;
}
.outline-owner {
  max-width: 88px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--ui-muted);
}
.outline-row-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity .12s ease;
}
.outline-row:hover .outline-row-actions,
.outline-row.selected .outline-row-actions,
.outline-row:focus-within .outline-row-actions { opacity: 1; }
.outline-row-actions .icon-button { width: 24px; height: 24px; border-radius: var(--ui-radius-sm); color: var(--ui-muted); }
.outline-inline-form { flex: 1; min-width: 0; }
.outline-inline-form input {
  width: 100%;
  padding: 4px 8px;
  border: 1px solid var(--ui-inline-border);
  border-radius: var(--ui-radius-sm);
  background: var(--ui-paper);
  color: var(--ui-ink);
  font-size: 14px;
}
.outline-draft-dot { color: var(--ui-todo); display: inline-flex; align-items: center; }
.outline-empty { padding: 48px 16px; text-align: center; color: var(--ui-muted); font-size: 13.5px; }
</style>
