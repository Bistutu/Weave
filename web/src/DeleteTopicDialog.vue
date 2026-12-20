<script setup lang="ts">
import { ref } from 'vue'
import EditorDialog from './EditorDialog.vue'
import { ApiError, message } from './api'
import type { Change, Task } from './model'
import type { TaskWrite } from './taskUndo'
import { deletionDescendants } from './taskDeletion'
import { shortcutLabel } from './shortcuts'
import { t } from './locale'

const props = defineProps<{
  task: Task
  tasks: Task[]
  writeTask: (task: Task, mutation: TaskWrite) => Promise<Change | undefined>
  refresh: () => Promise<void>
}>()
const busy = defineModel<boolean>('busy', { required: true })
const emit = defineEmits<{ deleted: []; close: [] }>()
const error = ref('')
const stale = ref(false)
const descendants = deletionDescendants(props.tasks, props.task.id)
const undoKey = shortcutLabel('CmdOrCtrl', 'Z')

async function remove() {
  if (busy.value || stale.value) return
  busy.value = true
  error.value = ''
  try {
    if (await props.writeTask(props.task, { kind: 'delete', descendants })) emit('deleted')
  } catch (e) {
    stale.value = e instanceof ApiError && [404, 409].includes(e.status)
    error.value = stale.value ? t('分支已更新，请关闭后重新确认。') : message(e)
    if (stale.value) await props.refresh()
  }
  finally { busy.value = false }
}
</script>

<template>
  <EditorDialog :title="t(descendants.length ? '删除分支' : '删除任务')" :busy @close="emit('close')" @submit="remove">
    <div class="delete-project-step">
      <p class="delete-summary">{{ descendants.length ? t('「{title}」及其 {count} 项子任务将移到回收站，可按 {undo} 撤销或在设置 → 回收站中恢复。', { title: task.title, count: descendants.length, undo: undoKey }) : t('「{title}」将移到回收站，可按 {undo} 撤销或在设置 → 回收站中恢复。', { title: task.title, undo: undoKey }) }}</p>
      <div v-if="error" class="form-error" role="alert">{{ error }}</div>
    </div>
    <template #submit><button class="button danger" type="submit" :disabled="busy || stale">{{ t('确认删除') }}</button></template>
  </EditorDialog>
</template>
