import assert from 'node:assert/strict'
import { test } from 'node:test'
import { outline, visibleTopics } from '../web/src/outline.ts'
import { layoutTerminals, moveInTerminals, syncLeavesPosition, syncLeavesRoute, terminalsByProject } from '../web/src/terminalTopics.ts'
import type { Project, Task } from '../web/src/model.ts'

const projects: Project[] = [
  { id: 1, name: '阅读计划', color: 'blue', version: 1 },
  { id: 2, name: '音频计划', color: 'amber', version: 1 },
]
function task(id: number, parentId = 0, projectId = 1): Task {
  return { id, title: '任务 ' + id, parentId, projectId, position: id * 1024, owner: '', status: 'todo', dependsOn: [], version: 1 }
}
const tasks = [task(1), task(2, 1), task(3, 2), task(4, 1), task(5), task(6, 0, 2), task(7, 6, 2)]

test('gathers true terminal tasks in original branch order and retains their task identities', () => {
  const graph = outline(projects, tasks)
  const groups = terminalsByProject(graph)
  assert.deepEqual(groups.get('p1')?.map(topic => topic.key), ['t3', 't4', 't5'])
  assert.deepEqual(groups.get('p2')?.map(topic => topic.key), ['t7'])
  assert.equal(groups.get('p1')?.[0].task, tasks[2])
  assert.deepEqual(groups.get('p1')?.[0].origin, { parent: '任务 2', path: '任务 1 › 任务 2' })
  assert.deepEqual(groups.get('p1')?.[1].origin, { parent: '任务 1', path: '任务 1' })
  assert.equal(groups.get('p1')?.[2].origin, undefined)
  assert.equal(terminalsByProject(graph, new Set([1, 2, 6])).size, 0)
  const branch = outline(projects, tasks, { branch: 2 })
  assert.deepEqual(terminalsByProject(branch, new Set([2, 3, 4, 5])).get('p1')?.map(node => node.key), ['t3'])
  assert.deepEqual(terminalsByProject(outline(projects, tasks, { branch: 5 })).get('p1')?.map(node => node.key), ['t5'])
})

test('lays out terminals at one semantic depth with a responsive grid and windowing', async () => {
  const graph = outline(projects, tasks)
  const wide = layoutTerminals(graph, 1050)
  const narrow = layoutTerminals(graph, 390)
  const filtered = layoutTerminals(graph, 1050, new Set([2]))
  assert.equal(wide.columns.length, 3)
  assert.equal(narrow.columns.length, 1)
  assert.equal(filtered.columns.length, 0)
  assert.equal(wide.nodes.get('t1'), undefined)
  const card = wide.nodes.get('t3')!
  const peer = wide.nodes.get('t4')!
  assert.equal(card.y, peer.y)
  assert.equal(card.layer, wide.nodes.get('t7')?.layer)
  assert.deepEqual(wide.links, [])
  assert.equal(moveInTerminals(wide, 't3', 'ArrowRight'), 't4')
  assert.equal(moveInTerminals(wide, 't5', 'ArrowRight'), undefined)
  assert.equal(moveInTerminals(wide, 't4', 'ArrowLeft'), 't3')
  assert.equal(moveInTerminals(wide, 't5', 'ArrowDown'), 't7')
  assert.equal(moveInTerminals(wide, 't3', 'ArrowUp'), undefined)
  assert.equal(moveInTerminals(wide, 't4', 'Home'), 't3')
  assert.equal(moveInTerminals(wide, 't4', 'End'), 't5')
  assert.equal(moveInTerminals(wide, 'p1', 'ArrowDown'), 't3')
  assert.equal(moveInTerminals(narrow, 't4', 'ArrowUp'), 't3')
  assert.equal(moveInTerminals(narrow, 't4', 'ArrowDown'), 't5')
  assert.equal(moveInTerminals(narrow, 'missing', 'ArrowDown'), undefined)
  const topLevel = wide.nodes.get('t5')!
  assert.ok(topLevel.height < card.height, 'cards without parent origin stay compact')
  assert.ok(visibleTopics(wide, { x: card.x, y: card.y + card.height - 4, width: 50, height: 6 }).includes(card))

  const pos = { left: 10, top: 20, zoom: 1 }
  let restored: typeof pos | undefined
  const cam = { capturePosition: () => pos, restorePosition: (p: typeof pos) => { restored = p } }
  const saved = syncLeavesPosition('leaves', 'mind', 'w', true, true, 'leaves:w', undefined, cam)
  assert.deepEqual(saved, { key: 'mind:w', position: pos })
  assert.equal(syncLeavesPosition('leaves', 'mind', 'w', false, false, 'leaves:w', saved, cam), undefined)
  syncLeavesPosition('mind', 'leaves', 'w', true, true, 'mind:w', saved, cam)
  assert.deepEqual(restored, pos)
  assert.equal(syncLeavesPosition('map', 'mind', 'w', false, false, 'map:w', saved, cam), saved)

  let cleared = false, swept: boolean[] = [], zoomed: number[] = [], revealed: string[] = []
  await syncLeavesRoute([null, null, undefined, 'leaves'], [null, null, undefined, 'mind'], false, false, 'leaves:w', saved,
    () => { cleared = true }, false, r => swept.push(r),
    { setZoom: async v => { zoomed.push(v) }, reveal: async k => { revealed.push(k) } }, () => 'leaves', () => 't1')
  assert.deepEqual([cleared, swept, zoomed, revealed], [false, [true], [1], ['t1']])
  await syncLeavesRoute([null, null, undefined, 'mind'], [null, null, undefined, 'leaves'], false, true, 'mind:w', saved,
    () => { cleared = true }, false, r => swept.push(r),
    { setZoom: async () => {}, reveal: async () => {} }, () => 'mind', () => 't1')
  assert.equal(cleared, true)
  assert.equal(swept.at(-1), false)
})
