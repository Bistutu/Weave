<script setup lang="ts">
import EditorDialog from './EditorDialog.vue'
import ShortcutGuide from './ShortcutGuide.vue'
import { t } from './locale'
import type { FlowLayout } from './outline'

defineProps<{ layout: FlowLayout }>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <EditorDialog :title="t('导图快捷键')" close-only :busy="false" @close="emit('close')">
    <ShortcutGuide :layout />
  </EditorDialog>
</template>
