<script setup lang="ts">
import { computed, nextTick, reactive, ref, watchEffect } from 'vue'
import Icon from './Icon.vue'
import TaskDependencyField from './TaskDependencyField.vue'
import { t } from './locale'
import type { Project, Task, TaskIndex } from './model'
import type { TaskFormValues } from './taskDraft'

const props = defineProps<{
  form: TaskFormValues; initial: TaskFormValues; initialDetail?: 'notes' | 'marks' | 'link' | 'dependencies'; taskId?: number; tasks: Task[]; projects: Project[]
  taskIndex?: TaskIndex; projectIndex?: ReadonlyMap<number, Project>
}>()
const choices = [
  { key: 'notes', label: '备注' },
  { key: 'marks', label: '等级与表情' },
  { key: 'link', label: '来源链接' },
  { key: 'dependencies', label: '前置任务' },
] as const
type Detail = typeof choices[number]['key']
const fields = reactive(new Set<Detail>(props.initialDetail ? [props.initialDetail] : []))
watchEffect(() => {
  if (props.form.priority || props.initial.priority || props.form.markers.length || props.initial.markers.length) fields.add('marks')
  if (props.form.notes || props.initial.notes) fields.add('notes')
  if (props.form.link || props.initial.link) fields.add('link')
  if (props.form.dependsOn.length || props.initial.dependsOn.length) fields.add('dependencies')
})
const available = computed(() => choices.filter(c => !fields.has(c.key)))
const root = ref<HTMLElement>()
const val = (e: Event) => (e.target as HTMLInputElement).value
const focus = (sel: string) => { void nextTick(() => root.value?.querySelector<HTMLElement>(sel)?.focus()) }
if (props.initialDetail) focus(`[data-detail="${props.initialDetail}"] :is(input, textarea, select)`)
function showField(detail: Detail) {
  fields.add(detail)
  focus(`[data-detail="${detail}"] :is(input, textarea, select)`)
}
</script>

<template>
  <div ref="root" class="task-editor-details">
    <TransitionGroup name="task-detail" tag="div" class="task-detail-fields" appear>
      <div v-if="fields.has('marks')" key="marks"><slot /></div>
      <label v-if="fields.has('notes')" key="notes" class="field task-editor-note" data-detail="notes">
        <span>{{ t('备注') }}</span><textarea :value="form.notes" rows="2" maxlength="4000" @input="form.notes = val($event)"></textarea>
      </label>
      <label v-if="fields.has('link')" key="link" class="field" data-detail="link">
        <span>{{ t('来源链接') }}</span><input :value="form.link" type="url" maxlength="2048" @input="form.link = val($event)">
      </label>
      <TaskDependencyField v-if="fields.has('dependencies')" key="dependencies" :form
        data-detail="dependencies" :task-id :tasks :projects :task-index="taskIndex" :project-index="projectIndex" />
    </TransitionGroup>
    <div v-if="available.length" class="task-detail-options" role="group" :aria-label="t('可添加内容')">
      <button v-for="c in available" :key="c.key" type="button" class="button quiet task-detail-chip" @click="showField(c.key)">
        <Icon name="plus" :size="13" />{{ t(c.label) }}
      </button>
    </div>
  </div>
</template>
