import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computed, ref, shallowRef } from 'vue'
import { canvasTopInset, intersects } from '../web/src/layout.ts'
import { fitDiagram, fitViewport, restoreFitFocus } from '../web/src/canvasFit.ts'
import { denseLinkInk } from '../web/src/canvasDenseInk.ts'
import { draftKey, layoutOutline, outline, outlineCompletion, projectKey, routeLink, scopedOutline, topicKey,
  topicsInScope, visibleTopics, wouldNestInItself, workspaceKey } from '../web/src/outline.ts'
import { moveInOutline } from '../web/src/mindKeyboard.ts'
import { taskAfterDeletion } from '../web/src/workspaceActions.ts'
import { placement } from '../web/src/topicPlacement.ts'
import { dependencyLayout, filterOutline, moveInMap, withOutlineDraft } from '../web/src/outlineProjections.ts'
import type { Project, Task } from '../web/src/model.ts'
import { inSelectedBranch, selectedBranches } from '../web/src/branchSelection.ts'
import { branchFoldsInView } from '../web/src/branchFolds.ts'
import { createFoldChoices } from '../web/src/foldChoices.ts'
import { findMoveTargets, moveTargetPath } from '../web/src/moveTargets.ts'
import { beginCanvasMotion, departingLinksInMotion, movingLinks, planCanvasMotion, stepCanvasMotion } from '../web/src/canvasMotion.ts'
import { createFoldViewport } from '../web/src/foldViewport.ts'
import { completedColumnKey, foldCompletedColumns } from '../web/src/completedColumns.ts'
import { createColumnFolds } from '../web/src/columnFolds.ts'
import { indexTasks } from '../web/src/model.ts'
import { nextVisibleTask } from '../web/src/taskResultNavigation.ts'
import { traceLinks } from '../web/src/canvasLinks.ts'
import { nearbyBranchDrop } from '../web/src/canvasDrop.ts'

const projects: Project[] = [
  { id: 1, name: '阅读应用', color: 'violet', version: 1 },
  { id: 2, name: '音乐', color: 'blue', version: 1 },
  { id: 3, name: '内容制作', color: 'amber', version: 1 },
]
function topic(id: number, parentId = 0, projectId = 1, position = id*1024): Task {
  return { id, projectId, title: '主题 ' + id, status: 'todo', owner: '', version: 1, parentId, position, dependsOn: [] }
}
const small = [topic(1), topic(2), topic(3,2), topic(4,2), topic(5,0,2), topic(6,0,3)]

test('builds the active project tree and keeps ancestors for filtered placement', () => {
  const tasks = [topic(1), topic(2, 1), topic(3, 0, 2), topic(4, 0, 3)]
  const filtered = filterOutline(scopedOutline(projects, tasks, { projectId: 1 }), new Set([2, 3]), 1)
  assert.equal(filtered.root, projectKey(1))
  assert.deepEqual([...topicsInScope(filtered)].map(node => node.key), ['p1', 't1', 't2'])
  assert.equal(filtered.topics.get('t1')?.context, true)
  assert.deepEqual(placement(filtered, 't2', 'after'), { projectId: 1, parentId: 1, afterId: 2 })
  const branch = scopedOutline(projects, tasks, { projectId: 1, branch: 3 })
  assert.equal(branch.root, 't3')
  assert.deepEqual([...branch.topics.keys()], ['workspace', 'p2', 't3'])
  assert.deepEqual(scopedOutline(projects, tasks, {}).topics, outline(projects, tasks).topics)
})

test('reuses the project hierarchy when workspace changes preserve its task objects and order', () => {
  const options = { projectId: 1 }
  const graph = scopedOutline(projects, small, options)
  const anotherProject = [...small.slice(0, 4), { ...small[4], title: '音乐计划更新' }, small[5]]
  assert.equal(scopedOutline(projects, anotherProject, options, graph), graph)
  assert.deepEqual(graph.projectTasks, small.slice(0, 4))
  const branch = scopedOutline(projects, small, { branch: 2 })
  assert.equal(scopedOutline(projects, anotherProject, { branch: 2 }, branch), branch)
  assert.notEqual(scopedOutline(projects, small, { branch: 2 }, graph), graph)

  const edited = [...small]
  edited[0] = { ...edited[0], title: '新标题' }
  assert.equal(scopedOutline(projects, edited, options, graph).topics.get('t1')?.title, '新标题')
  const moved = [...small]
  moved[4] = { ...moved[4], projectId: 1 }
  assert.ok(scopedOutline(projects, moved, options, graph).topics.has('t5'))
  const reversed = scopedOutline(projects, [...small].reverse(), options, graph)
  assert.deepEqual([...reversed.topics.keys()], ['workspace', 'p1', 't4', 't3', 't2', 't1'])
  const renamed = [{ ...projects[0], name: '新版阅读应用' }, ...projects.slice(1)]
  assert.equal(scopedOutline(renamed, small, options, graph).topics.get('p1')?.title, '新版阅读应用')
  const filtered = filterOutline(graph, new Set([1, 2, 3, 4]), 1)
  assert.equal(scopedOutline(projects, small, options, filtered).filtered, false)
  const draft = withOutlineDraft(graph, { projectId: 1, parentId: 2 })
  assert.equal(scopedOutline(projects, small, options, draft).topics.has(draftKey), false)
})

test('tracks effective completion for the active hierarchy without receiving unrelated completions', () => {
  const graph = scopedOutline(projects, small, { projectId: 1 })
  const before = outlineCompletion(graph, indexTasks(small).completed)
  const edited = [...small]
  edited[4] = { ...edited[4], status: 'done' }
  assert.equal(outlineCompletion(graph, indexTasks(edited).completed, before), before)

  edited[1] = { ...edited[1], status: 'done' }
  const completed = outlineCompletion(graph, indexTasks(edited).completed, before)
  const layout = layoutOutline(graph, new Set(), { completed })
  assert.deepEqual([...completed], [2, 3, 4])
  assert.equal(layout.nodes.get('t3')?.done, true)
  assert.deepEqual(layout.headings[0].progress, { done: 3, count: 4 })
  assert.deepEqual([...outlineCompletion(graph, indexTasks(small).completed, completed)], [])
})

test('chooses a replacement for a deleted task by displayed sibling order and current results', () => {
  const parent = topic(1)
  const removed = topic(5, 1, 1, 20)
  const child = topic(6, removed.id)
  const earlier = topic(4, 1, 1, 20)
  const following = topic(7, 1, 1, 20)
  const later = topic(2, 1, 1, 30)
  const otherProject = topic(3, 0, 2)
  const remaining = [parent, later, otherProject, earlier, following]
  const before = [...remaining, removed, child]
  const graph = outline(projects, remaining)
  const target = (results: Task[], selected = removed) => taskAfterDeletion(graph, selected, results, before)
  assert.equal(target(remaining), following.id)
  assert.equal(target([earlier, later]), later.id)
  assert.equal(target([parent, earlier]), earlier.id)
  assert.equal(target([parent, otherProject]), parent.id)
  assert.equal(target([otherProject]), null)
  assert.equal(target(remaining, child), following.id)
})

test('finds sparse search results through their ancestors while preserving sibling and project order', context => {
  const tasks = [topic(1), topic(2, 1, 1, 30), topic(3, 1, 1, 10), topic(4, 1, 1, 20), topic(5, 0, 3),
    ...Array.from({ length: 1000 }, (_, index) => topic(20 + index, 0, 2))]
  const full = outline(projects, tasks)
  const lookup = context.mock.method(full.topics, 'get')
  context.mock.method(full.topics, 'values', () => assert.fail('Search traversed the full topic map'))
  context.mock.method(full.topics, Symbol.iterator, () => assert.fail('Search copied the full topic map'))
  const result = filterOutline(full, new Set([5, 2, 3, 9999]))

  assert.ok(lookup.mock.callCount() < 20)
  assert.deepEqual([...topicsInScope(result)].map(node => node.key), ['workspace', 'p1', 't1', 't3', 't2', 'p3', 't5'])
  assert.equal(result.filtered, true)
  assert.equal(result.topics.get('t1')?.context, true)
  assert.equal(result.topics.get('t3')?.context, false)
  assert.equal(result.topics.get('t3')?.task, tasks[2])
  assert.deepEqual(full.topics.get('t1')?.children, ['t3', 't4', 't2'])
  assert.equal(full.topics.get('t1')?.context, false)
  assert.equal(result.topics.has('t4'), false)
})

test('shares unchanged search topics and keeps the source sibling order', () => {
  const graph = outline(projects, [topic(1), topic(2, 1, 1, 30), topic(3, 1, 1, 10), topic(4, 1, 1, 20), topic(5)])
  const source = graph.topics.get('t1')!
  const allChildren = filterOutline(graph, new Set([2, 3, 4, 1]))
  assert.equal(allChildren.topics.get('t1'), source)
  assert.equal(allChildren.topics.get('t4'), graph.topics.get('t4'))
  const changedContext = filterOutline(graph, new Set([2, 3, 4]))
  const parent = changedContext.topics.get('t1')!
  assert.equal(parent.context, true)
  assert.equal(parent.children, source.children)
  const subset = filterOutline(graph, new Set([2, 4]))
  assert.deepEqual(subset.topics.get('t1')?.children, ['t4', 't2'])
  assert.deepEqual(source.children, ['t3', 't4', 't2'])
  assert.equal(source.context, false)
})

test('keeps a focused root for descendant matches and uses the project for an empty filter', () => {
  const branch = scopedOutline(projects, small, { projectId: 1, branch: 2 })
  const descendant = filterOutline(branch, new Set([4]), 1)
  assert.equal(descendant.root, 't2')
  assert.deepEqual([...topicsInScope(descendant)].map(node => node.key), ['t2', 't4'])
  const empty = filterOutline(branch, new Set(), 1)
  assert.equal(empty.root, 'p1')
  assert.deepEqual([...topicsInScope(empty)].map(node => node.key), ['p1'])
  assert.equal(filterOutline(branch, new Set(), 8).root, workspaceKey)
})

test('long titles keep their full row height and their children aligned', () => {
  const title = '把浏览器窗口里的长标题完整显示出来。'.repeat(6)
  const graph = outline(projects, [{ ...topic(1), title }, topic(2, 1), topic(3)], { projectId: 1 })
  const layout = layoutOutline(graph, new Set(), { cardWidth: 128 })
  const first = layout.nodes.get('t1')!
  const child = layout.nodes.get('t2')!
  const sibling = layout.nodes.get('t3')!
  assert.equal(first.height, 98)
  assert.equal(child.y, first.y)
  assert.equal(sibling.y, first.y + first.height + 12)
  assert.equal(layout.links[0].points[0].y, first.y + first.height / 2)
})

test('traces every ancestor and descendant without highlighting an unrelated sibling', () => {
  const tree = outline(projects, [topic(1), topic(2, 1), topic(3, 2), topic(4, 3), topic(5, 1)], { projectId: 1 })
  const layout = layoutOutline(tree, new Set())
  const trace = traceLinks(layout, 't3')
  assert.deepEqual([...trace.nodes].sort(), ['t1', 't2', 't3', 't4'])
  assert.deepEqual(trace.links.map(link => link.to.topic.key).sort(), ['t2', 't3', 't4'])
  assert.equal(traceLinks(layout, 'missing').links.length, 0)
})

test('accepts the branch line and the card gutter while rejecting empty space and invalid branches', () => {
  const tree = outline(projects, [topic(1), topic(2, 1), topic(3)], { projectId: 1 })
  const layout = layoutOutline(tree, new Set())
  const child = layout.nodes.get('t2')!
  const [link] = layout.links
  const midpoint = { x: (link.points[0].x + link.points.at(-1)!.x) / 2, y: link.points[0].y }
  const cards = [{ ...child, key: child.topic.key }]
  const find = (x: number, y: number, allowed = true) => nearbyBranchDrop({ x, y }, 17, cards, layout.links, () => allowed)
  assert.deepEqual(find(midpoint.x, midpoint.y), { key: 't2', intent: 'before' })
  assert.deepEqual(find(child.x + child.width / 2, child.y - 7), { key: 't2', intent: 'before' })
  assert.deepEqual(find(child.x - 9, midpoint.y), { key: 't2', intent: 'before' })
  assert.deepEqual(find(child.x - 9, midpoint.y + 12), { key: 't2', intent: 'child' })
  assert.deepEqual(find(child.x + 1, midpoint.y), { key: 't2', intent: 'child' })
  assert.deepEqual(nearbyBranchDrop(midpoint, 0, cards, layout.links, () => true), { key: 't2', intent: 'before' })
  assert.equal(find(midpoint.x, midpoint.y, false), undefined)
  assert.equal(find(midpoint.x, midpoint.y + 130), undefined)
})

test('rebases a fold after a scroll clamp and reverses from the live fading position', () => {
  const graph = outline(projects, small, { projectId: 1 })
  const opened = layoutOutline(graph, new Set())
  const closed = layoutOutline(graph, new Set(['t2']))
  const bounds = { x: 0, y: 0, width: 900, height: 580 }
  const offset = { x: 10, y: -76 }
  const parent = opened.nodes.get('t2')!
  const child = opened.nodes.get('t3')!
  const collapse = planCanvasMotion(opened, closed, bounds, offset, { ghosts: [] }, 20, () => true)!
  assert.deepEqual(collapse.from.get('t2'), { x: parent.x+offset.x, y: parent.y+offset.y })
  const ghost = collapse.removed.find(item => item.node === child)!
  assert.deepEqual([ghost.x, ghost.y, ghost.exitX], [child.x+offset.x, child.y+offset.y, child.x+offset.x-24])
  const duringCollapse = { ...ghost, x: ghost.x-30, y: ghost.y+8, opacity: .62 }
  const expand = planCanvasMotion(closed, opened, bounds, { x: 0, y: 0 },
    { ghosts: [duringCollapse] }, 20, () => true)!
  assert.deepEqual(expand.from.get('t3'), { x: duringCollapse.x, y: duringCollapse.y })
  assert.equal(expand.entries.get('t3'), .62)
  const running = beginCanvasMotion(collapse, 320, 0)
  assert.ok(stepCanvasMotion(running, closed, 16))
  assert.ok(stepCanvasMotion(running, closed, 116))
  assert.equal(running.elapsed, 40)
  assert.ok(stepCanvasMotion(running, closed, 480))
  assert.equal(running.elapsed, 160)
  assert.equal(stepCanvasMotion(running, closed, 640), undefined)
})

test('clears completed card titles before the folded summary becomes visible', () => {
  const tasks = [topic(1), { ...topic(2, 1), status: 'done' as const }, topic(3, 2)]
  const graph = outline(projects, tasks, { branch: 1 })
  const expanded = layoutOutline(graph, new Set(), { index: indexTasks(tasks) })
  const collapsed = foldCompletedColumns(expanded, new Set())
  const summary = collapsed.foldedTasks!.get('t2')!
  const bounds = { x: 0, y: 0, width: 900, height: 580 }
  const plan = planCanvasMotion(expanded, collapsed, bounds, { x: 0, y: 0 }, { ghosts: [] }, 20, () => true)!
  const motion = beginCanvasMotion(plan, 320, 0)
  let appeared = false
  for (let time = 16; time < 320; time += 16) {
    const frame = stepCanvasMotion(motion, collapsed, time)!
    const visible = frame.faded.get(summary)! > 0
    const stillDeparting = frame.ghosts.some(ghost => ghost.opacity > 0)
    assert.equal(visible && stillDeparting, false)
    appeared ||= visible
  }
  assert.equal(appeared, true)
  assert.equal(stepCanvasMotion(motion, collapsed, 320), undefined)
})

test('keeps a completed summary clear while a pending card crosses its new row', () => {
  const tasks = [topic(1), topic(2), { ...topic(3), status: 'done' as const }, { ...topic(4), status: 'done' as const },
    topic(5, 1), topic(6, 1), topic(7, 1), topic(8, 1), topic(9, 1)]
  const graph = outline(projects, tasks, { projectId: 1 })
  const open = layoutOutline(graph, new Set(), { index: indexTasks(tasks) })
  const summaryKey = completedColumnKey(open, open.nodes.get('t3')!)
  const closed = foldCompletedColumns(open, new Set([summaryKey]))
  const summary = closed.nodes.get(summaryKey)!
  const pending = closed.nodes.get('t2')!
  const bounds = { x: 0, y: 0, width: 900, height: 900 }
  const plan = planCanvasMotion(open, closed, bounds, { x: 0, y: 0 }, { ghosts: [] }, 20, () => true)!
  const motion = beginCanvasMotion(plan, 320, 0)
  let appeared = false
  for (let time = 16; time < 320; time += 16) {
    const frame = stepCanvasMotion(motion, closed, time)!
    if (!(frame.faded.get(summaryKey)! > 0)) continue
    appeared = true
    assert.equal(intersects({ ...summary, ...frame.poses.get(summaryKey) },
      { ...pending, ...frame.poses.get('t2') }), false, 'summary and pending row at ' + time + ' ms')
  }
  assert.ok(appeared)
})

test('keeps obstructed arrivals hidden through a second layout change and skips unseen exits', () => {
  const tasks = [topic(1), topic(2, 1), topic(3, 1), topic(4, 1), topic(5), topic(6, 5)]
  const graph = outline(projects, tasks, { projectId: 1 })
  const closed = layoutOutline(graph, new Set(['t1']))
  const open = layoutOutline(graph, new Set())
  const bounds = { x: 0, y: 0, width: 900, height: 580 }
  const offset = { x: 0, y: 0 }
  const plan = planCanvasMotion(closed, open, bounds, offset, { ghosts: [] }, 20, () => true)!
  assert.equal(plan.delayedEntries.has('t2'), false)
  assert.equal(plan.delayedEntries.has('t3'), true)
  assert.equal(plan.delayedEntries.has('t4'), true)

  const initial = beginCanvasMotion(plan, 320, 0)
  const frame = stepCanvasMotion(initial, open, 16)!
  assert.ok(frame.faded.get('t2')! > 0)
  assert.equal(frame.faded.get('t3'), 0)
  const live = { ...frame, delayedEntries: plan.delayedEntries }
  const interrupted = planCanvasMotion(open, open, bounds, offset, live, 20, () => true)!
  assert.deepEqual(interrupted.from.get('t6'), frame.poses.get('t6'))
  assert.equal(interrupted.entries.get('t3'), 0)
  assert.ok(interrupted.delayedEntries.has('t3'))
  const collapsed = planCanvasMotion(open, closed, bounds, offset, live, 20, () => true)!
  assert.deepEqual(collapsed.removed.map(exit => exit.node.topic.key), ['t2'])
})

test('moves surviving cards into an occupied row after the departures fade', () => {
  const graph = outline(projects, [topic(1), topic(2, 1), topic(3, 1), topic(4, 1), topic(5), topic(6, 5)], { projectId: 1 })
  const open = layoutOutline(graph, new Set())
  const closed = layoutOutline(graph, new Set(['t1']))
  const bounds = { x: 0, y: 0, width: 900, height: 580 }
  const plan = planCanvasMotion(open, closed, bounds, { x: 0, y: 0 }, { ghosts: [] }, 20, () => true)!
  assert.equal(plan.waitForExits, true)
  const motion = beginCanvasMotion(plan, 320, 0)
  let frame = stepCanvasMotion(motion, closed, 16)!
  assert.deepEqual(frame.poses.get('t6'), plan.from.get('t6'))
  assert.equal(frame.ghosts[0].y, plan.removed[0].y)
  assert.ok(frame.ghosts[0].x < plan.removed[0].x)
  for (const time of [32, 48, 64, 80, 96, 112, 128, 144]) frame = stepCanvasMotion(motion, closed, time)!
  assert.deepEqual(frame.ghosts, [])
  assert.ok(frame.poses.get('t6')!.y < plan.from.get('t6')!.y)
  assert.deepEqual(departingLinksInMotion(motion, closed, frame.poses, frame.faded, frame.ghosts), [])
})

test('copies visible exits between successive folds and routes arrows to their current positions', () => {
  const graph = outline(projects, [topic(1), topic(2, 1), topic(3), topic(4, 3)], { projectId: 1 })
  const all = layoutOutline(graph, new Set())
  const first = layoutOutline(graph, new Set(['t1']))
  const both = layoutOutline(graph, new Set(['t1', 't3']))
  const bounds = { x: 0, y: 0, width: 900, height: 580 }
  const offset = { x: 0, y: 0 }
  const collapse = planCanvasMotion(all, first, bounds, offset, { ghosts: [] }, 20, () => true)!
  const motion = beginCanvasMotion(collapse, 320, 0)
  let frame = stepCanvasMotion(motion, first, 16)!
  for (const time of [32, 48, 64]) frame = stepCanvasMotion(motion, first, time)!
  const [exiting] = frame.ghosts
  const [link] = departingLinksInMotion(motion, first, frame.poses, frame.faded, frame.ghosts)
  assert.deepEqual(link.points.at(-1), { x: exiting.x-2, y: exiting.y+exiting.node.height/2 })
  assert.equal(link.opacity, exiting.opacity)
  const touching = { ...exiting, x: first.nodes.get('t1')!.x + first.nodes.get('t1')!.width }
  assert.deepEqual(departingLinksInMotion(motion, first, frame.poses, frame.faded, [touching]), [])

  const second = planCanvasMotion(first, both, bounds, offset, { ...frame, departingLinks: motion.departingLinks },
    20, () => true)!
  const [carried] = second.removed
  assert.deepEqual([carried.x, carried.y, carried.opacity, carried.exitX], [exiting.x, exiting.y, exiting.opacity, exiting.exitX])
  assert.equal(second.departingLinks.length, 2)
  const routed = departingLinksInMotion(beginCanvasMotion(second, 320, 64), both, second.from, second.entries, second.removed)
  assert.deepEqual(routed[0], link)
  assert.equal(routed.length, 2)

  const reopened = layoutOutline(graph, new Set(['t3']))
  const expand = planCanvasMotion(both, reopened, bounds, offset, { ghosts: second.removed, departingLinks: second.departingLinks },
    20, () => true)!
  assert.equal(expand.removed.length, 1)
  assert.equal(expand.departingLinks.length, 1)
  const [revived] = movingLinks(reopened.links, reopened, expand.from, expand.entries)
  assert.deepEqual(revived, link)
  assert.deepEqual(movingLinks(reopened.links, reopened, expand.from, new Map([['t2', 0]])), [])
})

test('reserves both scroll axes before a fold, rebases for zoom, and releases each axis on return', () => {
  const graph = outline(projects, small, { projectId: 1 })
  const scene = shallowRef(layoutOutline(graph, new Set()))
  const base = shallowRef({ width: 890, height: 750 })
  const origin = shallowRef({ x: 0, y: 0 })
  const frame = shallowRef({ left: 110, top: 250, width: 780, height: 500 })
  const zoom = ref(1)
  const controller = createFoldViewport(computed(() => scene.value), frame, zoom,
    computed(() => origin.value), computed(() => base.value))
  controller.hold('t2', scene.value.nodes.get('t2')!)
  scene.value = layoutOutline(graph, new Set(['t2']))
  base.value = { width: 860, height: 700 }
  origin.value = { x: 4, y: 6 }
  assert.deepEqual(controller.extent.value, { width: 894, height: 756 })
  let scroll: number[] = []
  const view = { scrollTo(left: number, top: number) { scroll = [left, top] } } as unknown as HTMLElement
  assert.deepEqual(controller.commit(view), { frame: frame.value, origin: { x: 0, y: 0 } })
  assert.deepEqual(scroll, [114, 256])
  assert.deepEqual(controller.extent.value, { width: 894, height: 756 })

  frame.value = { ...frame.value, left: 50, top: 256 }
  controller.sync()
  assert.deepEqual(controller.extent.value, { width: 860, height: 756 })

  zoom.value = .8
  base.value = { width: 688, height: 560 }
  controller.zoomTo({ x: 24, y: 105 })
  assert.deepEqual(controller.extent.value, { width: 804, height: 605 })
  frame.value = { ...frame.value, left: 24, top: 59 }
  controller.sync()
  assert.deepEqual(controller.extent.value, { width: 804, height: 560 })

  frame.value = { ...frame.value, left: 0, top: 59 }
  controller.sync()
  assert.equal(controller.extent.value, base.value)
})

test('holds a deep card through widening, folding and resetting at the right edge', () => {
  const chain = Array.from({ length: 7 }, (_, i) => topic(i + 1, i))
  const graph = outline(projects, chain, { projectId: 1 })
  const viewport = { width: 640, height: 440 }
  const scene = shallowRef(layoutOutline(graph, new Set(), { viewport: viewport.width }))
  const zoom = ref(.85)
  const origin = computed(() => ({ x: 40, y: 20 }))
  const content = computed(() => ({ width: scene.value.width * zoom.value + 2 * origin.value.x,
    height: scene.value.height * zoom.value + origin.value.y }))
  const frame = shallowRef({ ...viewport, left: Math.ceil(content.value.width) - viewport.width, top: 0 })
  const controller = createFoldViewport(computed(() => scene.value), frame, zoom, origin, content)
  const view = {
    scrollTo(left: number, top: number) {
      const maximum = Math.max(0, Math.ceil(controller.extent.value.width) - viewport.width)
      frame.value = { ...viewport, left: Math.min(maximum, Math.max(0, left)), top }
    },
  } as unknown as HTMLElement
  const parent = () => scene.value.nodes.get('t6')!
  const onscreenX = () => origin.value.x + parent().x * zoom.value - frame.value.left
  const changeLayout = (cardWidth: number, collapsed: ReadonlySet<string>) => {
    const before = onscreenX()
    controller.hold('t6', parent())
    scene.value = layoutOutline(graph, collapsed, { cardWidth, viewport: viewport.width })
    const reserved = controller.extent.value.width
    assert.ok(controller.commit(view))
    assert.ok(Math.abs(onscreenX() - before) < .01, 'the card stays at the same screen position')
    assert.ok(onscreenX() >= 0 && onscreenX() + parent().width * zoom.value <= viewport.width)
    return reserved
  }

  changeLayout(276, new Set())
  const child = scene.value.nodes.get('t7')!
  const connector = scene.value.outgoing.get('t6')![0].points
  assert.equal(child.x - parent().x - parent().width, scene.value.gap)
  assert.equal(connector[0].x, parent().x + 276 + 2)
  assert.equal(connector.at(-1)!.x, child.x - 2)
  view.scrollTo(content.value.width, 0)

  const folded = new Set(['t6'])
  assert.ok(changeLayout(276, folded) > content.value.width)
  assert.equal(scene.value.nodes.has('t7'), false)
  assert.equal(scene.value.outgoing.has('t6'), false)
  assert.ok(changeLayout(176, folded) > content.value.width)
  assert.equal(parent().width, 176)
  assert.ok(controller.extent.value.width >= frame.value.left + viewport.width)

  view.scrollTo(0, 0)
  controller.sync()
  assert.equal(controller.extent.value, content.value)
})

test('finds move targets by workspace path and ranks exact names and IDs before partial matches', () => {
  const tasks = [
    { ...topic(1), title: '发布' },
    { ...topic(2, 1), title: '复核' },
    { ...topic(70, 0, 2), title: '复核之前' },
    { ...topic(7, 0, 2), title: '准备发布', owner: '测试团队' },
    { ...topic(8, 7, 2), title: '归档' },
    { ...topic(9, 8, 2), title: '日志' },
    { ...topic(10, 9, 2), title: '复核' },
  ]
  const graph = outline(projects, tasks, { projectId: 1, branch: 1 })
  const keys = (query: string, excluded = new Set<string>()) => findMoveTargets(graph, excluded, query).map(row => row.key)
  assert.deepEqual(keys('', new Set(['t1'])), ['p1', 'p2', 'p3'])
  assert.deepEqual(keys('复核', new Set(['t1'])), ['t10', 't70'])
  assert.deepEqual(keys('音乐 › 准备发布 复核', new Set(['t1'])), ['t10'])
  assert.deepEqual(keys('#007'), ['t7', 't70'])
  assert.deepEqual(keys('测试团队'), ['t7'])
  assert.deepEqual(keys('归档', new Set(['t7'])), [])
  assert.deepEqual(moveTargetPath(graph, graph.topics.get('t10')!), {
    key: 't9/t8/t7/p2', full: '音乐 › 准备发布 › 归档 › 日志', label: '音乐 › … › 归档 › 日志',
  })
})

test('reveals only the paths needed by the selection, editor and drag preview', () => {
  const tasks = [...small, topic(7, 3)]
  const saved = new Set(['p1', 't2', 't3', 'p2'])
  const graph = outline(projects, tasks, { projectId: 1 })
  assert.equal(branchFoldsInView(graph, saved, 'p1'), saved)
  const selected = branchFoldsInView(graph, saved, 't3')
  assert.deepEqual([...selected], ['t3', 'p2'])
  assert.equal(branchFoldsInView(graph, saved, 't4', undefined, undefined, selected), selected)
  const draft = withOutlineDraft(graph, { projectId: 1, parentId: 3 })
  assert.deepEqual([...branchFoldsInView(draft, saved, 't1', draftKey)], ['p2'])
  assert.deepEqual([...branchFoldsInView(graph, saved, 't3', undefined, new Set(['t3']))], ['p2'])
  assert.deepEqual([...saved], ['p1', 't2', 't3', 'p2'])
  const filtered = filterOutline(graph, new Set([7]), 1)
  assert.equal(branchFoldsInView(filtered, saved, 't7'), saved)
  const prevEmpty = new Set<string>()
  assert.equal(branchFoldsInView(graph, new Set(), 't1', undefined, undefined, prevEmpty), prevEmpty)
  const prevSaved = new Set(['p1', 't2', 't3', 'p2'])
  assert.equal(branchFoldsInView(graph, saved, 'p1', undefined, undefined, prevSaved), prevSaved)
})

test('fold choices merge edits from another window and stay local if their write fails', () => {
  let saved = '["p1",null]'
  let writable = true
  const storage = {
    getItem: () => saved,
    setItem(_key: string, value: string) {
      if (!writable) throw new Error('Unavailable')
      saved = value
    },
  }
  const first = createFoldChoices(storage, 'folds')
  const second = createFoldChoices(storage, 'folds')
  assert.deepEqual([...first.current], ['p1'])
  first.set('t2', true)
  assert.deepEqual([...second.set('p1', false)], ['t2'])
  assert.deepEqual([...first.reload()], ['t2'])
  writable = false
  first.set('t3', true)
  assert.deepEqual([...first.set('t4', true)], ['t2', 't3', 't4'])
  assert.deepEqual([...first.reload()], ['t2', 't3', 't4'])
  assert.equal(saved, '["t2"]')
})

test('keeps scoped topics ordered and lets a hidden branch root navigate to its first result', () => {
  const branch = outline(projects, small, { projectId: 1, branch: 2 })
  assert.deepEqual([...topicsInScope(branch)].map(node => node.key), ['t2', 't3', 't4'])
  const filtered = filterOutline(branch, new Set([1, 4, 5]), 1)
  assert.deepEqual([...topicsInScope(filtered)].map(node => node.key), ['t2', 't4'])
  const scene = layoutOutline(filtered, new Set(), { layout: 'map', dependencies: dependencyLayout, index: indexTasks(small) })
  assert.equal(scene.root.width, 0)
  assert.deepEqual(scene.columns[0].nodes.map(node => node.topic.key), ['t4'])
  assert.equal(moveInMap(scene, filtered.root, 'ArrowRight'), 't4')
})

test('advances across matching topics in outline order and skips context ancestors', () => {
  const graph = outline(projects, small, { projectId: 1 })
  function shown(ids: number[]) {
    return layoutOutline(filterOutline(graph, new Set(ids), 1), new Set()).nodes
  }
  assert.equal(nextVisibleTask(graph, shown([1, 4]), 't3'), 't4')
  assert.equal(nextVisibleTask(graph, shown([1, 3]), 't4'), 't3')
  assert.equal(nextVisibleTask(graph, shown([3]), 't1'), 't3')
  assert.equal(nextVisibleTask(graph, shown([]), 't1'), undefined)
  assert.equal(nextVisibleTask(graph, shown([1, 4]), 't5'), undefined)
})

test('compresses completed cards by project and column together with their descendants and restores them on expand', () => {
  const tasks: Task[] = [
    { ...topic(1), status: 'done' }, topic(2), { ...topic(3), status: 'done' },
    { ...topic(4, 3), dependsOn: [1, 3] },
    { ...topic(5, 0, 2), status: 'done' }, { ...topic(6, 0, 2), status: 'done' },
  ]
  const graph = outline(projects, tasks)
  for (const layout of ['mind', 'map'] as const) {
    const source = layoutOutline(graph, new Set(), { layout, dependencies: dependencyLayout, index: indexTasks(tasks) })
    const key = completedColumnKey(source, source.nodes.get('t1')!)
    const result = foldCompletedColumns(source, new Set([key]))
    assert.equal(result.nodes.has('t1'), false)
    assert.equal(result.nodes.has('t3'), false)
    assert.equal(result.nodes.has('t4'), false)
    assert.deepEqual(result.nodes.get(key)?.completed, { count: 3, first: 't1', dropAfter: 't1' })
    for (const id of ['t2', 't5', 't6']) assert.equal(result.nodes.has(id), true)
    assert.equal(result.foldedTasks?.get('t4'), key)
    assert.equal(result.incoming.get('t4'), undefined)
    assert.equal(moveInOutline(result, key, 'ArrowRight'), undefined)
    assert.equal(result.nodes.get(projectKey(2))!.y < source.nodes.get(projectKey(2))!.y, true)
    assert.equal(result.height < source.height, true)
    assert.equal(source.nodes.has('t1'), true)
    assert.equal(source.nodes.has('t4'), true)
    // Expanding restores every collapsed parent and descendant intact.
    const expanded = foldCompletedColumns(source, new Set())
    assert.equal(expanded, source)
  }
})

test('remembers explicit completed-column choices and merges choices made in other windows', () => {
  const tasks: Task[] = [topic(1), topic(2), topic(3, 0, 2), topic(4, 0, 2)]
    .map(task => ({ ...task, status: 'done' }))
  const scene = layoutOutline(outline(projects, tasks), new Set())
  let saved = 'null'
  const storage = { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value } }
  const first = createColumnFolds(storage, 'folds')
  const second = createColumnFolds(storage, 'folds')
  const a = first.key(scene, scene.nodes.get('t1')!)
  const b = first.key(scene, scene.nodes.get('t3')!)
  first.set(a, true)
  second.set(b, true)
  const reopened = createColumnFolds(storage, 'folds')
  assert.equal(reopened.project(scene, new Set()).nodes.has(a), true)
  assert.equal(reopened.project(scene, new Set()).nodes.has(b), true)
  assert.equal(reopened.project(scene, new Set([a])).nodes.has('t1'), true)
  assert.equal(reopened.project(scene, new Set()).nodes.has('t1'), false)
  reopened.set(a, false)
  reopened.set(b, false)
  assert.equal(saved, '')
  assert.equal(createColumnFolds(storage, 'folds').project(scene, new Set()), scene)
})

test('collapses completed siblings without collecting items from another branch at the same depth', () => {
  const tasks: Task[] = [
    topic(1), topic(2), { ...topic(3, 1), status: 'done' }, { ...topic(4, 2), status: 'done' },
    { ...topic(5, 1), status: 'done' }, topic(6, 1), { ...topic(7, 2), status: 'done' },
  ]
  const scene = layoutOutline(outline(projects, tasks, { projectId: 1 }), new Set(), { index: indexTasks(tasks) })
  const siblingKey = completedColumnKey(scene, scene.nodes.get('t3')!)
  const otherKey = completedColumnKey(scene, scene.nodes.get('t4')!)
  assert.notEqual(siblingKey, otherKey)
  const collapsed = foldCompletedColumns(scene, new Set([siblingKey]))
  assert.equal(collapsed.nodes.get(siblingKey)?.completed?.count, 2)
  assert.equal(collapsed.nodes.get(siblingKey)?.completed?.dropAfter, 't5')
  assert.equal(collapsed.nodes.has('t4'), true)
  assert.equal(collapsed.nodes.has('t6'), true)
  assert.equal(collapsed.nodes.has('t7'), true)
  assert.equal(collapsed.nodes.get('t2')!.y, collapsed.nodes.get('t4')!.y)
  assert.equal(moveInOutline(collapsed, siblingKey, 'ArrowRight'), undefined)
  assert.equal(moveInOutline(collapsed, siblingKey, 'ArrowLeft'), 't1')
  assert.equal(moveInOutline(collapsed, siblingKey, 'ArrowDown'), 't6')
  assert.equal(foldCompletedColumns(scene, new Set([siblingKey]), new Set([siblingKey])), scene)
})

test('keeps explicit column folds for an open window when storage fails', () => {
  const tasks: Task[] = [topic(1), topic(2), topic(3, 0, 2), topic(4, 0, 2)]
    .map(task => ({ ...task, status: 'done' }))
  const scene = layoutOutline(outline(projects, tasks), new Set())
  const storage = { getItem() { throw new Error('Unavailable') }, setItem() { throw new Error('Unavailable') } }
  const folds = createColumnFolds(storage, 'folds')
  const a = folds.key(scene, scene.nodes.get('t1')!)
  const b = folds.key(scene, scene.nodes.get('t3')!)
  folds.set(a, true)
  folds.set(b, true)
  assert.equal(folds.project(scene, new Set()).nodes.has(a), true)
  assert.equal(folds.project(scene, new Set()).nodes.has(b), true)
  folds.set(a, false)
  assert.equal(folds.project(scene, new Set()).nodes.has('t1'), true)
  assert.equal(folds.project(scene, new Set()).nodes.has(b), true)
})

test('orders selected branches by the canvas and includes nested choices through their selected parent', () => {
  const graph = outline(projects, small)
  assert.deepEqual(selectedBranches(graph, new Set(['t5', 't4', 't2', 't1'])).map(task => task.id), [1, 2, 5])
  assert.deepEqual(selectedBranches(outline(projects, small, { branch: 2 }), new Set(['t1', 't3'])).map(task => task.id), [3])
  assert.deepEqual(selectedBranches(graph, new Set(['missing'])), [])
  const roots = new Set(['t2', 't6'])
  assert.equal(inSelectedBranch(graph, roots, 't4'), true)
  assert.equal(inSelectedBranch(graph, roots, 't6'), true)
  assert.equal(inSelectedBranch(graph, roots, 't5'), false)
  assert.equal(inSelectedBranch(graph, roots, 'missing'), false)
})

test('keeps persisted order and renders a draft locally in the requested gap', () => {
  const data = [topic(1), topic(2), topic(3, 0, 1, 20)]
  const base = outline(projects, data)
  const graph = withOutlineDraft(base, { projectId: 1, parentId: 0, afterId: 3 })
  assert.deepEqual(graph.topics.get(projectKey(1))?.children, [topicKey(3), draftKey, topicKey(1), topicKey(2)])
  assert.deepEqual(base.topics.get(projectKey(1))?.children, [topicKey(3), topicKey(1), topicKey(2)])
  assert.equal(base.topics.has(draftKey), false)
  assert.equal(graph.topics.get(topicKey(1)), base.topics.get(topicKey(1)))
  assert.equal(withOutlineDraft(base, { projectId: 1, parentId: 999 }), base)
  assert.equal(data.length, 3)
  assert.equal(graph.topics.get(draftKey)?.task, undefined)
})

test('creates placements from persisted relatives and forbids nesting a topic within itself', () => {
  const graph = outline(projects, small)
  assert.deepEqual(placement(graph, 't3', 'before'), { projectId: 1, parentId: 2, beforeId: 3 })
  assert.deepEqual(placement(graph, 't3', 'after'), { projectId: 1, parentId: 2, afterId: 3 })
  assert.deepEqual(placement(graph, 't3', 'child'), { projectId: 1, parentId: 3 })
  assert.deepEqual(placement(graph, 't3', 'outdent'), { projectId: 1, parentId: 0, afterId: 2 })
  assert.equal(placement(graph, 't2', 'outdent'), undefined)
  assert.deepEqual(placement(graph, 't3', 'down'), { projectId: 1, parentId: 2, afterId: 4 })
  assert.deepEqual(placement(graph, 't4', 'up'), { projectId: 1, parentId: 2, beforeId: 3 })
  assert.equal(placement(graph, 't3', 'up'), undefined)
  assert.deepEqual(placement(graph, 'p1', 'child'), { projectId: 1, parentId: 0 })
  assert.equal(placement(graph, 'p1', 'before'), undefined)
  assert.deepEqual(placement(graph, 't4', 'indent'), { projectId: 1, parentId: 3 })
  assert.equal(placement(graph, 't3', 'indent'), undefined)
  assert.ok(wouldNestInItself(graph, 't2', 't4'))
  assert.equal(wouldNestInItself(graph, 't2', 'p2'), false)
})

test('retains ancestor context for search and exposes results inside folded branches', () => {
  const graph = filterOutline(outline(projects, small), new Set([4]))
  assert.equal(graph.topics.get('t2')?.context, true)
  assert.equal(graph.topics.get('t4')?.context, false)
  assert.deepEqual(graph.topics.get(workspaceKey)?.children, ['p1'])
  const viewed = layoutOutline(graph, new Set(['t2']))
  assert.deepEqual([...viewed.nodes.keys()].sort(), ['p1', 't2', 't4', workspaceKey])
})

test('appends a draft to its branch when the original sibling is no longer present', () => {
  const graph = withOutlineDraft(outline(projects, small), { projectId: 1, parentId: 2, afterId: 900 })
  assert.deepEqual(graph.topics.get('t2')?.children, ['t3', 't4', draftKey])
  assert.equal(placement(graph, draftKey, 'child'), undefined)
  assert.equal(placement(graph, 't900', 'up'), undefined)
})

test('lays out project lanes and parent-to-child columns on desktop and narrow screens', () => {
  const graph = outline(projects, small)
  const wide = layoutOutline(graph, new Set())
  const narrow = layoutOutline(graph, new Set(), { viewport: 390 })
  for (const view of [wide, narrow]) {
    assert.equal(view.columns.length, 2)
    assert.equal(view.nodes.get('p2')!.x, view.nodes.get('p1')!.x)
    assert.ok(view.nodes.get('p2')!.y > view.nodes.get('t4')!.y)
    const parent = view.nodes.get('t2')!
    assert.ok(view.nodes.get('t3')!.x > parent.x+parent.width)
    assert.equal(view.nodes.get('t3')!.y, parent.y)
    assert.ok(view.nodes.get('t4')!.y > parent.y)
    const all = [...view.nodes.values()].filter(node => node.width)
    for (let i = 0; i < all.length; i++) for (const other of all.slice(i+1)) assert.equal(intersects(all[i], other), false)
  }
  assert.equal(moveInOutline(wide, 't2', 'ArrowRight'), 't3')
  assert.equal(moveInOutline(wide, 't3', 'ArrowDown'), 't4')
  assert.equal(moveInOutline(wide, 't4', 'ArrowLeft'), 't2')
  assert.equal(moveInOutline(wide, workspaceKey, 'Home'), 'p1')
  assert.equal(moveInOutline(wide, workspaceKey, 'End'), 'p3')
})

test('fits a readable overview and falls back to width on long or deep diagrams', () => {
  const viewport = { width: 1150, height: 810 }
  assert.deepEqual(fitDiagram({ width: 332, height: 451 }, viewport), { zoom: 1, overview: true })
  assert.deepEqual(fitDiagram({ width: 800, height: 820 }, viewport), { zoom: .97, overview: true })
  assert.deepEqual(fitDiagram({ width: 332, height: 380615 }, viewport), { zoom: 1, overview: false })
  assert.deepEqual(fitDiagram({ width: 1200, height: 4000 }, viewport), { zoom: .94, overview: false })
  assert.deepEqual(fitDiagram({ width: 1646, height: 223 }, viewport), { zoom: .69, overview: true })
  assert.deepEqual(fitDiagram({ width: 2400, height: 223 }, viewport), { zoom: .47, overview: true })
  assert.deepEqual(fitDiagram({ width: 5000, height: 223 }, viewport), { zoom: .25, overview: false })
  assert.deepEqual(fitDiagram({ width: 1000, height: 1000 }, { width: 562, height: 562 }),
    { zoom: .55, overview: true })
  assert.deepEqual(fitDiagram({ width: 1000, height: 1000 }, { width: 262, height: 262 }),
    { zoom: .25, overview: true })
})

test('computes bottom-up parent progress rollups and hides redundant single-project heading when requested', () => {
  const tasks: Task[] = [
    { id: 1, projectId: 1, parentId: 0, title: '父任务', status: 'todo', owner: '', version: 1, position: 1024, dependsOn: [] },
    { id: 2, projectId: 1, parentId: 1, title: '已完成子项', status: 'done', owner: '', version: 1, position: 1024, dependsOn: [] },
    { id: 3, projectId: 1, parentId: 1, title: '待开始子项', status: 'todo', owner: '', version: 1, position: 2048, dependsOn: [] },
    { id: 4, projectId: 1, parentId: 3, title: '受阻孙项', status: 'todo', owner: '', version: 1, position: 1024, dependsOn: [3] },
  ]
  const graph = outline(projects.slice(0, 1), tasks, { projectId: 1 })
  const idx = indexTasks(tasks)
  const scene = layoutOutline(graph, new Set(['t3']), { index: idx, hideProjectHeading: true })
  assert.equal(scene.headings.length, 0)
  assert.deepEqual(scene.root.children, ['t1'])
  assert.deepEqual(scene.nodes.get('t1')?.rollup, { done: 1, total: 3, blocked: 1 })
  assert.deepEqual(scene.nodes.get('t3')?.rollup, { done: 0, total: 1, blocked: 1 })
  assert.equal(scene.nodes.get('t2')?.rollup, undefined)
})

test('restores the fitted card only when the document lost focus', () => {
  const body = {}
  const document = { body, activeElement: body }
  const focus: FocusOptions[] = []
  const viewport = {
    ownerDocument: document,
    querySelector(selector: string) {
      assert.equal(selector, '[data-mind-key="t3"]')
      return { focus: (options: FocusOptions) => focus.push(options) }
    },
  } as unknown as HTMLElement
  restoreFitFocus(viewport, 't3')
  document.activeElement = { otherControl: true }
  restoreFitFocus(viewport, 't3')
  assert.deepEqual(focus, [{ preventScroll: true }])
})

test('fits a compact diagram around its center and keeps the selected card focused', async () => {
  const scene = shallowRef(layoutOutline(outline(projects, small, { projectId: 1 }), new Set()))
  const selected = ref('t3')
  const zoom = ref(1.5)
  const body = {}
  const actions: unknown[] = []
  const viewport = {
    clientWidth: 1000, clientHeight: 800, scrollWidth: 1080,
    ownerDocument: { body, activeElement: body },
    scrollTo(left: number, top: number) { actions.push([zoom.value, left, top]) },
    querySelector(selector: string) {
      return { focus: (options: FocusOptions) => actions.push([selector, options]) }
    },
  } as unknown as HTMLElement
  await fitViewport(viewport, {
    scene, selected, zoom, editor: ref<string>(),
    async setZoom() { assert.fail('the diagram fits at its normal reading size') },
    async reveal() { assert.fail('overview keeps all cards in view') },
    readCamera() { actions.push('read') },
    scrolled() { actions.push('scroll') },
  }, selected.value)
  assert.deepEqual(actions, ['read', [1, 40, 0], 'read', 'scroll', ['[data-mind-key="t3"]', { preventScroll: true }]])
})

test('ignores a pending fit when the view has opened another project', async () => {
  const before = layoutOutline(outline(projects, small, { projectId: 1 }), new Set())
  const after = layoutOutline(outline(projects, small, { projectId: 2 }), new Set())
  const outcomes: unknown[][] = []
  for (const width of [1000, 120]) {
    const scene = shallowRef(before)
    const selected = ref('t3')
    const zoom = ref(1.5)
    const body = {}
    const actions: unknown[] = []
    const viewport = {
      clientWidth: width, clientHeight: 800, scrollWidth: 1080,
      ownerDocument: { body, activeElement: body },
      scrollTo() { actions.push('scroll') },
      querySelector() { return { focus: () => actions.push('focus') } },
    } as unknown as HTMLElement
    let finishZoom!: () => void
    const zoomSettled = new Promise<void>(resolve => { finishZoom = resolve })
    const fitting = fitViewport(viewport, {
      scene, selected, zoom, editor: ref<string>(),
      async setZoom(value) {
        actions.push(value)
        await zoomSettled
      },
      async reveal() { actions.push('reveal') },
      readCamera() { actions.push('read') },
      scrolled() { actions.push('changed') },
    }, selected.value)
    scene.value = after
    selected.value = 't5'
    finishZoom()
    await fitting
    outcomes.push(actions)
  }
  assert.deepEqual(outcomes, [['read'], ['read', .25]])
})

test('fits a narrow viewport after cards reflow in the same diagram', async () => {
  const graph = outline(projects, small, { projectId: 1 })
  const scene = shallowRef(layoutOutline(graph, new Set()))
  const selected = ref('t3')
  const zoom = ref(1.5)
  const actions: unknown[] = []
  const body = {}
  const viewport = {
    clientWidth: 120, clientHeight: 800,
    ownerDocument: { body, activeElement: body },
    querySelector(selector: string) {
      return { focus: (options: FocusOptions) => actions.push([selector, options]) }
    },
  } as unknown as HTMLElement
  await fitViewport(viewport, {
    scene, selected, zoom, editor: ref<string>(),
    async setZoom(value) {
      zoom.value = value
      scene.value = layoutOutline(graph, new Set(), { cardWidth: 276 })
    },
    async reveal(key) { actions.push(key) },
    readCamera() {},
    scrolled() { assert.fail('the diagram needs a reading-size viewport') },
  }, selected.value)
  assert.equal(zoom.value, .25)
  assert.deepEqual(actions, ['t3', ['[data-mind-key="t3"]', { preventScroll: true }]])
})

test('makes room above the card only where it crosses the toolbar', () => {
  const toolbar = { x: 18, y: 14, width: 180, height: 33 }
  assert.equal(canvasTopInset({ x: 131, width: 146 }, toolbar, 20), 55)
  assert.equal(canvasTopInset({ x: 231, width: 146 }, { ...toolbar, x: toolbar.x+100, y: toolbar.y+40 }, 20, 40), 55)
  assert.equal(canvasTopInset({ x: 198, width: 146 }, toolbar, 20), 20)
  assert.equal(canvasTopInset({ x: -128, width: 146 }, toolbar, 20), 20)
  assert.equal(canvasTopInset({ x: 131, width: 146 }, undefined, 20), 20)
  assert.equal(canvasTopInset({ x: 131, width: 146 }, { ...toolbar, y: -55 }, 20), 20)
})

test('folds and focuses without changing the underlying hierarchy', () => {
  const graph = outline(projects, small, { branch: 2 })
  const focused = layoutOutline(graph, new Set(['t2']))
  assert.equal(focused.root.topic.key, 't2')
  assert.deepEqual([...focused.nodes.keys()], ['t2', 't3', 't4'])
  const whole = layoutOutline(outline(projects, small), new Set(['t2']))
  assert.equal(whole.nodes.has('t3'), false)
  assert.equal(whole.nodes.get('t2')?.topic.children.length, 2)
})

test('keeps the first child beside its parent across adjacent multi-row branches', () => {
  const tasks = [...small, topic(7), topic(8, 7), topic(9, 4)]
  const scene = layoutOutline(outline(projects, tasks, { projectId: 1 }), new Set())
  const parent = scene.nodes.get('t7')!
  const child = scene.nodes.get('t8')!
  assert.equal(child.y, parent.y)
  assert.ok(child.y >= scene.nodes.get('t4')!.y + child.height)
  assert.deepEqual(scene.incoming.get('t8')?.[0].points.map(p => p.y), [parent.y + parent.height/2, parent.y + parent.height/2])
})

test('keeps project headings in the viewport and lets the keyboard enter or leave a project lane', () => {
  const graph = outline(projects, small)
  const scene = layoutOutline(graph, new Set(), { layout: 'map', dependencies: dependencyLayout })
  const first = scene.nodes.get('p1')!
  assert.ok(visibleTopics(scene, { x: first.x, y: first.y, width: 120, height: first.height }).includes(first))
  assert.equal(moveInMap(scene, 'p1', 'ArrowLeft'), undefined)
  assert.equal(moveInMap(scene, 'p1', 'ArrowRight'), 't1')
  assert.equal(moveInMap(scene, 't1', 'ArrowUp'), 'p1')
  assert.equal(moveInMap(scene, 'p1', 'ArrowDown'), 'p2')
  assert.equal(moveInMap(scene, 't900', 'ArrowDown'), undefined)
  assert.equal(moveInMap(scene, 'p1', 'Home'), 'p1')
  assert.equal(moveInMap(scene, 'p1', 'End'), 'p3')
})

test('aligns default card sizes in both graph layouts and wraps long titles', () => {
  const tasks = [
    topic(1), { ...topic(2), title: '长标题保持列对齐'.repeat(5) },
    { ...topic(3, 1), dependsOn: [1] }, { ...topic(4, 1), dependsOn: [1], title: '子主题标题会在卡片内部换行'.repeat(4) },
  ]
  const graph = outline(projects, tasks, { projectId: 1 })
  const index = indexTasks(tasks)
  for (const layout of ['mind', 'map'] as const) {
    for (const cardSize of ['compact', 'roomy'] as const) {
      const scene = layoutOutline(graph, new Set(), { layout, dependencies: dependencyLayout, index, cardSize })
      const width = cardSize === 'compact' ? 204 : 236
      assert.equal(scene.columns.length, 2)
      for (const column of scene.columns) {
        assert.equal(column.right - column.left, width)
        assert.ok(column.nodes.every(node => node.x === column.left && node.width === width))
      }
      assert.ok(scene.nodes.get('t2')!.height > scene.nodes.get('t1')!.height)
      assert.ok(scene.nodes.get('t4')!.height > scene.nodes.get('t3')!.height)
    }
  }
})

test('keeps a uniform gutter and connects the card edges at custom widths', () => {
  const tasks = [topic(1), { ...topic(2, 1), dependsOn: [1] }, { ...topic(3, 1), dependsOn: [1] }]
  const graph = outline(projects, tasks, { projectId: 1 })
  const index = indexTasks(tasks)
  for (const cardWidth of [128, 310, 388]) {
    for (const layout of ['mind', 'map'] as const) {
      const scene = layoutOutline(graph, new Set(), { layout, dependencies: dependencyLayout, cardWidth, index })
      const parent = scene.nodes.get('t1')!
      const child = scene.nodes.get('t3')!
      const edge = scene.incoming.get('t3')![0]
      assert.ok(scene.columns.every(column => column.nodes.every(node => node.width === cardWidth)))
      assert.equal(child.x - parent.x - parent.width, scene.gap)
      assert.equal(edge.points[0].x, parent.x + cardWidth + 2)
      assert.equal(edge.points.at(-1)?.x, child.x - 2)
    }
  }
})

test('keeps the column widths and gutters while inserting an inline draft', () => {
  const graph = outline(projects, small, { projectId: 1 })
  const draft = withOutlineDraft(graph, { projectId: 1, parentId: 0, afterId: 2 })
  const before = layoutOutline(graph, new Set())
  const after = layoutOutline(draft, new Set())
  assert.equal(after.nodes.get(draftKey)?.width, before.cardWidth)
  assert.equal(after.width, before.width)
  assert.equal(after.nodes.get('t3')?.x, before.nodes.get('t3')?.x)
})

test('consolidates thousands of hierarchy links into a shared rail and virtualizes task cards', () => {
  const tasks = [topic(1), ...Array.from({ length: 4999 }, (_, i) => topic(i+2,1))]
  const scene = layoutOutline(outline(projects, tasks, { projectId: 1 }), new Set())
  const box = { x: 250, y: 31201, width: 650, height: 730 }
  assert.equal(scene.nodes.size, 5001)
  const found = visibleTopics(scene, box)
  const expected = [...scene.nodes.values()].filter(node => intersects(node, box))
  assert.deepEqual(found.map(n => n.topic.key), expected.map(n => n.topic.key))
  assert.ok(found.length > 5 && found.length < 15)
  const ink = denseLinkInk(scene.links).get('hierarchy')!
  assert.equal(ink.vertical.length, 1)
  assert.equal(ink.tips.length, 4999)
})

test('routes animated links from the same intermediate positions as the cards', () => {
  const scene = layoutOutline(outline(projects, small), new Set())
  const source = scene.nodes.get('t2')!
  const child = scene.nodes.get('t3')!
  const from = { ...source, y: source.y-12 }
  const to = { ...child, x: child.x+5, y: child.y+9 }
  const points = routeLink(from, to, 1, scene.gap)
  assert.deepEqual(points[0], { x: source.x+source.width+2, y: from.y+source.height/2 })
  assert.deepEqual(points.at(-1), { x: to.x-2, y: to.y+child.height/2 })
})

test('walks deep hierarchies iteratively', () => {
  const items = Array.from({ length: 12000 }, (_, i) => topic(i+1, i))
  const scene = layoutOutline(outline(projects, items, { projectId: 1 }), new Set())
  assert.equal(scene.nodes.size, 12001)
  assert.equal(scene.nodes.get('t12000')?.layer, 12001)
})

test('packs short children tightly beside a tall parent and keeps folded lanes overlap-free', () => {
  const longTitle = '这是一个很长的父任务标题用于验证子节点自适应紧凑排列效果。'.repeat(2)
  const items = [
    { ...topic(1), title: longTitle },
    { ...topic(2, 1), status: 'done' as const },
    { ...topic(3, 1), status: 'done' as const },
    { ...topic(4, 1), status: 'done' as const },
    topic(5),
  ]
  const scene = layoutOutline(outline(projects, items, { projectId: 1 }), new Set())
  const parent = scene.nodes.get('t1')!
  const firstChild = scene.nodes.get('t2')!
  const secondChild = scene.nodes.get('t3')!
  const sibling = scene.nodes.get('t5')!
  assert.ok(parent.height > firstChild.height)
  assert.equal(firstChild.y, parent.y)
  assert.equal(secondChild.y, firstChild.y + firstChild.height + 12)
  assert.ok(sibling.y >= parent.y + parent.height + 12)
  const groupKey = completedColumnKey(scene, firstChild)
  const folded = foldCompletedColumns(scene, new Set([groupKey]))
  const foldedParent = folded.nodes.get('t1')!
  const foldedSibling = folded.nodes.get('t5')!
  assert.equal(foldedSibling.y, foldedParent.y + foldedParent.height + 12)
})
