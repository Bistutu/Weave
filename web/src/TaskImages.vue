<script setup lang="ts">
import { defineAsyncComponent, nextTick, ref } from 'vue'
import Icon from './Icon.vue'
import { taskAttachments, uploadTaskImages } from './taskAttachments'
import { t } from './locale'
import type { ApplyImages } from './taskAttachments'
import type { TaskImage } from './model'

const TaskImagePreview = defineAsyncComponent(() => import('./TaskImagePreview.vue'))
const props = defineProps<{ taskId: number; images: readonly TaskImage[]; uploading: boolean; apply: ApplyImages }>()
const emit = defineEmits<{ changed: [removed?: number] }>()
const gallery = ref<HTMLElement>()
const picker = ref<HTMLInputElement>()
const addButton = ref<HTMLButtonElement>()
const previewId = ref<number>()
const uploadError = ref('')

async function add(files: File[]) {
  if (props.uploading || !files.length) return
  uploadError.value = ''
  const result = await uploadTaskImages(props.taskId, files, props.apply, props.images.length)
  if (result.error) uploadError.value = result.error
}

function picked(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  void add(files)
}

function closePreview(id?: number) {
  previewId.value = undefined
  void nextTick(() => {
    const tile = id === undefined ? undefined : gallery.value?.querySelector<HTMLButtonElement>(`[data-image-id="${id}"]`)
    const target = tile ?? addButton.value
    target?.focus({ preventScroll: true })
  })
}

defineExpose({ add })
</script>

<template>
  <section ref="gallery" class="inspector-section task-images" :aria-label="t('任务图片')">
    <div class="image-section-heading">
      <h3 v-if="images.length">{{ t('图片') }}</h3>
      <input ref="picker" type="file" :aria-label="t('选择任务图片')" accept="image/png,image/jpeg,image/webp,image/gif"
        multiple hidden @change="picked">
      <button ref="addButton" type="button" class="text-button image-add" :disabled="uploading"
        :title="t('选择、拖入或粘贴图片')" @click="picker?.click()">
        <Icon name="image" :size="15" />{{ t(uploading ? '正在添加…' : '添加图片') }}
      </button>
    </div>
    <p v-if="uploadError" class="form-error image-error" role="alert">{{ uploadError }}</p>
    <TransitionGroup v-if="images.length" tag="div" class="image-gallery" name="image-tile" appear>
      <button v-for="item in images" :key="item.id" class="image-tile" type="button" :title="item.name"
        :data-image-id="item.id" :aria-label="t('查看图片') + ' ' + item.name" @click="previewId = item.id">
        <img :src="taskAttachments.url(taskId, item.id, 'preview')" alt="" loading="lazy" decoding="async">
        <span>{{ item.name }}</span>
      </button>
    </TransitionGroup>

    <TaskImagePreview v-if="previewId !== undefined" :initial-id="previewId" :task-id :images :apply
      @close="closePreview" @removed="emit('changed', $event)" />
  </section>
</template>

<style>
.image-section-heading { display: flex; align-items: center; gap: 8px; }
.image-section-heading:has(h3) { justify-content: space-between; }
.image-section-heading h3 { margin: 0; }
.image-add { display: inline-flex; align-items: center; gap: 5px; }
.image-error { margin: 6px 0 0; }
.image-gallery { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 8px; }
.image-tile {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  min-width: 0;
  overflow: hidden;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface-subtle);
  box-shadow: var(--ui-shadow-xs);
  text-align: left;
  transition: background-color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
@media (hover: hover) and (pointer: fine) {
  .image-tile:hover {
    transform: translateY(-2px);
    background: var(--ui-hover);
  }
}
.image-tile:active:not(:disabled) {
  transform: scale(.98);
}
.image-tile img { display: block; width: 100%; aspect-ratio: 16 / 10; object-fit: cover; background: var(--ui-control); }
.image-tile span { padding: 6px 8px; overflow: hidden; color: var(--ui-muted); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.image-tile-enter-active {
  transition: opacity var(--popover-enter-time) var(--motion-ease), transform var(--popover-enter-time) var(--motion-ease);
}
.image-tile-leave-active {
  transition: opacity var(--popover-exit-time) var(--motion-ease), transform var(--popover-exit-time) var(--motion-ease);
  pointer-events: none;
}
.image-tile-enter-from, .image-tile-leave-to { opacity: 0; transform: translateY(5px); }
[data-motion="reduced"] .image-tile:hover,
[data-motion="reduced"] .image-tile:active:not(:disabled) {
  transform: none;
}
</style>
