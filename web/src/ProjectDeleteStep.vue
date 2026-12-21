<script setup lang="ts">
import { onMounted, ref } from 'vue'
import EditorDialog from './EditorDialog.vue'
import { ApiError, message } from './api'
import { projectWrites } from './projectWrites'
import { shortcutLabel } from './shortcuts'
import { t } from './locale'
import type { Change, Project } from './model'
import type { ProjectUndo } from './taskUndo'

const props = defineProps<{ project: Project; taskCount: number; refresh: () => Promise<void> }>()
const emit = defineEmits<{ back: []; close: []; deleted: [Change, string, ProjectUndo?]; failed: [number, string] }>()
const input = ref<HTMLInputElement>()
const submitButton = ref<HTMLButtonElement>()
const confirmText = ref('')
const pending = ref(false)
const undoKey = shortcutLabel('CmdOrCtrl', 'Z')
const needsTypedConfirm = () => props.taskCount > 0
const canDelete = () => !needsTypedConfirm() || /^(?:删除|delete)$/i.test(confirmText.value.trim())
onMounted(() => (needsTypedConfirm() ? input.value : submitButton.value)?.focus({ preventScroll: true }))

async function confirmRemoval() {
  if (pending.value || !canDelete()) return
  pending.value = true
  try {
    const result = await projectWrites.archive(props.project.id, props.project.version, props.taskCount)
    const undo: ProjectUndo | undefined = result.removedProject === props.project.id
      ? { kind: 'restore-project', id: props.project.id, version: props.project.version + 1, taskCount: props.taskCount }
      : undefined
    emit('deleted', result, t('项目已移到回收站'), undo)
  } catch (e) {
    const status = e instanceof ApiError ? e.status : 0
    if (status === 404 || status === 409 || status === 422) await props.refresh()
    emit('failed', status, status === 409 ? t('项目内容已更新，请核对后再删除。') : message(e))
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <EditorDialog :title="t('删除项目')" :busy="pending" keyboard-save @submit="confirmRemoval" @close="emit('close')">
    <div class="delete-project-step">
      <p class="delete-summary">{{ taskCount ? t('「{name}」及其 {count} 项任务将移到回收站，可按 {undo} 撤销或在回收站恢复。', { name: project.name, count: taskCount, undo: undoKey }) : t('「{name}」将移到回收站，可按 {undo} 撤销或在回收站恢复。', { name: project.name, undo: undoKey }) }}</p>
      <label v-if="needsTypedConfirm()" class="field">
        <span>{{ t('输入「删除」以确认') }}</span>
        <input ref="input" :value="confirmText" maxlength="20" autocomplete="off" :placeholder="t('删除')"
          @input="confirmText = ($event.target as HTMLInputElement).value">
      </label>
    </div>
    <template #left>
      <button type="button" class="text-button" :disabled="pending" @click="emit('back')">{{ t('返回编辑') }}</button>
    </template>
    <template #submit>
      <button ref="submitButton" class="button danger" type="submit" :disabled="pending || !canDelete()">{{ t(taskCount ? '确认删除' : '移到回收站') }}</button>
    </template>
  </EditorDialog>
</template>
