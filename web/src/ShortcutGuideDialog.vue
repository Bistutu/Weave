<script setup lang="ts">
import EditorDialog from './EditorDialog.vue'
import ShortcutGuide from './ShortcutGuide.vue'
import { t } from './locale'
import type { FlowLayout } from './outline'

withDefaults(defineProps<{ layout: FlowLayout; singleKeyShortcuts?: boolean }>(), { singleKeyShortcuts: true })
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <EditorDialog :title="t('导图快捷键')" class="shortcut-dialog" close-only :busy="false" @close="emit('close')">
    <ShortcutGuide :layout :single-key-shortcuts="singleKeyShortcuts" />
  </EditorDialog>
</template>

<style>
.editor-dialog.shortcut-dialog { width: min(780px, calc(100% - 28px)); }
</style>
