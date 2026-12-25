<script setup lang="ts">
import { onMounted, ref, useId } from 'vue'
import Icon from './Icon.vue'
import { isSaveShortcut } from './shortcuts'
import { t } from './locale'

const props = defineProps<{ title: string; busy: boolean; cancelLabel?: string; closeOnly?: boolean; keyboardSave?: boolean }>()
const emit = defineEmits<{ close: []; submit: [] }>()
const dialog = ref<HTMLDialogElement>()
const titleId = useId()
onMounted(() => dialog.value?.showModal())
function cancel(event: Event) {
  event.preventDefault()
  if (!props.busy) emit('close')
}

function onBackdropPointerDown(event: PointerEvent) {
  if (!props.busy && event.target === dialog.value) emit('close')
}

function save(event: KeyboardEvent) {
  if (!props.keyboardSave || props.busy || !isSaveShortcut(event)) return
  const form = event.currentTarget as HTMLFormElement
  const submit = form.querySelector<HTMLButtonElement>('button[type=submit]:enabled')
  if (!submit) return
  event.preventDefault()
  form.requestSubmit(submit)
}
</script>

<template>
  <dialog ref="dialog" class="editor-dialog" :aria-labelledby="titleId" @cancel="cancel" @pointerdown="onBackdropPointerDown">
    <form class="editor-form" @keydown="save" @submit.prevent="emit('submit')">
      <header class="editor-header">
        <h2 :id="titleId">{{ title }}</h2>
        <button v-if="closeOnly && cancelLabel" type="button" class="button quiet"
          :disabled="busy" @click="emit('close')">{{ cancelLabel }}</button>
        <button v-else type="button" class="icon-button" :aria-label="t('关闭')" :title="t('关闭') + ' (Esc)'"
          :disabled="busy" @click="emit('close')"><Icon name="close" :size="17" /></button>
      </header>
      <div class="editor-body"><slot /></div>
      <footer v-if="!closeOnly || $slots.left || $slots.submit" class="editor-footer">
        <slot name="left" />
        <button v-if="!closeOnly" type="button" class="button ghost"
          :disabled="busy" @click="emit('close')">{{ cancelLabel ?? t('取消') }}</button>
        <slot name="submit" />
      </footer>
    </form>
  </dialog>
</template>

<style>
.editor-dialog {
  --editor-inset: clamp(16px, 4.8vw, 24px);
  padding: 0;
  width: min(482px, calc(100% - 28px));
  max-height: min(800px, calc(100dvh - 28px));
  border: 0;
  border-radius: var(--ui-radius-panel);
  color: var(--ui-ink);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-dialog);
  overflow: hidden;
}
.editor-dialog[open] { animation: dialog-appear var(--panel-enter-time) var(--motion-ease) both; }
.editor-dialog::backdrop { background: var(--ui-scrim); animation: dialog-scrim var(--panel-enter-time) var(--motion-ease) both; }
[data-motion="reduced"] .editor-dialog[open], [data-motion="reduced"] .editor-dialog::backdrop { animation: none; }
@keyframes dialog-appear {
  from { opacity: 0; transform: translateY(8px) scale(.975); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes dialog-scrim { from { opacity: 0; } to { opacity: 1; } }
.editor-form { display: flex; flex-direction: column; max-height: min(798px, calc(100dvh - 30px)); }
.editor-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 13px var(--editor-inset) 10px;
  border-bottom: 1px solid var(--ui-line-subtle);
}
.editor-header h2 { min-width: 0; overflow-wrap: anywhere; font-size: 15.5px; font-weight: 600; letter-spacing: -.015em; }
.editor-header .button { flex: none; min-height: 30px; }
.editor-body {
  padding: 10px var(--editor-inset) 12px;
  overflow: auto;
  min-height: 0;
  scrollbar-width: thin;
  overscroll-behavior: contain;
}
.editor-body:last-child { padding-bottom: 14px; }
.editor-body fieldset { border: 0; padding: 0; margin: 0; min-width: 0; display: grid; gap: 11px; }
.field { display: grid; gap: 5px; color: var(--ui-muted); min-width: 0; }
.field > span, .color-field > span { font-size: 12px; font-weight: 600; }
.field input, .field select, .field textarea {
  display: block;
  width: 100%;
  min-width: 0;
  min-height: 34px;
  padding: 6px 10px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-control);
  background-color: var(--ui-surface-subtle);
  color: var(--ui-ink);
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), box-shadow var(--micro-time) var(--motion-ease);
}
.field select {
  padding-inline: 10px 28px;
  cursor: pointer;
}
.field :is(input, select, textarea):focus {
  outline: 2px solid transparent;
  border-color: var(--ui-focus);
  background-color: var(--ui-paper);
  box-shadow: var(--ui-focus-ring);
}
.field textarea { resize: vertical; max-height: 30vh; }
.swatches { display: flex; align-items: center; gap: 7px; justify-self: start; }
.color-field { display: grid; gap: 7px; }
.swatch {
  width: 36px;
  height: 36px;
  border: 1px solid transparent;
  transition: border-color var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.swatch:active:not(:disabled) { transform: scale(.96); }
.swatch[aria-pressed="true"] { border-color: var(--project-ink); }
[data-motion="reduced"] .swatch:active:not(:disabled) { transform: none; }
.editor-footer {
  display: flex;
  align-items: center;
  justify-content: end;
  gap: 8px;
  padding: 9px var(--editor-inset) 13px;
  border-top: 1px solid var(--ui-line-subtle);
}
.confirm-discard .editor-footer { flex-wrap: wrap; }
.discard-title { margin: 0 auto 0 0; font-size: 12px; color: var(--ui-muted); }
.draft-restored { margin: 0 0 10px; font-size: 12px; color: var(--ui-muted); }
.editor-save { gap: 7px; }
@media (pointer: coarse) { .editor-save kbd { display: none; } }
.batch-count, .editor-footer .text-button { margin-right: auto; font-size: 12px; }
.batch-count { color: var(--ui-muted); font-variant-numeric: tabular-nums; }
.delete-project-step { display: grid; gap: 12px; }
.delete-summary { margin: 0; padding: 10px 12px; border-radius: var(--ui-radius-control); background: var(--ui-danger-tint); color: var(--ui-ink); font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; text-wrap: pretty; }
.delete-confirm { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 12px; border-radius: var(--ui-radius-control); padding: 9px; background: var(--ui-danger-tint); }
.delete-confirm > span { margin-right: auto; overflow-wrap: anywhere; }
.dependency-tags, .dependency-choices { list-style: none; padding: 0; margin: 6px 0 0; }
.dependency-tags { display: flex; flex-wrap: wrap; gap: 5px; }
.dependency-tags li { display: flex; align-items: center; gap: 4px; min-width: 0; padding-left: 7px; border-radius: var(--ui-radius-sm); background: var(--ui-control); color: var(--ui-brand); font-size: 11px; }
.dependency-tags li span { overflow-wrap: anywhere; }
.dependency-tags button { width: 24px; height: 24px; }
.dependency-choices li + li { margin-top: 3px; }
.dependency-choices button { display: grid; align-items: center; grid-template-columns: auto minmax(0, 1fr) auto; gap: 6px; width: 100%; text-align: left; padding: 7px; border: 0; border-radius: var(--ui-radius-sm); background: var(--ui-control); }
.dependency-choices button:hover { background: var(--ui-hover); }
.dependency-choices span, .dependency-choices small { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dependency-choices small, .field-hint { color: var(--ui-muted); font-size: 11px; }
.dependency-choices small { font-variant-numeric: tabular-nums; }
@media (max-width: 760px) {
  .field input, .field select, .field textarea { font-size: 16px; }
}
</style>
