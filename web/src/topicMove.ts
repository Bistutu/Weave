import { nextTick } from 'vue'
import type { ComputedRef, Ref, ShallowRef } from 'vue'
import { ApiError, message } from './api.ts'
import { topicKey, wouldNestInItself } from './outline.ts'
import type { MindScene, Outline, TopicAction } from './outline.ts'
import { placement } from './topicPlacement.ts'
import type { Change, Placement, Task, TopicMoveGroup } from './model.ts'
import type { TaskWrite } from './taskUndo.ts'

export interface TopicMoveHost {
  scene: ComputedRef<MindScene>
  base: ComputedRef<Outline>
  busy: Ref<boolean>
  error: Ref<string>
  chooser: ShallowRef<unknown>
  selectedKeys: ShallowRef<ReadonlySet<string> | undefined>
  props: {
    results?: Task[]; branch: number | null
    captureViewFocus: () => () => boolean
    writeTask: (task: Task, m: TaskWrite) => Promise<Change | undefined>
    writeTopicGroups: (moves: TopicMoveGroup[], id: number) => Promise<Change | undefined>
    refresh: () => Promise<void>
  }
  camera: { playLinks: () => void }
  closeMenu: () => void
  focusTopic: (id: number) => boolean
  clearFilters: () => void
  clearBranch: () => void
  selectTask: (id: number) => void
}

export async function runTopicMove(ctx: TopicMoveHost, task: Task, target: Placement, branches: Task[]) {
  const canFollow = ctx.props.captureViewFocus()
  ctx.closeMenu(); ctx.busy.value = true; ctx.error.value = ''
  try {
    const change = branches.length > 1
      ? await ctx.props.writeTopicGroups([{ ...target, tasks: branches.map(({ id, version }) => ({ id, version })) }], task.id)
      : await ctx.props.writeTask(task, { kind: 'placement', value: target })
    if (!change) return
    const follow = canFollow()
    ctx.chooser.value = undefined
    if (!follow) return
    await nextTick()
    if (!ctx.focusTopic(task.id)) {
      if (ctx.props.results) ctx.clearFilters()
      if (ctx.props.branch && !wouldNestInItself(ctx.base.value, topicKey(ctx.props.branch), target.parentId ? topicKey(target.parentId) : undefined)) {
        ctx.clearBranch()
      }
      ctx.selectTask(task.id)
      await nextTick()
      ctx.focusTopic(task.id)
    }
    if (branches.length > 1) {
      const keys = branches.map(b => topicKey(b.id)).filter(k => ctx.scene.value.nodes.has(k))
      if (keys.length > 1) ctx.selectedKeys.value = new Set(keys)
    }
    void nextTick(ctx.camera.playLinks)
  } catch (e) {
    if (e instanceof ApiError && (e.status === 409 || e.status === 404)) await ctx.props.refresh()
    ctx.error.value = message(e)
  } finally { ctx.busy.value = false }
}

export async function runArrange(ctx: TopicMoveHost, key: string, action: TopicAction) {
  const task = ctx.base.value.topics.get(key)?.task
  const target = placement(ctx.base.value, key, action)
  if (task && target) await runTopicMove(ctx, task, target, [task])
}
