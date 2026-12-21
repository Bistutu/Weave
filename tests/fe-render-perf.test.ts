import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolvePngExportSize, renderSceneToCanvas, renderSceneToSvg } from '../web/src/canvasExport.ts'
import type { CanvasExportContext, ExportPalette } from '../web/src/canvasExport.ts'
import { findNodesInMarquee } from '../web/src/canvasMarquee.ts'
import { cardTitleHeight } from '../web/src/cardWidths.ts'
import { breakDependencyCycles, dagreDependencyLayout, reduceLayerCrossings, sugiyamaRanks } from '../web/src/dagreLayout.ts'
import { findDependencyLinksBetween, hasDependencyLinks, hitTestDependencyEdge, isDependencyLink, linkBounds, pointToPolylineDistance } from '../web/src/edgeHitTest.ts'
import { layoutExtraMindScene } from '../web/src/extraLayouts.ts'
import { layoutFlexTree } from '../web/src/flextree.ts'
import { indexTasks } from '../web/src/model.ts'
import type { Project, Task } from '../web/src/model.ts'
import { layoutOutline, outline, topicKey } from '../web/src/outline.ts'
import type { FlowLink, MindNode } from '../web/src/outline.ts'
import { findSpatialNeighbor } from '../web/src/spatialNavigation.ts'
import type { SpatialDirection } from '../web/src/spatialNavigation.ts'
import { buildTimelineDays, diffIsoDays, epochDayToIsoDate, isoDateToEpochDay, projectTimelineTasks, shiftIsoDate } from '../web/src/timelineLayout.ts'

const palette: ExportPalette = {
  paper: '#fff', ink: '#111', muted: '#666', line: '#ccc', brand: '#336', font: 'system-ui',
  cards: {
    todo: { bg: '#fff', ink: '#333' }, doing: { bg: '#eef', ink: '#03c' },
    waiting: { bg: '#ffe', ink: '#960' }, review: { bg: '#fef', ink: '#639' },
    done: { bg: '#efe', ink: '#063' }, blocked: { bg: '#fee', ink: '#900' },
  },
  links: { hierarchy: '#aaa', resolved: '#486', pending: '#b64' },
}

function makeTask(id: number, projectId = 1, parentId = 0, extra: Partial<Task> = {}): Task {
  return { id, projectId, parentId, position: id * 10, title: `Task ${id}`, owner: '', status: 'todo', dependsOn: [], version: 1, ...extra }
}

function bruteForceCrossings(left: readonly MindNode[], right: readonly MindNode[], adj: ReadonlyMap<string, readonly string[]>) {
  const pos = new Map<string, number>()
  right.forEach((n, i) => pos.set(n.topic.key, i))
  const targets: number[] = []
  for (const node of left) {
    const conn = adj.get(node.topic.key)
    if (!conn?.length) continue
    const idx = conn.map(k => pos.get(k)).filter((p): p is number => p !== undefined).sort((a, b) => a - b)
    for (const p of idx) targets.push(p)
  }
  let c = 0
  for (let i = 0; i < targets.length; i++) for (let j = i + 1; j < targets.length; j++) if (targets[i] > targets[j]) c++
  return c
}

function linearHitTest(links: readonly FlowLink[], point: { x: number; y: number }, tolerance: number) {
  let best: { link: FlowLink; distance: number } | undefined
  for (const link of links) {
    if (!isDependencyLink(link) || link.points.length < 2) continue
    const b = linkBounds(link.points)
    if (point.x < b.minX - tolerance || point.x > b.maxX + tolerance || point.y < b.minY - tolerance || point.y > b.maxY + tolerance) continue
    const d = pointToPolylineDistance(point, link.points)
    if (d <= tolerance && (!best || d < best.distance)) best = { link, distance: d }
  }
  return best
}

test('iterative flextree, extraLayouts, and dagre breakDependencyCycles handle depth 12,000 without stack overflow', () => {
  const depth = 12_000
  const projects: Project[] = [{ id: 1, name: 'Deep', color: 'blue', version: 1, position: 100 }]
  const tasks: Task[] = Array.from({ length: depth }, (_, i) =>
    makeTask(i + 1, 1, i, { dependsOn: i ? [i] : [] }))
  const idx = indexTasks(tasks)
  const graph = outline(projects, tasks)

  const flex = layoutOutline(graph, new Set(), { index: idx, mindAlign: 'compact', flextree: layoutFlexTree })
  assert.equal(flex.nodes.get(topicKey(depth))?.rank, depth - 1)

  const two = layoutOutline(graph, new Set(), { index: idx, mindLayout: 'two-sided', extraLayout: layoutExtraMindScene })
  assert.ok(two.nodes.has(topicKey(depth)))

  const org = layoutOutline(graph, new Set(), { index: idx, mindLayout: 'org-chart', extraLayout: layoutExtraMindScene })
  assert.ok(org.nodes.has(topicKey(depth)))

  const dag = breakDependencyCycles(idx)
  assert.equal(dag.edges.size, depth - 1)
})

test('dagre Fenwick crossing reduction and Set cycle-breaking match reference semantics', () => {
  // Cycle breaking: duplicates + self-loop + 3-cycle
  const tasks: Task[] = [
    makeTask(1, 1, 0, { dependsOn: [1, 3, 3] }),
    makeTask(2, 1, 0, { dependsOn: [1, 1] }),
    makeTask(3, 1, 0, { dependsOn: [2] }),
    makeTask(4, 1, 0, { dependsOn: [1, 2] }),
  ]
  const idx = indexTasks(tasks)
  const acyclic = breakDependencyCycles(idx)
  // Verify no self-loops or duplicate edges
  for (const [from, tos] of acyclic.edges) {
    assert.equal(tos.includes(from), false)
    assert.equal(new Set(tos).size, tos.length)
  }
  // sugiyamaRanks caches across non-deps updates sharing index.dependents + depsRev
  const r1 = sugiyamaRanks(idx)
  const r2 = sugiyamaRanks({ ...idx, tasks: new Map(idx.tasks) })
  assert.equal(r1, r2)
  const r3 = sugiyamaRanks({ ...idx, depsRev: (idx.depsRev ?? 0) + 1 })
  assert.notEqual(r3, r1)

  // Random 2-layer crossing reduction matches brute-force crossing count monotonicity
  const left: MindNode[] = Array.from({ length: 40 }, (_, i) => ({
    topic: { key: `t${i + 1}`, title: `L${i}`, projectId: 1, children: [], context: false },
    layer: 1, step: i + 1, siblings: 40, children: [], rank: 0, row: i, x: 0, y: i * 80, width: 100, height: 40,
  }))
  const right: MindNode[] = Array.from({ length: 40 }, (_, i) => ({
    topic: { key: `t${i + 41}`, title: `R${i}`, projectId: 1, children: [], context: false },
    layer: 2, step: i + 1, siblings: 40, children: [], rank: 1, row: i, x: 200, y: i * 80, width: 100, height: 40,
  }))
  const fAdj = new Map<string, string[]>()
  const bAdj = new Map<string, string[]>()
  let seed = 42
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000 }
  for (const l of left) {
    for (const r of right) {
      if (rand() < 0.08) {
        ;(fAdj.get(l.topic.key) ?? fAdj.set(l.topic.key, []).get(l.topic.key)!).push(r.topic.key)
        ;(bAdj.get(r.topic.key) ?? bAdj.set(r.topic.key, []).get(r.topic.key)!).push(l.topic.key)
      }
    }
  }
  const initialCrossings = bruteForceCrossings(left, right, fAdj)
  const ordered = reduceLayerCrossings([left, right], fAdj, bAdj, 4)
  const finalCrossings = bruteForceCrossings(ordered[0], ordered[1], fAdj)
  assert.ok(finalCrossings <= initialCrossings, `expected ${finalCrossings} <= ${initialCrossings}`)

  // Full dagre layout places all nodes cleanly
  const dagTasks = Array.from({ length: 30 }, (_, i) =>
    makeTask(i + 1, 1, 0, { dependsOn: i >= 10 ? [((i * 3) % 10) + 1, ((i * 7) % 10) + 1] : [] }))
  const dagIdx = indexTasks(dagTasks)
  const scene = layoutOutline(outline([{ id: 1, name: 'G', color: 'blue', version: 1 }], dagTasks), new Set(), {
    layout: 'map', index: dagIdx, dependencies: dagreDependencyLayout,
  })
  assert.equal(scene.columns.length, 2)
})

test('edgeHitTest spatial grid matches linear scan across hits, misses, and long spanning links', () => {
  const projects: Project[] = [{ id: 1, name: 'P', color: 'blue', version: 1 }]
  const tasks = Array.from({ length: 200 }, (_, i) =>
    makeTask(i + 1, 1, 0, { dependsOn: i >= 20 ? [1, ((i * 5) % 20) + 1] : [] }))
  const idx = indexTasks(tasks)
  const scene = layoutOutline(outline(projects, tasks), new Set(), {
    layout: 'map', index: idx, dependencies: dagreDependencyLayout,
  })
  assert.equal(hasDependencyLinks(scene.links), true)
  const firstDep = scene.links.find(l => isDependencyLink(l))!
  assert.ok(findDependencyLinksBetween(scene.links, firstDep.from.topic.key, firstDep.to.topic.key).includes(firstDep))
  assert.equal(findDependencyLinksBetween(scene.links, 'missing', 'none').length, 0)

  const probes = [
    { x: -100, y: -100 },
    ...scene.links.slice(0, 60).map(l => ({ x: l.points[0].x + 12, y: l.points[0].y + 1 })),
    ...scene.links.slice(0, 60).map(l => ({ x: l.points[1].x, y: (l.points[1].y + (l.points[2]?.y ?? l.points[1].y)) / 2 })),
  ]
  for (const pt of probes) {
    const fast = hitTestDependencyEdge(scene.links, pt, 8)
    const ref = linearHitTest(scene.links, pt, 8)
    assert.equal(Boolean(fast), Boolean(ref))
    if (fast && ref) {
      assert.ok(Math.abs(fast.distance - ref.distance) < 1e-9)
      assert.equal(fast.link, ref.link)
    }
  }
})

test('cardTitleHeight cache preserves exact parity across config switches', () => {
  const samples = ['short', '任务 123 实现复杂渲染管线优化和虚拟滚动支持方案', 'alpha beta gamma delta epsilon', 'line1\nline2', 'WWWWWWWW WW']
  for (const [w, m, f, ml] of [[128, 64, 14, Infinity], [128, 64, 14, 3], [204, 62, 16, 3], [128, 64, 14, Infinity]] as const) {
    for (const s of samples) {
      const first = cardTitleHeight(s, w, m, f, ml)
      const second = cardTitleHeight(s, w, m, f, ml)
      assert.equal(second, first)
    }
  }
  assert.equal(cardTitleHeight('alpha beta gamma delta epsilon', 128, 64), 118)
  assert.equal(cardTitleHeight('alpha beta gamma delta epsilon', 128, 64, 14, 3), 100)
})

test('timelineLayout integer epoch day math matches UTC Date across leap years and boundaries', () => {
  const dates = ['2020-02-28', '2020-02-29', '2024-02-29', '2024-12-31', '2025-01-01', '2026-12-20', '2000-02-29', '1900-03-01']
  for (const iso of dates) {
    assert.equal(epochDayToIsoDate(isoDateToEpochDay(iso)), iso)
    const dt = new Date(iso + 'T00:00:00Z')
    for (const delta of [-366, -1, 0, 1, 14, 365]) {
      const expected = new Date(dt.getTime() + delta * 86_400_000).toISOString().slice(0, 10)
      assert.equal(shiftIsoDate(iso, delta), expected)
      assert.equal(diffIsoDays(iso, expected), delta)
    }
  }
  const days = buildTimelineDays('2024-02-27', 14, '2024-02-29')
  assert.equal(days[2].date, '2024-02-29')
  assert.equal(days[2].isToday, true)
  assert.equal(days[2].weekdayIndex, 4) // Thursday
  const tasks = [
    makeTask(1, 1, 0, { dueAt: '2024-02-20' }),
    makeTask(2, 1, 0, { deferUntil: '2024-02-28', dueAt: '2024-03-02' }),
    makeTask(3, 1, 0),
  ]
  const proj = projectTimelineTasks(tasks, indexTasks(tasks), '2024-02-27', 14, '2024-02-29')
  assert.equal(proj.overdue[0].overdueDays, 9)
  assert.equal(proj.bars.length, 1)
  assert.equal(proj.bars[0].startCol, 1)
  assert.equal(proj.bars[0].endCol, 4)
  assert.equal(proj.unscheduledCount, 1)
})

test('resolvePngExportSize guards against huge canvas allocations and batched SVG/Canvas export stays valid', () => {
  // Small scene keeps requested scale=2
  const small = resolvePngExportSize({ width: 800, height: 600 }, 2)
  assert.equal(small.scale, 2)
  assert.equal(small.clamped, false)

  // N=500 vertical height (42,430px) clamps safely under 16,384px limit
  const mid = resolvePngExportSize({ width: 800, height: 42_430 }, 2)
  assert.equal(mid.clamped, true)
  assert.ok(mid.width <= 16_384 && mid.height <= 16_384)
  assert.ok(mid.width * mid.height <= 64_000_000)

  // N=5000 height (413,680px) refuses flat raster allocation cleanly
  assert.throws(() => resolvePngExportSize({ width: 1324, height: 413_680 }, 2), /too large/i)

  const tasks = [makeTask(1), makeTask(2, 1, 1), makeTask(3, 1, 1, { dependsOn: [2] })]
  const idx = indexTasks(tasks)
  const scene = layoutOutline(outline([{ id: 1, name: 'P', color: 'blue', version: 1 }], tasks), new Set(), { index: idx })
  const svg = renderSceneToSvg(scene, idx, palette)
  // Batched into 1 <path> for hierarchy links (instead of 1 per link)
  assert.equal((svg.match(/<path /g) ?? []).length, 1)

  let strokes = 0
  let fills = 0
  const ctx = {
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textBaseline: 'alphabetic' as CanvasTextBaseline,
    save() {}, restore() {}, scale() {}, translate() {}, fillRect() {}, beginPath() {},
    moveTo() {}, lineTo() {}, arcTo() {}, quadraticCurveTo() {}, closePath() {},
    stroke() { strokes++ }, fill() { fills++ }, setLineDash() {}, fillText() {},
  } as CanvasExportContext
  renderSceneToCanvas(ctx, scene, idx, palette)
  // 1 link stroke + 3 card strokes = 4; 1 arrow fill + 3 card fills + 3 dot fills = 7
  assert.equal(strokes, 4)
  assert.equal(fills, 7)
})

test('findNodesInMarquee and findSpatialNeighbor match expected scene queries', () => {
  const projects: Project[] = [{ id: 1, name: 'P', color: 'blue', version: 1 }]
  const tasks = Array.from({ length: 120 }, (_, i) => makeTask(i + 1, 1, i < 5 ? 0 : Math.floor((i - 5) / 4) + 1))
  const idx = indexTasks(tasks)
  const scene = layoutOutline(outline(projects, tasks), new Set(), { index: idx })
  const box = { x: 0, y: 0, width: 1200, height: 600 }
  const marqueeHits = new Set(findNodesInMarquee(scene, box))
  for (const node of scene.nodes.values()) {
    if (!node.topic.task || node.progress || node.completed || !node.width || !node.height) continue
    const expected = node.x <= box.x + box.width && node.x + node.width >= box.x && node.y <= box.y + box.height && node.y + node.height >= box.y
    assert.equal(marqueeHits.has(node.topic.key), expected)
  }

  for (const dir of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'] as SpatialDirection[]) {
    const key = topicKey(10)
    const neighbor = findSpatialNeighbor(scene, key, dir)
    if (neighbor) assert.ok(scene.nodes.has(neighbor))
  }
})
