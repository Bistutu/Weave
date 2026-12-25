import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { test } from 'node:test'
import { hitTestLodNode, lodZoomThreshold, paintLodNodes, paintLodOverlay } from '../web/src/canvasLod.ts'
import type { LodPalette } from '../web/src/canvasLod.ts'
import { layoutFlexTree } from '../web/src/flextree.ts'
import type { FlexTreeInput } from '../web/src/flextree.ts'
import { indexTasks } from '../web/src/model.ts'
import type { Project, Status, Task } from '../web/src/model.ts'
import { layoutOutline, outline, rowGap, topicKey } from '../web/src/outline.ts'

function generateTreeTasks(total = 5000): { projects: Project[]; tasks: Task[] } {
  const projects: Project[] = Array.from({ length: 5 }, (_, i) => ({
    id: i + 1,
    name: `性能项目 ${i + 1}`,
    color: i % 2 === 0 ? 'blue' : 'violet',
    version: 1,
    position: (i + 1) * 100,
  }))
  const statuses: Status[] = ['todo', 'doing', 'waiting', 'review', 'done']
  const tasks: Task[] = []
  let id = 1
  const perProject = Math.floor(total / projects.length)
  for (const project of projects) {
    const startId = id
    for (let i = 0; i < perProject; i++) {
      // Deterministic 4-level branching factor (roots -> mid -> sub -> leaf)
      const parentId = i < 10 ? 0 : startId + Math.floor((i - 10) / 4)
      const dependsOn = i >= 10 && i % 5 === 0 ? [parentId] : []
      tasks.push({
        id,
        projectId: project.id,
        parentId,
        position: (i + 1) * 10,
        title: `任务 ${project.id}.${i + 1}`,
        owner: i % 3 === 0 ? 'Weave' : '',
        status: statuses[i % statuses.length],
        dependsOn,
        version: 1,
      })
      id++
    }
  }
  return { projects, tasks }
}

function buildFlexInputs(tasks: readonly Task[]): FlexTreeInput[] {
  const byParent = new Map<number, Task[]>()
  for (const task of tasks) {
    const list = byParent.get(task.parentId)
    if (list) list.push(task)
    else byParent.set(task.parentId, [task])
  }
  const wrap = (task: Task): FlexTreeInput => ({
    key: topicKey(task.id),
    height: task.id % 4 === 0 ? 84 : 64,
    children: (byParent.get(task.id) ?? []).map(wrap),
  })
  return (byParent.get(0) ?? []).map(wrap)
}

test('5,000-task flextree layout finishes within budget with zero overlaps', () => {
  const { projects, tasks } = generateTreeTasks(5000)
  assert.equal(tasks.length, 5000)
  const roots = buildFlexInputs(tasks)

  // Warm up V8 JIT before measuring; take best of 3 runs to filter transient GC pauses.
  layoutFlexTree(roots, rowGap, 83)
  layoutFlexTree(roots, rowGap, 83)

  let placed!: Map<string, number>
  let bestMs = Infinity
  for (let run = 0; run < 3; run++) {
    const start = performance.now()
    placed = layoutFlexTree(roots, rowGap, 83)
    const elapsed = performance.now() - start
    if (elapsed < bestMs) bestMs = elapsed
  }

  const budgetMs = process.env.CI ? 120 : 25
  assert.equal(placed.size, 5000)
  assert.ok(bestMs < budgetMs, `expected flextree 5,000-task layout < ${budgetMs}ms, got ${bestMs.toFixed(2)}ms`)

  // Verify zero vertical overlaps inside every depth column via full outline layout.
  const graph = outline(projects, tasks)
  const scene = layoutOutline(graph, new Set(), {
    mindAlign: 'compact',
    flextree: layoutFlexTree,
    index: indexTasks(tasks),
  })
  for (const column of scene.columns) {
    for (let i = 1; i < column.nodes.length; i++) {
      const prev = column.nodes[i - 1]
      const next = column.nodes[i]
      assert.ok(
        next.y >= prev.y + prev.height + rowGap - 1,
        `overlap in column ${column.rank}: ${prev.topic.key} (${prev.y}+${prev.height}) vs ${next.topic.key} (${next.y})`,
      )
    }
  }
})

test('5,000-task outline + canvasLod at zoom=0.25 uses placeholder bars and zoom=0.45 draws readable text', () => {
  const { projects, tasks } = generateTreeTasks(5000)
  const idx = indexTasks(tasks)
  const graph = outline(projects, tasks)
  const scene = layoutOutline(graph, new Set(), {
    mindAlign: 'compact',
    flextree: layoutFlexTree,
    index: idx,
  })

  const zoom = 0.25
  const lodActive = zoom < lodZoomThreshold
  assert.equal(lodActive, true)
  const domCardCount = lodActive ? 0 : scene.nodes.size
  assert.equal(domCardCount, 0)

  const prevPath2D = globalThis.Path2D
  class StubPath2D {
    ops = 0
    moveTo() { this.ops++ }
    arcTo() { this.ops++ }
    closePath() { this.ops++ }
  }
  globalThis.Path2D = StubPath2D as unknown as typeof Path2D
  try {
    let fills = 0
    let strokes = 0
    let rects = 0
    let strokeRects = 0
    let texts = 0
    const ctx = {
      font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1,
      textBaseline: '', textAlign: '',
      save() {},
      restore() {},
      fill() { fills++ },
      stroke() { strokes++ },
      fillRect() { rects++ },
      strokeRect() { strokeRects++ },
      fillText() { texts++ },
    } as unknown as CanvasRenderingContext2D

    const palette: LodPalette = {
      surface: { todo: '#f4f5f6', doing: '#e8f2fd', waiting: '#fdf8ee', review: '#f6f3fb', done: '#eef8f1', blocked: '#fdf2f0' },
      accent: { todo: '#606972', doing: '#1d63b8', waiting: '#9a6718', review: '#67509d', done: '#26744c', blocked: '#b54333' },
      contextSurface: '#fafafa', contextInk: '#888', ink: '#232a2e', doneTitle: '#315641',
      muted: '#5c6870', line: '#e3e8e8', brand: '#324e78', selection: '#e8effa', font: 'system-ui',
    }

    const viewportBox = { x: 0, y: 0, width: 1600, height: 1200 }
    paintLodNodes(ctx, scene, viewportBox, idx, palette, {
      zoom,
      density: 2,
      cardFontSize: 14,
      activeKey: topicKey(1),
      tracedNodes: new Set([topicKey(2)]),
    })

    assert.ok(fills > 0, 'LOD at zoom=0.25 should paint rounded card fills')
    assert.equal(strokes, 0, 'LOD at zoom=0.25 skips hairline base borders on tiny sub-threshold cards')
    assert.ok(rects > 0, 'LOD at zoom=0.25 paints status stripes and placeholder text bars')
    assert.equal(texts, 0, 'LOD at zoom=0.25 (3.5px < 6px) renders placeholder bars instead of illegible fillText')
    assert.ok(fills < 500, `LOD viewport culling should paint only visible slice, painted ${fills}`)

    // At zoom=0.45 with 14px font (6.3px >= 6px), readable labels and card borders render cleanly.
    fills = strokes = rects = strokeRects = texts = 0
    paintLodNodes(ctx, scene, viewportBox, idx, palette, {
      zoom: 0.45,
      density: 2,
      cardFontSize: 14,
    })
    assert.ok(fills > 0 && strokes > 0 && texts > 0, 'LOD at zoom=0.45 (6.3px >= 6px) renders borders and readable labels')

    // Below 1.5px screen corner radius (zoom=0.12 => 0.96px), cards switch to fast fillRect with zero Path2D fills.
    fills = strokes = rects = strokeRects = texts = 0
    paintLodNodes(ctx, scene, viewportBox, idx, palette, {
      zoom: 0.12,
      density: 1,
      cardFontSize: 14,
    })
    assert.equal(fills, 0, 'LOD below 1.5px screen corner radius should use fillRect instead of Path2D')
    assert.ok(rects > 0)

    // O(1) overlay selection ring paints only active/traced nodes without touching base cards.
    const sampleNode = scene.nodes.get(topicKey(1))!
    fills = strokes = rects = strokeRects = texts = 0
    paintLodOverlay(ctx, scene, { x: sampleNode.x - 100, y: sampleNode.y - 100, width: 600, height: 400 }, idx, palette, {
      zoom,
      density: 2,
      activeKey: sampleNode.topic.key,
      tracedNodes: new Set([topicKey(2)]),
    })
    assert.equal(fills, 1, 'paintLodOverlay fills only the active selection tint')
    assert.ok(strokes >= 1 && strokes <= 2, 'paintLodOverlay strokes only active/traced nodes')

    const hit = hitTestLodNode(scene, { x: sampleNode.x + 12, y: sampleNode.y + 12 })
    assert.equal(hit?.topic.key, sampleNode.topic.key)
  } finally {
    globalThis.Path2D = prevPath2D
  }
})

test('10,000-node zoomed-out canvasLod paint stays fast with zero fillText and minimal state changes', () => {
  const { projects, tasks } = generateTreeTasks(10_000)
  const idx = indexTasks(tasks)
  const scene = layoutOutline(outline(projects, tasks), new Set(), { index: idx })
  const prevPath2D = globalThis.Path2D
  class FastPath2D { moveTo() {} arcTo() {} closePath() {} }
  globalThis.Path2D = FastPath2D as unknown as typeof Path2D
  try {
    let alphaSets = 0
    let texts = 0
    let fillRects = 0
    const ctx = {
      font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textBaseline: '', textAlign: '',
      _alpha: 1,
      get globalAlpha() { return this._alpha },
      set globalAlpha(v: number) { alphaSets++; this._alpha = v },
      save() {}, restore() {}, fill() {}, stroke() {},
      fillRect() { fillRects++ }, strokeRect() {}, fillText() { texts++ },
    } as unknown as CanvasRenderingContext2D
    const palette: LodPalette = {
      surface: { todo: '#f4f5f6', doing: '#e8f2fd', waiting: '#fdf8ee', review: '#f6f3fb', done: '#eef8f1', blocked: '#fdf2f0' },
      accent: { todo: '#606972', doing: '#1d63b8', waiting: '#9a6718', review: '#67509d', done: '#26744c', blocked: '#b54333' },
      contextSurface: '#fafafa', contextInk: '#888', ink: '#232a2e', doneTitle: '#315641',
      muted: '#5c6870', line: '#e3e8e8', brand: '#324e78', selection: '#e8effa', font: 'system-ui',
    }
    const wholeScene = { x: 0, y: 0, width: scene.width, height: scene.height }
    // Warm up JIT, then measure best of 3 runs to filter GC and coverage spikes.
    paintLodNodes(ctx, scene, wholeScene, idx, palette, { zoom: 0.25, density: 2, cardFontSize: 14 })
    let bestMs = Infinity
    for (let run = 0; run < 3; run++) {
      alphaSets = texts = fillRects = 0
      const start = performance.now()
      paintLodNodes(ctx, scene, wholeScene, idx, palette, { zoom: 0.25, density: 2, cardFontSize: 14 })
      const elapsedMs = performance.now() - start
      if (elapsedMs < bestMs) bestMs = elapsedMs
    }
    const coverageMode = process.execArgv.includes('--experimental-test-coverage')
    const budgetMs = process.env.CI || coverageMode ? 100 : 30
    assert.equal(texts, 0)
    assert.ok(fillRects >= 20_000, 'draws stripes and placeholder bars for all 10k nodes')
    assert.ok(alphaSets <= 4, `expected batched globalAlpha updates <= 4, got ${alphaSets}`)
    assert.ok(bestMs < budgetMs, `10k full-scene LOD paint took ${bestMs.toFixed(2)}ms (budget < ${budgetMs}ms)`)
  } finally {
    globalThis.Path2D = prevPath2D
  }
})
