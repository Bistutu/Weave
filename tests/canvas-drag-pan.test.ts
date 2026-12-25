import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  adaptiveBranchDrop, beginCardResize, canvasPointAt, cardBranchDrop, createDragPan, createMindDragController, createMindDragFromRefs, createPromoteTracker, dragCardAt, dragTargetCard,
  hideNativeDragImage, paintDragAt, paintDragPreview, resetDragPan, resolveBranchPlacement, resolveDragMove,
  rootPromoteZone, startCardResize, stepDragPan, visibleBranchDrop,
} from '../web/src/canvasDrop.ts'
import { layoutOutline, outline } from '../web/src/outline.ts'
import type { MindScene } from '../web/src/outline.ts'

function viewport() {
  return {
    clientWidth: 600, clientHeight: 400, scrollWidth: 1800, scrollHeight: 2000,
    scrollLeft: 0, scrollTop: 0,
    getBoundingClientRect: () => ({ left: 100, top: 40 }),
    scrollTo(left: number, top: number) { this.scrollLeft = left; this.scrollTop = top },
  }
}

test('drag panning uses each edge and stops outside the viewport or at the scroll limit', () => {
  const view = viewport()
  const element = view as unknown as HTMLElement
  const pan = createDragPan()
  assert.equal(pan(element, { x: 400, y: 240 }, 0), false)
  assert.equal(pan(element, { x: 692, y: 432 }, 16), true)
  assert.ok(view.scrollLeft > 0 && view.scrollTop > 0)
  assert.equal(pan(element, { x: 700, y: 432 }, 32), false)
  const before = [view.scrollLeft, view.scrollTop]
  assert.equal(pan(element, { x: 108, y: 48 }, 48), false)
  assert.deepEqual([view.scrollLeft, view.scrollTop], [0, 0])
  assert.ok(before.every(value => value <= 24))
  view.scrollTo(1200, 1600)
  assert.equal(pan(element, { x: 692, y: 432 }, 64), false)
  assert.deepEqual([view.scrollLeft, view.scrollTop], [1200, 1600])
})

test('drag panning accounts for native scroll and caps travel after a late frame', () => {
  const view = viewport()
  const element = view as unknown as HTMLElement
  const pan = createDragPan()
  const pointer = { x: 400, y: 432 }
  assert.equal(pan(element, pointer, 16), true)
  view.scrollTop += 48
  const native = view.scrollTop
  assert.equal(pan(element, pointer, 32), true)
  assert.equal(view.scrollTop, native)
  assert.equal(pan(element, pointer, 550), true)
  assert.ok(view.scrollTop > native && view.scrollTop <= native + 145)
})

test('resolves visible branch drop targets, card hit testing, and drag preview strokes', context => {
  const previousElement = Object.getOwnPropertyDescriptor(globalThis, 'Element')
  class FakeElement {
    closestResult: HTMLElement | null = null
    closest() { return this.closestResult }
  }
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true })
  context.after(() => {
    if (previousElement) Object.defineProperty(globalThis, 'Element', previousElement)
    else Reflect.deleteProperty(globalThis, 'Element')
  })

  const card = new FakeElement() as unknown as HTMLElement
  const child = new FakeElement()
  child.closestResult = card
  assert.equal(dragTargetCard(null), null)
  assert.equal(dragTargetCard(child as unknown as EventTarget), card)

  const inside = {
    ownerDocument: { elementFromPoint: () => child },
    contains: (node: unknown) => node === child,
  } as unknown as HTMLElement
  assert.equal(dragCardAt(inside, { x: 10, y: 20 }), card)
  const outside = {
    ownerDocument: { elementFromPoint: () => child },
    contains: () => false,
  } as unknown as HTMLElement
  assert.equal(dragCardAt(outside, { x: 10, y: 20 }), undefined)

  const project = { id: 1, name: '旅行', color: 'blue' as const, version: 1 }
  const parent = { id: 1, projectId: 1, parentId: 0, position: 1, title: '行程', status: 'todo' as const, owner: '', version: 1, dependsOn: [] }
  const leaf = { ...parent, id: 2, parentId: 1, title: '机票' }
  const scene = layoutOutline(outline([project], [parent, leaf]), new Set())
  const target = scene.nodes.get('t2')!
  const link = scene.incoming.get('t2')![0]
  const midX = (link.points[0].x + link.points.at(-1)!.x) / 2
  let routed = 0
  const hit = visibleBranchDrop({ x: midX, y: target.y + target.height / 2 }, 32, [...scene.nodes.values()],
    node => ({ x: node.x, y: node.y }), scene.incoming, () => true, links => { routed = links.length; return links })
  assert.equal(routed, 1)
  assert.deepEqual(hit, { key: 't2', intent: 'before' })
  assert.deepEqual(visibleBranchDrop({ x: target.x + 8, y: target.y + target.height / 2 }, 32, [target],
    node => ({ x: node.x, y: node.y }), undefined, () => true), { key: 't2', intent: 'child' })

  const strokes: string[] = []
  const ctx = {
    strokeStyle: '', fillStyle: '', lineWidth: 0,
    save() { strokes.push('save') },
    restore() { strokes.push('restore') },
    setLineDash(dash: number[]) { strokes.push('dash:' + dash.join(',')) },
    beginPath() { strokes.push('begin') },
    moveTo(x: number, y: number) { strokes.push(`M${x},${y}`) },
    bezierCurveTo() { strokes.push('C') },
    stroke() { strokes.push('stroke:' + this.strokeStyle) },
    arc() { strokes.push('arc') },
    fill() { strokes.push('fill:' + this.fillStyle) },
  } as unknown as CanvasRenderingContext2D
  paintDragPreview(ctx, scene, 'missing', { x: 0, y: 0 }, undefined, node => node)
  assert.deepEqual(strokes, [])
  paintDragPreview(ctx, scene, 't1', { x: target.x + 200, y: target.y }, { key: 't2', intent: 'child' }, node => node)
  assert.ok(strokes.includes('stroke:#4e69b3'))
  strokes.length = 0
  paintDragPreview(ctx, scene, 't2', { x: 0, y: 0 }, undefined, node => node)
  assert.ok(strokes.includes('stroke:#778ba8'))
  assert.ok((scene as MindScene).nodes.has('t2'))
})

test('supports adaptive dragging, root promote hold, card resize, and rich drag previews', context => {
  const project = { id: 1, name: '旅行', color: 'blue' as const, version: 1 }
  const t1 = { id: 1, projectId: 1, parentId: 0, position: 100, title: '主一', status: 'todo' as const, owner: '', version: 1, dependsOn: [] }
  const t2 = { id: 2, projectId: 1, parentId: 0, position: 200, title: '主二', status: 'todo' as const, owner: '', version: 1, dependsOn: [] }
  const c1 = { id: 3, projectId: 1, parentId: 1, position: 100, title: '子一', status: 'todo' as const, owner: '', version: 1, dependsOn: [] }
  const c2 = { id: 4, projectId: 1, parentId: 1, position: 200, title: '子二', status: 'todo' as const, owner: '', version: 1, dependsOn: [] }
  const g1 = { id: 5, projectId: 1, parentId: 3, position: 100, title: '孙一很长的标题用来测试截断显示效果', status: 'todo' as const, owner: '', version: 1, dependsOn: [] }
  const graph = outline([project], [t1, t2, c1, c2, g1])
  const scene = layoutOutline(graph, new Set())
  const nodes = [...scene.nodes.values()]
  const coords = (n: { x: number; y: number }) => ({ x: n.x, y: n.y })
  const gesture = { source: 't5', branches: [g1], keys: new Set(['t5']) }

  // resolveBranchPlacement blocks self-nesting and resolves normal drops.
  assert.equal(resolveBranchPlacement(scene, graph, { source: 't1', branches: [t1], keys: new Set(['t1']) }, { key: 't3', intent: 'child' }), undefined)
  assert.ok(resolveBranchPlacement(scene, graph, gesture, { key: 't2', intent: 'before' }))
  assert.ok(resolveBranchPlacement(scene, graph, gesture, { key: 't2', intent: 'after' }))

  // cardBranchDrop supports sibling edge reordering and project child drops.
  const nT2 = scene.nodes.get('t2')!
  const fakeCard = (key: string, left: number, top: number, width: number, height: number) => ({
    dataset: { mindKey: key },
    getBoundingClientRect: () => ({ left, top, width, height }),
  }) as unknown as HTMLElement
  const sibDrop = cardBranchDrop(scene, graph, { source: 't1', branches: [t1], keys: new Set(['t1']) },
    { x: nT2.x + 10, y: nT2.y + 4 }, fakeCard('t2', nT2.x, nT2.y, nT2.width, nT2.height))
  assert.deepEqual(sibDrop, { key: 't2', intent: 'before' })
  assert.deepEqual(cardBranchDrop(scene, graph, gesture, { x: 10, y: 10 }, fakeCard('p1', 0, 0, 200, 30)), { key: 'p1', intent: 'child' })
  assert.equal(cardBranchDrop(scene, graph, gesture, { x: 10, y: 10 }, fakeCard('missing', 0, 0, 100, 50)), undefined)

  // adaptiveBranchDrop finds vertical column gap & nearest left parent's child slots.
  const nC1 = scene.nodes.get('t3')!
  const nC2 = scene.nodes.get('t4')!
  const accepts = (d: { key: string; intent: 'before' | 'after' | 'child' }) => Boolean(resolveBranchPlacement(scene, graph, gesture, d))
  // Vertical gap right between c1 and c2 in column 1 -> after c1 / before c2
  const gapHit = adaptiveBranchDrop(scene, { x: nC1.x + 40, y: nC1.y + nC1.height + 2 }, 1, nodes, coords, scene.incoming, accepts)
  assert.deepEqual(gapHit, { key: 't3', intent: 'after' })
  // Right of t2 (no children yet) -> child of t2
  const rightOfT2 = adaptiveBranchDrop(scene, { x: nT2.x + nT2.width + scene.gap + 20, y: nT2.y + 20 }, 8, nodes, coords, scene.incoming, accepts)
  assert.deepEqual(rightOfT2, { key: 't2', intent: 'child' })
  // Right of t1 above c1 -> before c1; below c2 -> after c2
  const nT1 = scene.nodes.get('t1')!
  const beforeC1 = adaptiveBranchDrop(scene, { x: nT1.x + nT1.width + scene.gap * 0.6, y: nC1.y - 2 }, 4,
    nodes.filter(n => n.topic.key !== 't3' && n.topic.key !== 't4'), coords, undefined, accepts)
  assert.ok(beforeC1?.key === 't3' || beforeC1?.key === 't1')
  const afterC2 = adaptiveBranchDrop(scene, { x: nT1.x + nT1.width + scene.gap * 0.6, y: nC2.y + nC2.height - 2 }, 4,
    nodes.filter(n => n.topic.key !== 't3' && n.topic.key !== 't4'), coords, undefined, accepts)
  assert.deepEqual(afterC2, { key: 't4', intent: 'after' })
  // Empty / non-mind scene returns undefined.
  assert.equal(adaptiveBranchDrop(scene, { x: 9999, y: 9999 }, 8, [], coords, undefined, accepts), undefined)

  // rootPromoteZone finds top-level insertion before/after existing roots or empty project fallback.
  const col0 = scene.columns[0]
  const zBefore = rootPromoteZone(scene, { x: col0.left - 8, y: nT1.y + 4 }, gesture.keys, coords, accepts)
  assert.equal(zBefore?.drop.key, 't1')
  assert.equal(zBefore?.drop.intent, 'before')
  const zAfter = rootPromoteZone(scene, { x: col0.left - 8, y: nT2.y + nT2.height + 24 }, gesture.keys, coords, accepts)
  assert.equal(zAfter?.drop.key, 't2')
  assert.equal(zAfter?.drop.intent, 'after')
  // When all roots in column 0 are dragged, falls back to project child slot.
  const zEmpty = rootPromoteZone(scene, { x: col0.left - 8, y: nT1.y + 4 }, new Set(['t1', 't2']), coords, () => true)
  assert.equal(zEmpty?.drop.key, 'p1')
  // Rejected when pointer is far right or far below lane.
  assert.equal(rootPromoteZone(scene, { x: col0.right + 80, y: nT1.y }, gesture.keys, coords, accepts), undefined)
  assert.equal(rootPromoteZone(scene, { x: col0.left - 8, y: 9999 }, gesture.keys, coords, accepts), undefined)

  // createPromoteTracker advances progress and fires onReady after 650ms.
  let now = 1000
  const prevPerf = Object.getOwnPropertyDescriptor(globalThis, 'performance')
  let intervalFn: (() => void) | undefined
  let clearedIntervals = 0
  const prevSetInterval = globalThis.setInterval
  const prevClearInterval = globalThis.clearInterval
  Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true })
  globalThis.setInterval = ((fn: () => void) => { intervalFn = fn; return 42 as unknown as ReturnType<typeof setInterval> }) as typeof setInterval
  globalThis.clearInterval = (() => { clearedIntervals++; intervalFn = undefined }) as typeof clearInterval
  context.after(() => {
    if (prevPerf) Object.defineProperty(globalThis, 'performance', prevPerf)
    globalThis.setInterval = prevSetInterval
    globalThis.clearInterval = prevClearInterval
  })
  const readyDrops: unknown[] = []
  let ticks = 0
  const tracker = createPromoteTracker(d => readyDrops.push(d), () => ticks++)
  const s0 = tracker.update(zBefore)
  assert.equal(s0?.ready, false)
  now += 325
  intervalFn?.()
  assert.ok((tracker.snapshot()?.progress ?? 0) >= 0.49)
  now += 400
  intervalFn?.()
  assert.equal(readyDrops.length, 1)
  assert.equal(tracker.snapshot()?.ready, true)
  assert.ok(ticks >= 2)
  assert.ok(clearedIntervals >= 1)

  // resolveDragMove returns promote drop once ready, and delegates card/adaptive drops otherwise.
  const movedReady = resolveDragMove(scene, graph, gesture, { x: col0.left - 8, y: nT1.y + 4 }, null,
    { x: col0.left - 8, y: nT1.y + 4 }, coords, 1, nodes, undefined, tracker)
  assert.equal(movedReady.promote?.ready, true)
  assert.deepEqual(movedReady.drop, zBefore?.drop)
  tracker.clear()
  const movedCard = resolveDragMove(scene, graph, gesture, { x: nT2.x + 10, y: nT2.y + 10 },
    fakeCard('t2', nT2.x, nT2.y, nT2.width, nT2.height), { x: nT2.x + 10, y: nT2.y + 10 }, coords, 1, nodes, undefined, tracker)
  assert.ok(movedCard.drop?.key === 't2')
  const movedCanvas = resolveDragMove(scene, graph, gesture, { x: nC1.x + 40, y: nC1.y + nC1.height + 2 },
    null, { x: nC1.x + 40, y: nC1.y + nC1.height + 2 }, coords, 1, nodes, undefined, tracker)
  assert.equal(movedCanvas.drop?.key, 't3')

  // paintDragPreview exercises promote (in-progress + ready), child with children, before/after with parent, and project fallback.
  const ops: string[] = []
  const richCtx = {
    strokeStyle: '', fillStyle: '', lineWidth: 0, globalAlpha: 1, font: '', textBaseline: '',
    save() { ops.push('save') }, restore() { ops.push('restore') },
    setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    roundRect() { ops.push('roundRect') }, fillRect() { ops.push('fillRect') },
    bezierCurveTo() { ops.push('curve') }, stroke() { ops.push('stroke') },
    arc() {}, fill() {}, measureText: (s: string) => ({ width: s.length * 7 }),
    fillText(s: string) { ops.push('text:' + s) },
  } as unknown as CanvasRenderingContext2D
  paintDragPreview(richCtx, scene, 't5', { x: 20, y: 80 }, undefined, coords, { ...zBefore!, progress: 0.4, ready: false })
  paintDragPreview(richCtx, scene, 't5', { x: 20, y: 80 }, zBefore!.drop, coords, { ...zBefore!, progress: 1, ready: true })
  paintDragPreview(richCtx, scene, 't5', { x: 300, y: 100 }, { key: 't1', intent: 'child' }, coords)
  paintDragPreview(richCtx, scene, 't5', { x: 300, y: 120 }, { key: 't4', intent: 'before' }, coords)
  paintDragPreview(richCtx, scene, 't5', { x: 300, y: 140 }, { key: 't4', intent: 'after' }, coords)
  paintDragPreview(richCtx, scene, 't5', { x: 100, y: 40 }, { key: 'p1', intent: 'child' }, coords)
  assert.ok(ops.includes('fillRect'))
  assert.ok(ops.includes('roundRect'))
  assert.ok(ops.some(op => op.includes('松手独立为主主题')))

  // Dark theme drag previews apply dark-mode palette colors across promote, child, before/after, and free paths.
  const darkFills: string[] = []
  const darkStrokes: string[] = []
  const darkCtx = {
    strokeStyle: '', fillStyle: '', lineWidth: 0, globalAlpha: 1, font: '', textBaseline: '',
    save() {}, restore() {}, setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    roundRect() {}, fillRect() {}, bezierCurveTo() {}, arc() {},
    stroke() { darkStrokes.push(String(this.strokeStyle)) },
    fill() { darkFills.push(String(this.fillStyle)) },
    measureText: (s: string) => ({ width: s.length * 7 }),
    fillText() {},
  } as unknown as CanvasRenderingContext2D
  paintDragPreview(darkCtx, scene, 't5', { x: 20, y: 80 }, undefined, coords, { ...zBefore!, progress: 0.4, ready: false }, true)
  paintDragPreview(darkCtx, scene, 't5', { x: 20, y: 80 }, zBefore!.drop, coords, { ...zBefore!, progress: 1, ready: true }, true)
  paintDragPreview(darkCtx, scene, 't5', { x: 300, y: 100 }, { key: 't1', intent: 'child' }, coords, undefined, true)
  paintDragPreview(darkCtx, scene, 't5', { x: 300, y: 120 }, { key: 't4', intent: 'before' }, coords, undefined, true)
  paintDragPreview(darkCtx, scene, 't5', { x: 100, y: 40 }, undefined, coords, undefined, true)
  assert.ok(darkStrokes.includes('#7aa2e3'))
  assert.ok(darkFills.includes('#1f395e'))
  assert.ok(darkFills.includes('rgba(29, 34, 45, 0.94)'))

  // Large sibling/root lists compute bottom bounds without Math.max(...spread) stack overflow.
  const manyTasks = Array.from({ length: 1200 }, (_, i) => ({
    id: i + 1, projectId: 1, parentId: 0, position: (i + 1) * 10, title: `根${i + 1}`,
    status: 'todo' as const, owner: '', version: 1, dependsOn: [],
  }))
  const bigScene = layoutOutline(outline([project], manyTasks), new Set())
  const bigCol0 = bigScene.columns[0]
  const bigLast = bigScene.nodes.get('t1200')!
  const bigZone = rootPromoteZone(bigScene, { x: bigCol0.left - 8, y: bigLast.y + bigLast.height + 20 }, new Set(['t1']), coords, () => true)
  assert.equal(bigZone?.drop.key, 't1200')
  assert.equal(bigZone?.drop.intent, 'after')

  // hideNativeDragImage creates a 1x1 canvas and swallows synthetic errors.
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { value: { createElement: () => ({ width: 0, height: 0 }) }, configurable: true })
  context.after(() => {
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  let dragImages = 0
  hideNativeDragImage({ setDragImage() { dragImages++ } } as unknown as DataTransfer)
  hideNativeDragImage({ setDragImage() { throw new Error('synthetic') } } as unknown as DataTransfer)
  hideNativeDragImage({} as unknown as DataTransfer)
  assert.equal(dragImages, 1)

  // startCardResize tracks x/y pointer drags and commits or cancels cleanly.
  const listeners = new Map<string, (e: PointerEvent) => void>()
  const handle = { addEventListener: (name: string, fn: (e: PointerEvent) => void) => listeners.set(name, fn) } as unknown as HTMLElement
  const resized: number[] = []
  const done: [boolean, number][] = []
  startCardResize({ pointerId: 1, clientX: 100, clientY: 50 } as PointerEvent, handle, 'x', 176, () => 1, v => Math.round(v),
    s => resized.push(s), (commit, s) => done.push([commit, s]))
  listeners.get('pointermove')?.({ pointerId: 2, clientX: 999 } as PointerEvent)
  listeners.get('pointermove')?.({ pointerId: 1, clientX: 120 } as PointerEvent)
  listeners.get('pointerup')?.({ pointerId: 1, clientX: 130, stopPropagation() {} } as PointerEvent)
  assert.deepEqual(resized, [196, 206])
  assert.deepEqual(done, [[true, 206]])
  startCardResize({ pointerId: 3, clientX: 0, clientY: 40 } as PointerEvent, handle, 'y', 62, () => 1, v => Math.round(v),
    s => resized.push(s), (commit, s) => done.push([commit, s]))
  listeners.get('pointermove')?.({ pointerId: 3, clientY: 60 } as PointerEvent)
  listeners.get('pointercancel')?.({ pointerId: 3, clientY: 70 } as PointerEvent)
  assert.deepEqual(done.at(-1), [false, 82])

  // beginCardResize commits null when returning to default, or new size when changed.
  const committed: (number | null)[] = []
  let cleared = 0
  let current = true
  beginCardResize({ pointerId: 4, clientX: 0, clientY: 0 } as PointerEvent, handle, 'x', 176, 176, () => 1, v => Math.round(v),
    () => false, () => {}, v => committed.push(v), () => cleared++)
  assert.equal(cleared, 0)
  beginCardResize({ pointerId: 4, clientX: 100, clientY: 0 } as PointerEvent, handle, 'x', 180, 176, () => 1, v => Math.round(v),
    () => current, s => resized.push(s), v => committed.push(v), () => cleared++)
  listeners.get('pointermove')?.({ pointerId: 4, clientX: 96 } as PointerEvent)
  listeners.get('pointerup')?.({ pointerId: 4, clientX: 96, stopPropagation() {} } as PointerEvent)
  assert.deepEqual(committed, [null])
  assert.equal(cleared, 1)
  beginCardResize({ pointerId: 5, clientX: 100, clientY: 0 } as PointerEvent, handle, 'x', 176, 176, () => 1, v => Math.round(v),
    () => current, s => resized.push(s), v => committed.push(v), () => cleared++)
  listeners.get('pointerup')?.({ pointerId: 5, clientX: 120, stopPropagation() {} } as PointerEvent)
  assert.deepEqual(committed, [null, 196])
  current = false
})

test('createMindDragController orchestrates dragover, folded auto-expand, leave, refresh, and drop', async context => {
  const prevElem = Object.getOwnPropertyDescriptor(globalThis, 'Element')
  const prevNode = Object.getOwnPropertyDescriptor(globalThis, 'Node')
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const prevTimeout = globalThis.setTimeout
  const prevClearTimeout = globalThis.clearTimeout

  class FakeNode {
    children: FakeNode[] = []
    contains(target: unknown): boolean { return target === this || this.children.some(c => c.contains(target)) }
  }
  class FakeElement extends FakeNode {
    dataset: Record<string, string> = {}
    rect = { left: 0, top: 0, width: 176, height: 62 }
    closestResult: FakeElement | null = null
    closest() { return this.closestResult }
    getBoundingClientRect() { return this.rect }
  }
  let elAtPoint: FakeElement | null = null
  const view = new FakeElement()
  const card = new FakeElement()
  card.dataset.mindKey = 't1'
  card.closestResult = card
  view.children.push(card)

  const timers: (() => void)[] = []
  globalThis.setTimeout = ((fn: () => void) => { timers.push(fn); return timers.length as unknown as ReturnType<typeof setTimeout> }) as typeof setTimeout
  globalThis.clearTimeout = (() => {}) as typeof clearTimeout
  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true })
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true })
  Object.defineProperty(globalThis, 'document', { value: { elementFromPoint: () => elAtPoint }, configurable: true })
  Object.assign(view, { ownerDocument: { elementFromPoint: () => elAtPoint } })
  context.after(() => {
    if (prevElem) Object.defineProperty(globalThis, 'Element', prevElem); else Reflect.deleteProperty(globalThis, 'Element')
    if (prevNode) Object.defineProperty(globalThis, 'Node', prevNode); else Reflect.deleteProperty(globalThis, 'Node')
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc); else Reflect.deleteProperty(globalThis, 'document')
    globalThis.setTimeout = prevTimeout
    globalThis.clearTimeout = prevClearTimeout
  })

  const project = { id: 1, name: '旅行', color: 'blue' as const, version: 1 }
  const t1 = { id: 1, projectId: 1, parentId: 0, position: 100, title: '主一', status: 'todo' as const, owner: '', version: 1, dependsOn: [] }
  const c1 = { id: 3, projectId: 1, parentId: 1, position: 100, title: '子一', status: 'todo' as const, owner: '', version: 1, dependsOn: [] }
  const t2 = { id: 2, projectId: 1, parentId: 0, position: 200, title: '主二', status: 'todo' as const, owner: '', version: 1, dependsOn: [] }
  const graph = outline([project], [t1, c1, t2])
  // Fold t1 so dragging over t1 triggers auto-expand timer.
  const scene = layoutOutline(graph, new Set(['t1']))
  const nT1 = scene.nodes.get('t1')!
  card.rect = { left: nT1.x, top: nT1.y, width: nT1.width, height: nT1.height }

  let dragged: { source: string; branches: typeof t2[]; keys: Set<string> } | undefined
  let drop: { key: string; intent: 'before' | 'after' | 'child' } | undefined
  let dragPoint: { x: number; y: number } | undefined
  let promote: ReturnType<typeof createPromoteTracker>['snapshot'] extends () => infer R ? R : never
  const opened: string[] = []
  let clearedOpened = 0
  const moves: unknown[] = []
  let schedules = 0

  const ctrl = createMindDragController({
    scene: () => scene, base: () => graph, viewport: () => view as unknown as HTMLElement,
    visible: () => [...scene.nodes.values()], faded: () => new Map([['t1', 1]]), poses: () => new Map(),
    zoom: () => 1, pointAt: (x, y) => ({ x, y }), coordinates: n => ({ x: n.x, y: n.y }),
    movingLinks: l => l, schedule: () => { schedules++ },
    getDragged: () => dragged, setDragged: v => { dragged = v },
    getDrop: () => drop, setDropState: v => { drop = v },
    getDragPoint: () => dragPoint, setDragPoint: v => { dragPoint = v },
    getPromote: () => promote, setPromote: v => { promote = v },
    addOpenedForDrag: k => opened.push(k), clearOpenedForDrag: () => { clearedOpened++ },
    move: async (task, target, branches) => { moves.push({ task: task.id, target, count: branches.length }) },
  })

  // No-op when nothing is dragged.
  ctrl.handle({ type: 'dragover', clientX: 0, clientY: 0 } as DragEvent)
  ctrl.leave({ relatedTarget: null } as DragEvent)
  ctrl.stop()

  // Dragging t2 over folded t1 middle sets child drop and schedules auto-expand.
  dragged = { source: 't2', branches: [t2], keys: new Set(['t2']) }
  const dt = { dropEffect: 'none' }
  ctrl.handle({
    type: 'dragover', clientX: nT1.x + nT1.width * 0.7, clientY: nT1.y + nT1.height / 2,
    target: card, dataTransfer: dt, preventDefault() {},
  } as unknown as DragEvent)
  assert.deepEqual(drop, { key: 't1', intent: 'child' })
  assert.equal(dt.dropEffect, 'move')
  timers.at(-1)?.()
  assert.deepEqual(opened, ['t1'])

  // Refresh with stale point is ignored; refresh outside viewport clears preview; refresh inside restores drop.
  ctrl.refresh({ x: -1, y: -1 })
  elAtPoint = card
  ctrl.refresh(dragPoint!)
  assert.equal(drop?.key, 't1')
  const outside = new FakeElement()
  elAtPoint = outside
  ctrl.refresh(dragPoint!)
  assert.equal(drop, undefined)

  // Leaving card within viewport clears drop; leaving viewport clears preview.
  ctrl.handle({
    type: 'dragover', clientX: nT1.x + nT1.width * 0.7, clientY: nT1.y + nT1.height / 2,
    target: card, dataTransfer: dt, preventDefault() {},
  } as unknown as DragEvent)
  ctrl.leave({ target: card, relatedTarget: view, clientX: 0, clientY: 0 } as unknown as DragEvent)
  assert.equal(drop, undefined)
  ctrl.leave({ target: card, relatedTarget: outside, clientX: 0, clientY: 0 } as unknown as DragEvent)
  assert.equal(dragPoint, undefined)

  // Dropping onto t1 commits move and clears openedForDrag after promise settles.
  ctrl.handle({
    type: 'drop', clientX: nT1.x + nT1.width * 0.7, clientY: nT1.y + nT1.height / 2,
    target: card, dataTransfer: dt, preventDefault() {},
  } as unknown as DragEvent)
  await Promise.resolve()
  assert.equal(moves.length, 1)
  assert.equal(dragged, undefined)
  assert.ok(clearedOpened >= 1)

  // Dropping with promote ready uses promote.drop.
  dragged = { source: 't3', branches: [c1], keys: new Set(['t3']) }
  promote = { progress: 1, ready: true, slot: { x: 0, y: 0, width: 100, height: 12 }, drop: { key: 't1', intent: 'before' }, projectId: 1 }
  ctrl.handle({ type: 'drop', clientX: 0, clientY: 0, target: view, preventDefault() {} } as unknown as DragEvent)
  await Promise.resolve()
  assert.equal(moves.length, 2)
  assert.equal(schedules >= 0, true)
  ctrl.dispose()

  // createMindDragFromRefs wires Vue-style refs cleanly into createMindDragController.
  const draggedRef = { value: { source: 't2', branches: [t2], keys: new Set(['t2']) } as typeof dragged }
  const dropRef = { value: undefined as typeof drop }
  const pointRef = { value: undefined as typeof dragPoint }
  const promoteRef = { value: undefined as typeof promote }
  const openedRef = { value: undefined as Set<string> | undefined }
  const refCtrl = createMindDragFromRefs(
    { value: scene }, { value: graph }, { value: view as unknown as HTMLElement },
    { value: [...scene.nodes.values()] }, { value: new Map([['t1', 1]]) }, { value: new Map() }, { value: 1 },
    { pointAt: (x, y) => ({ x, y }), coordinates: n => ({ x: n.x, y: n.y }), movingLinks: l => l, schedule: () => { schedules++ } },
    draggedRef, dropRef, pointRef, promoteRef, openedRef,
    async (task, target, branches) => { moves.push({ task: task.id, target, count: branches.length }) },
  )
  refCtrl.handle({
    type: 'dragover', clientX: nT1.x + nT1.width * 0.7, clientY: nT1.y + nT1.height / 2,
    target: card, dataTransfer: { dropEffect: 'none' }, preventDefault() {},
  } as unknown as DragEvent)
  assert.deepEqual(dropRef.value, { key: 't1', intent: 'child' })
  timers.at(-1)?.()
  assert.ok(openedRef.value?.has('t1'))
  refCtrl.handle({
    type: 'drop', clientX: nT1.x + nT1.width * 0.7, clientY: nT1.y + nT1.height / 2,
    target: card, dataTransfer: { dropEffect: 'none' }, preventDefault() {},
  } as unknown as DragEvent)
  await Promise.resolve()
  assert.equal(draggedRef.value, undefined)
  assert.equal(openedRef.value, undefined)
  assert.equal(promoteRef.value, undefined)
  refCtrl.dispose()

  const vp = viewport() as unknown as HTMLElement
  assert.equal(canvasPointAt(undefined, { x: 0, y: 0 }, 1, 10, 10), undefined)
  assert.equal(canvasPointAt(vp, { x: 0, y: 0 }, 1, -5, 10), undefined)
  assert.deepEqual(canvasPointAt(vp, { x: 20, y: 10 }, 2, 140, 70), { x: 10, y: 10 })
  resetDragPan()
  stepDragPan(vp, { x: 110, y: 50 }, 0)
  resetDragPan()
  const noopCtx = new Proxy({}, { get: () => () => {} }) as unknown as CanvasRenderingContext2D
  paintDragAt(noopCtx, vp, { x: 0, y: 0 }, 1, scene, 't2', { point: { x: 150, y: 80 } }, n => ({ x: n.x, y: n.y }), false)
})

test('readDragPalette resolves semantic CSS custom properties when getComputedStyle is available', async context => {
  const { readDragPalette } = await import('../web/src/canvasDrop.ts')
  const prevGetComputedStyle = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle')
  const tokens: Record<string, string> = {
    '--ui-brand': '#324e78',
    '--ui-brand-strong': '#283f62',
    '--ui-drop-line': '#5c80b8',
    '--ui-drop-border': '#7796c9',
    '--ui-selection': '#d9e7fc',
    '--ui-paper': '#ffffff',
    '--ui-ink': '#232a2e',
    '--ui-muted': '#5c6870',
    '--ui-font': 'Inter, sans-serif',
  }
  Object.defineProperty(globalThis, 'getComputedStyle', {
    configurable: true,
    value: () => ({ getPropertyValue: (name: string) => tokens[name] ?? '' }),
  })
  context.after(() => {
    if (prevGetComputedStyle) Object.defineProperty(globalThis, 'getComputedStyle', prevGetComputedStyle)
    else Reflect.deleteProperty(globalThis, 'getComputedStyle')
  })
  const palette = readDragPalette({} as Element, false)
  assert.equal(palette.accent, '#5c80b8')
  assert.equal(palette.badgeReadyBg, '#d9e7fc')
  assert.equal(palette.badgeReadyStroke, '#324e78')
  assert.equal(palette.badgeBg, 'rgba(255, 255, 255, 0.94)')
  assert.equal(palette.font, 'Inter, sans-serif')
})
