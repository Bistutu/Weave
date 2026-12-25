<script setup lang="ts">
import { defineAsyncComponent, nextTick, ref, shallowRef } from 'vue'
import EditorDialog from './EditorDialog.vue'
import Icon from './Icon.vue'
import { api, ApiError, message } from './api'
import { buildTemplateTopics, projectTemplates } from './projectTemplates'
import type { ProjectTemplateId } from './projectTemplates'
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
const templateId = ref<ProjectTemplateId>('blank')

function pickTemplate(id: ProjectTemplateId) {
  templateId.value = id
  const tpl = projectTemplates.find(item => item.id === id)
  if (!tpl) return
  draft.value.color = tpl.color
  if (!draft.value.name.trim() && tpl.suggestedName) {
    draft.value.name = t(tpl.suggestedName)
  }
}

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
    let saved = await projectWrites.save(draft.value)
    const createdProject = !props.project ? saved.projects?.[0] : undefined
    if (createdProject && templateId.value !== 'blank') {
      const items = buildTemplateTopics(templateId.value, t)
      if (items.length) {
        const { submitClipboardPlan } = await import('./clipboardSubmission')
        const submitted = await submitClipboardPlan({ projectId: createdProject.id, parentId: 0, items })
        submitted.finish()
        saved = {
          ...submitted.change,
          projects: saved.projects,
          reload: true,
        }
      }
    }
    emit('saved', saved, t(props.project ? '项目已更新' : '项目已创建'))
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
      <div v-if="!project && !missing" class="template-field" role="group" :aria-label="t('项目模板')">
        <span>{{ t('项目模板') }}</span>
        <div class="template-grid">
          <button v-for="tpl in projectTemplates" :key="tpl.id" type="button" class="template-card"
            :aria-pressed="templateId === tpl.id" @click="pickTemplate(tpl.id)">
            <strong>{{ t(tpl.name) }}</strong>
            <small>{{ t(tpl.description) }}</small>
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

<style scoped>
.template-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}
.template-field > span {
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-muted);
}
.template-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.template-card {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 9px 10px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface-subtle);
  color: var(--ui-ink);
  text-align: left;
  cursor: pointer;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.template-card:hover:not(:disabled) { background: var(--ui-hover); }
.template-card:active:not(:disabled) { transform: scale(.988); }
.template-card[aria-pressed="true"] {
  border-color: var(--ui-brand);
  background: var(--ui-brand-wash);
}
.template-card strong { font-size: 12.5px; font-weight: 600; }
.template-card small { font-size: 11px; line-height: 1.4; color: var(--ui-muted); text-wrap: pretty; }
:global([data-motion="reduced"]) .template-card:active:not(:disabled) { transform: none; }
</style>
