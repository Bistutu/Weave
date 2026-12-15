<script setup lang="ts">
import { ref } from 'vue'
import EditorDialog from './EditorDialog.vue'
import { ApiError, message } from './api'
import type { Change, Task } from './model'
import type { TaskWrite } from './taskUndo'
import { deletionDescendants } from './taskDeletion'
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
    <p style="overflow-wrap:anywhere;margin:0 0 8px">{{ descendants.length ? t('「{title}」及其 {count} 项子任务', { title: task.title, count: descendants.length }) : t('「{title}」', { title: task.title }) }}</p>
    <p style="margin:0 0 10px;font-size:12px;color:var(--ui-muted)">{{ t('删除后可按 ⌘Z 撤销，或在设置 → 回收站中恢复。') }}</p>
    <div v-if="error" class="form-error" role="alert">{{ error }}</div>
    <template #submit><button class="button danger" type="submit" :disabled="busy || stale">{{ t('确认删除') }}</button></template>
  </EditorDialog>
</template>
