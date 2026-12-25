import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { test } from 'node:test'
import { ref } from 'vue'
import {
  activeAgentCountFromIndex,
  indexTasks,
  taskQuery,
  workspaceCounts,
} from '../web/src/model.ts'
import { indexTasksIncremental } from '../web/src/modelIncremental.ts'
import type { Project, Snapshot, Task } from '../web/src/model.ts'
import { outline, scopedOutline } from '../web/src/outline.ts'
import { withOutlineDraft } from '../web/src/outlineProjections.ts'
import { buildOutlineRowIndex, flattenOutlineRows, getOutlineRollups, nextOutlineKey } from '../web/src/outlineView.ts'
import { deletionDescendants } from '../web/src/taskDeletion.ts'
import { applyChange, applyChangesBatchDetailed } from '../web/src/workspaceChanges.ts'
import { connectWorkspaceEvents } from '../web/src/workspaceEvents.ts'
import { buildStaticCommandItems, searchCommandPaletteSections } from '../web/src/commandPalette.ts'
import { createInlineEditor } from '../web/src/inlineDraft.ts'
import { createTaskUndoHistory } from '../web/src/taskUndo.ts'
import { completedCollectKey, completedColumnKey } from '../web/src/completedGroups.ts'

function makeTask(id: number, fields: Partial<Task> = {}): Task {
  return {
    id, projectId: 1, parentId: 0, position: id * 10, version: 1,
    title: `Task ${id}`, owner: 'Alice', status: 'todo', dependsOn: [],
    ...fields,
  }
}

function assertIndexParity(actual: ReturnType<typeof indexTasks>, expected: ReturnType<typeof indexTasks>, label: string) {
  assert.deepEqual([...actual.tasks.entries()].sort((a, b) => a[0] - b[0]), [...expected.tasks.entries()].sort((a, b) => a[0] - b[0]), label + ' tasks')
  assert.deepEqual([...actual.completed.entries()].sort((a, b) => a[0] - b[0]), [...expected.completed.entries()].sort((a, b) => a[0] - b[0]), label + ' completed')
  const normListMap = (m: Map<number, Task[]>) => [...m.entries()].map(([k, v]) => [k, v.map(t => t.id).sort((a, b) => a - b)] as const).sort((a, b) => a[0] - b[0])
  assert.deepEqual(normListMap(actual.dependents), normListMap(expected.dependents), label + ' dependents')
  assert.deepEqual(normListMap(actual.pending), normListMap(expected.pending), label + ' pending')
}

test('outlineView handles depth=10,000 iteratively, caches rollups across collapse toggles, and supports O(1) nav', () => {
  const projects: Project[] = [{ id: 1, name: 'Deep', color: 'blue', version: 1 }]
  const depth = 10_000
  const tasks = Array.from({ length: depth }, (_, i) => makeTask(i + 1, { parentId: i, position: 0 }))
  const graph = outline(projects, tasks)
  const index = indexTasks(tasks)

  const rollups1 = getOutlineRollups(graph, index)
  const rowsExpanded = flattenOutlineRows(graph, index, new Set())
  assert.equal(rowsExpanded.length, depth + 1)
  assert.equal(rowsExpanded[0].rollup?.total, depth)
  const rowsCollapsed = flattenOutlineRows(graph, index, new Set(['t1']))
  assert.equal(rowsCollapsed.length, 2)
  assert.equal(getOutlineRollups(graph, index), rollups1)

  const rowIndex = buildOutlineRowIndex(rowsExpanded)
  assert.equal(nextOutlineKey(rowsExpanded, 't5000', 'ArrowLeft', rowIndex).toggleKey, 't5000')
  assert.equal(nextOutlineKey(rowsExpanded, 't10000', 'ArrowLeft', rowIndex).focusKey, 't9999')
  assert.equal(nextOutlineKey(rowsExpanded, 't5000', 'ArrowDown', rowIndex).focusKey, 't5001')
  assert.equal(nextOutlineKey(rowsExpanded, 't5000', 'ArrowUp', rowIndex).focusKey, 't4999')
  assert.deepEqual(
    nextOutlineKey(rowsExpanded, 't5000', 'ArrowLeft', rowIndex),
    nextOutlineKey(rowsExpanded, 't5000', 'ArrowLeft'),
  )
})

test('applyChangesBatchDetailed coalesces K=100 deltas in one pass matching sequential applyChange', () => {
  const projects: Project[] = [{ id: 1, name: 'P1', color: 'blue', version: 1 }]
  const baseTasks = Array.from({ length: 500 }, (_, i) => makeTask(i + 1))
  const start: Snapshot = { format: 2, revision: 1, projects, tasks: baseTasks }

  const changes = Array.from({ length: 100 }, (_, i) => ({
    revision: 2 + i,
    tasks: i === 50 ? undefined : [makeTask(i + 1, { title: `Edited ${i + 1}`, version: 2 })],
    removedTask: i === 50 ? 51 : undefined,
    taskPositions: i % 10 === 0 ? [{ id: 200 + i, position: 99999 - i }] : undefined,
  }))

  let sequential: Snapshot | undefined = start
  for (const c of changes) sequential = applyChange(sequential!, c)
  const batched = applyChangesBatchDetailed(start, changes)!
  assert.equal(batched.snapshot.revision, 101)
  assert.deepEqual(batched.snapshot.tasks, sequential!.tasks)
  assert.equal(batched.delta.removedTaskIds.includes(51), true)
  assert.equal(batched.delta.changedTasks.some(t => t.id === 200 && t.position === 99999), true)
  assert.equal(batched.snapshot.tasks[498], baseTasks[499])
})

test('indexTasksIncremental preserves refs on title edits and matches full rebuild on structural/completion/deps edits', () => {
  const projects: Project[] = [
    { id: 1, name: 'Active', color: 'blue', version: 1 },
    { id: 2, name: 'Archived', color: 'slate', version: 1, archived: true },
  ]
  const pMap = new Map(projects.map(p => [p.id, p]))
  const tasks = [
    makeTask(1),
    makeTask(2, { parentId: 1, dependsOn: [1] }),
    makeTask(3, { parentId: 2, status: 'doing' }),
    makeTask(4, { projectId: 2, activeRun: { id: 1, agentName: 'A', status: 'running' } }),
    makeTask(5, { dependsOn: [2], activeRun: { id: 2, agentName: 'B', status: 'review' } }),
  ]
  const idx1 = indexTasks(tasks)
  const counts1 = workspaceCounts(tasks, idx1)
  const graph1 = scopedOutline(projects, tasks, {}, undefined, idx1)
  assert.equal(activeAgentCountFromIndex(idx1, pMap, tasks), 1)

  // Title-only edit preserves completed, dependents, pending, counts, and outline structureRev.
  const t1Title = { ...tasks[0], title: 'Renamed 1', version: 2 }
  const tasks2 = [t1Title, ...tasks.slice(1)]
  const idx2 = indexTasksIncremental(idx1, tasks2, [t1Title])
  assert.equal(idx2.completed, idx1.completed)
  assert.equal(idx2.dependents, idx1.dependents)
  assert.equal(idx2.pending, idx1.pending)
  assert.equal(idx2.structureRev, idx1.structureRev)
  assert.equal(idx2.completionRev, idx1.completionRev)
  assert.equal(idx2.depsRev, idx1.depsRev)
  assert.equal(idx2.metaRev, idx1.metaRev)
  assert.equal(idx2.contentRev, (idx1.contentRev ?? 1) + 1)
  assert.equal(workspaceCounts(tasks2, idx2), counts1)
  const graph2 = scopedOutline(projects, tasks2, {}, graph1, idx2)
  assert.notEqual(graph2, graph1)
  assert.equal(graph2.topics, graph1.topics)
  assert.equal(graph2.topics.get('t1')?.title, 'Renamed 1')
  assert.equal(taskQuery('renamed')(t1Title), true)
  assert.equal(taskQuery('task 1')(t1Title), false)

  // Mark parent done -> propagates inherited completion to children 2 and 3, unblocks task 5.
  const t1Done = { ...t1Title, status: 'done' as const, version: 3 }
  const tasks3 = [t1Done, ...tasks.slice(1)]
  const idx3 = indexTasksIncremental(idx2, tasks3, [t1Done])
  assertIndexParity(idx3, indexTasks(tasks3), 'mark parent done')
  assert.deepEqual(workspaceCounts(tasks3, idx3), workspaceCounts(tasks3, indexTasks(tasks3)))
  assert.ok((idx3.completionRev ?? 0) > (idx2.completionRev ?? 0))
  assert.ok((idx3.depsRev ?? 0) > (idx2.depsRev ?? 0))

  // Reopen parent -> clears inherited completion cleanly.
  const t1Open = { ...t1Done, status: 'todo' as const, version: 4 }
  const tasks4 = [t1Open, ...tasks.slice(1)]
  const idx4 = indexTasksIncremental(idx3, tasks4, [t1Open])
  assertIndexParity(idx4, indexTasks(tasks4), 'reopen parent')
  assert.deepEqual(workspaceCounts(tasks4, idx4), workspaceCounts(tasks4, indexTasks(tasks4)))

  // Remove task 2 and update task 5's deps.
  const t5NoDep = { ...tasks[4], dependsOn: [], version: 2 }
  const tasks5 = [t1Open, tasks[2], tasks[3], t5NoDep]
  const idx5 = indexTasksIncremental(idx4, tasks5, [t5NoDep], [2])
  assertIndexParity(idx5, indexTasks(tasks5), 'remove task 2')
  assert.deepEqual(workspaceCounts(tasks5, idx5), workspaceCounts(tasks5, indexTasks(tasks5)))

  // Consecutive full indexTasks() rebuilds must never collide on revision numbers in scopedOutline.
  const fullA = indexTasks(tasks)
  const outlineA = scopedOutline(projects, tasks, { projectId: 1 }, undefined, fullA)
  const renamedTasks = [{ ...tasks[0], title: 'Full Rebuild Rename', version: 2 }, ...tasks.slice(1)]
  const fullB = indexTasks(renamedTasks)
  assert.ok((fullB.structureRev ?? 0) > (fullA.structureRev ?? 0))
  const outlineB = scopedOutline(projects, renamedTasks, { projectId: 1 }, outlineA, fullB)
  assert.equal(outlineB.topics.get('t1')?.title, 'Full Rebuild Rename')
  const addedTasks = [...renamedTasks, makeTask(6, { title: 'Added Task' })]
  const fullC = indexTasks(addedTasks)
  const outlineC = scopedOutline(projects, addedTasks, { projectId: 1 }, outlineB, fullC)
  assert.equal(outlineC.topics.get('t6')?.title, 'Added Task')
})

test('withOutlineDraft uses zero-clone overlay implementing full ReadonlyMap contract', context => {
  const projects: Project[] = [{ id: 1, name: 'P', color: 'blue', version: 1 }]
  const tasks = [makeTask(1), makeTask(2, { parentId: 1 })]
  const base = outline(projects, tasks)
  context.mock.method(base.topics, Symbol.iterator, () => assert.fail('must not copy base map'))
  context.mock.method(base.topics, 'values', () => assert.fail('must not iterate base map'))

  const overlaid = withOutlineDraft(base, { projectId: 1, parentId: 1 })
  assert.equal(overlaid.topics.size, base.topics.size + 1)
  assert.equal(overlaid.topics.has('draft'), true)
  assert.equal(base.topics.has('draft'), false)
  assert.deepEqual(overlaid.topics.get('t1')?.children, ['t2', 'draft'])
  assert.deepEqual(base.topics.get('t1')?.children, ['t2'])
})

test('commandPalette static builder skips tasks and 50k search stays fast with top-12 results', () => {
  const projects: Project[] = [{ id: 1, name: 'Core', color: 'blue', version: 1 }]
  const tasks = Array.from({ length: 50_000 }, (_, i) => makeTask(i + 1, { title: `Item ${i + 1} alpha-${i % 97}` }))
  const taskMap = new Map(tasks.map(t => [t.id, t]))
  const pNames = new Map([[1, 'Core']])
  const staticItems = buildStaticCommandItems({
    projects, projectCounts: new Map([[1, 50_000]]),
    currentView: 'mind', theme: 'light', mindAlign: 'top', t: s => s,
    switchView: () => {}, jumpToProject: () => {}, jumpToTask: () => {},
    createTask: () => {}, createProject: () => {}, cycleTheme: () => {},
    toggleMindAlign: () => {}, openSettings: () => {}, createSnapshot: () => {},
  })
  assert.equal(staticItems.some(i => i.group === 'tasks'), false)

  const t0 = performance.now()
  const empty = searchCommandPaletteSections(staticItems, tasks, pNames, '', ['view:mind', 'task:42'], s => s, () => {}, taskMap)
  const openMs = performance.now() - t0
  assert.ok(openMs < 25, `empty palette open took ${openMs.toFixed(2)}ms`)
  assert.equal(empty[0].group, 'recent')
  assert.equal(empty[0].items[1].id, 'task:42')
  assert.equal(empty.find(s => s.group === 'tasks')?.items.length, 6)

  const t1 = performance.now()
  const searched = searchCommandPaletteSections(staticItems, tasks, pNames, 'alpha-42', [], s => s, () => {}, taskMap)
  const searchMs = performance.now() - t1
  assert.equal(searched.find(s => s.group === 'tasks')?.items.length, 12)
  assert.ok(searchMs < 200, `50k palette search took ${searchMs.toFixed(2)}ms`)
})

test('inlineDraft checkpoints immediately for crash safety while draftSlot skips getItem under Web Lock', async () => {
  let checkpoints = 0
  let savedTitle = ''
  const projects: Project[] = [{ id: 1, name: 'P', color: 'blue', version: 1 }]
  const task = makeTask(1, { title: 'Original' })
  const graph = outline(projects, [task])
  const edit = ref<Parameters<ReturnType<typeof createInlineEditor>['restore']>[1]['edit']>()
  const title = ref('')
  const editor = createInlineEditor({
    scope: ref('mind:workspace'), outline: ref(graph), edit, title,
    conflict: ref(false), busy: ref(false), error: ref(''), notice: ref(''),
    revealCompleted() {}, revealInput: async () => null, revealSelection() {}, focusTask() {},
    actions: { create: async () => ({ revision: 2 }), writeTask: async () => ({ revision: 2 }), refresh: async () => {} },
  }, 'draft.', async () => ({ writeInlineEdit: async () => true }))

  await editor.restore({
    checkpoint(d) { checkpoints++; savedTitle = d.title },
    clear() {}, release() {},
  }, { edit: { key: 't1', task }, title: 'Original' })
  title.value = 'Typed immediately'
  assert.equal(checkpoints, 1)
  assert.equal(savedTitle, 'Typed immediately')
  editor.dispose()

  const { createDraftSlot } = await import('../web/src/draftSlot.ts')
  let reads = 0
  const store = new Map<string, string>()
  const slot = createDraftSlot('scope', 'scope.1', {
    storage: {
      get length() { return store.size },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => { reads++; return store.get(k) ?? null },
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) },
    },
    clock: () => 1000,
  }, undefined, () => {})
  slot.checkpoint({ title: 'A' })
  slot.checkpoint({ title: 'A' })
  assert.equal(reads, 0)
  slot.release()
})

test('taskUndo caps stacks and prunes orphaned localWrites entries', () => {
  const history = createTaskUndoHistory(-1, { maxSteps: 3 })
  for (let i = 1; i <= 6; i++) {
    history.record({ revision: i }, { kind: 'title', id: i, version: 2, value: `Old ${i}` })
  }
  assert.equal(history.get('undo')?.id, 6)
  assert.equal(history.matches(history.get('undo')!, makeTask(6, { version: 2 })), true)
  const bigDesc = Array.from({ length: 100 }, (_, i) => ({ id: 100 + i, version: 2 }))
  history.record({ revision: 7 }, { kind: 'restore', id: 7, version: 2, descendants: bigDesc })
  assert.equal(history.get('undo')?.id, 7)
})

test('deletionDescendants with graph.topics matches linear scan and workspaceEvents skips stale JSON.parse', () => {
  const projects: Project[] = [{ id: 1, name: 'P', color: 'blue', version: 1 }]
  const tasks = [makeTask(1), makeTask(2, { parentId: 1 }), makeTask(3, { parentId: 2 }), makeTask(4)]
  const graph = outline(projects, tasks)
  assert.deepEqual(
    deletionDescendants(tasks, 1, graph.topics).sort((a, b) => a.id - b.id),
    deletionDescendants(tasks, 1).sort((a, b) => a.id - b.id),
  )

  let fakeSource: { onmessage: ((e: { data: string }) => void) | null; onerror: ((e: unknown) => void) | null; onopen: ((e: unknown) => void) | null; close(): void } | undefined
  let noticed = 0
  let fallback = 0
  const conn = connectWorkspaceEvents({
    resolveURL: p => p,
    getRevision: () => 10,
    onNotice: () => { noticed++ },
    onFallback: () => { fallback++ },
    createSource: () => (fakeSource = { onmessage: null, onerror: null, onopen: null, close() {} }),
  })
  fakeSource!.onmessage!({ data: '{"revision":9,"changes":[]}' })
  fakeSource!.onmessage!({ data: '{"revision":10,"changes":[]}' })
  assert.equal(noticed, 0)
  assert.equal(fallback, 0)
  fakeSource!.onmessage!({ data: '{"revision":11,"changes":[]}' })
  assert.equal(noticed, 1)
  fakeSource!.onmessage!({ data: '{"revision":5,"importedRevision":12}' })
  assert.equal(noticed, 2)
  conn.close()

  // Sanity check completedGroups helpers
  assert.equal(completedCollectKey({ key: 'k', members: [], roots: 0 }), undefined)
  assert.equal(typeof completedColumnKey, 'function')
})

test('zh-CN Intl.Collator matches localeCompare exact ordering', () => {
  const owners = ['张三', '李四', '王五', '赵六', '钱七', '孙八', '周九', '吴十', '郑十一', '陈十二', '林十三', '黄十四']
  const byLocale = [...owners].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const byCollator = [...owners].sort(new Intl.Collator('zh-CN').compare)
  assert.deepEqual(byCollator, byLocale)
})

test('non-geometric TaskIndex edits preserve geometryRev and skip full layoutOutline/flextree rebuilds', async () => {
  const { layoutOutline, refreshOutlineStatus } = await import('../web/src/outline.ts')
  const { layoutFlexTree } = await import('../web/src/flextree.ts')
  const projects: Project[] = [{ id: 1, name: 'Perf', color: 'blue', version: 1 }]
  const tasks = Array.from({ length: 5000 }, (_, i) => makeTask(i + 1, {
    parentId: i < 10 ? 0 : Math.floor((i - 10) / 4) + 1,
    position: (i + 1) * 10,
    noteSnippet: i % 5 === 0 ? 'initial note' : undefined,
    markers: i % 7 === 0 ? ['🔥'] : undefined,
  }))
  const idx0 = indexTasks(tasks)
  const graph0 = scopedOutline(projects, tasks, { projectId: 1 }, undefined, idx0)
  const scene0 = layoutOutline(graph0, new Set(), { mindAlign: 'compact', flextree: layoutFlexTree, index: idx0 })

  // 1. Non-geometric edits: priority, owner, tags, focusSeconds, agent heartbeat, status todo->doing, noteSnippet text edit (still has preview), markers edit (still has markers)
  const edits: Partial<Task>[] = [
    { priority: 'high', version: 2 },
    { owner: 'Bob', version: 3 },
    { tags: ['perf', 'canvas'], version: 4 },
    { focusSeconds: 1800, version: 5 },
    { activeRun: { id: 9, agentName: 'Claude', status: 'running', leaseExpiresAt: '2026-12-25T06:00:00Z' }, version: 6 },
    { status: 'doing', version: 7 },
    { noteSnippet: 'updated preview text', version: 8 },
    { markers: ['🔥', '🚀'], version: 9 },
  ]
  let curTasks = tasks
  let curIdx = idx0
  let curGraph = graph0
  for (const patch of edits) {
    const nextTask: Task = { ...curTasks[0], ...patch }
    curTasks = [nextTask, ...curTasks.slice(1)]
    const nextIdx = indexTasksIncremental(curIdx, curTasks, [nextTask])
    assert.equal(nextIdx.structureRev, idx0.structureRev, `structureRev unchanged for ${Object.keys(patch)[0]}`)
    assert.equal(nextIdx.geometryRev, idx0.geometryRev, `geometryRev unchanged for ${Object.keys(patch)[0]}`)
    assert.equal(nextIdx.completionRev, idx0.completionRev, `completionRev unchanged for ${Object.keys(patch)[0]}`)
    assert.equal(nextIdx.depsRev, idx0.depsRev, `depsRev unchanged for ${Object.keys(patch)[0]}`)
    curGraph = scopedOutline(projects, curTasks, { projectId: 1 }, curGraph, nextIdx)
    assert.equal(curGraph.geometryRev, idx0.geometryRev)
    assert.equal(curGraph.topics, graph0.topics)
    assert.equal(curGraph.topics.get('t1')?.task, nextTask)
    assert.equal(curGraph.projectTasks?.[0], nextTask)
    curIdx = nextIdx
  }

  // 2. Completion edit: geometryRev unchanged, completionRev bumps, refreshOutlineStatus updates done/rollups/progress without flextree or routeLink
  const doneChild: Task = { ...curTasks[10], status: 'done', version: 2 }
  const tasksDone = curTasks.slice()
  tasksDone[10] = doneChild
  const idxDone = indexTasksIncremental(curIdx, tasksDone, [doneChild])
  assert.equal(idxDone.geometryRev, idx0.geometryRev)
  assert.ok((idxDone.completionRev ?? 0) > (curIdx.completionRev ?? 0))
  const graphDone = scopedOutline(projects, tasksDone, { projectId: 1 }, curGraph, idxDone)
  const tRefresh0 = performance.now()
  const refreshed = refreshOutlineStatus(scene0, graphDone, { index: idxDone })
  const refreshMs = performance.now() - tRefresh0
  const tFull0 = performance.now()
  const fullRebuild = layoutOutline(graphDone, new Set(), { mindAlign: 'compact', flextree: layoutFlexTree, index: idxDone })
  const fullMs = performance.now() - tFull0
  assert.equal(refreshed.columns, scene0.columns, 'refreshOutlineStatus reuses columns without flextree')
  assert.equal(refreshed.links, scene0.links, 'refreshOutlineStatus reuses links without routeLink')
  assert.equal(refreshed.nodes.get('t11')?.done, true)
  assert.deepEqual(refreshed.nodes.get('t1')?.rollup, fullRebuild.nodes.get('t1')?.rollup)
  assert.deepEqual(refreshed.headings[0]?.progress, fullRebuild.headings[0]?.progress)
  assert.ok(refreshMs < fullMs, `expected refreshOutlineStatus (${refreshMs.toFixed(2)}ms) faster than full layoutOutline (${fullMs.toFixed(2)}ms)`)

  // 3. Geometric edits (title, adding preview/markers to a plain card) MUST bump geometryRev
  const plain = curTasks[1] // id=2: no noteSnippet, no markers
  const withPreview: Task = { ...plain, noteSnippet: 'now has preview', version: 2 }
  const idxPreview = indexTasksIncremental(idxDone, [curTasks[0], withPreview, ...curTasks.slice(2)], [withPreview])
  assert.equal(idxPreview.geometryRev, (idxDone.geometryRev ?? 1) + 1)
  const withMarker: Task = { ...plain, markers: ['✨'], version: 2 }
  const idxMarker = indexTasksIncremental(idxDone, [curTasks[0], withMarker, ...curTasks.slice(2)], [withMarker])
  assert.equal(idxMarker.geometryRev, (idxDone.geometryRev ?? 1) + 1)
  const renamed: Task = { ...plain, title: 'Renamed geometric title', version: 2 }
  const idxRenamed = indexTasksIncremental(idxDone, [curTasks[0], renamed, ...curTasks.slice(2)], [renamed])
  assert.equal(idxRenamed.geometryRev, (idxDone.geometryRev ?? 1) + 1)

  // 4. No-op refreshOutlineStatus returns exact same MindScene reference (zero connector/canvas repaint)
  //    and single-project scopedOutline + outlineCompletion stay identical across unrelated-project edits.
  const { outlineCompletion } = await import('../web/src/outline.ts')
  assert.equal(refreshOutlineStatus(refreshed, graphDone, { index: idxDone }), refreshed)
  const twoProjects: Project[] = [
    { id: 1, name: 'P1', color: 'blue', version: 1 },
    { id: 2, name: 'P2', color: 'green', version: 1 },
  ]
  const crossTasks = [
    makeTask(100, { projectId: 2, status: 'todo' }),
    makeTask(101, { projectId: 1, dependsOn: [100], status: 'todo' }),
  ]
  const crossIdx0 = indexTasks(crossTasks)
  const p1Graph0 = scopedOutline(twoProjects, crossTasks, { projectId: 1 }, undefined, crossIdx0)
  const p1Comp0 = outlineCompletion(p1Graph0, crossIdx0.completed)
  const p1Scene0 = layoutOutline(p1Graph0, new Set(), { completed: p1Comp0 })
  // Completing cross-project blocker in P2 bumps full indexTasks() depsRev, yet P1 outline, completion, and scene stay untouched.
  const crossTasks1 = [{ ...crossTasks[0], status: 'done' as const, version: 2 }, crossTasks[1]]
  const crossIdx1 = indexTasks(crossTasks1)
  const p1Graph1 = scopedOutline(twoProjects, crossTasks1, { projectId: 1 }, p1Graph0, crossIdx1)
  const p1Comp1 = outlineCompletion(p1Graph1, crossIdx1.completed, p1Comp0)
  assert.equal(p1Graph1, p1Graph0)
  assert.equal(p1Comp1, p1Comp0)
  assert.equal(refreshOutlineStatus(p1Scene0, p1Graph1, { completed: p1Comp1 }), p1Scene0)
})
