<script setup lang="ts">
import { ref } from 'vue'
import { priorities, priorityLabels } from './model'
import type { Priority } from './model'
import type { TaskFormValues } from './taskDraft'
import { maxTaskMarkers, normalizeMarker, quickMarkers, toggleMarker } from './taskMarks'
import { t } from './locale'

const props = defineProps<{ form: TaskFormValues }>()
const customMarker = ref('')

function toggleFormMarker(emoji: string) {
  const next = toggleMarker(props.form.markers, emoji)
  if (next) props.form.markers = next
}

function addCustomMarker() {
  const cleaned = normalizeMarker(customMarker.value)
  if (!cleaned) return
  const next = toggleMarker(props.form.markers, cleaned)
  if (!next) return
  props.form.markers = next
  customMarker.value = ''
}
</script>

<template>
  <div class="task-editor-marks-group" data-detail="marks">
    <label class="field">
      <span>{{ t('重要等级') }}</span>
      <select :value="form.priority" @change="form.priority = ($event.target as HTMLSelectElement).value as Priority">
        <option value="">{{ t('无') }}</option>
        <option v-for="level in priorities" :key="level" :value="level">{{ t(priorityLabels[level]) }}</option>
      </select>
    </label>
    <div class="field task-editor-markers">
      <span>{{ t('表情标记') }}</span>
      <div class="editor-marker-bar">
        <button v-for="emoji in quickMarkers" :key="emoji" type="button" class="editor-marker-btn"
          :aria-label="t('表情标记') + ' ' + emoji"
          :title="t('表情标记') + ' ' + emoji"
          :aria-pressed="form.markers.includes(emoji)"
          :disabled="!form.markers.includes(emoji) && form.markers.length >= maxTaskMarkers"
          @click="toggleFormMarker(emoji)">{{ emoji }}</button>
      </div>
      <div v-if="form.markers.some(m => !(quickMarkers as readonly string[]).includes(m))" class="editor-marker-selected">
        <button v-for="emoji in form.markers.filter(m => !(quickMarkers as readonly string[]).includes(m))" :key="emoji"
          type="button" class="editor-marker-btn" :aria-label="t('移除') + ' ' + emoji" :title="t('移除') + ' ' + emoji"
          aria-pressed="true" @click="toggleFormMarker(emoji)">{{ emoji }}</button>
      </div>
      <div class="editor-marker-custom">
        <input :value="customMarker" type="text" maxlength="16" :placeholder="t('输入自定义表情后点击添加…')"
          @input="customMarker = ($event.target as HTMLInputElement).value"
          @keydown.enter.prevent="addCustomMarker">
        <button type="button" class="button quiet" :disabled="!normalizeMarker(customMarker) || (!form.markers.includes(normalizeMarker(customMarker)) && form.markers.length >= maxTaskMarkers)"
          @click="addCustomMarker">{{ t('添加') }}</button>
      </div>
    </div>
  </div>
</template>
