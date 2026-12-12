<script lang="ts">
export { createInlineEditor } from './inlineDraft'
</script>

<script setup lang="ts">
import Icon from './Icon.vue'
import { t } from './locale'
import type { createInlineEditor } from './inlineDraft'

const { editor } = defineProps<{ editor: ReturnType<typeof createInlineEditor> }>()
function tr(text: string) { return t(text) }
</script>

<template>
  <form class="mind-inline" data-testid="topic-editor" @submit="(e: Event) => { e.preventDefault(); editor.commit() }">
    <textarea :value="editor.title.value" data-topic-editor :aria-label="tr('主题标题')" autocomplete="off" maxlength="140" rows="2"
      :readonly="editor.busy.value || !!editor.edit.value?.requestId" :placeholder="tr('输入主题…')"
      @input="editor.title.value = ($event.target as HTMLTextAreaElement).value"
      @compositionstart="editor.composing.value = true" @compositionend="editor.composing.value = false"></textarea>
    <button type="submit" class="icon-button" :aria-label="tr('保存主题')" :title="tr('保存主题')" :disabled="editor.busy.value || editor.conflict.value">
      <Icon name="check" :size="16" />
    </button>
    <button type="button" class="icon-button" :aria-label="tr('取消主题编辑')" :title="tr('取消主题编辑')" :disabled="editor.busy.value" @click="editor.cancel()">
      <Icon name="close" :size="15" />
    </button>
  </form>
</template>
