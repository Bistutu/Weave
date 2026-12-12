<script setup lang="ts">
import { computed, ref } from 'vue'
import BoardColumn from './BoardColumn.vue'
import { statuses } from './model'
import { t } from './locale'
import type { Project, Status, Task, TaskIndex } from './model'

const props = defineProps<{
  tasks: Task[]; projects: Map<number, Project>; projectId?: number; selected: number | null
  index: TaskIndex; busy: boolean; cardFontSize: number
}>()
const emit = defineEmits<{ select: [number]; move: [Task, Status]; add: [Status] }>()
const dragging = ref<number | null>(null)
const columns = ref<InstanceType<typeof BoardColumn>[]>([])
const columnFor = (task: Task) => props.index.completed.has(task.id) ? 'done' : task.status
const groups = computed(() => {
  const byStatus: Record<Status, Task[]> = { todo: [], doing: [], waiting: [], review: [], done: [] }
  for (const task of props.tasks) byStatus[columnFor(task)].push(task)
  return byStatus
})
const column = (status: Status) => columns.value.find(item => item.status === status)

async function focusTask(id: number) {
  const task = props.index.tasks.get(id)
  if (!task) return false
  return await column(columnFor(task))?.focusTask(id) ?? false
}
function navigate(current: Status, step: -1 | 1, offset: number) {
  for (let index = statuses.indexOf(current) + step; index >= 0 && index < statuses.length; index += step) {
    const status = statuses[index]
    if (!groups.value[status].length) continue
    column(status)?.focusNear(offset)
    return
  }
}

defineExpose({ focusTask })
</script>

<template>
  <div class="board-shell" role="region" :aria-label="t('任务看板')">
    <BoardColumn v-for="status in statuses" :key="status" ref="columns" :status="status" :tasks="groups[status]"
      :index="index" :projects="projects" :project-id="projectId" :selected="selected" :dragging="dragging" :busy="busy" :card-font-size="cardFontSize"
      @start="dragging = $event" @select="emit('select', $event)" @move="(task, next) => emit('move', task, next)"
      @add="emit('add', $event)" @navigate="navigate" />
  </div>
</template>

<style src="./board.css"></style>
