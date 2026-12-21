<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import type { MindController } from './mindController'
import type { Task } from './model'
import type { TaskMarks } from './taskUndo'

const MoveTopicDialog = defineAsyncComponent(() => import('./MoveTopicDialog.vue'))
const DeleteTopicDialog = defineAsyncComponent(() => import('./DeleteTopicDialog.vue'))

const { ctrl } = defineProps<{ ctrl: MindController }>()
const s = ctrl.state
const hideLeaving = (el: Element) => el.setAttribute('aria-hidden', 'true')
</script>

<template>
  <Transition name="task-menu" @before-leave="hideLeaving">
    <component :is="s.markContent.value" v-if="s.markAnchor.value && s.activeTask.value"
      :anchor="s.markAnchor.value" :task="s.activeTask.value" :changing="s.props.changing"
      @marks="(task: Task, marks: TaskMarks) => s.emit('marks', task, marks)" @close="ctrl.closeActions" />
  </Transition>
  <MoveTopicDialog v-if="s.chooser.value" :roots="s.chooser.value.roots" :graph="ctrl.moveGraph()"
    :busy="s.busy.value" :error="s.error.value"
    @move="target => s.chooser.value && ctrl.move(s.chooser.value.task, target, s.chooser.value.roots)"
    @close="s.chooser.value = undefined; s.error.value = ''; ctrl.closeActions()" />
  <DeleteTopicDialog v-else-if="s.pendingDeletion.value" :busy="s.busy.value" :task="s.pendingDeletion.value"
    :tasks="s.props.tasks" :write-task="s.props.writeTask" :refresh="s.props.refresh"
    @update:busy="v => { s.busy.value = v }" @deleted="ctrl.deletedTopic" @close="ctrl.cancelDeletion" />
</template>
