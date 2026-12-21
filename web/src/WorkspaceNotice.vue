<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'
import Icon from './Icon.vue'
import { t } from './locale'
import type { HistoryCommand } from './taskUndo'

const props = defineProps<{
  feedback: { text: string; step?: { command: HistoryCommand } } | null
  changing: boolean
  offsetForFocus?: boolean
}>()
const emit = defineEmits<{ dismiss: []; replay: [command: HistoryCommand] }>()
const toast = useTemplateRef<HTMLDivElement>('toast')
let timer = 0

function schedule() {
  clearTimeout(timer)
  const feedback = props.feedback
  const element = toast.value
  if (!feedback || !element || element.matches(':hover, :focus-within')) return
  timer = setTimeout(() => emit('dismiss'), feedback.step ? 5000 : 2800)
}

// Focus and pointer can leave independently. Check both after the event is finished.
function interactionChanged() { queueMicrotask(schedule) }
watch(() => props.feedback, schedule, { flush: 'post' })
onMounted(schedule)
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <div ref="toast" class="toast" :class="{ 'has-focus-timer': offsetForFocus }" @pointerenter="interactionChanged" @pointerleave="interactionChanged"
    @focusin="interactionChanged" @focusout="interactionChanged">
    <Transition name="toast-motion" appear @before-leave="el => el.setAttribute('inert', '')">
      <div v-if="feedback" class="toast-body">
        <span role="status">{{ feedback.text }}</span>
        <button v-if="feedback.step" type="button" class="toast-undo" :disabled="changing"
          @click="emit('replay', feedback.step.command)">{{ t(feedback.step.command === 'undo' ? '撤销' : '重做') }}</button>
        <button type="button" class="icon-button toast-dismiss" :aria-label="t('关闭提示')" :title="t('关闭提示')"
          @click="emit('dismiss')"><Icon name="close" :size="13" /></button>
      </div>
    </Transition>
  </div>
</template>
