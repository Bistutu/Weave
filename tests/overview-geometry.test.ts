import assert from 'node:assert/strict'
import { test } from 'node:test'
import { completedColumnKey, foldCompletedColumns } from '../web/src/completedColumns.ts'
import { indexTasks } from '../web/src/model.ts'
import type { Project, Task } from '../web/src/model.ts'
import { draftKey, layoutOutline, outline, topicKey } from '../web/src/outline.ts'
import { dependencyLayout, withOutlineDraft } from '../web/src/outlineProjections.ts'
import { overviewDragTop, overviewMarkAt, overviewRows, overviewSize, projectOverview } from '../web/src/overviewGeometry.ts'

const project = (id: number, color: Project['color'] = 'blue'): Project => ({ id, color, version: 1, name: '项目 ' + id })
const task = (id: number, projectId: number, parentId = 0): Task => ({
  id, projectId, parentId, position: id, version: 1, title: '任务 ' + id, status: 'todo', owner: '', dependsOn: [],
})
const origin = { x: 40, y: 20 }

test('keeps normal overview proportions and inverts the projected rows of short projects', () => {
  const { height } = overviewSize
  for (const headings of [[], [80], [80, 2_000, 8_000]]) {
    const row = overviewRows(10_000, headings)
    assert.ok(Math.abs(row.project(5_000) - height / 2) < 1e-8)
    assert.ok(Math.abs(row.world(height / 2) - 5_000) < 1e-8)
  }
  const row = overviewRows(10_000, [80, 150, 9_900])
  assert.equal(row.project(0), 0)
  assert.equal(row.project(10_000), height)
  assert.ok(row.project(150) > 4)
  assert.ok(height - row.project(9_900) > 4)
  const world = [-12, 0, 50, 150, 153, 500, 7000, 9900, 9995, 10000, 10012]
  const map = world.map(row.project)
  assert.ok(map.every((value, i) => i === 0 || value > map[i - 1]))
  world.forEach((value, i) => assert.ok(Math.abs(row.world(map[i]) - value) < 1e-8))
})

test('keeps the grab at the same fraction when the miniature viewport changes height', () => {
  const full = 380_000
  const visible = 680
  const minimum = 5
  const grip = .82
  const { project } = overviewRows(full, [80, 350, 379_640])
  const scrollAt = (pointer: number) => overviewDragTop(pointer, grip, visible, full, minimum, project)
  for (const top of [0, 120, 1_300, 62_000, 370_200, full - visible]) {
    const y = project(top)
    const height = Math.max(minimum, project(top + visible) - y)
    const pointer = Math.min(y, overviewSize.height - minimum) + grip * height
    assert.ok(Math.abs(scrollAt(pointer) - top) < .5, 'pointer at ' + pointer + ' returns scroll top ' + top)
  }
  assert.equal(scrollAt(-10), 0)
  assert.equal(scrollAt(130), full - visible)
  assert.equal(overviewDragTop(120, grip, full, full, minimum, project), 0)
})

test('retains individually clickable cards, including a folded completed group', () => {
  const tasks = [{ ...task(1, 1), status: 'done' as const }, { ...task(2, 1), status: 'done' as const }, task(3, 1, 1)]
  const graph = withOutlineDraft(outline([project(1, 'violet')], tasks), { projectId: 1, parentId: 0 })
  const scene = layoutOutline(graph, new Set())
  assert.ok(scene.nodes.has(draftKey))
  const fold = completedColumnKey(scene, scene.nodes.get(topicKey(1))!)
  const grouped = foldCompletedColumns(scene, new Set([fold]))
  const zoom = 1.4
  const projection = projectOverview(grouped, origin, zoom, { width: 1_100, height: 740 })
  assert.equal(projection.marks.length, 2)
  assert.equal(projection.marks[0].color, 'green')
  assert.ok(projection.linkable.has(fold))
  assert.ok(projection.linkable.has(topicKey(3)))
  const child = projection.marks[1]
  const x = child.x + 2, y = child.y + 1
  const picked = overviewMarkAt(projection.marks, { x, y })
  const node = grouped.nodes.get(topicKey(3))!
  assert.deepEqual(picked?.center, { x: origin.x + (node.x + node.width / 2) * zoom, y: origin.y + (node.y + node.height / 2) * zoom })
  assert.equal(overviewMarkAt(projection.marks, { x: 0, y: 0 }), undefined)
  assert.equal(overviewMarkAt(projection.marks, { x, y: 0 }), undefined)
})

test('joins dense cards by project and column and preserves the clicked map point', () => {
  const deep = Array.from({ length: 1_200 }, (_, i) => task(i + 2, 2))
  const tasks = [task(1, 1), ...deep, { ...task(1202, 2), dependsOn: [2] }, task(1203, 3)]
  const graph = outline([project(1, 'violet'), project(2), project(3)], tasks)
  const scene = layoutOutline(graph, new Set(), { layout: 'map', dependencies: dependencyLayout, index: indexTasks(tasks) })
  const projection = projectOverview(scene, origin, 1, { width: 900, height: scene.height + origin.y })
  assert.equal(projection.marks.length, 4)
  const [small, long, last, nearby] = projection.marks
  assert.equal(small.color, 'violet')
  assert.equal(nearby.x > long.x + long.width, true)
  assert.equal(long.color, last.color)
  assert.ok(long.y + long.height < last.y)
  assert.ok(long.height > 90)
  assert.equal(long.center, undefined)
  const tap = { x: long.x + 1, y: long.y + long.height * .6 }
  assert.equal(overviewMarkAt(projection.marks, tap), long)
  const destination = projection.world(tap)
  assert.ok(Math.abs(projection.x(destination.x) - tap.x) < 1e-8)
  assert.ok(Math.abs(projection.y(destination.y) - tap.y) < 1e-8)
})
