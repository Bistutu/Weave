<script setup lang="ts">
import { computed, nextTick, reactive, ref, watchEffect, watchPostEffect } from 'vue'
import Icon from './Icon.vue'
import TaskDependencyField from './TaskDependencyField.vue'
import { t } from './locale'
import type { Project, Task } from './model'
import type { TaskFormValues } from './taskDraft'

const props = defineProps<{
  form: TaskFormValues; initial: TaskFormValues; pickOnEntry: boolean; taskId?: number; tasks: Task[]; projects: Project[]
}>()
const choices = [
  { key: 'marks', label: '等级与表情' },
  { key: 'notes', label: '备注' },
  { key: 'link', label: '来源链接' },
  { key: 'dependencies', label: '前置任务' },
] as const
type Detail = typeof choices[number]['key']
const fields = reactive(new Set<Detail>())
watchEffect(() => {
  if (props.form.priority || props.initial.priority || props.form.markers.length || props.initial.markers.length) fields.add('marks')
  if (props.form.notes || props.initial.notes) fields.add('notes')
  if (props.form.link || props.initial.link) fields.add('link')
  if (props.form.dependsOn.length || props.initial.dependsOn.length) fields.add('dependencies')
})
const available = computed(() => choices.filter(c => !fields.has(c.key)))
const picker = ref(props.pickOnEntry && available.value.length > 0)
const root = ref<HTMLElement>()
const val = (e: Event) => (e.target as HTMLInputElement).value
const focus = (sel: string) => { void nextTick(() => root.value?.querySelector<HTMLElement>(sel)?.focus()) }
watchPostEffect(() => { if (picker.value) focus('.task-detail-options button') })
function dismissPicker(e: KeyboardEvent) {
  if (!picker.value) return
  e.preventDefault(); e.stopPropagation(); picker.value = false; focus('.task-add-detail')
}
function showField(detail: Detail) {
  fields.add(detail); picker.value = false; focus(`[data-detail="${detail}"] :is(input, textarea, select)`)
}
</script>

<template>
  <div ref="root" class="task-editor-details" @keydown.esc="dismissPicker">
    <TransitionGroup name="task-detail" tag="div" class="task-detail-fields">
      <div v-if="fields.has('marks')" key="marks"><slot /></div>
      <label v-if="fields.has('notes')" key="notes" class="field task-editor-note" data-detail="notes">
        <span>{{ t('备注') }}</span><textarea :value="form.notes" rows="2" maxlength="4000" @input="form.notes = val($event)"></textarea>
      </label>
      <label v-if="fields.has('link')" key="link" class="field" data-detail="link">
        <span>{{ t('来源链接') }}</span><input :value="form.link" type="url" maxlength="2048" @input="form.link = val($event)">
      </label>
      <TaskDependencyField v-if="fields.has('dependencies')" key="dependencies" :form
        data-detail="dependencies" :task-id :tasks :projects />
    </TransitionGroup>
    <div v-if="available.length" class="task-detail-actions">
      <button class="text-button task-add-detail" type="button" :aria-expanded="picker"
        :aria-controls="picker ? 'task-detail-options' : undefined" @click="picker = !picker">
        <Icon name="plus" :size="15" />{{ t('添加内容') }}
      </button>
      <Transition name="task-detail" appear @before-leave="el => el.setAttribute('inert', '')">
        <div v-if="picker" id="task-detail-options" class="task-detail-options" role="group" :aria-label="t('可添加内容')">
          <button v-for="c in available" :key="c.key" type="button" class="button quiet" @click="showField(c.key)">{{ t(c.label) }}</button>
        </div>
      </Transition>
    </div>
  </div>
</template>
