<script lang="ts">
import type { MindScene } from './outline'
import type { Box, Point } from './layout'
import { beginCanvasMotion, celebrateCompletion, paintFlowStream, paintTracePulse, planCanvasMotion, stepCanvasMotion } from './canvasMotion.ts'
import type { Ghost, RunningCanvasMotion } from './canvasMotion.ts'
export * from './canvasMotion.ts'

export function runSceneMotion(
  previous: MindScene, next: MindScene, held: { frame: { left: number; top: number }; origin: Point } | undefined,
  sameRoot: boolean, widthChanged: boolean, duration: number, el: HTMLElement | undefined,
  host: {
    camera: { value: { left: number; top: number } }
    bounds: { value: Box }
    zoom: { value: number }
    poses: { value: ReadonlyMap<string, Point> | undefined }
    faded: { value: ReadonlyMap<string, number> | undefined }
    ghosts: { value: Ghost[] }
    originFor: (s: MindScene) => Point
    readCamera: () => void
    clearLinkPulse: () => void
    finishMotion: () => void
    transition: () => RunningCanvasMotion | undefined
    setTransition: (t: RunningCanvasMotion | undefined) => void
  },
  limit: number, inView: (points: Point[], box: Box) => boolean,
) {
  if (sameRoot && !widthChanged && duration && el) {
    const before = held?.frame ?? host.camera.value
    const oldOffset = held?.origin ?? host.originFor(previous)
    host.readCamera()
    const offset = {
      x: (oldOffset.x - host.originFor(next).x + host.camera.value.left - before.left) / host.zoom.value,
      y: (oldOffset.y - host.originFor(next).y + host.camera.value.top - before.top) / host.zoom.value,
    }
    const prev = host.transition()
    const plan = planCanvasMotion(previous, next, host.bounds.value, offset,
      { poses: host.poses.value, faded: host.faded.value, ghosts: host.ghosts.value,
        delayedEntries: prev?.delayedEntries, departingLinks: prev?.departingLinks },
      limit, inView)
    if (plan) {
      host.setTransition(beginCanvasMotion(plan, duration))
      host.clearLinkPulse()
      host.poses.value = plan.from
      host.faded.value = plan.entries
      host.ghosts.value = plan.removed
      return
    }
  }
  host.finishMotion()
  if (held) host.readCamera()
}

export function paintMotionEffects(
  ctx: CanvasRenderingContext2D,
  traced: Map<string, { path: Path2D; style: import('./outline').LineStyle; opacity: number }>,
  start: number | undefined,
  flowStart: number | undefined,
  visible: import('./outline').MindNode[],
  traceNodes: ReadonlySet<string>,
  coordinates: (n: import('./outline').MindNode) => Point,
  bounds: Box,
  time: number,
  pulseColor: string | undefined,
  front: boolean,
  clearPulse: () => void,
  clearFlow: () => void,
  schedule: () => void,
) {
  if (start !== undefined) {
    if (traced.size && paintTracePulse(ctx, traced.values(), visible, traceNodes, coordinates, bounds, time - start, pulseColor)) schedule()
    else { clearPulse(); if (front) schedule() }
  } else if (flowStart !== undefined) {
    if (traced.size && paintFlowStream(ctx, traced.values(), visible, traceNodes, coordinates, bounds, time - flowStart, pulseColor)) schedule()
    else { clearFlow(); if (front) schedule() }
  }
}

export function celebrateCard(viewport: HTMLElement | undefined, key: string) {
  const card = viewport?.querySelector('[data-mind-key="' + key + '"]')
  if (card) celebrateCompletion(card)
}

export function advanceSceneMotion(
  transition: RunningCanvasMotion, scene: MindScene, time: number,
  poses: { value: ReadonlyMap<string, Point> | undefined },
  faded: { value: ReadonlyMap<string, number> | undefined },
  ghosts: { value: Ghost[] },
  finishMotion: () => void, schedule: () => void,
) {
  const frame = stepCanvasMotion(transition, scene, time)
  if (!frame) { finishMotion(); return }
  poses.value = frame.poses; faded.value = frame.faded; ghosts.value = frame.ghosts
  schedule()
}

export function tryPulseLinks(
  ok: boolean, now: number, lastPulse: number, interval: number,
  pulseStart: { value: number | undefined }, schedule: () => void,
) {
  if (!ok || now - lastPulse < interval) return lastPulse
  pulseStart.value = now; schedule(); return now
}
</script>

<script setup lang="ts">
import Icon from './Icon.vue'
import { taskState } from './completion.ts'
import { priorityLabels, statusLabels } from './model.ts'
import { t } from './locale'
import type { TaskIndex } from './model.ts'

const props = defineProps<{ ghosts: Ghost[]; index: TaskIndex }>()
function stateFor(ghost: Ghost) {
  const task = ghost.node.topic.task
  return task ? taskState(task, props.index) : undefined
}
</script>

<template>
  <div v-for="ghost in ghosts" :key="ghost.node.topic.key" class="mind-mark mind-ghost" aria-hidden="true"
    :class="{ 'mind-lane': ghost.node.progress }" :data-color="ghost.node.topic.project?.color" :data-side="ghost.node.side"
    :style="{ width: ghost.node.width+'px', height: ghost.node.height+'px',
      opacity: ghost.opacity, transform: 'translate3d('+ghost.x+'px,'+ghost.y+'px,0)' }">
    <div class="mind-node" :class="{ group: ghost.node.progress }" :data-state="stateFor(ghost)">
      <template v-if="ghost.node.topic.task">
        <div class="mind-card-body" :class="{ 'has-sub': Boolean(ghost.node.topic.task.priority || ghost.node.topic.task.owner) }">
          <span class="mind-check"><Icon :name="stateFor(ghost) || 'todo'" :size="14" /></span>
          <span class="mind-meta">
            <span class="mind-complete"><span class="mind-state">{{ t(statusLabels[stateFor(ghost)!]) }}</span></span>
            <span v-if="ghost.node.topic.task.priority" class="mind-priority" :data-priority="ghost.node.topic.task.priority">{{ t(priorityLabels[ghost.node.topic.task.priority]) }}</span>
            <span class="mind-meta-end">
              <span v-if="ghost.node.topic.task.owner" class="node-owner">{{ ghost.node.topic.task.owner }}</span>
            </span>
          </span>
          <span class="mind-label">{{ ghost.node.topic.title }}</span>
        </div>
      </template>
      <template v-else>
        <span class="project-glyph"><Icon name="project" :size="14" /></span>
        <span class="mind-label">{{ ghost.node.topic.title }}</span>
      </template>
    </div>
  </div>
</template>
