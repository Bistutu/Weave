import { test } from 'node:test'
import assert from 'node:assert/strict'
import { indexTasks, matches, parseView, taskQuery, viewQuery, workspaceCounts } from '../web/src/model.ts'
import type { Project, Snapshot, Task } from '../web/src/model.ts'
import { applyChange } from '../web/src/workspaceChanges.ts'
import { denseLinkInk } from '../web/src/canvasDenseInk.ts'
import { intersects } from '../web/src/layout.ts'
import { layoutOutline, outline, visibleTopics } from '../web/src/outline.ts'
import { filterOutline } from '../web/src/outlineProjections.ts'

const projects: Project[] = [
  { id: 1, name: '浏览器', color: 'violet', version: 1 },
  { id: 2, name: '桌面', color: 'green', version: 1 },
]
function task(id: number, dependsOn: number[] = [], fields: Partial<Task> = {}): Task {
  return { id, projectId: 1, title: '任务 ' + id, status: 'todo', owner: 'Codex', version: 1, parentId: 0, position: id * 1024, dependsOn, ...fields }
}

test('derives blockers and outgoing relationships across projects', () => {
  const a = task(1, [], { status: 'done' })
  const b = task(2, [1], { status: 'review' })
  const c = task(3, [1, 2], { projectId: 2, status: 'doing' })
  const d = task(4, [2], { projectId: 2, status: 'done' })
  const index = indexTasks([c, a, b, d])
  assert.deepEqual(index.pending.get(3)?.map(t => t.id), [2])
  assert.equal(index.pending.has(4), false)
  assert.deepEqual(index.dependents.get(2)?.map(t => t.id), [3, 4])
  assert.deepEqual(workspaceCounts([a, b, c, d], index), {
    all: 4, ready: 0, blocked: 1,
    projects: new Map([[1, 2], [2, 2]]),
  })
  assert.equal(indexTasks([a, { ...b, status: 'done' }, c, d]).pending.size, 0)
})

test('keeps full dependency semantics when filters hide predecessors', () => {
  const items = [task(1), task(2, [1], { projectId: 2 }), task(3, [2], { projectId: 2 })]
  const index = indexTasks(items)
  const layout = layoutOutline(filterOutline(outline(projects, items), new Set([3])), new Set(), { layout: 'mind', index })
  assert.equal(layout.columns[0].nodes[0].topic.key, 't3')
  assert.equal(layout.links.length, 0)
  assert.equal(index.pending.get(3)?.[0].id, 2)
})

test('filters by effective state when an in-progress task still has a prerequisite', () => {
  const ready = task(1)
  const blocked = task(2, [1], { status: 'doing' })
  const active = task(3, [], { status: 'doing' })
  const paused = task(4, [], { status: 'waiting' })
  const index = indexTasks([ready, blocked, active, paused])
  assert.equal(matches(blocked, 'all', index), true)
  assert.equal(matches(blocked, 'blocked', index), true)
  assert.equal(matches(blocked, 'doing', index), false)
  assert.equal(matches(active, 'doing', index), true)
  assert.equal(matches(active, 'review', index), false)
  assert.equal(matches(paused, 'waiting', index), true)
  assert.equal(matches(ready, 'ready', index), true)
  assert.deepEqual(workspaceCounts([ready, blocked, active], index), {
    all: 3, ready: 1, blocked: 1, projects: new Map([[1, 3]]),
  })
})

test('places every mind node with positive gaps and deterministic links', () => {
  const items = [task(1), task(2, [], { parentId: 1 }), task(3, [], { parentId: 2, status: 'done' }), task(4)]
  const graph = outline(projects, items)
  const options = { layout: 'mind' as const, index: indexTasks(items) }
  const layout = layoutOutline(graph, new Set(), options)
  const cards = [...layout.nodes.values()].filter(node => node.topic.task)
  for (const node of cards) {
    for (const other of cards) if (node !== other) assert.equal(intersects(node, other), false)
  }
  const edge = layout.links.find(link => link.to.topic.key === 't3' && link.from.topic.key === 't2')
  assert.ok(edge)
  assert.equal(edge.style, 'hierarchy')
  assert.equal(edge.points.at(-1)?.x, layout.nodes.get('t3')!.x - 2)
  assert.deepEqual(layoutOutline(graph, new Set(), options), layout)
})

test('viewport window matches a naive scan on a 5,000-node outline', () => {
  const items = Array.from({ length: 5000 }, (_, i) => {
    const projectId = i % 2 + 1
    const parentId = i >= 1000 ? i - 999 : 0
    return task(i + 1, [], { projectId, parentId })
  })
  const layout = layoutOutline(outline(projects, items), new Set(), { layout: 'mind', index: indexTasks(items) })
  const bounds = { x: 268, y: 4436, width: 790, height: 622 }
  const visible = visibleTopics(layout, bounds).filter(node => node.topic.task)
  const naive = [...layout.nodes.values()].filter(node => node.topic.task && intersects(node, bounds))
  assert.equal(layout.nodes.size, 5003)
  assert.equal(layout.links.length, 4000)
  assert.ok(visible.length > 5 && visible.length < 100)
  assert.deepEqual(visible.map(n => n.topic.key).sort(), naive.map(n => n.topic.key).sort())
})

test('deep links preserve project, selection, mode and search; legacy or malformed IDs fall back', () => {
  const view = parseView('?view=board&project=1&task=2&filter=ready&owner=Claude&q=%E5%8F%91%E5%B8%83')
  assert.equal(view.query, '发布')
  assert.deepEqual(parseView(viewQuery(view)), view)
  assert.equal(parseView('').view, 'mind')
  assert.equal(viewQuery(parseView('')), '?view=mind')
  assert.equal(parseView('?view=map').view, 'mind')
  assert.equal(parseView('?view=leaves').view, 'mind')
  assert.equal(parseView('?view=outline').view, 'outline')
  assert.equal(viewQuery(parseView('?view=outline')), '?view=outline')
  assert.deepEqual(parseView(viewQuery(parseView('?view=mind&branch=3'))), parseView('?view=mind&branch=3'))
  assert.equal(parseView('?branch=2').branch, 2)
  assert.equal(parseView('?project=-1&task=2.5&view=other&filter=no').task, null)
})

test('normalizes a task number once while keeping prefix, title and owner queries', () => {
  const number = taskQuery('#03')
  assert.equal(number(task(3)), true)
  assert.equal(number(task(30)), true)
  assert.equal(number(task(13)), false)
  assert.equal(taskQuery('#')(task(3)), true)
  assert.equal(taskQuery('#abc')(task(3)), false)
  assert.equal(taskQuery('codex')(task(3)), true)
  assert.equal(taskQuery('周末')(task(3, [], { title: '周末出游' })), true)
})

test('accepts contiguous deltas and detects disconnected revisions', () => {
  const original: Snapshot = { format: 1, revision: 3, projects, tasks: [task(1)] }
  assert.equal(applyChange(original, { revision: 2, removedTask: 1 }), original)
  assert.equal(applyChange(original, { revision: 5, tasks: [task(2)] }), undefined)
  const updated = applyChange(original, { revision: 4, removedTask: 1, tasks: [task(2)] })
  assert.deepEqual(updated?.tasks.map(t => t.id), [2])
  const batch = { ...original, tasks: [task(1), task(2), task(3)] }
  assert.deepEqual(applyChange(batch, { revision: 4, removedTasks: [1, 3] })?.tasks.map(item => item.id), [2])
  assert.equal(original.tasks.length, 1)
})

test('merges unordered edits into the current ID order while keeping untouched task objects', () => {
  const one = task(1)
  const three = task(3)
  const five = task(5)
  const six = task(6)
  const original: Snapshot = { format: 2, revision: 7, projects, tasks: [one, three, five, six] }
  const replacement = { ...three, title: '调整集合地点', version: 2 }
  const eight = task(8)
  const two = task(2)
  const updated = applyChange(original, {
    revision: 8, tasks: [eight, replacement, two, five], removedTasks: [5, 9],
    taskPositions: [{ id: 3, position: 50 }, { id: 6, position: 6540 }],
  })!
  assert.deepEqual(updated.tasks, [one, two, replacement, { ...six, position: 6540 }, eight])
  assert.equal(updated.tasks[0], one)
  assert.equal(updated.tasks[2], replacement)
  assert.equal(updated.projects, projects)
  assert.deepEqual(original.tasks, [one, three, five, six])
})

test('normalizes unordered records with the last row winning and removals taking priority', () => {
  const older = task(4)
  const newer = { ...older, version: 2, title: '已更新' }
  const first = task(1)
  const removed = task(9)
  const original: Snapshot = { format: 1, revision: 2, projects: [...projects].reverse(), tasks: [older, removed, first, newer] }
  const added = task(7)
  const updated = applyChange(original, {
    revision: 3, tasks: [removed, added], removedTasks: [9], projects: [{ ...projects[0], version: 2 }],
  })!
  assert.deepEqual(updated.tasks, [first, newer, added])
  assert.equal(updated.tasks[1], newer)
  assert.deepEqual(updated.projects.map(project => [project.id, project.version]), [[1, 2], [2, 1]])
  assert.deepEqual(original.tasks, [older, removed, first, newer])
})

test('ignores unavailable prerequisites while preserving cross-project blocker tracking', () => {
  const start = task(1, [42])
  const middle = task(3, [1], { projectId: 2 })
  const outcome = task(2, [1, 3])
  const first = indexTasks([outcome, start, middle])
  assert.equal(first.pending.get(2)?.length, 2)
  assert.equal(first.pending.has(1), false)
  assert.deepEqual(first.dependents.get(1)?.map(t => t.id).sort(), [2, 3])
  const second = indexTasks([outcome, start, { ...middle, status: 'done' }])
  assert.deepEqual(second.pending.get(2)?.map(t => t.id), [1])
})

test('consolidates shared edge segments in dense fan-out while retaining every arrowhead', () => {
  const items = [task(1), ...Array.from({ length: 100 }, (_, i) => task(i + 2, [], { parentId: 1 }))]
  const layout = layoutOutline(outline(projects, items), new Set(), { layout: 'mind', index: indexTasks(items) })
  const ink = denseLinkInk(layout.links).get('hierarchy')!
  assert.equal(ink.tips.length, 100)
  assert.equal(ink.vertical.length, 1)
  assert.ok(ink.horizontal.length < 120, 'the shared start of many links is drawn once')
})
