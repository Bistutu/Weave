<script lang="ts">
export { createInlineEditor } from './inlineDraft'
</script>

<script setup lang="ts">
import Icon from './Icon.vue'
import type { createInlineEditor } from './inlineDraft'

const { editor } = defineProps<{ editor: ReturnType<typeof createInlineEditor> }>()
const { composing, cancel } = editor
</script>

<template>
  <form class="mind-inline" data-testid="topic-editor" @submit.prevent="editor.commit()">
    <textarea v-model="editor.title.value" data-topic-editor aria-label="主题标题" autocomplete="off" maxlength="140" rows="2"
      :readonly="editor.busy.value || !!editor.edit.value?.requestId" placeholder="输入主题…"
      @compositionstart="composing = true" @compositionend="composing = false"></textarea>
    <button type="submit" class="icon-button" aria-label="保存主题" title="保存主题" :disabled="editor.busy.value || editor.conflict.value">
      <Icon name="check" :size="16" />
    </button>
    <button type="button" class="icon-button" aria-label="取消主题编辑" title="取消主题编辑" :disabled="editor.busy.value" @click="cancel()">
      <Icon name="close" :size="15" />
    </button>
  </form>
</template>
