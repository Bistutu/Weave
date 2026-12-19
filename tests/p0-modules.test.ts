import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computed, ref, shallowRef } from 'vue'
import { createCanvasGestures } from '../web/src/canvasGestures.ts'
import type { BranchDrop } from '../web/src/canvasLinks.ts'
import { createInlineEditor } from '../web/src/inlineDraft.ts'
import type { InlineEdit } from '../web/src/inlineDraft.ts'
import { writeInlineEdit } from '../web/src/inlineWrites.ts'
import { runBeginInline, runFallbackBranchDrag, runFallbackDragLeave, runPasteBranch } from '../web/src/mindActions.ts'
import { handleMindKey } from '../web/src/mindKeyboard.ts'
import type { MindKeyHost } from '../web/src/mindKeyboard.ts'
import { taskQuery } from '../web/src/model.ts'
import type { Project, Task } from '../web/src/model.ts'
import { layoutOutline, outline } from '../web/src/outline.ts'
import { handleDesktopCommand, handleWorkspaceKey, runWorkspaceCommand } from '../web/src/workspaceKeyboard.ts'
import type { WorkspaceKeyHost } from '../web/src/workspaceKeyboard.ts'
import { searchWorkspaceTasks } from '../web/src/workspaceSearch.ts'

class FakeEl {
  dataset: Record<string, string> = {}
  parent?: FakeEl
  selector?: string
  focused = false
  captured: number[] = []
  scrolled: [number, number][] = []
  scrollLeft = 0
  scrollTop = 0
  clientHeight = 600
  constructor(selector = '', dataset: Record<string, string> = {}) {
    this.selector = selector
    this.dataset = dataset
  }
  matches(s: string) { return Boolean(this.selector && s.includes(this.selector)) }
  closest(s: string): FakeEl | null {
    if (this.matches(s)) return this
    return this.parent?.closest(s) ?? null
  }
  contains(node: unknown): boolean { return node === this || (node instanceof FakeEl && this.contains(node.parent)) }
  querySelector() { return this }
  focus() { this.focused = true }
  setPointerCapture(id: number) { this.captured.push(id) }
  scrollTo(x: number, y: number) { this.scrolled.push([x, y]); this.scrollLeft = x; this.scrollTop = y }
}

const projects: Project[] = [{ id: 1, name: '计划', color: 'blue', version: 1 }]
const tasks: Task[] = [
  { id: 1, projectId: 1, parentId: 0, title: '主任务', status: 'todo', owner: '', version: 1, position: 1024, dependsOn: [] },
  { id: 2, projectId: 1, parentId: 1, title: '子任务', status: 'todo', owner: '', version: 1, position: 1024, dependsOn: [] },
]

test('taskQuery also matches noteSnippet and notes locally', () => {
  const withNotes: Task = { ...tasks[0], noteSnippet: 'Safari 同步说明', notes: '详细配置步骤' }
  assert.equal(taskQuery('safari')(withNotes), true)
  assert.equal(taskQuery('详细配置')(withNotes), true)
  assert.equal(taskQuery('不存在')(withNotes), false)
})

test('searchWorkspaceTasks handles empty queries, project filtering, matches, and graceful fallback', async () => {
  const prevFetch = globalThis.fetch
  const calls: string[] = []
  globalThis.fetch = (async (url: string) => {
    calls.push(url)
    if (url.includes('fail')) return new Response(null, { status: 404 })
    return new Response(JSON.stringify({
      query: 'sync',
      matches: [{ id: 7, projectId: 2, matchedIn: ['notes'], noteExcerpt: 'sync notes' }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  try {
    const empty = await searchWorkspaceTasks('   ')
    assert.equal(empty?.size, 0)
    assert.equal(calls.length, 0)

    const found = await searchWorkspaceTasks('sync', 2)
    assert.equal(found?.get(7)?.noteExcerpt, 'sync notes')
    assert.equal(calls[0], '/api/v1/search?q=sync&projectId=2')

    const all = await searchWorkspaceTasks('sync', null)
    assert.equal(all?.size, 1)
    assert.equal(calls[1], '/api/v1/search?q=sync')

    const fallback = await searchWorkspaceTasks('fail')
    assert.equal(fallback, undefined)
  } finally {
    globalThis.fetch = prevFetch
  }
})

test('handleMindKey dispatches every shortcut, inline guard, and view navigation cleanly', () => {
  const prevEl = globalThis.Element
  globalThis.Element = FakeEl as unknown as typeof Element
  try {
    const graph = outline(projects, tasks, { projectId: 1 })
    const scene = layoutOutline(graph, new Set())
    const viewport = new FakeEl('.mind-scroll')
    const card = new FakeEl('[data-mind-key]', { mindKey: 't1' })
    const editorEl = new FakeEl('[data-topic-editor]')
    const log: string[] = []
    let inlineState: { key: string } | undefined
    let composing = false
    let opening = false
    let busy = false
    let help = false
    let reviewing = false
    let inspecting = false
    let selectedKeys: ReadonlySet<string> | undefined
    let branch: number | null = null
    let layout: 'mind' | 'map' | 'leaves' = 'mind'

    const host: MindKeyHost = {
      viewport: () => viewport as unknown as HTMLElement,
      scene: () => scene,
      base: () => graph,
      display: () => graph,
      layout: () => layout,
      reviewing: () => reviewing,
      branch: () => branch,
      inspecting: () => inspecting,
      active: () => 't1',
      setActive: k => log.push('active:' + k),
      selectedKeys: () => selectedKeys,
      clearSelectedKeys: () => { selectedKeys = undefined; log.push('clearSel') },
      moveRoots: () => [tasks[0]],
      inline: () => inlineState as never,
      inlineEditor: () => ({ composing: { value: composing }, commit: () => log.push('commit'), cancel: () => log.push('cancel') }),
      openingInline: () => opening,
      invalidateInlineOpening: () => { opening = false; log.push('inv') },
      busy: () => busy,
      help: () => help,
      terminals: () => ({ moveInTerminals: () => 't2' } as never),
      outlineProjections: () => ({ moveInMap: () => 't2' } as never),
      choose: k => log.push('choose:' + k),
      toggleSelected: k => log.push('toggleSel:' + k),
      toggleOverview: () => log.push('overview'),
      copyBranch: f => log.push('copy:' + f),
      showCompleted: n => log.push('showDone:' + n.topic.key),
      openActions: k => log.push('actions:' + k),
      closeMenu: () => log.push('closeMenu'),
      focusViewport: () => log.push('focusVp'),
      start: (a, k) => log.push(`start:${a}:${k}`),
      rename: t => log.push('rename:' + t.id),
      arrange: (a, k) => log.push(`arrange:${a}:${k}`),
      toggle: k => log.push('toggle:' + k),
      toggleDone: t => log.push('done:' + t.id),
      openMarks: k => log.push('marks:' + k),
      markTask: (t, m) => log.push(`mark:${t.id}:${m.priority}`),
      focusBranch: () => log.push('focusBranch'),
      requestDelete: t => log.push('del:' + t.id),
      selectNone: () => log.push('selectNone'),
      toggleTerminals: () => log.push('leaves'),
      toggleDependencyGraph: () => log.push('map'),
      returnToMap: () => log.push('returnToMap'),
      openDetails: id => log.push('details:' + id),
      toggleDetails: id => log.push('toggleDetails:' + id),
    }

    const fire = (key: string, opts: Partial<KeyboardEvent> = {}, target: unknown = card) => {
      const ev = {
        key, altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, isComposing: false, keyCode: 0,
        repeat: false, defaultPrevented: false, target,
        preventDefault() { this.defaultPrevented = true },
        stopPropagation() {},
        ...opts,
      } as unknown as KeyboardEvent
      handleMindKey(ev, host)
      return ev
    }

    // Inline mode
    inlineState = { key: 't1' }
    fire('Enter', {}, card)
    composing = true
    fire('Enter', {}, editorEl)
    composing = false
    fire('Enter', { shiftKey: true }, editorEl)
    fire('Enter', {}, editorEl)
    fire('Escape', {}, editorEl)
    inlineState = undefined
    assert.deepEqual(log.slice(-2), ['commit', 'cancel'])

    // Guards
    busy = true; fire('d'); busy = false
    help = true; fire('d'); help = false
    opening = true; fire('Escape'); assert.equal(opening, false)
    fire('d', {}, new FakeEl('.other'))
    fire('d', { defaultPrevented: true })

    // Overview, copy, view switches, priority, details, marks, delete, focus
    fire('m'); fire('c', { metaKey: true, ctrlKey: true })
    fire('l'); fire('g'); fire('d'); fire('i'); fire('e'); fire('1'); fire('0'); fire('f')
    fire('F2'); fire('Enter', { ctrlKey: true }); fire('Enter'); fire('Enter', { shiftKey: true })
    fire('Tab'); fire(' ', { shiftKey: true }); fire(' '); fire('Alt', { altKey: true })
    fire('ArrowUp', { altKey: true }); fire('ArrowRight'); fire('ArrowDown'); fire('Home'); fire('End')
    fire('ContextMenu'); fire('F10', { shiftKey: true })
    fire('Backspace'); fire('Delete')
    fire('d', { repeat: true })

    // Subtask Shift+Tab outdent & collapsed ArrowRight expand
    const childCard = new FakeEl('[data-mind-key]', { mindKey: 't2' })
    fire('Tab', { shiftKey: true }, childCard)
    const collapsedScene = layoutOutline(graph, new Set(['t1']))
    host.scene = () => collapsedScene
    fire('ArrowRight')
    host.scene = () => scene

    // Map & Leaves mode
    layout = 'map'; fire('ArrowRight')
    layout = 'leaves'; reviewing = true; fire('Enter'); fire('ArrowRight'); fire('Escape')
    reviewing = false; layout = 'mind'

    // Escape branches
    inspecting = true; fire('Escape'); inspecting = false
    selectedKeys = new Set(['t1']); fire('Escape')
    branch = 1; fire('Escape'); branch = null
    fire('Escape')

    // Completed summary node
    const completedNode = { ...scene.nodes.get('t1')!, completed: { count: 2, first: 't1', dropAfter: 't1' } }
    scene.nodes.set('c1', completedNode)
    fire('Enter', {}, new FakeEl('[data-mind-key]', { mindKey: 'c1' }))
    fire('Enter', {}, new FakeEl('[data-mind-key]', { mindKey: 'missing' }))

    assert.ok(log.includes('overview'))
    assert.ok(log.includes('leaves'))
    assert.ok(log.includes('map'))
    assert.ok(log.includes('mark:1:urgent'))
    assert.ok(log.includes('showDone:t1'))
    assert.ok(log.includes('returnToMap'))
    assert.ok(log.includes('selectNone'))
  } finally {
    globalThis.Element = prevEl
  }
})

test('workspaceKeyboard dispatches commands, desktop events, and escape priorities', () => {
  const prevEl = globalThis.Element
  globalThis.Element = FakeEl as unknown as typeof Element
  try {
    const log: string[] = []
    let dialog: FakeEl | null = null
    let modal = false
    let settings = false
    let nav = false
    let options = false
    let projMenu = false
    let searchAct = false
    let inspector = false
    let leaves = false
    let branch = false
    let selected = false
    let undoAction: { kind: string; id?: number } | undefined
    const mindObj = {
      inlineOpening: false,
      helpOpen: false,
      closeHelp: () => log.push('closeHelp'),
      fit: () => log.push('fit'),
      zoomTo: async (v: number) => log.push('zoomTo:' + v),
      zoomBy: async (v: number) => log.push('zoomBy:' + v),
    }
    let hasMind = true

    const host: WorkspaceKeyHost = {
      openDialog: () => dialog as unknown as Element | null,
      modalOpen: () => modal,
      getUndoAction: () => undoAction,
      inspectorTaskId: () => 5,
      mind: () => hasMind ? mindObj : undefined,
      hasSnapshot: () => true,
      settingsOpen: () => settings,
      navOpen: () => nav,
      optionsOpen: () => options,
      projectMenuOpen: () => projMenu,
      searchActive: () => searchAct,
      showInspector: () => inspector,
      inLeaves: () => leaves,
      hasBranch: () => branch,
      hasSelected: () => selected,
      replayTaskChange: c => log.push('replay:' + c),
      openSettings: () => log.push('settings'),
      addTask: () => log.push('addTask'),
      showSearch: () => log.push('search'),
      openHelp: () => log.push('help'),
      closeSettings: () => { settings = false; log.push('closeSettings') },
      closeProjectMenu: () => { projMenu = false; log.push('closeProjMenu') },
      closeNavigation: () => { nav = false; log.push('closeNav') },
      closeOptions: () => { options = false; log.push('closeOptions') },
      closeSearch: () => { searchAct = false; log.push('closeSearch') },
      closeInspector: () => { inspector = false; log.push('closeInspector') },
      toggleTerminalView: () => { leaves = false; log.push('closeLeaves') },
      returnToMap: () => { branch = false; log.push('returnToMap') },
      clearSelection: () => { selected = false; log.push('clearSelection') },
    }

    const target = new FakeEl('.canvas')
    assert.equal(runWorkspaceCommand('undo', target as unknown as EventTarget, host), false)
    undoAction = { kind: 'images', id: 5 }
    dialog = new FakeEl('.image-preview:not([aria-busy="true"])')
    assert.equal(runWorkspaceCommand('undo', target as unknown as EventTarget, host), true)
    assert.equal(runWorkspaceCommand('redo', target as unknown as EventTarget, host, true), true)
    dialog = null
    assert.equal(runWorkspaceCommand('settings', target as unknown as EventTarget, host), true)
    assert.equal(runWorkspaceCommand('newTask', target as unknown as EventTarget, host), true)
    assert.equal(runWorkspaceCommand('search', target as unknown as EventTarget, host), true)
    nav = true
    assert.equal(runWorkspaceCommand('fit', target as unknown as EventTarget, host), true)
    assert.equal(runWorkspaceCommand('zoomActual', target as unknown as EventTarget, host), true)
    assert.equal(runWorkspaceCommand('zoomIn', target as unknown as EventTarget, host), true)
    assert.equal(runWorkspaceCommand('zoomOut', target as unknown as EventTarget, host), true)
    hasMind = false
    assert.equal(runWorkspaceCommand('zoomIn', target as unknown as EventTarget, host), false)
    hasMind = true
    modal = true
    assert.equal(runWorkspaceCommand('settings', target as unknown as EventTarget, host), true)
    modal = false

    assert.equal(handleDesktopCommand('fit', target as unknown as EventTarget, host), true)
    assert.equal(handleDesktopCommand('invalid', target as unknown as EventTarget, host), false)

    const fire = (key: string, opts: Partial<KeyboardEvent> = {}) => {
      handleWorkspaceKey({
        key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 0,
        repeat: false, defaultPrevented: false, target,
        preventDefault() {},
        ...opts,
      } as unknown as KeyboardEvent, host)
    }

    fire('f', { metaKey: true })
    fire('?', { defaultPrevented: true })
    modal = true; settings = true; fire('Escape')
    modal = true; mindObj.helpOpen = true; fire('Escape'); mindObj.helpOpen = false; modal = false
    fire('?')
    projMenu = true; fire('Escape')
    nav = true; fire('Escape')
    options = true; fire('Escape')
    searchAct = true; fire('Escape')
    inspector = true; fire('Escape')
    leaves = true; fire('Escape')
    branch = true; fire('Escape')
    selected = true; fire('Escape')

    assert.ok(log.includes('replay:undo'))
    assert.ok(log.includes('closeSettings'))
    assert.ok(log.includes('closeHelp'))
    assert.ok(log.includes('help'))
    assert.ok(log.includes('clearSelection'))
  } finally {
    globalThis.Element = prevEl
  }
})

test('mindActions fallback drag, paste, and inline begin orchestration work cleanly', async () => {
  const prevEl = globalThis.Element
  const prevNode = globalThis.Node
  globalThis.Element = FakeEl as unknown as typeof Element
  globalThis.Node = FakeEl as unknown as typeof Node
  try {
    const graph = outline(projects, tasks, { projectId: 1 })
    const drop = shallowRef<BranchDrop>()
    const card2 = new FakeEl('[data-mind-key]', { mindKey: 't2' })
    const card1 = new FakeEl('[data-mind-key]', { mindKey: 't1' })
    const moved: unknown[] = []
    const stopped: boolean[] = []
    const dragged = { source: 't2', branches: [tasks[1]], keys: new Set(['t2']) }
    const dt = { dropEffect: '' }

    runFallbackBranchDrag({ type: 'dragover', target: card1, dataTransfer: dt, preventDefault() {} } as unknown as DragEvent,
      dragged, graph, drop, p => stopped.push(Boolean(p)), async (t, target) => { moved.push([t.id, target]) })
    assert.deepEqual(drop.value, { key: 't1', intent: 'child' })
    assert.equal(dt.dropEffect, 'move')

    runFallbackDragLeave({ target: card1, relatedTarget: card2 } as unknown as DragEvent, drop)
    assert.equal(drop.value, undefined)

    runFallbackBranchDrag({ type: 'drop', target: card1, dataTransfer: dt, preventDefault() {} } as unknown as DragEvent,
      dragged, graph, drop, p => stopped.push(Boolean(p)), async (t, target) => { moved.push([t.id, target]) })
    assert.deepEqual(stopped, [true])
    assert.equal(moved.length, 1)

    // Paste images & text
    const attached: unknown[] = []
    const pasted: unknown[] = []
    const errors: string[] = []
    const imgFile = { type: 'image/png' } as File
    runPasteBranch({ type: 'paste', clipboardData: { files: [imgFile] }, preventDefault() {} } as unknown as Event,
      tasks[0], 1, (id, files) => attached.push([id, files.length]), async () => {}, e => errors.push(e))
    assert.deepEqual(attached, [[1, 1]])

    runPasteBranch({ type: 'paste', clipboardData: { files: [], getData: () => '新任务' }, preventDefault() {} } as unknown as Event,
      tasks[0], 1, () => {}, async (text, pid, parentId) => { pasted.push([text, pid, parentId]) }, e => errors.push(e))
    assert.deepEqual(pasted, [['新任务', 1, 1]])

    runPasteBranch({ type: 'paste', clipboardData: { files: [], getData: () => '' }, preventDefault() {} } as unknown as Event,
      undefined, 1, () => {}, async () => {}, e => errors.push(e))
    runPasteBranch({ type: 'paste', clipboardData: { files: [], getData: () => 'err' }, preventDefault() {} } as unknown as Event,
      undefined, 1, () => {}, async () => { throw new Error('boom') }, e => errors.push(e))
    await new Promise(r => setTimeout(r, 0))
    assert.ok(errors.at(-1))

    // runBeginInline success + failure
    const vp = new FakeEl('.mind-scroll')
    const error = ref('')
    let released = false
    const begun: string[] = []
    await runBeginInline({ key: 't1', task: tasks[0] }, '标题', {
      viewport: ref(vp as unknown as HTMLElement),
      diagramKey: ref('mind:p1'),
      active: ref('t1'),
      error,
      menuOpen: ref(true),
      closeMenu: () => {},
      loadOutlineProjections: async () => {},
      loadInlineEditor: async () => ({ begin: async (_d, l) => { begun.push(l) } }),
      openPending: () => ({ current: () => true, setScope: () => {}, release: () => { released = true } }),
    })
    assert.deepEqual(begun, ['标题'])
    assert.equal(released, true)

    await runBeginInline({ key: 'draft', placement: { projectId: 1, parentId: 0 } }, '', {
      viewport: ref(vp as unknown as HTMLElement),
      diagramKey: ref('mind:p1'),
      active: ref('t1'),
      error,
      menuOpen: ref(false),
      closeMenu: () => {},
      loadOutlineProjections: async () => { throw new Error('net') },
      loadInlineEditor: async () => undefined,
      openPending: () => ({ current: () => true, setScope: () => {}, release: () => {} }),
    })
    assert.ok(error.value.length > 0)
  } finally {
    globalThis.Element = prevEl
    globalThis.Node = prevNode
  }
})

test('createCanvasGestures handles anchored zoom, wheel, magnification, and mouse drag panning', async () => {
  const prevEl = globalThis.Element
  const prevDoc = globalThis.document
  globalThis.Element = FakeEl as unknown as typeof Element
  const vp = new FakeEl('.mind-scroll')
  globalThis.document = { elementFromPoint: () => vp } as unknown as Document
  try {
    const zoom = ref(1)
    const dragging = ref(false)
    const camera = shallowRef({ left: 100, top: 80, width: 800, height: 600 })
    const origin = computed(() => ({ x: 40, y: 20 }))
    const extent = computed(() => ({ width: 2000, height: 1500 }))
    const scope = computed(() => 'mind:p1')
    const events: string[] = []
    const gestures = createCanvasGestures({
      viewport: ref(vp as unknown as HTMLElement),
      zoom, dragging, camera, origin, extent, scope,
      readCamera: () => true,
      focusedCardKey: () => 't1',
      setZoomFocus: k => events.push('zf:' + (k ?? '')),
      onFoldZoomTo: () => events.push('foldZoom'),
      scrolled: () => events.push('scrolled'),
      schedule: () => events.push('schedule'),
      navigate: () => events.push('nav'),
      queueZoom: (d, x, y) => events.push(`qz:${Math.sign(d)}:${x}:${y}`),
    })

    assert.equal(gestures.clampRoundedZoom(1.234), 1.23)
    assert.ok(gestures.nextZoomValue(1, 0.1) > 1)
    assert.equal(await gestures.applyZoom(1), undefined)
    assert.equal(await gestures.applyZoom(1.25, { x: 200, y: 150 }), true)
    assert.equal(zoom.value, 1.25)
    assert.ok(events.includes('scrolled'))

    gestures.wheel({ target: vp, ctrlKey: false, metaKey: false, deltaX: 5, deltaY: 0, deltaMode: 0 } as unknown as WheelEvent)
    let prevented = false
    gestures.wheel({ target: vp, ctrlKey: true, metaKey: false, deltaX: 0, deltaY: -10, deltaMode: 2, clientX: 50, clientY: 60, preventDefault() { prevented = true } } as unknown as WheelEvent)
    assert.equal(prevented, true)
    gestures.magnification({ detail: { delta: 0.1, x: 30, y: 40 } } as unknown as Event)

    gestures.begin({ pointerType: 'mouse', button: 0, pointerId: 1, clientX: 100, clientY: 100, target: vp } as unknown as PointerEvent)
    gestures.pan({ pointerId: 1, clientX: 102, clientY: 101 } as unknown as PointerEvent)
    assert.equal(dragging.value, false)
    gestures.pan({ pointerId: 1, clientX: 140, clientY: 130 } as unknown as PointerEvent)
    assert.equal(dragging.value, true)
    gestures.finish()
    assert.equal(dragging.value, false)
    assert.equal(gestures.wasDrag(), true)
    assert.equal(gestures.wasDrag(), false)
  } finally {
    globalThis.Element = prevEl
    globalThis.document = prevDoc
  }
})

test('inline editor splitToNotes splits trailing text into notes for both new and existing tasks', async () => {
  const prevFetch = globalThis.fetch
  const graph = outline(projects, tasks, { projectId: 1 })
  const createdBatches: unknown[] = []
  const updatedWrites: unknown[] = []
  globalThis.fetch = (async () => new Response(JSON.stringify({
    ...tasks[0], notes: '已有备注', link: 'https://example.com',
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch

  const edit = shallowRef<InlineEdit>()
  const title = ref('')
  const conflict = ref(false)
  const busy = ref(false)
  const error = ref('')
  const notice = ref('')
  const editor = createInlineEditor({
    scope: ref('mind:p1'),
    outline: ref(graph),
    edit, title, conflict, busy, error, notice,
    revealCompleted: () => {},
    revealInput: async () => null,
    revealSelection: () => {},
    focusTask: () => {},
    actions: {
      async create(batch, published) {
        createdBatches.push(batch)
        published?.()
        return { revision: 2, tasks: [{ ...tasks[0], id: 9, title: batch.titles[0], notes: batch.notes }] }
      },
      async writeTask(task, mutation) {
        updatedWrites.push([task.id, mutation])
        return { revision: 3, tasks: [{ ...task, title: '主标题' }] }
      },
      async refresh() {},
    },
  }, 'parallel.topicDraft.', async () => ({ writeInlineEdit }))

  try {
    // No active draft
    assert.equal(editor.splitToNotes(0), true)

    // New task split at cursor
    edit.value = { key: 'draft', placement: { projectId: 1, parentId: 0 } }
    title.value = '主标题 后半段说明'
    busy.value = true
    assert.equal(editor.splitToNotes(3), false)
    busy.value = false
    assert.equal(editor.splitToNotes(0), false)
    assert.equal(await editor.splitToNotes(3, 4), true)
    assert.equal((createdBatches[0] as { notes?: string }).notes, '后半段说明')
    assert.equal(notice.value, '已将后半段拆分到备注')

    // Existing task split via newline when cursor is at end
    edit.value = { key: 't1', task: tasks[0] }
    title.value = '主标题\n补充备注内容'
    assert.equal(await editor.splitToNotes(title.value.length), true)
    const [, mutation] = updatedWrites[0] as [number, { kind: string; value: { title: string; notes: string } }]
    assert.equal(mutation.kind, 'details')
    assert.equal(mutation.value.title, '主标题')
    assert.equal(mutation.value.notes, '已有备注\n补充备注内容')
  } finally {
    editor.dispose()
    globalThis.fetch = prevFetch
  }
})

test('runSearchConfirm waits for outline projections before focusing the first diagram match', async () => {
  const { runSearchConfirm } = await import('../web/src/workspaceActions.ts')
  let loaded = false
  const focused: number[] = []
  const navigated: unknown[] = []
  const mindRef = shallowRef<{ firstResult: () => number | undefined; focusTopic: (id: number) => boolean }>()
  await runSearchConfirm({
    state: { view: 'mind', project: null, filter: 'all', priority: '', task: null, owner: '', query: 'test', branch: null },
    mind: computed(() => mindRef.value),
    visible: computed(() => []),
    async loadOutlineProjections() {
      loaded = true
      mindRef.value = { firstResult: () => 42, focusTopic: id => { focused.push(id); return true } }
    },
    navigate(fields: unknown) { navigated.push(fields) },
    selectTask() {},
  } as never)
  assert.equal(loaded, true)
  assert.deepEqual(navigated, [{ task: 42 }])
  assert.deepEqual(focused, [42])
})
