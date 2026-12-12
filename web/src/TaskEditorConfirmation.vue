<script lang="ts">
import { ApiError, creationRejected, message } from './api'
import { t } from './locale'
import type { Change, Task, TaskBatch } from './model'
import type { TaskDetails } from './taskUndo'
import type { CreationAttempt, TaskFormValues } from './taskDraft'
import type { TaskDestination } from './taskCreation'

export interface TaskSubmitHost {
  where: TaskDestination
  form: TaskFormValues
  titles: string[]
  existing?: Task
  attempt: CreationAttempt | undefined
  setAttempt: (v: CreationAttempt | undefined) => void
  flushDraft: () => void
  finishDraft: () => void
  create: (batch: TaskBatch) => Promise<Change>
  update: (task: Task, details: TaskDetails) => Promise<Change | undefined>
  refresh: () => Promise<void>
  onSaved: (change: Change, feedback?: string) => void
  onError: (text: string, conflict: boolean) => void
}

export async function submitTaskForm(host: TaskSubmitHost) {
  try {
    const { title, location: _, ...fields } = host.form
    let change: Change | undefined
    if (host.existing) change = await host.update(host.existing, { ...fields, projectId: host.where.projectId, title })
    else {
      const attempt = host.attempt ?? { ...host.where, requestId: crypto.randomUUID() }
      host.setAttempt(attempt)
      host.flushDraft()
      change = await host.create({ ...fields, ...attempt, titles: host.titles })
    }
    if (change) {
      host.finishDraft()
      const n = change.tasks?.length ?? 0
      host.onSaved(change, change.replayed
        ? t(n ? '已回到原任务' : '已核对提交记录，原任务已移除')
        : !host.existing && n ? (n === 1 ? t('已创建任务') : t('已创建 {count} 项任务', { count: n })) : undefined)
    }
  } catch (e) {
    if (creationRejected(e)) { host.setAttempt(undefined); host.flushDraft() }
    const isConflict = e instanceof ApiError && Boolean(host.existing) && e.status === 409
    host.onError(message(e), isConflict)
    if (e instanceof ApiError && host.where.parentId && [404, 409, 422].includes(e.status)) await host.refresh()
  }
}
</script>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { api } from './api'
import { deletionDescendants } from './taskDeletion'
import type { TaskVersion } from './model'

const props = defineProps<{
  busy: boolean
  task?: Task
  tasks?: Task[]
  conflictId?: number
  removeTask?: (task: Task, descendants: TaskVersion[]) => Promise<Change | undefined>
  refresh?: () => Promise<void>
}>()
const emit = defineEmits<{
  keep: []
  deleted: []
  conflict: []
  reloaded: [task: Task, keepChanges: boolean]
  failed: [text: string]
  busy: [pending: boolean]
}>()
const task = props.task
const descendants = task && props.tasks ? deletionDescendants(props.tasks, task.id) : []
const keep = ref<HTMLButtonElement>()
onMounted(() => keep.value?.focus())

function keepTask() {
  keep.value?.closest('dialog')?.querySelector<HTMLElement>('[autofocus]')?.focus()
  emit('keep')
}

async function resolve(keepChanges: boolean) {
  if (!props.conflictId || props.busy) return
  emit('busy', true)
  try {
    emit('reloaded', await api.task(props.conflictId), keepChanges)
  } catch (e) {
    emit('failed', message(e))
  } finally {
    emit('busy', false)
  }
}

async function confirmRemove() {
  if (!task || !props.removeTask || props.busy) return
  emit('busy', true)
  try {
    if (await props.removeTask(task, descendants)) emit('deleted')
    else emit('keep')
  } catch (e) {
    emit('failed', message(e))
    if (e instanceof ApiError && e.status === 409) {
      emit('conflict')
      await props.refresh?.()
    }
    emit('keep')
  } finally {
    emit('busy', false)
  }
}
</script>

<template>
  <div v-if="task" class="delete-confirm">
    <span>{{ descendants.length ? t('删除「{title}」及其 {count} 项子任务？', { title: task.title, count: descendants.length }) : t('删除「{title}」？', { title: task.title }) }}</span>
    <button ref="keep" type="button" class="text-button" :disabled="busy" @click="keepTask">
      {{ t(descendants.length ? '保留分支' : '保留任务') }}
    </button>
    <button type="button" class="button danger" :disabled="busy" @click="confirmRemove">{{ t('确认删除') }}</button>
  </div>
  <template v-else>
    <button class="text-button" type="button" :disabled="busy" @click="resolve(true)">{{ t('保留我的修改') }}</button>
    <button class="text-button" type="button" :disabled="busy" @click="resolve(false)">{{ t('放弃我的修改') }}</button>
  </template>
</template>
