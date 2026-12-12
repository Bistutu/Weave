import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reuseCanvasCards } from '../web/src/canvasCards.ts'
import type { Project, Task } from '../web/src/model.ts'
import { layoutOutline, outline } from '../web/src/outline.ts'
import type { MindNode } from '../web/src/outline.ts'

const project: Project = { id: 1, version: 1, name: '测试项目', color: 'blue' }
const tasks: Task[] = (['todo', 'done', 'waiting', 'todo', 'done', 'doing'] as const).map((status, i) => ({
  id: i + 1, projectId: project.id, version: 1, title: '任务 ' + (i + 1), owner: '', dependsOn: [],
  status, parentId: 0, position: i * 1024,
}))
const makeScene = () => layoutOutline(outline([project], tasks), new Set())
const keyOf = (node: MindNode) => node.topic.key
const state = (node: MindNode) => keyOf(node) === 't2' ? undefined : node.topic.task?.status

test('reassigns a compatible departing slot while preserving retained and protected cards', () => {
  const scene = makeScene()
  const nodes = (ids: number[]) => ids.map(id => scene.nodes.get('t' + id)!)
  const before = reuseCanvasCards(scene, nodes([1, 2, 3]), undefined, state)
  const after = reuseCanvasCards(scene, nodes([3, 4, 5]), before, state, 't3')
  assert.deepEqual(after.slots.map(slot => keyOf(slot.node)), ['t4', 't3', 't5'])
  assert.equal(after.slots[0].id, before.slots[0].id)
  assert.equal(after.slots[1].id, before.slots[2].id)
  assert.notEqual(after.slots[2].id, before.slots[1].id)
  assert.equal(new Set(after.slots.map(slot => slot.id)).size, 3)
  assert.equal(after.treeOrder, 'canvas-t4 canvas-t5')
  const returned = reuseCanvasCards(scene, nodes([1, 3, 4]), after, state)
  assert.equal(returned.slots.length, 3)
  assert.equal(new Set(returned.slots.map(slot => slot.id)).size, 3)
})

test('keeps stable IDs and skips reassignment when the scene or interaction changes', () => {
  const scene = makeScene()
  const changed = makeScene()
  const old = reuseCanvasCards(scene, [scene.nodes.get('t1')!, scene.nodes.get('t3')!], undefined, state)
  for (const [target, classify] of [[scene, undefined], [changed, state]] as const) {
    const current = reuseCanvasCards(target, [target.nodes.get('t3')!, target.nodes.get('t4')!], old, classify)
    assert.equal(current.slots[0].id, old.slots[1].id)
    assert.notEqual(current.slots[1].id, old.slots[0].id)
    assert.equal(current.slots[0].node, target.nodes.get('t3'))
  }
})

test('keeps highlighted cards in their own reuse group', () => {
  const scene = makeScene()
  const first = scene.nodes.get('t1')!
  const other = scene.nodes.get('t4')!
  const before = reuseCanvasCards(scene, [first], undefined, () => 'todo:traced')
  const highlighted = reuseCanvasCards(scene, [other], before, () => 'todo:traced')
  assert.equal(highlighted.slots[0].id, before.slots[0].id)
  const quiet = reuseCanvasCards(scene, [other], before, () => 'todo')
  assert.notEqual(quiet.slots[0].id, before.slots[0].id)
  const changedHighlight = reuseCanvasCards(scene, [other], before, node => node === first ? 'todo' : 'todo:traced')
  assert.notEqual(changedHighlight.slots[0].id, before.slots[0].id)
})
