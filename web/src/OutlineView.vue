<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import Icon from './Icon.vue'
import { inheritsCompletion, taskState, toggledCompletion } from './completion'
import { t } from './locale'
import { priorities, priorityLabels, statusLabels } from './model'
import type { Change, Priority, Project, State, Status, Task, TaskBatch, TaskIndex } from './model'
import { topicKey } from './outline'
import type { Outline, TopicAction } from './outline'
import { buildOutlineRowIndex, flattenOutlineRows, nextOutlineKey, toggleOutlineCollapsed } from './outlineView'
import type { OutlineRow } from './outlineView'
import { isComposing } from './shortcuts'
import { placement } from './topicPlacement'
import type { TaskMarks, TaskWrite } from './taskUndo'

const DeleteTopicDialog = defineAsyncComponent(() => import('./DeleteTopicDialog.vue'))
const noopRefresh = () => Promise.resolve()

const rowStride = 38
const rowOverscan = 10

const props = withDefaults(defineProps<{
  graph: Outline
  index: TaskIndex
  projects: ReadonlyMap<number, Project>
  allTasks?: Task[]
  visibleTasks?: readonly Task[]
  selected: number | null
  busy: boolean
  singleKeyShortcuts?: boolean
  create: (batch: TaskBatch, published?: () => void) => Promise<Change>
  writeTask: (task: Task, mutation: TaskWrite) => Promise<Change | undefined>
  refresh?: () => Promise<void>
}>(), {
  singleKeyShortcuts: true,
})

const emit = defineEmits<{
  select: [id: number | null]
  details: [id: number]
  toggleDetails: [id: number]
  locate: [id: number]
  status: [task: Task, status: Status]
  marks: [task: Task, marks: TaskMarks]
}>()

const scroller = ref<HTMLElement>()
const tree = ref<HTMLElement>()
const scrollTop = ref(0)
const viewportHeight = ref(760)
const collapsed = shallowRef<ReadonlySet<string>>(new Set())
const activeKey = ref<string>(props.selected ? topicKey(props.selected) : '')
const editing = shallowRef<
  | { mode: 'rename'; task: Task; key: string }
  | { mode: 'create'; anchorKey: string; projectId: number; parentId: number; afterId?: number; beforeId?: number; depth: number; beforeAnchor?: boolean }
>()
const pendingDeletion = shallowRef<Task>()
const deletingBusy = ref(false)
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
const defaultCreateProject = computed(() => {
  const rootTopic = props.graph.topics.get(props.graph.root)
  if (rootTopic?.projectId) return props.projects.get(rootTopic.projectId)
  for (const project of props.projects.values()) {
    if (!project.archived) return project
  }
  return props.projects.values().next().value
})
const rowIndex = computed(() => buildOutlineRowIndex(rows.value))

const draftAnchorIndex = computed(() => {
  const cur = editing.value
  if (cur?.mode !== 'create') return -1
  return rowIndex.value.get(cur.anchorKey) ?? -1
})
const draftBeforeAnchor = computed(() => editing.value?.mode === 'create' && Boolean(editing.value.beforeAnchor))
const totalHeight = computed(() => (rows.value.length + (draftAnchorIndex.value >= 0 ? 1 : 0)) * rowStride)
const draftTop = computed(() => draftAnchorIndex.value >= 0
  ? (draftBeforeAnchor.value ? draftAnchorIndex.value : draftAnchorIndex.value + 1) * rowStride
  : -1)

interface VisibleOutlineEntry {
  row: OutlineRow
  top: number
  state?: State
  inherited: boolean
  isDraftAnchor: boolean
  hasDivider: boolean
}

const scrollBand = computed(() => Math.floor(scrollTop.value / rowStride) * rowStride)
const visibleRows = computed<VisibleOutlineEntry[]>(() => {
  const list = rows.value
  if (!list.length) return []
  const draftIdx = draftAnchorIndex.value
  const before = draftBeforeAnchor.value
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
    const shifted = draftIdx >= 0 && (before ? idx >= draftIdx : idx > draftIdx)
    const top = (shifted ? idx + 1 : idx) * rowStride
    const task = row.task
    out[i] = {
      row,
      top,
      state: task ? taskState(task, props.index) : undefined,
      inherited: task ? inheritsCompletion(task, props.index) : false,
      isDraftAnchor: idx === draftIdx,
      hasDivider: row.kind === 'project' && idx > 0,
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

function isRowSelected(row: OutlineRow) {
  return row.task ? props.selected === row.task.id : props.selected === null && activeKey.value === row.key
}

function selectRow(row: OutlineRow) {
  activeKey.value = row.key
  if (row.task) emit('select', row.task.id)
  else if (props.selected !== null) emit('select', null)
}

function revealRowIndex(idx: number) {
  const el = scroller.value
  if (!el || idx < 0) return
  const draftIdx = draftAnchorIndex.value
  const shifted = draftIdx >= 0 && (draftBeforeAnchor.value ? idx >= draftIdx : idx > draftIdx)
  const top = (shifted ? idx + 1 : idx) * rowStride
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
  else if (row && props.selected !== null) emit('select', null)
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

function openCreate(row: OutlineRow, relation: 'child' | 'sibling' | 'before') {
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
  } else if (relation === 'before' && row.task) {
    editing.value = {
      mode: 'create',
      anchorKey: row.key,
      projectId,
      parentId: row.task.parentId,
      beforeId: row.task.id,
      depth: row.depth,
      beforeAnchor: true,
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

function openEmptyCreate() {
  if (props.busy || saving.value) return
  const project = defaultCreateProject.value
  if (!project) return
  inlineError.value = ''
  editing.value = {
    mode: 'create',
    anchorKey: '__empty__',
    projectId: project.id,
    parentId: 0,
    depth: 0,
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
  if (target && target !== '__empty__') focusRow(target)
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
        ...(current.beforeId ? { beforeId: current.beforeId } : {}),
        owner: '',
        status: 'todo',
        dependsOn: [],
        titles: [title],
      })
      const created = change.tasks?.[0]
      editing.value = undefined
      if (created) focusTask(created.id)
      else if (current.anchorKey !== '__empty__') focusRow(current.anchorKey)
    }
  } catch (error) {
    inlineError.value = error instanceof Error ? error.message : t('保存失败，请重试。')
  } finally {
    saving.value = false
  }
}

function onInputBlur() {
  if (!editing.value || saving.value || inlineError.value || !document.hasFocus()) return
  void commitEdit()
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

async function arrangeRow(row: OutlineRow, action: TopicAction) {
  if (!row.task || props.busy || saving.value) return
  const target = placement(props.graph, row.key, action)
  if (!target) return
  saving.value = true
  inlineError.value = ''
  try {
    await props.writeTask(row.task, { kind: 'placement', value: target })
    await nextTick()
    focusTask(row.task.id)
  } catch (error) {
    inlineError.value = error instanceof Error ? error.message : t('保存失败，请重试。')
  } finally {
    saving.value = false
  }
}

function onDeletedTask() {
  pendingDeletion.value = undefined
  void nextTick(() => {
    const key = activeKey.value
    if (key && rowIndex.value.has(key)) focusRow(key)
    else if (rows.value.length) focusRow(rows.value[0].key)
  })
}

function onCancelDelete() {
  const id = pendingDeletion.value?.id
  pendingDeletion.value = undefined
  if (id) void nextTick(() => focusTask(id))
}

function onRowKeydown(event: KeyboardEvent, row: OutlineRow) {
  if (event.defaultPrevented || isComposing(event) || editing.value || pendingDeletion.value) return
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && row.task) {
    event.preventDefault()
    openRename(row)
    return
  }
  const k = event.key
  if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && row.task) {
    const dir = ({ ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'outdent', ArrowRight: 'indent' } as const)[k as 'ArrowUp']
    if (dir) {
      event.preventDefault()
      void arrangeRow(row, dir)
      return
    }
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (k === 'ArrowUp' || k === 'ArrowDown' || k === 'Home' || k === 'End' || k === 'ArrowLeft' || k === 'ArrowRight') {
    event.preventDefault()
    const step = nextOutlineKey(rows.value, row.key, k, rowIndex.value)
    if (step.toggleKey) toggleFold(step.toggleKey)
    else if (step.focusKey) focusRow(step.focusKey)
    return
  }
  if (k === ' ' && row.hasChildren && !row.foldLocked) {
    event.preventDefault()
    toggleFold(row.key)
    return
  }
  if (k === 'Enter') {
    event.preventDefault()
    if (event.shiftKey && row.kind === 'task') openCreate(row, 'before')
    else openCreate(row, row.kind === 'task' ? 'sibling' : 'child')
    return
  }
  if (k === 'Tab') {
    event.preventDefault()
    if (event.shiftKey) {
      if (row.task) void arrangeRow(row, 'outdent')
    } else {
      openCreate(row, 'child')
    }
    return
  }
  if (k === 'F2' && row.task) {
    event.preventDefault()
    openRename(row)
    return
  }
  if ((k === 'Delete' || k === 'Backspace') && row.task && !props.busy && !saving.value) {
    event.preventDefault()
    inlineError.value = ''
    pendingDeletion.value = row.task
    return
  }
  if (!props.singleKeyShortcuts || event.shiftKey) return
  const lower = k.toLowerCase()
  if (lower === 'd' && row.task && !props.busy && !inheritsCompletion(row.task, props.index)) {
    event.preventDefault()
    emit('status', row.task, toggledCompletion(row.task.status))
  } else if (lower === 'i' && row.task) {
    event.preventDefault()
    emit('toggleDetails', row.task.id)
  } else if (k >= '0' && k <= '4' && row.task && !props.busy) {
    event.preventDefault()
    const p: Priority = k === '0' ? '' : priorities[+k - 1]
    if ((row.task.priority ?? '') !== p) emit('marks', row.task, { priority: p })
  }
}

function rollupClass(rollup: NonNullable<OutlineRow['rollup']>) {
  return {
    complete: rollup.total > 0 && rollup.done === rollup.total,
    blocked: rollup.blocked > 0 && rollup.done < rollup.total,
  }
}

defineExpose({ focusTask })
</script>

<template>
  <section ref="scroller" class="outline-view" data-testid="outline-view" :aria-label="t('大纲')" @scroll.passive="onScroll">
    <div class="outline-sheet">
      <div v-if="inlineError" class="outline-error" role="alert">{{ inlineError }}</div>
      <div v-if="rows.length" ref="tree" class="outline-tree outline-tree-virtual" :style="{ height: totalHeight + 'px' }" role="tree" :aria-label="t('任务大纲')">
        <div v-for="{ row, top, state, inherited, hasDivider } in visibleRows" :key="row.key"
          class="outline-row outline-row-virtual" :class="[`is-${row.kind}`, { selected: isRowSelected(row), 'has-divider': hasDivider }]"
          :style="{ '--outline-depth': row.depth, transform: 'translateY(' + top + 'px)' }"
          :data-outline-key="row.key"
          :data-task="row.task?.id"
          :data-state="state"
          role="treeitem"
          :aria-level="row.depth + 1"
          :aria-expanded="row.hasChildren ? !row.collapsed : undefined"
          :aria-selected="isRowSelected(row)"
          :tabindex="activeKey === row.key ? 0 : -1"
          @click="selectRow(row)"
          @dblclick="row.task && openRename(row)"
          @keydown="onRowKeydown($event, row)">
          <button v-if="row.hasChildren && !row.foldLocked" type="button" class="outline-fold" tabindex="-1"
            :aria-label="t(row.collapsed ? '展开' : '折叠') + ' ' + (row.task?.title ?? row.project?.name ?? '')"
            @click.stop="toggleFold(row.key)">
            <Icon name="chevron" :size="13" :class="{ open: !row.collapsed }" />
          </button>
          <span v-else-if="row.hasChildren" class="outline-fold-locked" aria-hidden="true">
            <Icon name="chevron" :size="13" class="open" />
          </span>
          <span v-else class="outline-fold-spacer" aria-hidden="true"></span>

          <template v-if="row.kind === 'project' && row.project">
            <span class="project-glyph" :data-color="row.project.color"><Icon name="project" :size="13" /></span>
            <span class="outline-project-name">{{ row.project.name }}</span>
            <span class="outline-meta">
              <span v-if="row.rollup" class="outline-rollup" :class="rollupClass(row.rollup)"
                :title="t('已完成 {done} / {total} 项子任务', { done: row.rollup.done, total: row.rollup.total })">
                {{ row.rollup.done }}/{{ row.rollup.total }}
              </span>
            </span>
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
                @input="inlineError = ''" @keydown="onInputKeydown" @blur="onInputBlur">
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
              <span v-if="row.rollup" class="outline-rollup" :class="rollupClass(row.rollup)"
                :title="t('已完成 {done} / {total} 项子任务', { done: row.rollup.done, total: row.rollup.total })">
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
          <span class="outline-draft-dot" aria-hidden="true"><Icon name="todo" :size="15" /></span>
          <form class="outline-inline-form" @submit.prevent="commitEdit">
            <input ref="draftInput" v-model="draftTitle" type="text" maxlength="140"
              :aria-label="t('新任务标题')" :placeholder="t('输入任务标题后按回车创建…')" :disabled="saving"
              @input="inlineError = ''" @keydown="onInputKeydown" @blur="onInputBlur">
          </form>
        </div>
      </div>
      <div v-else class="outline-empty">
        <div v-if="editing?.mode === 'create' && editing.anchorKey === '__empty__'" class="outline-row is-draft outline-empty-draft">
          <span class="outline-draft-dot" aria-hidden="true"><Icon name="todo" :size="15" /></span>
          <form class="outline-inline-form" @submit.prevent="commitEdit">
            <input ref="draftInput" v-model="draftTitle" type="text" maxlength="140"
              :aria-label="t('新任务标题')" :placeholder="t('输入任务标题后按回车创建…')" :disabled="saving"
              @input="inlineError = ''" @keydown="onInputKeydown" @blur="onInputBlur">
          </form>
        </div>
        <template v-else>
          <span class="outline-empty-icon" aria-hidden="true"><Icon name="outline" :size="24" /></span>
          <p>{{ t('当前范围暂无可显示的大纲条目。') }}</p>
          <button v-if="defaultCreateProject" type="button" class="button quiet" :disabled="busy" @click="openEmptyCreate">
            <Icon name="plus" :size="15" />{{ t('新建任务') }}
          </button>
        </template>
      </div>
    </div>
    <DeleteTopicDialog v-if="pendingDeletion" v-model:busy="deletingBusy" :task="pendingDeletion"
      :tasks="allTasks ?? [...index.tasks.values()]" :write-task="writeTask"
      :refresh="refresh ?? noopRefresh"
      @deleted="onDeletedTask" @close="onCancelDelete" />
  </section>
</template>

<style>
.outline-view {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 8px 12px 48px;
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
  --outline-indent: 24px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.outline-tree-virtual {
  position: relative;
  display: block;
}
.outline-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  min-height: 36px;
  padding: 5px 10px 5px calc(10px + var(--outline-depth, 0) * var(--outline-indent, 24px));
  border-radius: var(--ui-radius-card);
  color: var(--ui-ink);
  cursor: default;
  contain: layout style;
}
.outline-row::before {
  content: '';
  position: absolute;
  top: -1px;
  bottom: -1px;
  left: 22px;
  width: calc(var(--outline-depth, 0) * var(--outline-indent, 24px));
  pointer-events: none;
  background-image: repeating-linear-gradient(
    to right,
    var(--ui-border-default) 0 1px,
    transparent 1px var(--outline-indent, 24px)
  );
}
.outline-row-virtual {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
}
.outline-row.is-project {
  padding-top: 7px;
  padding-bottom: 7px;
  font-weight: 600;
  color: var(--ui-ink);
}
.outline-row.is-project.has-divider::after {
  content: '';
  position: absolute;
  top: -1px;
  left: 10px;
  right: 10px;
  height: 1px;
  background: var(--ui-line-subtle);
  pointer-events: none;
}
.outline-row:hover { background: var(--ui-hover); }
.outline-row.is-project:hover { background: var(--ui-surface-subtle); }
.outline-row.selected { background: var(--ui-selection); }
.outline-row.selected:hover { background: color-mix(in srgb, var(--ui-selection) 92%, var(--ui-brand)); }
.outline-row.is-project.selected {
  background: var(--ui-brand-wash);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ui-brand) 24%, transparent);
}
.outline-row.is-project.selected:hover {
  background: var(--ui-brand-wash-hover);
}
.outline-row.selected[data-state="done"] { background: var(--ui-done-selected); }
.outline-row.selected[data-state="done"]:hover { background: color-mix(in srgb, var(--ui-done-selected) 92%, var(--ui-done)); }
.outline-row:focus-visible { outline: 2px solid var(--ui-focus); outline-offset: -2px; }
.outline-fold {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--ui-radius-xs);
  background: transparent;
  color: var(--ui-icon-muted);
  cursor: pointer;
  transition: background-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.outline-fold:hover { background: var(--ui-border-subtle); color: var(--ui-ink); }
.outline-fold:active:not(:disabled) { transform: scale(.97); }
.outline-fold svg,
.outline-fold-locked svg { transition: transform var(--status-time) var(--motion-ease); }
.outline-fold svg.open,
.outline-fold-locked svg.open { transform: rotate(90deg); }
.outline-fold-locked {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  color: var(--ui-icon-muted);
}
.outline-fold-spacer { flex: none; width: 24px; height: 24px; }
.outline-check {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--ui-radius-xs);
  background: transparent;
  color: var(--state-color, var(--ui-muted));
  cursor: pointer;
  transition: background-color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.outline-check[data-state="todo"] { color: var(--ui-todo); }
.outline-check[data-state="doing"] { color: var(--ui-doing); }
.outline-check[data-state="waiting"] { color: var(--ui-waiting); }
.outline-check[data-state="review"] { color: var(--ui-review); }
.outline-check[data-state="done"] { color: var(--ui-done); }
.outline-check[data-state="blocked"] { color: var(--ui-blocked); }
.outline-check:hover:not(:disabled) { background: color-mix(in srgb, var(--state-color, var(--ui-ink)) 12%, transparent); }
.outline-check:active:not(:disabled) { transform: scale(.97); }
.outline-check:disabled { opacity: .74; cursor: default; }
.outline-project-name {
  flex: 1;
  min-width: 0;
  font-size: 14.5px;
  font-weight: 600;
  letter-spacing: -.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.outline-title {
  flex: 1;
  min-width: 0;
  font-size: 14px;
  line-height: 1.45;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.outline-title.done {
  color: var(--ui-done-title);
  text-decoration: none;
}
.outline-meta {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.outline-state-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: var(--ui-radius-xs);
  border: 1px solid color-mix(in srgb, var(--state-color, currentColor) 28%, transparent);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.45;
  white-space: nowrap;
}
.outline-state-pill[data-state="doing"] { background: var(--ui-tint-doing); color: var(--ui-doing); }
.outline-state-pill[data-state="waiting"] { background: var(--ui-tint-waiting); color: var(--ui-waiting); }
.outline-state-pill[data-state="review"] { background: var(--ui-tint-review); color: var(--ui-review); }
.outline-state-pill[data-state="done"] { background: var(--ui-tint-done); color: var(--ui-done); }
.outline-state-pill[data-state="blocked"] { background: var(--ui-tint-blocked); color: var(--ui-blocked); }
.outline-priority {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: var(--ui-radius-xs);
  border: 1px solid transparent;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
}
.outline-priority[data-priority="urgent"] {
  background: var(--ui-prio-urgent-bg);
  color: var(--ui-prio-urgent);
  border-color: color-mix(in srgb, var(--ui-prio-urgent) 22%, transparent);
}
.outline-priority[data-priority="high"] {
  background: var(--ui-prio-high-bg);
  color: var(--ui-prio-high);
  border-color: color-mix(in srgb, var(--ui-prio-high) 22%, transparent);
}
.outline-priority[data-priority="medium"] {
  background: var(--ui-prio-medium-bg);
  color: var(--ui-prio-medium);
  border-color: color-mix(in srgb, var(--ui-prio-medium) 22%, transparent);
}
.outline-priority[data-priority="low"] {
  background: var(--ui-prio-low-bg);
  color: var(--ui-prio-low);
  border-color: color-mix(in srgb, var(--ui-prio-low) 20%, transparent);
}
.outline-rollup {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 7px;
  border-radius: var(--ui-radius-xs);
  border: 1px solid var(--ui-border-subtle);
  background: var(--ui-surface-subtle);
  color: var(--ui-muted);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.outline-rollup.complete {
  background: var(--ui-tint-done);
  color: var(--ui-done);
  border-color: color-mix(in srgb, var(--ui-done) 22%, transparent);
  font-weight: 600;
}
.outline-rollup.blocked {
  background: color-mix(in srgb, var(--ui-blocked) 6%, var(--ui-surface-subtle));
  color: var(--ui-ink-secondary);
  border-color: var(--ui-border-subtle);
}
.outline-rollup.blocked::before {
  content: '';
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ui-blocked);
  flex: none;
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
  justify-content: flex-end;
  min-width: 76px;
  gap: 2px;
  opacity: 0;
  transition: opacity var(--micro-time) var(--motion-ease);
}
.outline-row:hover .outline-row-actions,
.outline-row.selected .outline-row-actions,
.outline-row:focus-within .outline-row-actions { opacity: 1; }
.outline-row-actions .icon-button { width: 24px; height: 24px; border-radius: var(--ui-radius-sm); color: var(--ui-icon-muted); }
.outline-row-actions .icon-button:hover:not(:disabled) {
  background: var(--ui-border-subtle);
  color: var(--ui-ink);
}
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
.outline-inline-form input:focus {
  border-color: var(--ui-focus);
  box-shadow: var(--ui-focus-ring);
  outline: 2px solid transparent;
}
.outline-draft-dot {
  flex: none;
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ui-todo);
}
.outline-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 48px 16px;
  text-align: center;
  color: var(--ui-muted);
  font-size: 13.5px;
}
.outline-empty p { text-wrap: pretty; }
.outline-empty-icon {
  display: inline-grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: var(--ui-radius-panel);
  background: var(--ui-control);
  color: var(--ui-brand);
}
.outline-empty-draft {
  width: 100%;
  max-width: 520px;
}
[data-motion="reduced"] .outline-fold:active:not(:disabled),
[data-motion="reduced"] .outline-check:active:not(:disabled) {
  transform: none;
}
@media (prefers-reduced-motion: reduce) {
  :root:not([data-motion="expressive"]):not([data-motion="quiet"]) .outline-fold:active:not(:disabled),
  :root:not([data-motion="expressive"]):not([data-motion="quiet"]) .outline-check:active:not(:disabled) {
    transform: none;
  }
}
@media (hover: none) {
  .outline-row-actions { opacity: 1; }
}
@media (max-width: 760px) {
  .outline-view { padding: 4px 4px 36px; }
  .outline-tree { --outline-indent: 16px; }
  .outline-row { gap: 6px; padding-right: 6px; }
  .outline-row-actions { min-width: 0; }
  .outline-inline-form input { font-size: 16px; }
}
</style>
