import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolvePngExportSize, renderSceneToCanvas, renderSceneToSvg } from '../web/src/canvasExport.ts'
import type { CanvasExportContext, ExportPalette } from '../web/src/canvasExport.ts'
import { findNodesInMarquee } from '../web/src/canvasMarquee.ts'
import { cardTitleHeight } from '../web/src/cardWidths.ts'
import { layoutExtraMindScene } from '../web/src/extraLayouts.ts'
import { layoutFlexTree } from '../web/src/flextree.ts'
import { indexTasks } from '../web/src/model.ts'
import type { Project, Task } from '../web/src/model.ts'
import { layoutOutline, outline, topicKey } from '../web/src/outline.ts'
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

test('iterative flextree and extraLayouts handle depth 12,000 without stack overflow', () => {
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
