import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computed, ref } from 'vue'
import { createBranchFolds } from '../web/src/branchFolds.ts'
import {
  alignMotionArrival, beginCanvasMotion, celebrateCompletion, paintFlowStream, paintLeavingLinks, paintTracePulse, planCanvasMotion,
} from '../web/src/canvasMotion.ts'
import { completedCollectKey, groupCompletedNodes } from '../web/src/completedGroups.ts'
import { createFoldViewport } from '../web/src/foldViewport.ts'
import type { Project, Task } from '../web/src/model.ts'
import { layoutOutline, outline } from '../web/src/outline.ts'

const projects: Project[] = [{ id: 1, name: '旅行', color: 'blue', version: 1 }]
const tasks: Task[] = [
  { id: 1, projectId: 1, parentId: 0, position: 1, title: '出发', status: 'todo', owner: '', version: 1, dependsOn: [] },
  { id: 2, projectId: 1, parentId: 1, position: 2, title: '机票', status: 'doing', owner: '', version: 1, dependsOn: [] },
  { id: 3, projectId: 1, parentId: 2, position: 3, title: '值机', status: 'todo', owner: '', version: 1, dependsOn: [] },
]

test('createBranchFolds persists, reloads, and reveals selected branches in view', () => {
  const store = new Map<string, string>()
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value) },
  }
  const graph = outline(projects, tasks)
  const folds = createBranchFolds(storage, 'folds')
  folds.set('t1', true)
  assert.deepEqual([...folds.inView(graph, 'p1')], ['t1'])
  assert.deepEqual([...folds.inView(graph, 't3')], [])
  store.set('folds', JSON.stringify(['t2']))
  folds.reload()
  assert.deepEqual([...folds.inView(graph, 'p1')], ['t2'])
})

test('createFoldViewport resets retained room and syncs when commit has no anchor or element', () => {
  const graph = outline(projects, tasks)
  const scene = computed(() => layoutOutline(graph, new Set()))
  const frame = ref({ left: 0, top: 0, width: 300, height: 200 })
  const zoom = ref(1)
  const origin = computed(() => ({ x: 0, y: 0 }))
  const content = computed(() => ({ width: 500, height: 400 }))
  const viewport = createFoldViewport(scene, frame, zoom, origin, content)

  assert.equal(viewport.holding(), false)
  assert.equal(viewport.commit(), undefined)
  viewport.hold('t1', { x: 10, y: 10 })
  assert.equal(viewport.holding(), true)
  assert.equal(viewport.commit(), undefined)
  assert.equal(viewport.holding(), false)
  viewport.hold('t1', { x: 10, y: 10 }, { x: 8, y: 12 })
  assert.equal(viewport.holding(), true)
  viewport.reset()
  assert.equal(viewport.holding(), false)
  assert.deepEqual(viewport.extent.value, { width: 500, height: 400 })
})

test('paints leaving links, trace pulses, completion sparks, and aligns distant arrivals', context => {
  const graph = outline(projects, tasks)
  const before = layoutOutline(graph, new Set())
  const after = { ...layoutOutline(graph, new Set(['t2'])), layout: 'other' as never }
  const view = { x: 0, y: 0, width: 1200, height: 900 }
  const plan = planCanvasMotion(before, after, view, { x: 12, y: 8 }, { ghosts: [] }, 240, () => true)!
  const running = beginCanvasMotion(plan, 320, 0)
  running.elapsed = 40

  const ops: string[] = []
  const ctx = {
    globalAlpha: 1, strokeStyle: '', lineWidth: 0,
    save() { ops.push('save') },
    restore() { ops.push('restore') },
    translate(x: number, y: number) { ops.push(`translate:${x},${y}`) },
    setLineDash(dash: number[]) { ops.push('dash:' + dash.join(',')) },
    stroke() { ops.push('stroke') },
    createLinearGradient() {
      return { addColorStop(offset: number, color: string) { ops.push(`stop:${offset}:${color}`) } }
    },
  } as unknown as CanvasRenderingContext2D

  const paintedBatches: number[] = []
  paintLeavingLinks(ctx, running, view, after, new Map(), undefined, [], links => paintedBatches.push(links.length))
  assert.ok(ops.includes('translate:12,8'))
  assert.equal(paintedBatches.length, 2)
  assert.ok(ctx.globalAlpha > 0 && ctx.globalAlpha <= 1)

  const cards = [...before.nodes.values()]
  const paths = [
    { path: {} as Path2D, style: 'hierarchy' as const, opacity: 1 },
    { path: {} as Path2D, style: 'pending' as const, opacity: 0.7 },
  ]
  assert.equal(paintTracePulse(ctx, paths, cards, new Set(['t1', 't2']), n => n, view, 620), false)
  assert.equal(paintTracePulse(ctx, paths, cards, new Set(['t1', 't2']), n => n, view, 120), true)
  assert.ok(ops.includes('dash:4,4'))
  // When no traced cards are inside the viewport, falls back to full viewport width.
  assert.equal(paintTracePulse(ctx, paths, cards, new Set(['t1']), () => ({ x: 5000, y: 5000 }), view, 200), true)

  const listeners = new Map<string, (event?: Event) => void>()
  let removed = 0
  let appended: unknown
  const sparks = {
    className: '',
    attrs: new Map<string, string>(),
    setAttribute(k: string, v: string) { this.attrs.set(k, v) },
    addEventListener(name: string, fn: (event?: Event) => void) { listeners.set(name, fn) },
    removeEventListener(name: string) { listeners.delete(name) },
    remove() { removed++ },
  }
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  let scheduled: (() => void) | undefined
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { setTimeout(fn: () => void) { scheduled = fn; return 1 } },
  })
  context.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  celebrateCompletion({
    ownerDocument: { createElement: () => sparks },
    append(el: unknown) { appended = el },
  } as unknown as Element)
  assert.equal(appended, sparks)
  assert.equal(sparks.className, 'completion-sparks')
  assert.equal(sparks.attrs.get('aria-hidden'), 'true')
  // Bubbled child .firework-spark animationend must NOT prematurely clear the container.
  listeners.get('animationend')?.({ target: {} } as unknown as Event)
  assert.equal(removed, 0)
  // Container's own animationend removes once, and fallback timer is idempotent.
  listeners.get('animationend')?.({ target: sparks } as unknown as Event)
  scheduled?.()
  assert.equal(removed, 1)

  // alignMotionArrival handles visible node (returns false) and offscreen arrival (resets visible poses together).
  const t1 = before.nodes.get('t1')!
  const t2 = before.nodes.get('t2')!
  const poses = new Map([['t1', { x: t1.x, y: t1.y }], ['t2', { x: 4000, y: 4000 }]])
  assert.equal(alignMotionArrival(running, before, poses, t1, view, false), false)
  assert.equal(alignMotionArrival(running, before, poses, t2, view, true), true)
  assert.deepEqual(running.from.get('t2'), { x: t2.x - 22, y: t2.y + 8 })
  assert.equal(running.entries.get('t2'), 0.18)

  // paintFlowStream renders a finite, whisper-soft one-shot directional breath and stops at duration.
  const flowOps: string[] = []
  const flowCtx = {
    globalAlpha: 1, strokeStyle: '', lineWidth: 0,
    save() { flowOps.push('save') }, restore() { flowOps.push('restore') },
    setLineDash(dash: number[]) { flowOps.push('dash:' + dash.join(',')) },
    stroke() { flowOps.push('stroke:' + this.lineWidth) },
    createLinearGradient() {
      return { addColorStop(offset: number, color: string) { flowOps.push(`stop:${offset}:${color}`) } }
    },
  } as unknown as CanvasRenderingContext2D
  assert.equal(paintFlowStream(flowCtx, paths, cards, new Set(['t1', 't2']), n => n, view, 460), false)
  assert.equal(paintFlowStream(flowCtx, paths, cards, new Set(['t1', 't2']), n => n, view, -4, '#dce7f7'), true)
  assert.equal(paintFlowStream(flowCtx, paths, cards, new Set(['t1', 't2']), n => n, view, 180, '#cfe0fa'), true)
  assert.equal(paintFlowStream(flowCtx, paths, cards, new Set(['t1', 't2']), n => n, view, 220, 'rgb(180 200 230 / 0.2)'), true)
  assert.ok(flowOps.includes('stroke:1.45'))
  assert.ok(flowOps.some(op => op.startsWith('stop:0.5:#cfe0fa') && op !== 'stop:0.5:#cfe0fa00'))
  assert.ok(flowOps.includes('stop:0.5:rgb(180 200 230 / 0.2)'))
  assert.ok(flowOps.includes('dash:4,4'))

  // celebrateCompletion populates distinct mini firework sparks using semantic CSS tokens.
  const children: { className: string; vars: Map<string, string> }[] = []
  let created = 0
  const rootSpark = {
    className: '',
    setAttribute() {},
    addEventListener() {},
    remove() {},
    append(el: { className: string; vars: Map<string, string> }) { children.push(el) },
  }
  celebrateCompletion({
    ownerDocument: {
      createElement() {
        if (created++ === 0) return rootSpark
        const vars = new Map<string, string>()
        return { className: '', style: { setProperty: (k: string, v: string) => vars.set(k, v) }, vars }
      },
    },
    append() {},
  } as unknown as Element)
  assert.equal(children.length, 9)
  assert.equal(children[0].className, 'firework-spark')
  assert.ok(children[0].vars.has('--dx'))
  assert.ok(children.every(c => c.vars.get('--spark-color')?.startsWith('var(--ui-')))

  // completedCollectKey follows hover, then active, then visible, then first member.
  const doneTasks: Task[] = [
    { id: 1, projectId: 1, parentId: 0, position: 1, title: '根', status: 'todo', owner: '', version: 1, dependsOn: [] },
    { id: 2, projectId: 1, parentId: 1, position: 2, title: '完1', status: 'done', owner: '', version: 1, dependsOn: [] },
    { id: 3, projectId: 1, parentId: 1, position: 3, title: '完2', status: 'done', owner: '', version: 1, dependsOn: [] },
    { id: 4, projectId: 1, parentId: 1, position: 4, title: '完3', status: 'done', owner: '', version: 1, dependsOn: [] },
  ]
  const doneScene = layoutOutline(outline(projects, doneTasks), new Set())
  const group = groupCompletedNodes(doneScene).byTask.get('t2')!
  assert.equal(completedCollectKey(group, 't3', 't4', new Set(['t2'])), 't4')
  assert.equal(completedCollectKey(group, 't3', undefined, new Set(['t2'])), 't3')
  assert.equal(completedCollectKey(group, 't1', undefined, new Set(['t3'])), 't3')
  assert.equal(completedCollectKey(group, 't1', undefined, new Set(['t9'])), 't2')
})

test('canvasMotion animates two-sided left branches and org-chart vertical connectors with directional poses', async () => {
  const { layoutExtraMindScene } = await import('../web/src/extraLayouts.ts')
  const { departingLinksInMotion, movingLinks, stepCanvasMotion } = await import('../web/src/canvasMotion.ts')
  const multiTasks: Task[] = [
    { id: 1, projectId: 1, parentId: 0, position: 1, title: 'Root', status: 'todo', owner: '', version: 1, dependsOn: [] },
    { id: 2, projectId: 1, parentId: 1, position: 2, title: 'Right Child', status: 'todo', owner: '', version: 1, dependsOn: [] },
    { id: 3, projectId: 1, parentId: 1, position: 3, title: 'Left Child', status: 'todo', owner: '', version: 1, dependsOn: [] },
    { id: 4, projectId: 1, parentId: 3, position: 4, title: 'Left Grandchild', status: 'todo', owner: '', version: 1, dependsOn: [] },
  ]
  const graph = outline(projects, multiTasks, { projectId: 1 })
  const view = { x: 0, y: 0, width: 2000, height: 1500 }

  // Two-sided: folding left child t3 produces rightward exit pose and keeps left-going moving links visible
  const twoOpen = layoutOutline(graph, new Set(), { mindLayout: 'two-sided', extraLayout: layoutExtraMindScene })
  const twoFolded = layoutOutline(graph, new Set(['t3']), { mindLayout: 'two-sided', extraLayout: layoutExtraMindScene })
  const leftNode = twoOpen.nodes.get('t4')!
  assert.equal(leftNode.side, 'left')
  const twoPlan = planCanvasMotion(twoOpen, twoFolded, view, { x: 0, y: 0 }, { ghosts: [] }, 240, () => true)!
  const leftGhost = twoPlan.removed.find(g => g.node.topic.key === 't4')!
  assert.ok(leftGhost.exitX > leftGhost.x, 'left-side ghost exits toward center (+x)')
  const twoRunning = beginCanvasMotion(twoPlan, 320, 0)
  const twoStep = stepCanvasMotion(twoRunning, twoFolded, 40)!
  const twoDeparting = departingLinksInMotion(twoRunning, twoFolded, twoStep.poses, twoStep.faded, twoStep.ghosts)
  assert.ok(twoDeparting.some(l => l.to.topic.key === 't4' && l.points[0].x > l.points.at(-1)!.x), 'left departing link routes right-to-left')
  const leftMoving = movingLinks(twoOpen.links, twoOpen, new Map([['t4', { x: leftNode.x - 10, y: leftNode.y }]]))
  const movedLeft = leftMoving.find(l => l.to.topic.key === 't4')!
  assert.ok(movedLeft && movedLeft.points[0].x > movedLeft.points.at(-1)!.x, 'left moving link stays routed right-to-left')

  // Org-chart: folding child t3 produces upward exit pose and keeps vertical moving links visible
  const orgOpen = layoutOutline(graph, new Set(), { mindLayout: 'org-chart', extraLayout: layoutExtraMindScene })
  const orgFolded = layoutOutline(graph, new Set(['t3']), { mindLayout: 'org-chart', extraLayout: layoutExtraMindScene })
  const downNode = orgOpen.nodes.get('t4')!
  assert.equal(downNode.side, 'down')
  const orgPlan = planCanvasMotion(orgOpen, orgFolded, view, { x: 0, y: 0 }, { ghosts: [] }, 240, () => true)!
  const downGhost = orgPlan.removed.find(g => g.node.topic.key === 't4')!
  assert.ok((downGhost.exitY ?? downGhost.y) < downGhost.y, 'org-chart ghost exits upward (-y)')
  const orgRunning = beginCanvasMotion(orgPlan, 320, 0)
  const orgStep = stepCanvasMotion(orgRunning, orgFolded, 40)!
  assert.ok(orgStep.ghosts[0].y < downGhost.y, 'org-chart ghost interpolates y upward')
  const orgDeparting = departingLinksInMotion(orgRunning, orgFolded, orgStep.poses, orgStep.faded, orgStep.ghosts)
  assert.ok(orgDeparting.some(l => l.to.topic.key === 't4' && l.points[0].y < l.points.at(-1)!.y), 'org-chart departing link routes top-to-bottom')
  const downMoving = movingLinks(orgOpen.links, orgOpen, new Map([['t4', { x: downNode.x, y: downNode.y + 8 }]]))
  const movedDown = downMoving.find(l => l.to.topic.key === 't4')!
  assert.ok(movedDown && movedDown.points[0].y < movedDown.points.at(-1)!.y, 'org-chart moving link stays routed top-to-bottom')
})
