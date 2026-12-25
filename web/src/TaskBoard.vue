<script setup lang="ts">
import { computed, defineAsyncComponent, ref, shallowRef } from 'vue'
import BoardColumn from './BoardColumn.vue'
import { statuses } from './model'
import { t } from './locale'
import type { Change, Project, Status, Task, TaskIndex } from './model'
import type { TaskWrite } from './taskUndo'

const DeleteTopicDialog = defineAsyncComponent(() => import('./DeleteTopicDialog.vue'))

const hideEmptyKey = 'weave.board.hideEmpty'

const props = defineProps<{
  tasks: Task[]; allTasks: Task[]; projects: Map<number, Project>; projectId?: number; selected: number | null
  index: TaskIndex; busy: boolean; cardFontSize: number; singleKeyShortcuts?: boolean
  writeTask: (task: Task, mutation: TaskWrite) => Promise<Change | undefined>
  refresh: () => Promise<void>
}>()
const emit = defineEmits<{ select: [number]; move: [Task, Status]; add: [Status] }>()
const dragging = ref<number | null>(null)
const pendingDeletion = shallowRef<Task>()
const deletingBusy = ref(false)
const hideEmpty = ref((() => { try { return localStorage.getItem(hideEmptyKey) === '1' } catch { return false } })())
const columnOrder = shallowRef<Partial<Record<Status, number[]>>>({})
const columns = ref<InstanceType<typeof BoardColumn>[]>([])
const columnFor = (task: Task, completed: ReadonlySet<number>) => completed.has(task.id) ? 'done' : task.status
let latestIndex = props.index
const completionKey = computed(() => (latestIndex = props.index, props.index.completionRev ?? props.index.completed))
const completedIds = computed<ReadonlySet<number>>(prev => {
  void completionKey.value
  const completed = latestIndex.completed
  if (!completed.size) return prev?.size === 0 ? prev : new Set()
  const ids: number[] = []
  for (const task of props.tasks) if (completed.has(task.id)) ids.push(task.id)
  return prev && prev.size === ids.length && ids.every(id => prev.has(id)) ? prev : new Set(ids)
})
const defaultCompare = (a: Task, b: Task) => a.position - b.position || a.id - b.id
const groups = computed<Record<Status, Task[]>>(prev => {
  const completed = completedIds.value
  const byStatus: Record<Status, Task[]> = { todo: [], doing: [], waiting: [], review: [], done: [] }
  for (const task of props.tasks) byStatus[columnFor(task, completed)].push(task)
  let allSame = Boolean(prev)
  for (const status of statuses) {
    const list = byStatus[status]
    const custom = columnOrder.value[status]
    const rank = custom?.length ? new Map(custom.map((id, i) => [id, i])) : undefined
    const compare = rank
      ? (a: Task, b: Task) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9) || defaultCompare(a, b)
      : defaultCompare
    for (let i = 1; i < list.length; i++) if (compare(list[i - 1], list[i]) > 0) { list.sort(compare); break }
    if (prev && prev[status].length === list.length && prev[status].every((t, i) => t === list[i])) byStatus[status] = prev[status]
    else allSame = false
  }
  return allSame && prev ? prev : byStatus
})
const emptyCount = computed(() => statuses.filter(s => !groups.value[s].length).length)
const visibleStatuses = computed(() => {
  if (!hideEmpty.value) return statuses
  const nonEmpty = statuses.filter(s => groups.value[s].length > 0)
  return nonEmpty.length ? nonEmpty : statuses
})
const column = (status: Status) => columns.value.find(item => item.status === status)

function toggleHideEmpty() {
  hideEmpty.value = !hideEmpty.value
  try { localStorage.setItem(hideEmptyKey, hideEmpty.value ? '1' : '0') } catch { /* ignore */ }
}

async function reorderInColumn(status: Status, dragged: Task, target: Task, position: 'before' | 'after') {
  if (dragged.id === target.id || props.busy) return
  if (dragged.projectId === target.projectId && dragged.parentId === target.parentId) {
    await props.writeTask(dragged, {
      kind: 'placement',
      value: {
        projectId: dragged.projectId,
        parentId: dragged.parentId,
        [position === 'before' ? 'beforeId' : 'afterId']: target.id,
      },
    })
    return
  }
  const ids = groups.value[status].map(task => task.id).filter(id => id !== dragged.id)
  const at = ids.indexOf(target.id)
  if (at < 0) return
  ids.splice(at + (position === 'after' ? 1 : 0), 0, dragged.id)
  columnOrder.value = { ...columnOrder.value, [status]: ids }
}

async function focusTask(id: number) {
  const task = props.index.tasks.get(id)
  return task ? (await column(columnFor(task, completedIds.value))?.focusTask(id) ?? false) : false
}
function navigate(current: Status, step: -1 | 1, offset: number) {
  const list = visibleStatuses.value
  for (let i = list.indexOf(current) + step; i >= 0 && i < list.length; i += step) {
    if (groups.value[list[i]].length) { column(list[i])?.focusNear(offset); return }
  }
}

defineExpose({ focusTask })
</script>

<template>
  <div class="board-container">
    <div v-if="emptyCount > 0 || hideEmpty" class="board-toolbar">
      <button type="button" class="board-filter-toggle" :aria-pressed="hideEmpty" @click="toggleHideEmpty">
        <span>{{ t(hideEmpty ? '显示空列' : '隐藏空列') }}</span>
        <small v-if="emptyCount > 0">{{ emptyCount }}</small>
      </button>
    </div>
    <div class="board-shell" role="region" :aria-label="t('任务看板')">
      <BoardColumn v-for="status in visibleStatuses" :key="status" ref="columns" :status :tasks="groups[status]"
        :index :projects :project-id :selected :dragging :busy :card-font-size :single-key-shortcuts
        @start="dragging = $event" @select="emit('select', $event)" @move="(task, next) => emit('move', task, next)"
        @reorder="(a, b, pos) => reorderInColumn(status, a, b, pos)"
        @add="emit('add', $event)" @remove="pendingDeletion = $event" @navigate="navigate" />
      <DeleteTopicDialog v-if="pendingDeletion" v-model:busy="deletingBusy" :task="pendingDeletion" :tasks="allTasks" :write-task :refresh
        @deleted="pendingDeletion = undefined" @close="pendingDeletion = undefined" />
    </div>
  </div>
</template>

<style src="./board.css"></style>
