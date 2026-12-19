<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import { message } from './api'
import { parseTagList, submitQuickCapture } from './deepLinks'
import type { QuickCapturePreset, QuickCaptureResult } from './deepLinks'
import { t } from './locale'
import { priorities, priorityLabels } from './model'
import type { Priority, Project } from './model'
import { isSaveShortcut } from './shortcuts'

const props = defineProps<{
  projects: readonly Project[]
  defaultProjectId?: number
  preset?: QuickCapturePreset
}>()

const emit = defineEmits<{
  close: []
  captured: [result: QuickCaptureResult]
}>()

const activeProjects = computed(() => props.projects.filter(p => !p.archived))
const title = ref(props.preset?.title ?? '')
const notes = ref(props.preset?.notes ?? '')
const projectId = ref<number>(props.preset?.projectId ?? props.defaultProjectId ?? 0)
const priority = ref<Priority>(props.preset?.priority ?? '')
const dueAt = ref(props.preset?.dueAt ? props.preset.dueAt.slice(0, 10) : '')
const tagsText = ref((props.preset?.tags ?? []).join(', '))
const submitting = ref(false)
const error = ref('')
const titleInput = ref<HTMLInputElement>()

const canSubmit = computed(() => Boolean(title.value.trim()) && !submitting.value)

async function submit() {
  if (!canSubmit.value) return
  submitting.value = true
  error.value = ''
  try {
    const tags = parseTagList(tagsText.value)
    const result = await submitQuickCapture({
      title: title.value.trim(),
      notes: notes.value.trim() || undefined,
      projectId: projectId.value || undefined,
      dueAt: dueAt.value || undefined,
      priority: priority.value || undefined,
      tags,
    })
    emit('captured', result)
  } catch (e) {
    error.value = message(e)
  } finally {
    submitting.value = false
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  } else if (isSaveShortcut(event) || ((event.metaKey || event.ctrlKey) && event.key === 'Enter')) {
    event.preventDefault()
    void submit()
  }
}

onMounted(() => {
  void nextTick(() => titleInput.value?.focus({ preventScroll: true }))
})
</script>

<template>
  <div class="capture-scrim" role="presentation" @pointerdown.self="emit('close')">
    <form class="capture-dialog" role="dialog" aria-modal="true" :aria-label="t('快速速记')"
      data-testid="quick-capture-dialog" @keydown="onKeydown" @submit.prevent="submit">
      <header class="capture-header">
        <h2>{{ t('快速速记') }}</h2>
        <button type="button" class="icon-button" :aria-label="t('关闭')" @click="emit('close')">
          <Icon name="close" :size="16" />
        </button>
      </header>

      <div class="capture-body">
        <input ref="titleInput" v-model="title" type="text" maxlength="140" required class="capture-title"
          :aria-label="t('任务标题')" :placeholder="t('记下一条想法或任务，回车立即收集…')" :disabled="submitting">

        <textarea v-model="notes" rows="2" maxlength="4000" class="capture-notes"
          :aria-label="t('备注（可选）')" :placeholder="t('补充备注或上下文（可选）…')" :disabled="submitting"></textarea>

        <div class="capture-meta-grid">
          <label class="capture-field">
            <span>{{ t('目标项目') }}</span>
            <select v-model.number="projectId" :aria-label="t('速记目标项目')" :disabled="submitting">
              <option :value="0">{{ t('自动（默认项目 / 收集箱）') }}</option>
              <option v-for="p in activeProjects" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </label>
          <label class="capture-field">
            <span>{{ t('重要等级') }}</span>
            <select v-model="priority" :aria-label="t('重要等级')" :disabled="submitting">
              <option value="">{{ t('无等级') }}</option>
              <option v-for="level in priorities" :key="level" :value="level">{{ t(priorityLabels[level]) }}</option>
            </select>
          </label>
          <label class="capture-field">
            <span>{{ t('截止日期') }}</span>
            <input v-model="dueAt" type="date" :aria-label="t('截止日期')" :disabled="submitting">
          </label>
          <label class="capture-field">
            <span>{{ t('任务标签') }}</span>
            <input v-model="tagsText" type="text" maxlength="120" :aria-label="t('任务标签')"
              :placeholder="t('逗号分隔，如 sync, p3')" :disabled="submitting">
          </label>
        </div>

        <p v-if="error" class="capture-error" role="alert">{{ error }}</p>
      </div>

      <footer class="capture-footer">
        <button type="button" class="button ghost" :disabled="submitting" @click="emit('close')">{{ t('取消') }}</button>
        <button type="submit" class="button primary" :disabled="!canSubmit">
          <Icon name="plus" :size="15" />{{ t(submitting ? '正在保存…' : '速记任务') }}
        </button>
      </footer>
    </form>
  </div>
</template>

<style scoped>
.capture-scrim {
  position: fixed;
  inset: 0;
  z-index: 44;
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: min(14vh, 96px) 16px 24px;
  background: var(--ui-scrim);
}
.capture-dialog {
  width: min(500px, 100%);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-panel);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-dialog);
  overflow: hidden;
}
.capture-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--ui-line-subtle);
}
.capture-header h2 { margin: 0; font-size: 14.5px; font-weight: 650; }
.capture-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
}
.capture-title {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-control);
  background: var(--ui-surface-subtle);
  color: var(--ui-ink);
  font-size: 14px;
  font-weight: 500;
  font-family: inherit;
}
.capture-notes {
  width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-control);
  background: var(--ui-surface-subtle);
  color: var(--ui-ink);
  font-size: 12.5px;
  font-family: inherit;
  resize: vertical;
}
.capture-meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.capture-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11.5px;
  color: var(--ui-muted);
}
.capture-field select,
.capture-field input {
  width: 100%;
  padding: 6px 8px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-control);
  background: var(--ui-surface-subtle);
  color: var(--ui-ink);
  font-size: 12.5px;
  font-family: inherit;
}
.capture-error { margin: 0; font-size: 12px; color: var(--ui-danger); }
.capture-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 10px 16px 14px;
  border-top: 1px solid var(--ui-line-subtle);
}
@media (max-width: 480px) {
  .capture-meta-grid { grid-template-columns: 1fr; }
}
</style>
