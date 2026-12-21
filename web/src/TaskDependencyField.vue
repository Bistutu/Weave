<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { taskQuery } from './model'
import { t } from './locale'
import type { Project, Task, TaskIndex } from './model'
import type { TaskFormValues } from './taskDraft'

const props = defineProps<{
  form: TaskFormValues
  taskId?: number
  tasks: Task[]
  projects: Project[]
  taskIndex?: TaskIndex
  projectIndex?: ReadonlyMap<number, Project>
}>()
const query = ref('')
const debouncedQuery = ref('')
let timer = 0
watch(query, value => {
  clearTimeout(timer)
  if (!value.trim()) { debouncedQuery.value = ''; return }
  timer = window.setTimeout(() => { debouncedQuery.value = value }, 60)
})
onBeforeUnmount(() => clearTimeout(timer))

const byId = computed(() => props.taskIndex?.tasks ?? new Map(props.tasks.map(task => [task.id, task])))
const projectMap = computed(() => props.projectIndex ?? new Map(props.projects.map(project => [project.id, project])))
const candidates = computed(() => {
  const text = debouncedQuery.value.trim().toLowerCase()
  if (!text) return []
  const selected = new Set(props.form.dependsOn)
  const matches = taskQuery(text)
  const results: Task[] = []
  const list = props.tasks
  for (let i = 0; i < list.length; i++) {
    const task = list[i]
    if (task.id === props.taskId || selected.has(task.id) || !matches(task)) continue
    results.push(task)
    if (results.length === 8) break
  }
  return results
})

function add(id: number) {
  props.form.dependsOn = [...props.form.dependsOn, id]
  query.value = ''
  debouncedQuery.value = ''
}
</script>

<template>
  <div class="dependencies-field">
    <label class="field"><span>{{ t('前置任务') }}</span>
      <input :value="query" type="search" maxlength="140" :placeholder="t('搜索标题或 #任务编号')" @input="query = ($event.target as HTMLInputElement).value">
    </label>
    <ul v-if="form.dependsOn.length" class="dependency-tags" :aria-label="t('已选前置任务')">
      <li v-for="id in form.dependsOn" :key="id">
        <span>{{ byId.get(id)?.title ?? '#' + id }}</span>
        <button type="button" class="icon-button" :aria-label="t('移除前置任务') + ' ' + (byId.get(id)?.title ?? id)"
          @click="form.dependsOn = form.dependsOn.filter(other => other !== id)"><Icon name="close" :size="14" /></button>
      </li>
    </ul>
    <ul v-if="candidates.length" class="dependency-choices" :aria-label="t('可选前置任务')">
      <li v-for="candidate in candidates" :key="candidate.id">
        <button type="button" @click="add(candidate.id)">
          <Icon name="plus" :size="15" /><span>{{ candidate.title }}</span>
          <small>{{ projectMap.get(candidate.projectId)?.name }} · #{{ candidate.id }}</small>
        </button>
      </li>
    </ul>
    <small v-else-if="debouncedQuery.trim()" class="field-hint">{{ t('没有匹配任务') }}</small>
  </div>
</template>
