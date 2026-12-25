<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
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
const listboxId = useId()
const query = ref('')
const debouncedQuery = ref('')
const active = ref(0)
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
const activeIndex = computed(() => candidates.value.length ? Math.min(active.value, candidates.value.length - 1) : -1)
const activeCandidate = computed(() => activeIndex.value >= 0 ? candidates.value[activeIndex.value] : undefined)

function add(id: number) {
  props.form.dependsOn = [...props.form.dependsOn, id]
  query.value = ''
  debouncedQuery.value = ''
  active.value = 0
}

function onInput(event: Event) {
  query.value = (event.target as HTMLInputElement).value
  active.value = 0
}

function onKey(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  const key = event.key
  if (key === 'Escape' && query.value) {
    event.preventDefault()
    event.stopPropagation()
    query.value = ''
    debouncedQuery.value = ''
    active.value = 0
    return
  }
  const list = candidates.value
  const n = list.length
  if (!n) return
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    event.preventDefault()
    active.value = (active.value + n + (key === 'ArrowDown' ? 1 : -1)) % n
  } else if (key === 'Enter') {
    event.preventDefault()
    const picked = list[active.value] ?? list[0]
    if (picked) add(picked.id)
  }
}
</script>

<template>
  <div class="dependencies-field">
    <label class="field"><span>{{ t('前置任务') }}</span>
      <input :value="query" type="search" role="combobox" aria-autocomplete="list"
        :aria-expanded="candidates.length > 0"
        :aria-controls="candidates.length ? listboxId : undefined"
        :aria-activedescendant="activeCandidate ? `${listboxId}-opt-${activeCandidate.id}` : undefined"
        maxlength="140" :placeholder="t('搜索标题或 #任务编号')" @input="onInput" @keydown="onKey">
    </label>
    <ul v-if="form.dependsOn.length" class="dependency-tags" :aria-label="t('已选前置任务')">
      <li v-for="id in form.dependsOn" :key="id">
        <span>{{ byId.get(id)?.title ?? '#' + id }}</span>
        <button type="button" class="icon-button" :aria-label="t('移除前置任务') + ' ' + (byId.get(id)?.title ?? id)"
          @click="form.dependsOn = form.dependsOn.filter(other => other !== id)"><Icon name="close" :size="14" /></button>
      </li>
    </ul>
    <ul v-if="candidates.length" :id="listboxId" class="dependency-choices" role="listbox" :aria-label="t('可选前置任务')">
      <li v-for="(candidate, idx) in candidates" :key="candidate.id" :id="`${listboxId}-opt-${candidate.id}`"
        role="option" :aria-selected="idx === activeIndex">
        <button type="button" :data-active="idx === activeIndex || undefined"
          @pointerenter="active = idx" @click="add(candidate.id)">
          <Icon name="plus" :size="15" /><span>{{ candidate.title }}</span>
          <small>{{ projectMap.get(candidate.projectId)?.name }} · #{{ candidate.id }}</small>
        </button>
      </li>
    </ul>
    <small v-else-if="debouncedQuery.trim()" class="field-hint">{{ t('没有匹配任务') }}</small>
  </div>
</template>

<style>
.dependency-choices button[data-active] { background: var(--ui-selection); color: var(--ui-brand); }
.dependency-choices small { font-variant-numeric: tabular-nums; }
</style>
