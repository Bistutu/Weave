import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computed, ref, shallowRef } from 'vue'
import { ApiError } from '../web/src/api.ts'
import { indexTasks } from '../web/src/model.ts'
import type { Change, Project, Task, ViewState } from '../web/src/model.ts'
import { withImagePreview } from '../web/src/taskAttachments.ts'
import { layoutOutline, outline } from '../web/src/outline.ts'
import { runTopicMove } from '../web/src/topicMove.ts'
import type { TopicMoveHost } from '../web/src/topicMove.ts'
import { runBeginResize, runCopyBranch } from '../web/src/mindActions.ts'
import { runFoldCompleted, runMindToggle, runShowCompleted } from '../web/src/foldViewport.ts'
import type { MindFoldHost } from '../web/src/foldViewport.ts'
import { handleProjectDrop } from '../web/src/projectOrder.ts'
import { runResumeInline } from '../web/src/inlineDraftRecord.ts'
import {
  runAcceptImages, runAttachDroppedImages, runChangeMarks, runCheckPeerFilter, runCloseInspector,
  runFinishStatusChange, runFocusTaskResult, runLazyImageDrop, runLocateInDiagram, runNavigateScope,
  runOpenHelp, runPastePlan, runReplayTaskChange,
  runResetFilters, runRestore, runReturnToMap,
  runSavedProject, runSavedTask, runScopeFilterChanged, runSearchConfirm, runSelectHiddenTask,
  runShowSearch, runSwitchView, runTaskRemoved, runToggleNavigation, runToggleOptions,
} from '../web/src/workspaceActions.ts'
import type { AppActionHost } from '../web/src/workspaceActions.ts'

function createHost(overrides: Partial<AppActionHost> = {}) {
  const project: Project = { id: 1, name: '测试项目', color: 'blue', version: 1 }
  const task1: Task = { id: 1, projectId: 1, parentId: 0, position: 100, title: '任务一', status: 'todo', owner: '', version: 1, dependsOn: [] }
  const task2: Task = { id: 2, projectId: 1, parentId: 0, position: 200, title: '任务二', status: 'todo', owner: '', version: 1, dependsOn: [] }
  const tasks = ref([task1, task2])
  const state: ViewState = { view: 'mind', filter: 'all', priority: '', project: null, branch: null, owner: '', query: '', task: 1 }
  const notices: string[] = []
  let closedNav = 0, closedEd = 0, refreshed = 0, focusedWs = 0
  let focusedTopicId = 0, focusedBoardId = 0
  const searchEl = { focused: false, selected: false, focus() { this.focused = true }, select() { this.selected = true } }
  const host: AppActionHost = {
    state,
    graph: computed(() => outline([project], tasks.value)),
    scope: computed(() => tasks.value),
    visible: computed(() => tasks.value),
    detailsOpen: ref(false),
    relationsOpen: ref(false),
    searchOpen: ref(false),
    navOpen: ref(false),
    resumed: ref(false),
    sidebarDocked: computed(() => false),
    canDockSidebar: ref(false),
    error: ref(''),
    changing: computed(() => false),
    index: computed(() => indexTasks(tasks.value)),
    projectIndex: computed(() => new Map([[1, project]])),
    search: ref(searchEl as unknown as HTMLInputElement),
    board: ref({ focusTask: async (id: number) => { focusedBoardId = id; return true } }),
    mind: computed(() => ({
      beforeLeave: () => true,
      focusNextResult: () => {},
      focusCanvas: () => { focusedWs++ },
      focusTopic: (id: number) => { focusedTopicId = id; return id === 1 },
      firstResult: () => tasks.value[0]?.id,
      openHelp: () => {},
    })),
    inspector: ref({ taskId: 1, destinationInDiagram: () => ({ view: 'mind' as const, branch: null }) }),
    isDisposed: () => false,
    leaveCanvas: async () => true,
    captureViewFocus: () => () => true,
    canRestoreFocus: () => true,
    loadOutlineProjections: async () => {},
    hasTerminals: () => true,
    loadTerminals: async () => {},
    reviewOrigin: () => undefined,
    rememberLeavingView: () => {},
    previousView: () => ({ view: 'mind', filter: 'all', priority: '', project: null, branch: null, owner: '', query: '', task: null }),
    switchView: async view => { state.view = view },
    reviewingRelatedTask: () => false,
    navigate: fields => { Object.assign(state, fields) },
    navigateScope: async (filter, projectId) => { state.filter = filter; state.project = projectId },
    checkRoute: () => {},
    closePopups: () => {},
    closeNavigation: () => { closedNav++ },
    closeOptions: () => {},
    closeEditor: () => { closedEd++ },
    updatePreferences: () => {},
    setBoardFocus: () => {},
    focusWorkspace: () => { focusedWs++ },
    focusWorkspaceSelection: () => {},
    selectTask: id => { state.task = id },
    inspectMindTask: id => { state.task = id; host.detailsOpen.value = true },
    accept: async () => {},
    acceptImages: async () => {},
    commitTask: async () => ({ revision: 2, tasks: [task1] }),
    writeTask: async () => ({ revision: 2, tasks: [task1] }),
    writeTopicGroups: async () => ({ revision: 2, tasks: [task1] }),
    refresh: async () => { refreshed++ },
    cutHistory: () => {},
    finishStatusChange: async () => {},
    notice: text => { notices.push(text) },
    ...overrides,
  }
  return {
    host, tasks, task1, task2, project, notices, searchEl,
    stats: () => ({ closedNav, closedEd, refreshed, focusedWs, focusedTopicId, focusedBoardId }),
  }
}

test('workspaceActions and status writes cover search, nav, status, scope, saving, and replay', async context => {
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const prevLoc = Object.getOwnPropertyDescriptor(globalThis, 'location')
  let sidebarFocused = false
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { activeElement: { matches: () => false, closest: () => null }, querySelector: () => ({ focus() { sidebarFocused = true } }) },
  })
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '?view=mind' } })
  context.after(() => {
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc); else Reflect.deleteProperty(globalThis, 'document')
    if (prevLoc) Object.defineProperty(globalThis, 'location', prevLoc); else Reflect.deleteProperty(globalThis, 'location')
  })

  const { host, tasks, task1, stats, notices, searchEl } = createHost()
  await runShowSearch(host)
  assert.equal(host.searchOpen.value, true)
  assert.equal(searchEl.focused, true)

  await runToggleNavigation(host)
  assert.equal(host.navOpen.value, true)
  assert.equal(sidebarFocused, true)
  await runToggleNavigation(host)
  assert.equal(stats().closedNav, 1)

  let pinnedPatch: { sidebarPinned: boolean } | undefined
  await runToggleNavigation(createHost({ sidebarDocked: computed(() => true), updatePreferences: p => { pinnedPatch = p } }).host)
  assert.deepEqual(pinnedPatch, { sidebarPinned: false })
  await runToggleNavigation(createHost({ canDockSidebar: ref(true), updatePreferences: p => { pinnedPatch = p } }).host)
  assert.deepEqual(pinnedPatch, { sidebarPinned: true })

  await runNavigateScope(host, 'ready', 1, () => true)
  assert.equal(host.state.project, 1)
  await runResetFilters(host)
  assert.equal(host.state.filter, 'all')

  await runFocusTaskResult(host, 1)
  assert.equal(stats().focusedTopicId, 1)
  await runFocusTaskResult(host, 2)
  const hiddenHost = createHost({ scope: computed(() => [task1]), visible: computed(() => [task1]) })
  hiddenHost.host.state.branch = 99
  await runFocusTaskResult(hiddenHost.host, 2)
  assert.equal(hiddenHost.host.state.task, 2)
  assert.equal(hiddenHost.host.state.branch, null)
  runSelectHiddenTask(hiddenHost.host, hiddenHost.host.scope.value, 999, false)
  const removedHost = createHost()
  removedHost.tasks.value = [removedHost.task2]
  removedHost.host.state.task = 1
  runTaskRemoved(removedHost.host, removedHost.task1, [removedHost.task1, removedHost.task2], true, false, null)
  assert.equal(removedHost.host.state.task, 2)
  runTaskRemoved(removedHost.host, removedHost.task1, [removedHost.task1, removedHost.task2], false, false, null)
  const boardOnly = createHost({ mind: computed(() => undefined), board: ref(undefined) })
  boardOnly.host.state.view = 'board'
  let deferredBoard: ((v: { focusTask: (id: number) => Promise<boolean> | boolean }) => void) | undefined
  boardOnly.host.setBoardFocus = fn => { deferredBoard = fn }
  await runFocusTaskResult(boardOnly.host, 2)
  deferredBoard?.({ focusTask: () => true })

  tasks.value = [tasks.value[1]]
  host.state.task = 1
  const peerHost = createHost({ visible: computed(() => [tasks.value[0]]) })
  peerHost.host.state.task = 1
  const fakeCard = { closest: () => ({ getAttribute: () => '1' }) } as unknown as Element
  runCheckPeerFilter(peerHost.host, 1, fakeCard, '?view=mind')
  runCheckPeerFilter(peerHost.host, 2, fakeCard, '?view=mind')
  runCheckPeerFilter(peerHost.host, 1, null, '?view=mind')
  await runFinishStatusChange(host, 1, '?view=mind', null)
  const boardHost = createHost({ mind: computed(() => undefined) })
  boardHost.host.state.view = 'board'
  boardHost.tasks.value = [boardHost.task2]
  await runFinishStatusChange(boardHost.host, 1, '?view=mind', null)
  assert.equal(boardHost.stats().focusedBoardId, 2)
  const emptyBoard = createHost({ mind: computed(() => undefined) })
  emptyBoard.host.state.view = 'board'
  emptyBoard.tasks.value = []
  await runFinishStatusChange(emptyBoard.host, 1, '?view=mind', null)
  assert.equal(emptyBoard.stats().focusedWs, 1)
  const replayHost = createHost()
  await runFinishStatusChange(replayHost.host, 1, '?view=mind', null, true)
  assert.equal(replayHost.stats().focusedTopicId, 1)

  host.state.branch = 1
  host.state.task = 1
  await runReturnToMap(host)
  host.state.branch = 1
  host.state.task = 2
  await runReturnToMap(host)

  const select = { value: 'ready' }
  await runScopeFilterChanged(host, { target: select } as unknown as Event, 'filter')
  const blockedFilter = createHost({ leaveCanvas: async () => false })
  const sel2 = { value: 'blocked' }
  await runScopeFilterChanged(blockedFilter.host, { target: sel2 } as unknown as Event, 'filter')
  assert.equal(sel2.value, 'all')

  host.state.view = 'board'
  await runLocateInDiagram(host, 1)
  host.state.view = 'leaves'
  await runLocateInDiagram(host, 1)
  await runLocateInDiagram(host, 1)

  const projChange: Change = { revision: 3, projects: [{ id: 1, name: '新项目', color: 'blue', version: 1 }] }
  await runSavedProject(host, projChange, '已保存', { kind: 'status', id: 1, before: 'todo', after: 'done' })
  const taskChange: Change = { revision: 4, tasks: [task1] }
  await runSavedTask(host, taskChange, '已创建', { command: 'undo', label: '撤销', revision: 4, action: { kind: 'status', id: 1, before: 'todo', after: 'done' } })
  assert.equal(notices.at(-1), '已创建')

  await runPastePlan(host, '- 新项', 1, 0)
  host.inspector.value = { taskId: 1, destinationInDiagram: () => undefined }
  host.state.view = 'board'
  await runAttachDroppedImages(host, 2, [])
  host.state.view = 'mind'
  await runAttachDroppedImages(host, 2, [])

  const realCached: { fn?: ReturnType<typeof import('../web/src/taskHistoryReplay.ts').createTaskHistoryReplay> } = {}
  const fakeStep = { command: 'undo' as const, label: '撤销', revision: 2, action: { kind: 'status' as const, id: 1, before: 'todo' as const, after: 'done' as const } }
  await runReplayTaskChange(host, { get: () => undefined } as never, 'undo', realCached)
  let replayThrowCalls = 0
  const errHost = createHost({
    captureViewFocus: () => () => { if (++replayThrowCalls === 1) throw new ApiError(500, 'boom'); return true },
  })
  await runReplayTaskChange(errHost.host, { get: () => fakeStep } as never, 'undo', {})
  assert.equal(errHost.host.error.value, 'boom')
  await runReplayTaskChange(host, { get: () => fakeStep, complete: () => {}, cut: () => {} } as never, 'undo', realCached)
  assert.ok(realCached.fn)
})

test('mindActions covers topic moves, branch fold toggle, and completed-group collapse/expand', async () => {
  const project: Project = { id: 1, name: '旅行', color: 'blue', version: 1 }
  const t1: Task = { id: 1, projectId: 1, parentId: 0, position: 100, title: '主一', status: 'todo', owner: '', version: 1, dependsOn: [] }
  const c1: Task = { id: 2, projectId: 1, parentId: 1, position: 100, title: '子一', status: 'done', owner: '', version: 1, dependsOn: [] }
  const c2: Task = { id: 3, projectId: 1, parentId: 1, position: 200, title: '子二', status: 'done', owner: '', version: 1, dependsOn: [] }
  const graph = outline([project], [t1, c1, c2])
  const scene = layoutOutline(graph, new Set())
  const foldedBranch: [string, boolean][] = []
  const foldedCol: [string, boolean][] = []
  const chosen: string[] = []
  let refreshed = 0, clearedBranch = 0, clearedFilters = 0
  const host: MindFoldHost & TopicMoveHost = {
    diagramKey: computed(() => 'mind:workspace'),
    scene: computed(() => scene),
    base: computed(() => graph),
    active: ref('t2'),
    solo: computed(() => false),
    display: computed(() => graph),
    viewport: ref({} as HTMLElement),
    reviewing: computed(() => false),
    inline: shallowRef(undefined),
    busy: ref(false),
    error: ref(''),
    chooser: shallowRef({ task: c1 }),
    selectedKeys: shallowRef(undefined),
    revealedColumns: shallowRef(new Set(['g1'])),
    props: {
      results: [c1], branch: 1,
      folds: {
        branches: ref(undefined), columns: ref(undefined), restoring: undefined,
        loadBranches: async () => undefined, loadColumns: async () => undefined,
        setBranch: (k: string, v: boolean) => foldedBranch.push([k, v]),
        setColumn: (k: string, v: boolean) => foldedCol.push([k, v]),
      } as unknown as MindFoldHost['props']['folds'],
      captureViewFocus: () => () => true,
      writeTask: async () => ({ revision: 2, tasks: [c1] }),
      writeTopicGroups: async () => ({ revision: 3, tasks: [c1, c2] }),
      refresh: async () => { refreshed++ },
    },
    camera: { prepareFold: async () => {}, holdPosition: () => {}, reveal: async () => {}, playLinks: () => {} },
    groupForTask: () => ({ key: 'g1' }),
    choose: key => chosen.push(key),
    closeMenu: () => {},
    focusTopic: id => id === 2 ? false : true,
    clearFilters: () => { clearedFilters++ },
    clearBranch: () => { clearedBranch++ },
    selectTask: () => {},
  }

  await runTopicMove(host, c1, { projectId: 1, parentId: 0 }, [c1])
  assert.equal(clearedFilters, 1)
  assert.equal(clearedBranch, 1)
  await runTopicMove(host, c1, { projectId: 1, parentId: 1 }, [c1, c2])
  assert.equal(host.selectedKeys.value?.size, 2)

  host.props.writeTask = async () => { throw new ApiError(409, '移动冲突') }
  await runTopicMove(host, c1, { projectId: 1, parentId: 0 }, [c1])
  assert.equal(refreshed, 1)
  assert.equal(host.error.value, '移动冲突')

  await runMindToggle(host, 't1')
  assert.deepEqual(foldedBranch, [['t1', true]])
  host.active.value = 't1'
  await runMindToggle(host, 't1')

  host.active.value = 't2'
  await runFoldCompleted(host, 't2')
  assert.deepEqual(foldedCol, [['g1', true]])

  const summaryNode = { ...scene.nodes.get('t2')!, topic: { ...scene.nodes.get('t2')!.topic, key: 'g1' }, completed: { count: 2, first: 't2', dropAfter: 't3' } }
  scene.nodes.set('g1', summaryNode)
  await runShowCompleted(host, summaryNode)
  assert.deepEqual(foldedCol.at(-1), ['g1', false])
  assert.equal(chosen.at(-1), 't2')

  // withImagePreview projects imageCount & coverImageId onto the task snapshot without bloating workspaceChanges.
  const map = new Map([[1, t1]])
  assert.equal(withImagePreview({ revision: 2 }, map).tasks, undefined)
  assert.equal(withImagePreview({ revision: 2, imageChange: { taskId: 99, imageIds: [1], attached: true, imageCount: 1, coverImageId: 1 } }, map).tasks, undefined)
  const patched = withImagePreview({ revision: 2, imageChange: { taskId: 1, imageIds: [5], attached: true, imageCount: 2, coverImageId: 5 } }, map)
  assert.equal(patched.tasks?.[0].imageCount, 2)
  assert.equal(patched.tasks?.[0].coverImageId, 5)
  const clearedImg = withImagePreview({ revision: 3, imageChange: { taskId: 1, imageIds: [5], attached: false, imageCount: 0, coverImageId: 0 } }, map)
  assert.equal(clearedImg.tasks?.[0].imageCount, undefined)
  assert.equal(clearedImg.tasks?.[0].coverImageId, undefined)
})

test('covers extracted workspace, project, resize, and marks actions', async () => {
  let popupsClosed = 0
  const ctx = createHost({ closePopups: () => { popupsClosed++ } })
  await runSwitchView(ctx.host, 'mind')
  assert.equal(popupsClosed, 1)
  await runSwitchView(ctx.host, 'board')
  assert.equal(ctx.host.state.view, 'board')
  assert.equal(popupsClosed, 2)
  await runSwitchView(ctx.host, 'mind')
  assert.equal(ctx.host.state.view, 'mind')
  await runSwitchView(ctx.host, 'leaves', 1)
  assert.equal(ctx.host.state.view, 'leaves')
  await runSwitchView(ctx.host, 'map')
  assert.equal(ctx.host.state.view, 'map')

  const lazyTerm = createHost({ hasTerminals: () => false, loadTerminals: async () => {} })
  await runSwitchView(lazyTerm.host, 'leaves')
  assert.equal(lazyTerm.host.state.view, 'leaves')
  const failTerm = createHost({ hasTerminals: () => false, loadTerminals: async () => { throw new Error('offline') } })
  await runSwitchView(failTerm.host, 'leaves')
  assert.equal(failTerm.notices.at(-1), '暂时无法打开末端任务，请重试。')

  const g = globalThis as Record<string, unknown>
  const prevWin = g.window, prevLoc = g.location, prevDoc = g.document, prevNode = g.Node, prevEl = g.Element
  g.window = {}
  g.location = { search: '?view=board&priority=urgent' }
  g.document = { activeElement: null, body: {} }
  g.Node = class {}
  g.Element = class {}
  try {
    let dropHandler: ((event: DragEvent) => void) | undefined
    await runLazyImageDrop(ctx.host, 'dragover', null, [], h => { dropHandler = h })
    assert.equal(typeof dropHandler, 'function')
    let marked: unknown
    ctx.host.commitTask = async req => {
      await req({ mutateTask: async (_t, m) => { marked = m; return { revision: 3, tasks: [ctx.task1] } } } as never)
      return { revision: 3, tasks: [ctx.task1] }
    }
    await runChangeMarks(ctx.host, ctx.task1, { priority: 'urgent', markers: ['🔥'] })
    assert.deepEqual(marked, { kind: 'marks', value: { priority: 'urgent', markers: ['🔥'] } })
    ctx.host.commitTask = async () => { throw new ApiError(409, '冲突') }
    await runChangeMarks(ctx.host, ctx.task1, { priority: 'high' })
    assert.equal(ctx.host.error.value, '冲突')

    await runAcceptImages(ctx.host, () => undefined, { revision: 4, imageChange: { taskId: 1, imageIds: [1], attached: true, imageCount: 1, coverImageId: 1 } })
    runCloseInspector(ctx.host, () => {})
    ctx.host.state.view = 'board'
    runCloseInspector(ctx.host, () => {})
    runSearchConfirm(ctx.host, 1)
    ctx.host.state.view = 'mind'
    runSearchConfirm(ctx.host, 1)
    assert.equal(runRestore(ctx.host, '?view=mind'), '?view=mind')
    assert.equal(ctx.host.state.priority, 'urgent')
    const opts = ref(false)
    await runToggleOptions(ctx.host, opts, () => {})
    assert.equal(opts.value, true)
    await runToggleOptions(ctx.host, opts, () => {})
    await runOpenHelp(ctx.host)
  } finally {
    g.window = prevWin; g.location = prevLoc; g.document = prevDoc; g.Node = prevNode; g.Element = prevEl
  }

  let dropped: unknown
  const fakeRow = { dataset: {} as Record<string, string>, getBoundingClientRect: () => ({ top: 0, height: 40 }), removeAttribute() {} }
  const fakeEvent = (type: string) => ({
    type, clientY: 30, currentTarget: fakeRow, preventDefault() {},
    dataTransfer: { types: ['x-proj'], dropEffect: '', getData: () => '2' },
  }) as unknown as DragEvent
  const savedNode = g.Node
  g.Node = class {}
  try {
    handleProjectDrop(fakeEvent('dragover'), 1, 'x-proj', () => {})
    assert.equal(fakeRow.dataset.projectDrop, 'after')
    handleProjectDrop(fakeEvent('drop'), 1, 'x-proj', (id, dest, after) => { dropped = [id, dest, after] })
    assert.deepEqual(dropped, [2, 1, true])
  } finally { g.Node = savedNode }

  let copyErr = ''
  await runCopyBranch(outline([{ id: 1, name: 'P', color: 'blue', version: 1 }], [ctx.task1]), [ctx.task1], 'markdown', () => {}, e => { copyErr = e })
  assert.ok(copyErr.length > 0)

  const resizing = shallowRef<{ id: number; axis: 'x' | 'y'; pointer: number; pos: number; start: number; size: number }>()
  const node = layoutOutline(outline([{ id: 1, name: 'P', color: 'blue', version: 1 }], [ctx.task1]), new Set()).nodes.get('t1')!
  runBeginResize({ pointerId: 1 } as PointerEvent, {} as HTMLElement, node, 'x',
    { cardSize: 'compact', cardHeight: null, cardFontSize: 14 }, ref(1), resizing,
    { prepareFold: () => undefined, prepareDrop: () => Promise.resolve(), dropTools: () => undefined }, () => {})
  assert.equal(resizing.value?.id, 1)

  let resumedErr = ''
  await runResumeInline('s', () => true, async () => { throw new Error('fail') }, async () => undefined,
    () => outline([], []), e => { resumedErr = e }, () => {})
  assert.equal(resumedErr, '暂时无法恢复主题草稿，请重试。')
})
