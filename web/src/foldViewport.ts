import { computed, shallowRef } from 'vue'
import type { ComputedRef, Ref, ShallowRef } from 'vue'
import { message } from './api.ts'
import type { Box, Point } from './layout'
import type { MindNode, MindScene, Outline } from './outline'
import type { CanvasFolds } from './useCanvasFolds'
import type { CameraFrame } from './useMindCamera'

export interface MindFoldHost {
  diagramKey: ComputedRef<string>
  scene: ComputedRef<MindScene>
  active: Ref<string>
  solo: ComputedRef<boolean>
  display: ComputedRef<Outline>
  viewport: Ref<HTMLElement | undefined>
  reviewing: ComputedRef<boolean>
  inline: ShallowRef<unknown>
  busy: Ref<boolean>
  error: Ref<string>
  revealedColumns: ShallowRef<Set<string>>
  props: { folds: CanvasFolds }
  camera: {
    prepareFold: () => Promise<unknown> | undefined
    holdPosition: (from: string, key?: string) => void
    reveal: (key: string, selector?: string, center?: boolean, anchored?: boolean) => Promise<unknown>
  }
  groupForTask: (id: string) => { key: string; members?: readonly { topic: { key: string } }[] } | undefined
  choose: (key: string, focus?: boolean, keep?: boolean, anchored?: boolean) => void
}

export async function runMindToggle(ctx: MindFoldHost, key: string) {
  const scope = ctx.diagramKey.value
  try {
    if (!ctx.props.folds.branches.value) await ctx.props.folds.loadBranches()
    const preparing = ctx.camera.prepareFold()
    if (preparing) await preparing
  } catch (e) {
    if (ctx.diagramKey.value === scope) ctx.error.value = message(e)
    return
  }
  if (!ctx.viewport.value || ctx.reviewing.value || ctx.inline.value || ctx.busy.value || ctx.diagramKey.value !== scope) return
  const node = ctx.scene.value.nodes.get(key)
  if (!node || (node.topic.task && node.topic.key === ctx.scene.value.root.topic.key) ||
      !node.topic.children.length || ctx.display.value.filtered) return
  ctx.camera.holdPosition(key)
  ctx.props.folds.setBranch(key, Boolean(node.children.length))
  if (key !== ctx.active.value) ctx.choose(key, true, false, true)
  else void ctx.camera.reveal(key, '[data-mind-key="' + key + '"]', false, true)
}

export async function runFoldCompleted(ctx: MindFoldHost, id: string) {
  const selected = ctx.active.value, scope = ctx.diagramKey.value
  try {
    await ctx.props.folds.loadColumns()
    await ctx.camera.prepareFold()
    const group = ctx.groupForTask(id)
    if (ctx.diagramKey.value !== scope || ctx.active.value !== selected || !group || !ctx.scene.value.nodes.has(id)) return
    const anchor = group.members?.[0]?.topic.key ?? id
    ctx.camera.holdPosition(anchor, group.key)
    const s = new Set(ctx.revealedColumns.value); if (s.delete(group.key)) ctx.revealedColumns.value = s
    if (!ctx.solo.value) ctx.props.folds.setColumn(group.key, true)
    ctx.choose(group.key, true, false, true)
  } catch (e) { ctx.error.value = message(e) }
}

export async function runShowCompleted(ctx: MindFoldHost, node: MindNode) {
  const scope = ctx.diagramKey.value
  const preparing = ctx.camera.prepareFold()
  if (preparing) await preparing
  const current = ctx.scene.value.nodes.get(node.topic.key)?.completed
  if (!current || ctx.diagramKey.value !== scope) return
  ctx.camera.holdPosition(node.topic.key, current.first)
  if (ctx.solo.value) ctx.revealedColumns.value = new Set([...ctx.revealedColumns.value, node.topic.key])
  else ctx.props.folds.setColumn(node.topic.key, false)
  ctx.choose(current.first, true, false, true)
}

export interface FoldAnchor {
  root: string
  key: string
  frame: CameraFrame
  origin: Point
  point: Point
  height: number
}

export function computeFoldDestination(
  held: FoldAnchor,
  node: Pick<Box, 'x' | 'y' | 'height'>,
  zoom: number,
  origin: Point,
): Point {
  return {
    x: Math.max(0, held.frame.left + (node.x - held.point.x) * zoom + origin.x - held.origin.x),
    y: Math.max(0, held.frame.top + (node.y - held.point.y) * zoom + origin.y - held.origin.y),
  }
}

export function createFoldViewport(scene: ComputedRef<MindScene>, frame: Ref<CameraFrame>, zoom: Ref<number>,
  origin: ComputedRef<Point>, content: ComputedRef<Pick<Box, 'width' | 'height'>>) {
  const anchor = shallowRef<FoldAnchor>()
  const retained = shallowRef<Point>()
  const destination = computed(() => {
    const held = anchor.value
    if (!held || scene.value.root.topic.key !== held.root) return
    const node = scene.value.nodes.get(held.key)
    if (!node) return
    return computeFoldDestination(held, node, zoom.value, origin.value)
  })

  function requiredRoom(point: Point) {
    const view = frame.value
    const base = content.value
    const right = Math.ceil(point.x + view.width)
    const bottom = Math.ceil(point.y + view.height)
    const x = right > Math.ceil(Math.max(view.width, base.width)) ? right : 0
    const y = bottom > Math.ceil(Math.max(view.height, base.height)) ? bottom : 0
    return x || y ? { x, y } : undefined
  }

  const extent = computed(() => {
    const next = destination.value
    // Reserve the new viewport in the same DOM update that shrinks the diagram.
    const room = next ? requiredRoom(next) : retained.value
    const base = content.value
    return room ? { width: Math.max(base.width, room.x), height: Math.max(base.height, room.y) } : base
  })

  function sync(previous?: CameraFrame) {
    const held = retained.value
    if (!held || anchor.value) return
    const view = frame.value
    const room = requiredRoom({ x: view.left, y: view.top })
    if (!room || previous && (previous.width !== view.width || previous.height !== view.height)) {
      retained.value = room
      return
    }
    const x = room.x ? held.x : 0
    const y = room.y ? held.y : 0
    if (x !== held.x || y !== held.y) retained.value = x || y ? { x, y } : undefined
  }

  return {
    extent,
    holding: () => Boolean(anchor.value),
    hold(key: string, point: Point, heldOrigin = origin.value, height = 0) {
      anchor.value = { root: scene.value.root.topic.key, key, frame: frame.value, origin: heldOrigin, point, height }
    },
    commit(el?: HTMLElement) {
      const held = anchor.value
      const next = destination.value
      if (held && next && el) {
        retained.value = requiredRoom(next)
        anchor.value = undefined
        el.scrollTo(next.x, next.y)
        return { frame: held.frame, origin: held.origin }
      }
      anchor.value = undefined
      sync()
    },
    zoomTo(point: Point) {
      if (retained.value) retained.value = requiredRoom(point)
    },
    reset() {
      anchor.value = undefined
      retained.value = undefined
    },
    sync,
  }
}
