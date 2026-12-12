import { dependencyLayout } from '../web/src/outlineProjections.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computed, ref, shallowRef } from 'vue'
import { indexTasks } from '../web/src/model.ts'
import type { Project, Task } from '../web/src/model.ts'
import { layoutOutline, outline, outlineSpacing } from '../web/src/outline.ts'
import { layoutTerminals, terminalGridForViewport } from '../web/src/terminalTopics.ts'
import type { TerminalGrid } from '../web/src/terminalGrid.ts'

const projects: Project[] = [{ id: 1, name: '发布计划', color: 'blue', version: 1 }]
const tasks: Task[] = Array.from({ length: 19 }, (_, index) => ({
  id: index + 1, projectId: 1, parentId: index ? 1 : 0,
  title: '主题 ' + (index + 1), status: 'todo', owner: '', version: 1,
  position: index * 1024, dependsOn: index ? [1] : [],
}))
const graph = outline(projects, tasks)
const index = indexTasks(tasks)

test('reuses mind and dependency scenes within the same spacing range', () => {
  for (const layout of ['mind', 'map'] as const) {
    const viewport = ref(1280)
    const spacing = computed(() => outlineSpacing(viewport.value))
    const collapsed = shallowRef<ReadonlySet<string>>(new Set())
    const scene = computed(() => layoutOutline(graph, collapsed.value, { layout, dependencies: dependencyLayout, spacing: spacing.value, index }))
    const wide = scene.value
    for (const width of [1254, 860, 601]) {
      viewport.value = width
      assert.equal(scene.value, wide)
    }
    viewport.value = 600
    const narrow = scene.value
    assert.notEqual(narrow, wide)
    assert.deepEqual(narrow, layoutOutline(graph, collapsed.value, { viewport: 600, layout, dependencies: dependencyLayout, index }))
    viewport.value = 520
    assert.equal(scene.value, narrow)
    collapsed.value = new Set(['t1'])
    assert.notEqual(scene.value, narrow)
    assert.equal(scene.value.nodes.has('t2'), false)
  }
})

test('reuses the terminal scene until its columns or card widths change', () => {
  const viewport = ref(1280)
  const grid = computed<TerminalGrid>(previous => terminalGridForViewport(viewport.value, previous))
  const scene = computed(() => layoutTerminals(graph, grid.value))
  const fiveColumns = scene.value
  assert.equal(fiveColumns.columns.length, 5)
  viewport.value = 1248
  assert.equal(scene.value, fiveColumns)
  viewport.value = 1247
  const fourColumns = scene.value
  assert.equal(fourColumns.columns.length, 4)
  assert.deepEqual(fourColumns, layoutTerminals(graph, 1247))

  viewport.value = 210
  const narrow = scene.value
  assert.equal(narrow.columns.length, 1)
  assert.equal(narrow.nodes.get('t2')?.width, 162)
  viewport.value = 200
  assert.notEqual(scene.value, narrow)
  assert.equal(scene.value.nodes.get('t2')?.width, 152)
  assert.deepEqual(scene.value, layoutTerminals(graph, 200))
})
