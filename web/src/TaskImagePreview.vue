<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import EditorDialog from './EditorDialog.vue'
import Icon from './Icon.vue'
import { ApiError, message, writeReplyUncertain } from './api'
import { taskAttachments } from './taskAttachments'
import { t } from './locale'
import type { Change, TaskImage } from './model'

const props = defineProps<{
  taskId: number; initialId: number; images: readonly TaskImage[]; apply: (change: Change) => Promise<void>
}>()
const emit = defineEmits<{ close: [id?: number]; removed: [id: number] }>()
const stage = ref<HTMLElement>()
const removeButton = ref<HTMLButtonElement>()
const cancelButton = ref<HTMLButtonElement>()
const activeId = ref(props.initialId)
const index = computed(() => props.images.findIndex(image => image.id === activeId.value))
const activeImage = computed(() => props.images[index.value])
const gallery = computed(() => props.images.length > 1)
const confirming = ref(false)
const removing = ref(false)
const error = ref('')
const loading = ref<'loading' | 'ready' | 'failed'>('loading')
const attempt = ref(0)
let removalRequest: { id: number; requestId: string } | undefined

function select(id: number) {
  activeId.value = id
  confirming.value = false
  error.value = ''
  loading.value = 'loading'
  attempt.value = 0
}

function focusClose() {
  void nextTick(() => stage.value?.closest('dialog')?.querySelector<HTMLButtonElement>('.editor-header button')
    ?.focus({ preventScroll: true }))
}

watch(() => props.images, items => {
  if (activeImage.value) {
    if (!gallery.value && document.activeElement?.closest('.image-navigation')) focusClose()
    return
  }
  const next = items.find(image => image.id > activeId.value) ?? items.at(-1)
  if (next) {
    select(next.id)
    focusClose()
  } else emit('close')
}, { immediate: true })

function turn(step: number) {
  if (!gallery.value || confirming.value || removing.value) return
  const length = props.images.length
  select(props.images[(index.value + step + length) % length].id)
}

function handleKey(event: KeyboardEvent) {
  if (!gallery.value || confirming.value || removing.value || event.isComposing ||
    event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  turn(event.key === 'ArrowLeft' ? -1 : 1)
}

function retry() {
  if (loading.value !== 'failed') return
  attempt.value++
  loading.value = 'loading'
  focusClose()
}

function confirmRemoval() {
  confirming.value = true
  void nextTick(() => cancelButton.value?.focus({ preventScroll: true }))
}

function cancelRemoval() {
  confirming.value = false
  error.value = ''
  void nextTick(() => removeButton.value?.focus({ preventScroll: true }))
}

async function remove() {
  const item = activeImage.value
  if (!item || !confirming.value || removing.value) return
  removing.value = true
  error.value = ''
  if (removalRequest?.id !== item.id) removalRequest = { id: item.id, requestId: crypto.randomUUID() }
  try {
    const change = await taskAttachments.remove(props.taskId, item.id, removalRequest.requestId)
    removalRequest = undefined
    await props.apply(change)
    emit('removed', item.id)
  } catch (e) {
    if (!writeReplyUncertain(e)) removalRequest = undefined
    if (e instanceof ApiError && e.status === 404) emit('removed', item.id)
    else if (activeId.value === item.id) error.value = message(e)
  } finally {
    removing.value = false
    if (activeId.value !== item.id) focusClose()
  }
}
</script>

<template>
  <EditorDialog v-if="activeImage" class="image-preview" :data-gallery="gallery ? '' : undefined"
    :title="activeImage.name" :busy="removing" :aria-busy="removing" close-only
    @close="emit('close', activeId)" @keydown="handleKey" @submit="remove">
    <div v-if="error" class="form-error" role="alert">{{ error }}</div>
    <div ref="stage" class="image-frame">
      <div v-if="loading === 'failed'" class="image-load-error" role="alert">
        <span>{{ t('无法打开图片') }}</span><button type="button" class="text-button" @click="retry">{{ t('重试') }}</button>
      </div>
      <img v-else :key="activeId + ':' + attempt" class="image-original" :data-loaded="loading === 'ready'"
        :src="taskAttachments.url(taskId, activeId, undefined, attempt)" :alt="activeImage.name"
        decoding="async" @load="loading = 'ready'" @error="loading = 'failed'">
    </div>
    <p v-if="confirming" class="image-remove-message">{{ t('移除这张任务图片？') }}</p>
    <template #left>
      <div v-if="gallery && !confirming" class="image-navigation" role="group" :aria-label="t('浏览图片')">
        <button type="button" class="icon-button" :aria-label="t('上一张')" aria-keyshortcuts="ArrowLeft" :title="t('上一张')"
          :disabled="removing" @click="turn(-1)"><Icon name="chevron" :size="16" class="image-previous" /></button>
        <span class="image-position" role="status">{{ index + 1 }} / {{ images.length }}<span class="sr-only"> {{ activeImage.name }}</span></span>
        <button type="button" class="icon-button" :aria-label="t('下一张')" aria-keyshortcuts="ArrowRight" :title="t('下一张')"
          :disabled="removing" @click="turn(1)"><Icon name="chevron" :size="16" /></button>
      </div>
      <template v-if="!confirming">
        <a class="button quiet image-download" :href="taskAttachments.url(taskId, activeId, 'download')" :download="activeImage.name">
          <Icon name="export" :size="16" />{{ t('下载原图') }}
        </a>
        <button ref="removeButton" type="button" class="text-button danger-text" :disabled="removing" @click="confirmRemoval">{{ t('移除图片…') }}</button>
      </template>
      <button v-else ref="cancelButton" type="button" class="button ghost" :disabled="removing" @click="cancelRemoval">{{ t('取消移除') }}</button>
    </template>
    <template #submit>
      <button v-if="confirming" type="submit" class="button danger" :disabled="removing">{{ t('确认移除') }}</button>
    </template>
  </EditorDialog>
</template>

<style>
.app-shell:has(.image-preview[open]) .toast { visibility: hidden; }
.editor-dialog.image-preview {
  width: min(860px, calc(100% - 28px));
  border: 0;
  box-shadow: var(--ui-shadow-dialog);
}
.image-preview .editor-header h2 {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -.015em;
}
.image-preview .editor-body { padding-block: 4px 12px; }
.image-original {
  display: block;
  max-width: 100%;
  max-height: min(66dvh, 640px);
  margin: 0 auto;
  border-radius: var(--ui-radius-card);
  object-fit: contain;
  background: var(--ui-control);
  box-shadow: var(--ui-shadow-xs);
  transition: opacity var(--popover-enter-time) var(--motion-ease), transform var(--popover-enter-time) var(--motion-ease);
}
.image-original[data-loaded="false"] {
  opacity: 0;
  transform: scale(.985);
}
.image-original[data-loaded="true"] {
  opacity: 1;
  transform: scale(1);
}
@starting-style {
  .image-original[data-loaded="true"] {
    opacity: 0;
    transform: scale(.985);
  }
}
.image-download { margin-right: auto; }
.image-preview .danger-text { margin-right: 2px; }
.image-remove-message { margin: 9px 4px 3px; color: var(--ui-danger); font-size: 13px; }
.image-preview[data-gallery] .image-frame {
  position: relative;
  display: grid;
  place-items: center;
  height: min(62dvh, 600px);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface-inset);
  box-shadow: inset 0 0 0 1px var(--ui-border-subtle);
}
.image-preview[data-gallery] .image-original {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  max-height: 100%;
  object-fit: scale-down;
  background: transparent;
  box-shadow: none;
}
.image-preview[data-gallery] .editor-footer { flex-wrap: wrap; }
.image-preview[data-gallery] .image-download { margin-right: 0; }
.image-navigation { display: inline-flex; align-items: center; margin-inline-end: auto; }
.image-position { min-width: 40px; text-align: center; color: var(--ui-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.image-previous { transform: rotate(180deg); }
.image-load-error { display: flex; align-items: center; justify-content: center; min-height: 110px; gap: 10px; font-size: 13px; color: var(--ui-muted); }
[data-motion="reduced"] .image-original {
  transition: none;
}
[data-motion="reduced"] .image-original[data-loaded="false"] {
  transform: none;
}
</style>
