<script setup lang="ts">
import { computed, defineAsyncComponent, ref, shallowRef } from 'vue'
import BoardColumn from './BoardColumn.vue'
import { statuses } from './model'
import { t } from './locale'
import type { Change, Project, Status, Task, TaskIndex } from './model'
import type { TaskWrite } from './taskUndo'

const DeleteTopicDialog = defineAsyncComponent(() => import('./DeleteTopicDialog.vue'))

const hideEmptyKey = 'weave.board.hideEmpty'
function readHideEmpty() {
  try { return localStorage.getItem(hideEmptyKey) === '1' } catch { return false }
}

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
const hideEmpty = ref(readHideEmpty())
const columnOrder = shallowRef<Partial<Record<Status, number[]>>>({})
const columns = ref<InstanceType<typeof BoardColumn>[]>([])
const columnFor = (task: Task, completed: ReadonlySet<number>) => completed.has(task.id) ? 'done' : task.status
const completedIds = computed<ReadonlySet<number>>(prev => {
  const completed = props.index.completed
  if (!completed.size) return prev?.size === 0 ? prev : new Set()
  const ids: number[] = []
  for (let i = 0; i < props.tasks.length; i++) {
    const id = props.tasks[i].id
    if (completed.has(id)) ids.push(id)
  }
  if (prev && prev.size === ids.length && ids.every(id => prev.has(id))) return prev
  return new Set(ids)
})
const groups = computed(() => {
  const completed = completedIds.value
  const byStatus: Record<Status, Task[]> = { todo: [], doing: [], waiting: [], review: [], done: [] }
  for (let i = 0; i < props.tasks.length; i++) {
    const task = props.tasks[i]
    byStatus[columnFor(task, completed)].push(task)
  }
  for (const status of statuses) {
    const custom = columnOrder.value[status]
    if (custom?.length) {
      const rank = new Map(custom.map((id, idx) => [id, idx]))
      byStatus[status].sort((a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER) || a.position - b.position || a.id - b.id)
    } else {
      byStatus[status].sort((a, b) => a.position - b.position || a.id - b.id)
    }
  }
  return byStatus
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

async function reorderInColumn(status: Status, draggedTask: Task, targetTask: Task, position: 'before' | 'after') {
  if (draggedTask.id === targetTask.id || props.busy) return
  if (draggedTask.projectId === targetTask.projectId && draggedTask.parentId === targetTask.parentId) {
    await props.writeTask(draggedTask, {
      kind: 'placement',
      value: {
        projectId: draggedTask.projectId,
        parentId: draggedTask.parentId,
        ...(position === 'before' ? { beforeId: targetTask.id } : { afterId: targetTask.id }),
      },
    })
    return
  }
  const ids = groups.value[status].map(task => task.id).filter(id => id !== draggedTask.id)
  const targetIdx = ids.indexOf(targetTask.id)
  if (targetIdx < 0) return
  ids.splice(position === 'before' ? targetIdx : targetIdx + 1, 0, draggedTask.id)
  columnOrder.value = { ...columnOrder.value, [status]: ids }
}

async function focusTask(id: number) {
  const task = props.index.tasks.get(id)
  if (!task) return false
  return await column(columnFor(task, completedIds.value))?.focusTask(id) ?? false
}
function navigate(current: Status, step: -1 | 1, offset: number) {
  const list = visibleStatuses.value
  for (let index = list.indexOf(current) + step; index >= 0 && index < list.length; index += step) {
    const status = list[index]
    if (!groups.value[status].length) continue
    column(status)?.focusNear(offset)
    return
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
      <BoardColumn v-for="status in visibleStatuses" :key="status" ref="columns" :status="status" :tasks="groups[status]"
        :index="index" :projects="projects" :project-id="projectId" :selected="selected" :dragging="dragging" :busy="busy" :card-font-size="cardFontSize"
        :single-key-shortcuts="singleKeyShortcuts"
        @start="dragging = $event" @select="emit('select', $event)" @move="(task, next) => emit('move', task, next)"
        @reorder="(draggedTask, targetTask, pos) => reorderInColumn(status, draggedTask, targetTask, pos)"
        @add="emit('add', $event)" @remove="pendingDeletion = $event" @navigate="navigate" />
      <DeleteTopicDialog v-if="pendingDeletion" v-model:busy="deletingBusy" :task="pendingDeletion" :tasks="allTasks" :write-task :refresh
        @deleted="pendingDeletion = undefined" @close="pendingDeletion = undefined" />
    </div>
  </div>
</template>

<style src="./board.css"></style>
