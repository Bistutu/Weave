<script setup lang="ts">
import { computed, ref } from 'vue'
import Icon from './Icon.vue'
import { taskQuery } from './model'
import { t } from './locale'
import type { Project, Task } from './model'
import type { TaskFormValues } from './taskDraft'

const props = defineProps<{
  form: TaskFormValues
  taskId?: number
  tasks: Task[]
  projects: Project[]
}>()
const query = ref('')
const byId = computed(() => new Map(props.tasks.map(task => [task.id, task])))
const candidates = computed(() => {
  const text = query.value.trim().toLowerCase()
  if (!text) return []
  const selected = new Set(props.form.dependsOn)
  const matches = taskQuery(text)
  const results: Task[] = []
  for (const task of props.tasks) {
    if (task.id === props.taskId || selected.has(task.id) || !matches(task)) continue
    results.push(task)
    if (results.length === 8) break
  }
  return results
})

function add(id: number) {
  props.form.dependsOn = [...props.form.dependsOn, id]
  query.value = ''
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
          <small>{{ projects.find(project => project.id === candidate.projectId)?.name }} · #{{ candidate.id }}</small>
        </button>
      </li>
    </ul>
    <small v-else-if="query.trim()" class="field-hint">{{ t('没有匹配任务') }}</small>
  </div>
</template>
