<script setup lang="ts">
import { onMounted, ref } from 'vue'
import WorkspaceSettings from './WorkspaceSettings.vue'
import { t } from './locale'
import type { MotionStyle, Preferences } from './preferences'
import './settings.css'

defineProps<{ preferences: Preferences; motion: MotionStyle; systemReduced: boolean }>()
const emit = defineEmits<{ close: []; change: [patch: Partial<Preferences>] }>()
const dialog = ref<HTMLDialogElement>()
const settings = ref<InstanceType<typeof WorkspaceSettings>>()

onMounted(() => dialog.value?.showModal())

function cancel(event: Event) {
  event.preventDefault()
  if (settings.value?.cancelReset()) return
  emit('close')
}

function onBackdropPointerDown(event: PointerEvent) {
  if (event.target === dialog.value) emit('close')
}
</script>

<template>
  <dialog ref="dialog" class="settings-dialog" :aria-label="t('设置')" :data-motion="motion"
    @cancel="cancel" @pointerdown="onBackdropPointerDown">
    <div class="settings-dialog-frame">
      <WorkspaceSettings ref="settings" :preferences :motion :system-reduced="systemReduced" closable
        @change="emit('change', $event)" @close="emit('close')" />
    </div>
  </dialog>
</template>
