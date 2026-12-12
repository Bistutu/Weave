<script lang="ts">
import type { MindScene } from './outline'
import type { Box, Point } from './layout'
import { beginCanvasMotion, planCanvasMotion } from './canvasMotion.ts'
import type { Ghost, RunningCanvasMotion } from './canvasMotion.ts'
export * from './canvasMotion.ts'

export function startSceneMotion(
  previous: MindScene, next: MindScene, bounds: Box, duration: number,
  before: { left: number; top: number }, after: { left: number; top: number },
  oldOffset: Point, newOffset: Point, zoom: number,
  state: { poses?: ReadonlyMap<string, Point>; faded?: ReadonlyMap<string, number>; ghosts: Ghost[]; transition?: RunningCanvasMotion },
  limit: number, inView: (points: Point[], box: Box) => boolean,
) {
  const offset = {
    x: (oldOffset.x - newOffset.x + after.left - before.left) / zoom,
    y: (oldOffset.y - newOffset.y + after.top - before.top) / zoom,
  }
  const plan = planCanvasMotion(previous, next, bounds, offset,
    { poses: state.poses, faded: state.faded, ghosts: state.ghosts,
      delayedEntries: state.transition?.delayedEntries, departingLinks: state.transition?.departingLinks },
    limit, inView)
  if (!plan) return
  return { plan, transition: beginCanvasMotion(plan, duration) }
}
</script>

<script setup lang="ts">
import Icon from './Icon.vue'
import { taskState } from './completion.ts'
import { statusLabels } from './model.ts'
import type { TaskIndex } from './model.ts'

const props = defineProps<{ ghosts: Ghost[]; index: TaskIndex }>()
function stateFor(ghost: Ghost) {
  const task = ghost.node.topic.task
  return task ? taskState(task, props.index) : undefined
}
</script>

<template>
  <div v-for="ghost in ghosts" :key="ghost.node.topic.key" class="mind-mark mind-ghost" aria-hidden="true"
    :class="{ 'mind-lane': ghost.node.progress }" :data-color="ghost.node.topic.project?.color"
    :style="{ width: ghost.node.width+'px', height: ghost.node.height+'px',
      opacity: ghost.opacity, transform: 'translate('+ghost.x+'px,'+ghost.y+'px)' }">
    <div class="mind-node" :class="{ group: ghost.node.progress }" :data-state="stateFor(ghost)">
      <span v-if="ghost.node.topic.task" class="mind-meta">
        <span class="mind-state"><Icon :name="stateFor(ghost) || 'todo'" :size="14" />{{ statusLabels[stateFor(ghost)!] }}</span>
        <span v-if="ghost.node.topic.task.owner" class="node-owner">{{ ghost.node.topic.task.owner }}</span>
      </span>
      <span v-else class="project-glyph"><Icon name="project" :size="14" /></span>
      <span class="mind-label">{{ ghost.node.topic.title }}</span>
    </div>
  </div>
</template>
