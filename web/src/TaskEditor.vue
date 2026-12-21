<script lang="ts">
import { initialTaskDestination } from './taskCreation'
import { openWorkspaceTaskDraft } from './taskDraftStorage'

export async function openTaskForm(projectId: number | null, branch: Task | undefined, current: Task | undefined, taskId?: number) {
  const destination = taskId ? undefined : initialTaskDestination(projectId, branch, current)
  const draft = await openWorkspaceTaskDraft(taskId)
  return { destination, draft }
}
</script>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, reactive, ref, shallowRef } from 'vue'
import EditorDialog from './EditorDialog.vue'
import Icon from './Icon.vue'
import { statuses, statusLabels } from './model'
import type { Change, Project, Status, Task, TaskBatch, TaskIndex, TaskVersion } from './model'
import type { TaskDetails } from './taskUndo'
import { inboxProjectName, taskDestination } from './taskCreation'
import type { TaskDestination } from './taskCreation'
import { isMac, shortcutLabel, shortcutName } from './shortcuts'
import { changedTaskFields } from './taskDraft'
import type { TaskFormValues } from './taskDraft'
import type { TaskDraftSlot } from './taskDraftStorage'
import { useTaskDraft } from './useTaskDraft'
import { t } from './locale'

const TaskEditorDetails = defineAsyncComponent(() => import('./TaskEditorDetails.vue'))
const TaskEditorMarksField = defineAsyncComponent(() => import('./TaskEditorMarksField.vue'))
const loadConfirmation = () => import('./TaskEditorConfirmation.vue')
const TaskEditorConfirmation = defineAsyncComponent(loadConfirmation)
const props = defineProps<{
  task?: Task; destination?: TaskDestination; draftSlot: TaskDraftSlot; defaultStatus: Status; projects: Project[]; tasks: Task[]
  taskIndex?: TaskIndex; projectIndex?: ReadonlyMap<number, Project>
  create: (batch: TaskBatch) => Promise<Change>
  update: (task: Task, details: TaskDetails) => Promise<Change | undefined>
  removeTask: (task: Task, descendants: TaskVersion[]) => Promise<Change | undefined>
  refresh: () => Promise<void>
}>()
const emit = defineEmits<{ close: []; saved: [Change, string?] }>()
const task = shallowRef(props.task)
const slot = props.draftSlot
const defaultBranch = props.destination?.parentId ?? 0
const branchId = slot.restored?.branchId ?? defaultBranch
const original = shallowRef(formValues(task.value))
const form = reactive<TaskFormValues>({ ...original.value, ...slot.restored?.values })
const attempt = shallowRef(slot.restored?.creation)
const baseVersion = ref(slot.restored?.taskVersion ?? task.value?.version ?? 0)
const recovered = ref(Boolean(slot.restored))
const pending = ref(false)
const dialog = ref<InstanceType<typeof EditorDialog>>()
const submit = ref<HTMLButtonElement>()
const confirmingDiscard = ref(false)
let previousFocus: HTMLElement | undefined
const conflict = ref(Boolean(task.value && baseVersion.value !== task.value.version))
const error = ref(conflict.value ? t('任务已更新。') : '')
const deleting = ref(false)
const detailChoices = [
  { key: 'notes', label: '备注' },
  { key: 'marks', label: '等级与表情' },
  { key: 'link', label: '来源链接' },
  { key: 'dependencies', label: '前置任务' },
] as const
type DetailKey = typeof detailChoices[number]['key']
const content = ref<'existing' | DetailKey | undefined>(
  hasContent(form) || hasContent(original.value) ? 'existing' : undefined,
)
const branch = computed(() => branchId ? (props.taskIndex?.tasks.get(branchId) ?? props.tasks.find(t => t.id === branchId)) : undefined)
const branchLabel = computed(() => branch.value
  ? ((props.projectIndex?.get(branch.value.projectId) ?? props.projects.find(p => p.id === branch.value!.projectId))?.name ?? '') + ' › ' + branch.value.title
  : t('原分支已移除'))
const inboxId = computed(() => props.projects.find(p => p.name === inboxProjectName)?.id)
const selectedLocation = computed(() => form.location || (!task.value && inboxId.value) || 0)
const target = computed(() => attempt.value ?? taskDestination(form.location, props.projects, branch.value, !task.value))
const titleLines = computed(() => form.title.split(/\r?\n/))
const titles = computed(() => titleLines.value.map(t => t.trim()).filter(Boolean))
const canSave = computed(() => Boolean(target.value) && !pending.value && !conflict.value && !deleting.value &&
  !confirmingDiscard.value && titles.value.length > 0 && titles.value.length <= 200)
const changes = computed(() => changedTaskFields(original.value, form))
const dirty = computed(() => Object.keys(changes.value).length > 0)
const draft = useTaskDraft(slot, () => dirty.value ? {
  taskVersion: baseVersion.value, branchId, values: task.value ? changes.value : { ...form }, creation: attempt.value,
} : undefined)
onMounted(() => { if (attempt.value) submit.value?.focus() })

function formValues(t?: Task): TaskFormValues {
  return {
    title: t?.title ?? '', location: t?.projectId ?? (defaultBranch ? -defaultBranch : props.destination?.projectId ?? 0),
    owner: t?.owner ?? '', status: t?.status ?? props.defaultStatus, priority: t?.priority ?? '',
    markers: [...(t?.markers ?? [])], notes: t?.notes ?? '', link: t?.link ?? '', dependsOn: [...(t?.dependsOn ?? [])],
  }
}
function hasContent(v: TaskFormValues) { return Boolean(v.priority || v.markers.length || v.notes || v.link || v.dependsOn.length) }
const close = () => { draft.finish(); emit('close') }
const fieldValue = (event: Event) => (event.target as HTMLInputElement).value
const focusControl = (sel: string, fallback?: HTMLElement) => {
  void nextTick(() => (fallback?.isConnected ? fallback : dialog.value?.$el.querySelector(sel))?.focus({ preventScroll: true }))
}

function requestClose() {
  if (confirmingDiscard.value) {
    confirmingDiscard.value = false
    focusControl('[autofocus]', previousFocus)
    previousFocus = undefined
  } else if (dirty.value) {
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    confirmingDiscard.value = true
    focusControl('.editor-footer .ghost')
  } else close()
}

async function save() {
  const where = target.value
  if (!where || !canSave.value) return
  if (task.value && !dirty.value) return close()
  error.value = ''; pending.value = true
  try {
    await (await loadConfirmation()).submitTaskForm({
      where, form, titles: titles.value, existing: task.value, attempt: attempt.value,
      setAttempt: v => { attempt.value = v }, flushDraft: draft.flush, finishDraft: draft.finish,
      create: props.create, update: props.update, refresh: props.refresh,
      onSaved: (c, f) => emit('saved', c, f),
      onError: (t, c) => { error.value = t; if (c) conflict.value = true },
    })
  } finally { pending.value = false }
  if (attempt.value) void nextTick(() => submit.value?.focus())
}

function applyReload(current: Task, keepChanges: boolean) {
  const keep = keepChanges ? changes.value : undefined
  task.value = current; baseVersion.value = current.version
  Object.assign(form, original.value = formValues(current), keep)
  if (!content.value && hasContent(form)) content.value = 'existing'
  recovered.value = conflict.value = false; error.value = ''
}
</script>

<template>
  <EditorDialog ref="dialog" class="task-editor" :title="t(task ? '编辑任务' : '新建任务')" :busy="pending" :class="{ 'confirm-discard': confirmingDiscard }"
    :cancel-label="confirmingDiscard ? t('继续编辑') : undefined" :keyboard-save="!confirmingDiscard" @submit="save" @close="requestClose">
    <div :inert="confirmingDiscard">
      <div v-if="error" class="form-error" role="alert">
        {{ error }}
        <TaskEditorConfirmation v-if="conflict" :busy="pending" :conflict-id="task?.id"
          @busy="pending = $event" @reloaded="applyReload" @failed="error = $event" />
      </div>
      <p v-else-if="attempt || recovered" class="draft-restored" role="status">{{ t(attempt ? '上次提交结果未收到' : '已恢复草稿') }}</p>
      <fieldset :disabled="pending || !!attempt">
        <label class="field task-editor-title">
          <span class="task-editor-title-head">
            <span>{{ t('任务标题') }}</span>
            <small v-if="!task" class="task-editor-title-hint">{{ t('每行一项，支持批量创建') }}</small>
          </span>
          <input v-if="task" :value="form.title" required maxlength="140" autofocus @input="form.title = fieldValue($event)">
          <textarea v-else :value="form.title" :rows="Math.min(titleLines.length, 5)"
            :aria-label="t('任务标题（每行一项）')"
            :placeholder="selectedLocation === (inboxId ?? 0) ? t('例如 买电池') : undefined" required maxlength="56800" autofocus
            @input="form.title = fieldValue($event)"></textarea>
        </label>
        <small v-if="titles.length > 200" class="field-hint" role="alert">{{ t('每批最多创建 200 项任务。') }}</small>
        <div class="task-editor-meta">
          <label class="field task-editor-location"><span>{{ t(branchId ? '位置' : '项目') }}</span>
            <select :value="selectedLocation" required @change="form.location = +fieldValue($event)">
              <option v-if="branchId" :value="-branchId" :disabled="!branch">{{ branchLabel }}</option>
              <option v-if="!task && !inboxId" :value="0">{{ t(inboxProjectName) }}</option>
              <option v-for="project in projects" :key="project.id" :value="project.id">{{ project.name }}</option>
            </select>
          </label>
          <label class="field"><span>{{ t('状态') }}</span>
            <select :value="form.status" @change="form.status = fieldValue($event) as Status">
              <option v-for="status in statuses" :key="status" :value="status">{{ t(statusLabels[status]) }}</option>
            </select>
          </label>
          <label class="field"><span>{{ t('负责人') }}</span>
            <input :value="form.owner" maxlength="40" @input="form.owner = fieldValue($event)">
          </label>
        </div>
        <small v-if="!target" class="field-hint" role="status">{{ t('请选择新任务的位置。') }}</small>
        <TaskEditorDetails v-if="content" :form :initial="original" :initial-detail="content === 'existing' ? undefined : content" :task-id="task?.id" :tasks :projects :task-index :project-index>
          <TaskEditorMarksField :form />
        </TaskEditorDetails>
        <div v-else class="task-detail-options" role="group" :aria-label="t('可添加内容')">
          <button v-for="c in detailChoices" :key="c.key" type="button" class="button quiet task-detail-chip" @click="content = c.key">
            <Icon name="plus" :size="13" />{{ t(c.label) }}
          </button>
        </div>
      </fieldset>
      <TaskEditorConfirmation v-if="deleting" :task :tasks :busy="pending" :remove-task :refresh
        @busy="pending = $event" @deleted="close" @conflict="conflict = true" @failed="error = $event" @keep="deleting = false" />
    </div>
    <template #left>
      <p v-if="confirmingDiscard" class="discard-title" role="status">{{ t(attempt ? '放弃此草稿？' : '放弃未保存的修改？') }}</p>
      <button v-else-if="task && !deleting" type="button" class="text-button danger-text" :disabled="pending || conflict" @click="deleting = true">{{ t('删除任务') }}</button>
      <span v-else-if="!task && titles.length > 1" class="batch-count">{{ t('{count} 项任务', { count: titles.length }) }}</span>
    </template>
    <template #submit>
      <button v-if="confirmingDiscard" type="button" class="button danger" @click="close">{{ t('放弃修改') }}</button>
      <button v-else ref="submit" class="button primary editor-save" type="submit" :aria-keyshortcuts="isMac ? 'Meta+Enter' : 'Control+Enter'" :disabled="!canSave">
        {{ t(pending ? '正在保存…' : attempt ? '核对并重试' : task ? '保存修改' : titles.length > 1 ? '批量创建' : '创建任务') }}
        <kbd aria-hidden="true" :title="shortcutName('CmdOrCtrl', 'Enter')">{{ shortcutLabel('CmdOrCtrl', 'Enter') }}</kbd>
      </button>
    </template>
  </EditorDialog>
</template>

<style src="./task-editor.css"></style>
