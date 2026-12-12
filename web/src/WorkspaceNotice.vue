<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'
import { t } from './locale'
import type { HistoryCommand } from './taskUndo'

const props = defineProps<{
  feedback: { text: string; step?: { command: HistoryCommand } } | null
  changing: boolean
}>()
const emit = defineEmits<{ dismiss: []; replay: [command: HistoryCommand] }>()
const toast = useTemplateRef<HTMLDivElement>('toast')
let timer = 0

function schedule() {
  clearTimeout(timer)
  const feedback = props.feedback
  const element = toast.value
  if (!feedback || !element || (feedback.step && element.matches(':hover, :focus-within'))) return
  timer = setTimeout(() => emit('dismiss'), feedback.step ? 2300 : 2800)
}

// Focus and pointer can leave independently. Check both after the event is finished.
function interactionChanged() { queueMicrotask(schedule) }
watch(() => props.feedback, schedule, { flush: 'post' })
onMounted(schedule)
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <div ref="toast" class="toast" @pointerenter="interactionChanged" @pointerleave="interactionChanged"
    @focusin="interactionChanged" @focusout="interactionChanged">
    <Transition name="toast-motion" appear @before-leave="el => el.setAttribute('inert', '')">
      <div v-if="feedback" class="toast-body">
        <span role="status">{{ feedback.text }}</span>
        <button v-if="feedback.step" type="button" class="toast-undo" :disabled="changing"
          @click="emit('replay', feedback.step.command)">{{ t(feedback.step.command === 'undo' ? '撤销' : '重做') }}</button>
      </div>
    </Transition>
  </div>
</template>
