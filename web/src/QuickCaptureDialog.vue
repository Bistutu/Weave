<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import { message } from './api'
import { parseTagList, submitQuickCapture } from './deepLinks'
import type { QuickCapturePreset, QuickCaptureResult } from './deepLinks'
import { t } from './locale'
import { priorities, priorityLabels } from './model'
import type { Priority, Project } from './model'
import { isSaveShortcut, shortcutLabel, shortcutName } from './shortcuts'
import { prefersReducedMotion, trapFocusKeydown } from './focusTrap'

const props = defineProps<{
  projects: readonly Project[]
  defaultProjectId?: number
  preset?: QuickCapturePreset
}>()

const emit = defineEmits<{
  close: []
  captured: [result: QuickCaptureResult]
}>()

const visible = ref(true)
let closing = false
const dialogEl = ref<HTMLElement>()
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

function requestClose() {
  if (submitting.value || closing) return
  closing = true
  if (prefersReducedMotion()) emit('close')
  else visible.value = false
}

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
  if (trapFocusKeydown(event, dialogEl.value)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    requestClose()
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
  <Transition name="capture-fade" appear @after-leave="emit('close')">
    <div v-if="visible" class="capture-scrim" role="presentation" @pointerdown.self="requestClose">
      <form ref="dialogEl" class="capture-dialog" role="dialog" aria-modal="true" :aria-label="t('快速速记')"
        data-testid="quick-capture-dialog" @keydown="onKeydown" @submit.prevent="submit">
        <header class="capture-header">
          <h2>{{ t('快速速记') }}</h2>
          <button type="button" class="icon-button" :aria-label="t('关闭')" :title="t('关闭') + ' (Esc)'"
            :disabled="submitting" @click="requestClose">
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
                <option :value="0">{{ t('收集箱（默认）') }}</option>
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
                :placeholder="t('逗号分隔，如 重要, 待跟进')" :disabled="submitting">
            </label>
          </div>

          <p v-if="error" class="capture-error" role="alert">{{ error }}</p>
        </div>

        <footer class="capture-footer">
          <button type="button" class="button ghost" :disabled="submitting" @click="requestClose">{{ t('取消') }}</button>
          <button type="submit" class="button primary capture-submit" :disabled="!canSubmit">
            <Icon name="plus" :size="15" />
            <span>{{ t(submitting ? '正在保存…' : '速记任务') }}</span>
            <kbd aria-hidden="true" :title="shortcutName('CmdOrCtrl', 'Enter')">{{ shortcutLabel('CmdOrCtrl', 'Enter') }}</kbd>
          </button>
        </footer>
      </form>
    </div>
  </Transition>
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
  max-height: min(86vh, 620px);
  display: flex;
  flex-direction: column;
  border: 0;
  border-radius: var(--ui-radius-panel);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-dialog);
  overflow: hidden;
}
.capture-fade-enter-active {
  transition: opacity var(--popover-enter-time) var(--motion-ease);
}
.capture-fade-leave-active {
  transition: opacity var(--popover-exit-time) var(--motion-ease);
  pointer-events: none;
}
.capture-fade-enter-active .capture-dialog {
  transition: opacity var(--popover-enter-time) var(--motion-ease), transform var(--popover-enter-time) var(--motion-ease);
}
.capture-fade-leave-active .capture-dialog {
  transition: opacity var(--popover-exit-time) var(--motion-ease), transform var(--popover-exit-time) var(--motion-ease);
}
.capture-fade-enter-from,
.capture-fade-leave-to {
  opacity: 0;
}
.capture-fade-enter-from .capture-dialog {
  opacity: 0;
  transform: translateY(6px) scale(.975);
}
.capture-fade-leave-to .capture-dialog {
  opacity: 0;
  transform: translateY(3px) scale(.985);
}
:global([data-motion="reduced"]) .capture-fade-enter-active,
:global([data-motion="reduced"]) .capture-fade-leave-active,
:global([data-motion="reduced"]) .capture-fade-enter-active .capture-dialog,
:global([data-motion="reduced"]) .capture-fade-leave-active .capture-dialog {
  transition: none;
}
.capture-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 13px 18px 10px;
  border-bottom: 1px solid var(--ui-line-subtle);
}
.capture-header h2 {
  margin: 0;
  font-size: 15.5px;
  font-weight: 600;
  letter-spacing: -.015em;
}
.capture-header .icon-button {
  width: 28px;
  height: 28px;
  border-radius: var(--ui-radius-sm);
}
.capture-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 18px;
}
.capture-title {
  width: 100%;
  padding: 9px 11px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-control);
  background-color: var(--ui-surface-subtle);
  color: var(--ui-ink);
  font-size: 15.5px;
  font-weight: 600;
  font-family: inherit;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), box-shadow var(--micro-time) var(--motion-ease);
}
.capture-notes {
  width: 100%;
  padding: 7px 11px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-control);
  background-color: var(--ui-surface-subtle);
  color: var(--ui-ink);
  font-size: 12.5px;
  font-family: inherit;
  resize: vertical;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), box-shadow var(--micro-time) var(--motion-ease);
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
  font-weight: 600;
  color: var(--ui-muted);
}
.capture-field select,
.capture-field input {
  width: 100%;
  min-height: 32px;
  padding: 5px 9px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-control);
  background-color: var(--ui-surface-subtle);
  color: var(--ui-ink);
  font-size: 12.5px;
  font-weight: 400;
  font-family: inherit;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), box-shadow var(--micro-time) var(--motion-ease);
}
.capture-field select {
  padding-inline-end: 28px;
  cursor: pointer;
}
.capture-field input[type="date"] {
  font-variant-numeric: tabular-nums;
}
.capture-title:focus,
.capture-notes:focus,
.capture-field select:focus,
.capture-field input:focus {
  outline: 2px solid transparent;
  border-color: var(--ui-focus);
  background-color: var(--ui-paper);
  box-shadow: var(--ui-focus-ring);
}
.capture-error { margin: 0; font-size: 12px; color: var(--ui-danger); }
.capture-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 11px 18px 14px;
  border-top: 1px solid var(--ui-line-subtle);
}
.capture-submit kbd {
  min-width: 0;
  padding: 0;
  background: transparent;
  box-shadow: none;
  color: color-mix(in srgb, var(--ui-on-brand) 84%, transparent);
}
@media (pointer: coarse) {
  .capture-submit kbd { display: none; }
}
@media (max-width: 760px) {
  .capture-title,
  .capture-notes,
  .capture-field select,
  .capture-field input { font-size: 16px; }
}
@media (max-width: 480px) {
  .capture-meta-grid { grid-template-columns: 1fr; }
}
</style>
