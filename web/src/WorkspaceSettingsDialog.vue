<script setup lang="ts">
import EditorDialog from './EditorDialog.vue'
import WorkspaceSettings from './WorkspaceSettings.vue'
import { t } from './locale'
import type { MotionStyle, Preferences } from './preferences'
import './settings.css'

defineProps<{ preferences: Preferences; motion: MotionStyle; systemReduced: boolean }>()
const emit = defineEmits<{ close: []; change: [patch: Partial<Preferences>] }>()
</script>

<template>
  <EditorDialog :title="t('设置')" class="workspace-settings" :busy="false" close-only :cancel-label="t('完成')" @close="emit('close')">
    <WorkspaceSettings :preferences :motion :system-reduced="systemReduced" @change="emit('change', $event)" />
  </EditorDialog>
</template>
