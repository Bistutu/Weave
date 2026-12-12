<script setup lang="ts">
import { defineAsyncComponent, nextTick, ref, shallowRef } from 'vue'
import EditorDialog from './EditorDialog.vue'
import Icon from './Icon.vue'
import { api, ApiError, message } from './api'
import { projectWrites } from './projectWrites'
import { colors } from './projectColors'
import { t } from './locale'
import type { Change, Project, Snapshot } from './model'
import type { ProjectUndo } from './taskUndo'

const ProjectDeleteStep = defineAsyncComponent(() => import('./ProjectDeleteStep.vue'))
const props = defineProps<{
  project?: Project; startDeleting?: boolean; taskCount: number; refresh: () => Promise<void>; adoptSnapshot: (data: Snapshot) => Snapshot
}>()
const emit = defineEmits<{ close: []; saved: [Change, string, ProjectUndo?] }>()
const original = shallowRef(props.project)
const draft = ref<Project>(props.project ? { ...props.project } : { id: 0, name: '', color: 'green', version: 0 })
const name = ref<HTMLInputElement>()
const keep = ref<HTMLButtonElement>()
const pending = ref(false)
const error = ref('')
const conflict = ref(false)
const deleting = ref(Boolean(props.startDeleting && props.project))
let confirmedTaskCount = props.taskCount
const missing = ref(false)

const focusEditor = () => void nextTick(() => (conflict.value ? keep.value : name.value)?.focus({ preventScroll: true }))

function markMissing() {
  missing.value = true
  conflict.value = false
  error.value = t('该项目已删除。')
}

async function save() {
  if (pending.value || conflict.value || missing.value || !draft.value.name.trim()) return
  pending.value = true
  error.value = ''
  try {
    emit('saved', await projectWrites.save(draft.value), t(props.project ? '项目已更新' : '项目已创建'))
  } catch (e) {
    const status = e instanceof ApiError ? e.status : 0
    if (draft.value.id && status === 404) {
      markMissing()
      await props.refresh()
    } else {
      conflict.value = status === 409
      error.value = conflict.value ? t('项目已在另一窗口更新。') : message(e)
    }
  } finally {
    pending.value = false
    if (error.value) focusEditor()
  }
}

function startRemoval() {
  confirmedTaskCount = props.taskCount
  deleting.value = true
}

function cancelRemoval() {
  deleting.value = false
  focusEditor()
}

function deleteFailed(status: number, text: string) {
  deleting.value = false
  if (status === 404) markMissing()
  else {
    conflict.value = status === 409
    error.value = text
  }
  focusEditor()
}

async function reload(keepChanges: boolean) {
  if (pending.value || !conflict.value) return
  pending.value = true
  try {
    const workspace = props.adoptSnapshot(await api.snapshot())
    const project = workspace.projects.find(p => p.id === draft.value.id)
    if (!project) { markMissing(); return }
    const previous = original.value
    const changes = keepChanges && previous ? {
      name: draft.value.name.trim() === previous.name ? project.name : draft.value.name,
      color: draft.value.color === previous.color ? project.color : draft.value.color,
    } : undefined
    original.value = project
    draft.value = { ...project, ...changes }
    conflict.value = false
    error.value = ''
  } catch (e) {
    error.value = message(e)
  } finally {
    pending.value = false
    focusEditor()
  }
}
</script>

<template>
  <ProjectDeleteStep v-if="deleting && original" :project="original" :task-count="confirmedTaskCount" :refresh
    @back="cancelRemoval" @close="emit('close')" @deleted="(c, f, u) => emit('saved', c, f, u)" @failed="deleteFailed" />
  <EditorDialog v-else :title="t(project ? '编辑项目' : '新建项目')" :busy="pending" :cancel-label="missing ? t('关闭') : undefined"
    keyboard-save @submit="save" @close="emit('close')">
    <div v-if="error" class="form-error" role="alert">{{ error }}
      <div v-if="conflict" class="form-error-actions">
        <button ref="keep" class="text-button" type="button" :disabled="pending" @click="reload(true)">{{ t('保留我的修改') }}</button>
        <button class="text-button" type="button" :disabled="pending" @click="reload(false)">{{ t('使用最新版本') }}</button>
      </div>
    </div>
    <fieldset :disabled="pending">
      <label class="field"><span>{{ t('项目名称') }}</span><input ref="name" :value="draft.name" maxlength="60" autofocus required @input="draft.name = ($event.target as HTMLInputElement).value"
        :readonly="missing" :placeholder="project ? undefined : t('例如 周末出游、发布计划')"></label>
      <div class="color-field" role="group" :aria-label="t('项目颜色')">
        <span>{{ t('项目颜色') }}</span>
        <div class="swatches">
          <button v-for="color in colors" :key="color.key" type="button" class="project-glyph swatch" :data-color="color.key"
            :aria-label="t(color.label)" :aria-pressed="draft.color === color.key" :disabled="missing" @click="draft.color = color.key">
            <Icon :name="draft.color === color.key ? 'done' : 'project'" :size="18" />
          </button>
        </div>
      </div>
    </fieldset>
    <template #left>
      <button v-if="project && !missing" type="button" class="text-button danger-text"
        :disabled="pending || conflict" @click="startRemoval">{{ t('删除项目') }}</button>
    </template>
    <template #submit>
      <button v-if="!missing" class="button primary" type="submit"
        :disabled="pending || conflict || !draft.name.trim()">{{ t(project ? '保存项目' : '创建项目') }}</button>
    </template>
  </EditorDialog>
</template>
