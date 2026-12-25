import test from 'node:test'
import assert from 'node:assert/strict'
import { computed, effectScope, ref } from 'vue'
import { shortcutCommand } from '../web/src/workspaceCommands.ts'
import { handleWorkspaceKey } from '../web/src/workspaceKeyboard.ts'
import type { WorkspaceKeyHost } from '../web/src/workspaceKeyboard.ts'
import {
  runCloseInspector,
  runFinishStatusChange,
  runSearchConfirm,
  runSwitchView,
  runToggleNavigation,
  runToggleOptions,
} from '../web/src/workspaceActions.ts'
import type { AppActionHost } from '../web/src/workspaceActions.ts'
import { buildStaticCommandItems, searchCommandPaletteSections } from '../web/src/commandPalette.ts'
import { duplicateMoveTargetTitles, findMoveTargets } from '../web/src/moveTargets.ts'
import { getFocusableElements, handleTablistKeydown, prefersReducedMotion, trapFocusKeydown } from '../web/src/focusTrap.ts'
import { currentLocalIsoDate, useTodayIso } from '../web/src/todayDate.ts'
import { indexTasks } from '../web/src/model.ts'
import type { Project, Task, ViewState } from '../web/src/model.ts'
import { outline } from '../web/src/outline.ts'

test('shortcutCommand isolates macOS Ctrl editing keys and supports CJK IME code fallbacks', () => {
  const key = (k: string, overrides: Record<string, unknown> = {}) => ({
    key: k, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 0,
    ...overrides,
  })

  // On macOS, Ctrl+* must never hijack Cocoa text editing shortcuts
  for (const ch of ['f', 'n', 'k', 'a', 'e', ',', '\\', 'z']) {
    assert.equal(shortcutCommand(key(ch, { metaKey: false, ctrlKey: true }), true), undefined)
    assert.equal(shortcutCommand(key(ch, { metaKey: true, ctrlKey: true }), true), undefined)
  }
  assert.equal(shortcutCommand(key('f', { metaKey: true, ctrlKey: false }), true), 'search')
  assert.equal(shortcutCommand(key('k', { metaKey: true, ctrlKey: false }), true), 'palette')

  // On non-Mac, Ctrl+* continues working
  assert.equal(shortcutCommand(key('f', { metaKey: false, ctrlKey: true }), false), 'search')
  assert.equal(shortcutCommand(key('k', { metaKey: false, ctrlKey: true }), false), 'palette')

  // CJK IME punctuation fallbacks via event.code
  assert.equal(shortcutCommand(key('、', { code: 'Backslash' }), true), 'toggleSidebar')
  assert.equal(shortcutCommand(key('，', { code: 'Comma' }), true), 'settings')
  assert.equal(shortcutCommand(key('，', { code: 'Comma', metaKey: false, ctrlKey: true }), false), 'settings')
  assert.equal(shortcutCommand(key('，', { code: 'Comma', shiftKey: true }), true), undefined)
  assert.equal(shortcutCommand(key('、', { code: 'Backslash', isComposing: true }), true), undefined)
})

test('handleWorkspaceKey runs Escape innermost-out and recognizes CJK help shortcuts', () => {
  const prevEl = globalThis.Element
  globalThis.Element = class FakeElement {} as unknown as typeof Element
  try {
    const calls: string[] = []
    let searchFocused = false
    let searchOpen = false
    let inspectorOpen = false
    let branchActive = false
    let selectedActive = false
    let helpOpen = false

    const host: WorkspaceKeyHost = {
      openDialog: () => null,
      modalOpen: () => helpOpen,
      getUndoAction: () => undefined,
      inspectorTaskId: () => undefined,
      mind: () => undefined,
      hasSnapshot: () => true,
      settingsOpen: () => false,
      shortcutsOpen: () => helpOpen,
      navOpen: () => false,
      optionsOpen: () => false,
      projectMenuOpen: () => false,
      searchHasFocus: () => searchFocused,
      searchActive: () => searchOpen,
      showInspector: () => inspectorOpen,
      hasBranch: () => branchActive,
      hasSelected: () => selectedActive,
      replayTaskChange: () => {},
      openSettings: () => {},
      addTask: () => {},
      showSearch: () => {},
      openHelp: () => { helpOpen = true; calls.push('openHelp') },
      closeSettings: () => {},
      closeShortcuts: () => { helpOpen = false; calls.push('closeShortcuts') },
      closeProjectMenu: () => {},
      closeNavigation: () => {},
      closeOptions: () => {},
      closeSearch: () => { searchFocused = false; searchOpen = false; calls.push('closeSearch') },
      closeInspector: () => { inspectorOpen = false; calls.push('closeInspector') },
      returnToMap: () => { branchActive = false; calls.push('returnToMap') },
      clearSelection: () => { selectedActive = false; calls.push('clearSelection') },
    }

    const press = (k: string, extra: Record<string, unknown> = {}) => {
      handleWorkspaceKey({
        key: k, code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
        isComposing: false, keyCode: 0, repeat: false, defaultPrevented: false, target: null,
        preventDefault() {},
        ...extra,
      } as unknown as KeyboardEvent, host)
    }

    // Case 1: Inspector open while search query stays active (search unfocused) -> closes Inspector FIRST, preserving search
    searchOpen = true
    searchFocused = false
    inspectorOpen = true
    branchActive = true
    selectedActive = true

    press('Escape')
    assert.deepEqual(calls, ['closeInspector'])
    assert.equal(searchOpen, true)

    // Next Escape closes background search, then branch, then selection
    press('Escape')
    press('Escape')
    press('Escape')
    assert.deepEqual(calls, ['closeInspector', 'closeSearch', 'returnToMap', 'clearSelection'])

    // Case 2: Search input itself is focused while Inspector is open -> closes search first
    calls.length = 0
    searchOpen = true
    searchFocused = true
    inspectorOpen = true
    press('Escape')
    assert.deepEqual(calls, ['closeSearch'])
    assert.equal(inspectorOpen, true)

    // Case 3: CJK fullwidth '？' and Shift+Slash open & toggle shortcut guide
    calls.length = 0
    press('？', { shiftKey: true, code: 'Slash' })
    assert.deepEqual(calls, ['openHelp'])
    press('？', { shiftKey: true, code: 'Slash' })
    assert.deepEqual(calls, ['openHelp', 'closeShortcuts'])
  } finally {
    globalThis.Element = prevEl
  }
})

test('workspaceActions keeps mind/outline/timeline coherent and wires search/status/focus parity', async () => {
  const project: Project = { id: 1, name: 'Weave', color: 'blue', version: 1 }
  const t1: Task = { id: 1, projectId: 1, parentId: 0, position: 100, title: '任务一', status: 'todo', owner: '', version: 1, dependsOn: [] }
  const t2: Task = { id: 2, projectId: 1, parentId: 0, position: 200, title: '任务二', status: 'todo', owner: '', version: 1, dependsOn: [] }
  const state: ViewState = { view: 'mind', filter: 'ready', priority: 'high', project: 1, branch: 1, owner: 'Alice', query: '任务', task: 1 }
  const focusedOutline: number[] = []
  const focusedTimeline: number[] = []
  const sidebarFocusPending = ref(false)
  const optionsOpen = ref(false)
  const navOpen = ref(false)
  const tasks = ref<Task[]>([t1, t2])
  let optionsBtnFocused = 0

  const g = globalThis as unknown as Record<string, unknown>
  const prevLoc = g.location
  const prevDoc = g.document
  g.location = { search: '?view=outline' }
  g.document = { activeElement: null, body: null }

  try {
    const host: AppActionHost = {
      state,
      graph: computed(() => outline([project], tasks.value)),
      scope: computed(() => tasks.value),
      visible: computed(() => tasks.value),
      detailsOpen: ref(false),
      searchOpen: ref(true),
      navOpen,
      sidebarFocusPending,
      resumed: ref(false),
      sidebarDocked: computed(() => false),
      canDockSidebar: ref(false),
      error: ref(''),
      changing: computed(() => false),
      index: computed(() => indexTasks(tasks.value)),
      projectIndex: computed(() => new Map([[1, project]])),
      search: ref(undefined),
      board: ref(undefined),
      outline: ref({ focusTask: id => { focusedOutline.push(id); return true } }),
      timeline: ref({ focusTask: id => { focusedTimeline.push(id); return true } }),
      mind: computed(() => undefined),
      inspector: ref(undefined),
      isDisposed: () => false,
      leaveCanvas: () => true,
      captureViewFocus: () => () => true,
      canRestoreFocus: () => true,
      loadOutlineProjections: async () => {},
      rememberLeavingView: () => {},
      previousView: () => ({ view: 'board', filter: 'all', priority: '', project: 2, branch: null, owner: '', query: '', task: null }),
      switchView: async () => {},
      reviewingRelatedTask: () => false,
      navigate: fields => { Object.assign(state, fields) },
      navigateScope: async () => {},
      checkRoute: () => {},
      closePopups: () => {},
      closeNavigation: () => { navOpen.value = false },
      closeOptions: () => { optionsOpen.value = false },
      closeEditor: () => {},
      updatePreferences: () => {},
      setBoardFocus: () => {},
      focusWorkspace: () => {},
      focusWorkspaceSelection: () => {},
      selectTask: id => { state.task = id },
      inspectMindTask: () => {},
      accept: async () => {},
      acceptImages: async () => {},
      commitTask: async () => ({ revision: 1 }),
      writeTask: async () => undefined,
      writeTopicGroups: async () => undefined,
      refresh: async () => {},
      cutHistory: () => {},
      finishStatusChange: async () => {},
      notice: () => {},
    }

    // mind -> outline -> timeline preserves project, filters, query, and selection coherently
    await runSwitchView(host, 'outline')
    assert.equal(state.view, 'outline')
    assert.equal(state.project, 1)
    assert.equal(state.filter, 'ready')
    assert.equal(state.priority, 'high')
    assert.equal(state.owner, 'Alice')
    assert.equal(state.query, '任务')
    assert.equal(state.task, 1)

    await runSwitchView(host, 'timeline')
    assert.equal(state.view, 'timeline')
    assert.equal(state.project, 1)
    assert.equal(state.filter, 'ready')
    assert.equal(state.query, '任务')
    assert.equal(state.task, 1)

    // runSearchConfirm works in mind (waiting for nextTick prop flush), outline, and timeline
    let mindPropFlushed = false
    const focusedMind: number[] = []
    const mountedMind = {
      beforeLeave: () => true,
      focusNextResult: () => {},
      focusTopic: (id: number) => { focusedMind.push(id); return true },
      focusCanvas: () => {},
      firstResult: () => (mindPropFlushed ? 2 : 1),
      openHelp: () => {},
      finishedTopic: () => {},
    }
    const prevMind = host.mind
    host.mind = computed(() => mountedMind)
    state.view = 'mind'
    state.task = null
    const confirmPromise = runSearchConfirm(host)
    mindPropFlushed = true
    await confirmPromise
    await Promise.resolve()
    assert.equal(state.task, 2)
    assert.deepEqual(focusedMind, [2])
    host.mind = prevMind

    state.view = 'outline'
    await runSearchConfirm(host)
    await Promise.resolve()
    assert.deepEqual(focusedOutline, [1])

    state.view = 'timeline'
    await runSearchConfirm(host)
    await Promise.resolve()
    assert.deepEqual(focusedTimeline, [1])

    // runFinishStatusChange advances to next visible task in outline & timeline
    state.view = 'outline'
    state.task = 1
    tasks.value = [t2]
    await runFinishStatusChange(host, 1, '?view=outline', null)
    assert.equal(state.task, 2)
    assert.equal(focusedOutline.at(-1), 2)

    state.view = 'timeline'
    state.task = 1
    g.location = { search: '?view=timeline' }
    await runFinishStatusChange(host, 1, '?view=timeline', null)
    assert.equal(state.task, 2)
    assert.equal(focusedTimeline.at(-1), 2)

    // runCloseInspector restores focus to the closed task row in timeline
    focusedTimeline.length = 0
    state.view = 'timeline'
    state.task = 2
    runCloseInspector(host, () => {})
    await Promise.resolve()
    assert.equal(state.task, null)
    assert.deepEqual(focusedTimeline, [2])

    // runToggleNavigation flags sidebarFocusPending instead of racing DOM query
    await runToggleNavigation(host)
    assert.equal(navOpen.value, true)
    assert.equal(sidebarFocusPending.value, true)

    // runToggleOptions opens without racing focusButton
    await runToggleOptions(host, optionsOpen, () => { optionsBtnFocused++ })
    assert.equal(optionsOpen.value, true)
    assert.equal(optionsBtnFocused, 0)
  } finally {
    g.location = prevLoc
    g.document = prevDoc
  }
})

test('commandPalette 50k search uses WeakMap lowercasing cache and O(1) #id exact lookup', () => {
  const projects: Project[] = Array.from({ length: 10 }, (_, i) => ({
    id: i + 1, name: `Project ${i + 1}`, color: 'blue', version: 1,
  }))
  const projectNames = new Map(projects.map(p => [p.id, p.name]))
  const tasks: Task[] = new Array(50_000)
  const taskMap = new Map<number, Task>()
  for (let i = 0; i < 50_000; i++) {
    const id = i + 1
    const task: Task = {
      id,
      projectId: (i % 10) + 1,
      parentId: 0,
      position: id * 10,
      title: id === 42_000 ? 'Launch Quantum Widget Alpha-42000' : `Routine Backlog Item ${id}`,
      status: 'todo',
      owner: i % 50 === 0 ? 'Alex' : '',
      tags: i % 100 === 0 ? ['release', 'q4'] : undefined,
      version: 1,
      dependsOn: [],
    }
    tasks[i] = task
    taskMap.set(id, task)
  }
  const staticItems = buildStaticCommandItems({
    projects, projectCounts: new Map(), currentView: 'mind', theme: 'light', mindAlign: 'compact',
    t: s => s, switchView: () => {}, jumpToProject: () => {}, jumpToTask: () => {},
    createTask: () => {}, createProject: () => {}, cycleTheme: () => {}, toggleMindAlign: () => {},
    openSettings: () => {}, createSnapshot: () => {},
  })

  // O(1) #id exact lookup on 50k tasks
  const idStart = performance.now()
  const exactSections = searchCommandPaletteSections(staticItems, tasks, projectNames, '#42000', [], s => s, () => {}, taskMap)
  const idElapsed = performance.now() - idStart
  const exactTasks = exactSections.find(s => s.group === 'tasks')?.items ?? []
  assert.equal(exactTasks.length, 1)
  assert.equal(exactTasks[0].id, 'task:42000')
  assert.ok(idElapsed < 15, `expected O(1) #id lookup < 15ms, got ${idElapsed.toFixed(2)}ms`)

  // Cold vs warm fuzzy text search over 50k tasks
  const coldStart = performance.now()
  const coldSections = searchCommandPaletteSections(staticItems, tasks, projectNames, 'quantum widget', [], s => s, () => {}, taskMap)
  const coldElapsed = performance.now() - coldStart
  assert.equal(coldSections.find(s => s.group === 'tasks')?.items[0]?.id, 'task:42000')

  const isCoverage = process.execArgv.includes('--experimental-test-coverage') || Boolean(process.env.CI)
  const warmStart = performance.now()
  const warmSections = searchCommandPaletteSections(staticItems, tasks, projectNames, 'quantum widget', [], s => s, () => {}, taskMap)
  const warmElapsed = performance.now() - warmStart
  assert.equal(warmSections.find(s => s.group === 'tasks')?.items[0]?.id, 'task:42000')
  assert.ok(warmElapsed < (isCoverage ? 250 : 120), `expected warm 50k search within budget, got ${warmElapsed.toFixed(2)}ms (cold: ${coldElapsed.toFixed(2)}ms)`)

  // Numeric-only ID query (qMayMatchId) & project + #id combo query (qMayMatchHintCombo)
  const numericHits = searchCommandPaletteSections(staticItems, tasks, projectNames, '42000', [], s => s, () => {}, taskMap)
  assert.ok(numericHits.find(s => s.group === 'tasks')?.items.some(item => item.id === 'task:42000'))
  const comboHits = searchCommandPaletteSections(staticItems, tasks, projectNames, 'Project 10 #42000', [], s => s, () => {}, taskMap)
  assert.equal(comboHits.find(s => s.group === 'tasks')?.items[0]?.id, 'task:42000')

  // Verify cache invalidates cleanly if a Task object is mutated in place
  tasks[0].title = 'Mutated Special Needle'
  const mutated = searchCommandPaletteSections(staticItems, tasks, projectNames, 'mutated special needle', [], s => s, () => {}, taskMap)
  assert.equal(mutated.find(s => s.group === 'tasks')?.items[0]?.id, 'task:1')
})

test('moveTargets avoids redundant term filtering and computes slice-bounded duplicate titles', () => {
  const projects: Project[] = [{ id: 1, name: 'Roadmap', color: 'blue', version: 1 }]
  const tasks: Task[] = []
  for (let i = 1; i <= 5_000; i++) {
    tasks.push({
      id: i, projectId: 1, parentId: i > 50 ? ((i - 1) % 50) + 1 : 0, position: i * 10,
      title: i % 100 === 0 ? 'Review Checkpoint' : `Milestone Task ${i}`,
      status: 'todo', owner: '', version: 1, dependsOn: [],
    })
  }
  const graph = outline(projects, tasks, { projectId: 1 })
  const start = performance.now()
  const hits = findMoveTargets(graph, new Set(), 'roadmap checkpoint')
  const elapsed = performance.now() - start
  assert.equal(hits.length, 50)
  const isCoverage = process.execArgv.includes('--experimental-test-coverage') || Boolean(process.env.CI)
  assert.ok(elapsed < (isCoverage ? 250 : 120), `expected 5k findMoveTargets within budget, got ${elapsed.toFixed(2)}ms`)

  const dups = duplicateMoveTargetTitles(hits.slice(0, 24))
  assert.equal(dups.has('Review Checkpoint'), true)
  assert.equal(duplicateMoveTargetTitles(hits.slice(0, 1)).size, 0)
})

test('focusTrap wraps Tab/Shift+Tab, filters visibility, handles tablist keys, and detects reduced motion', () => {
  const focused: string[] = []
  const doc = { activeElement: null as unknown }
  const makeBtn = (
    name: string,
    opts: { hidden?: boolean; ariaHidden?: boolean; tabIndex?: number; inert?: boolean; display?: string; visibility?: string } = {},
  ) => ({
    name,
    tabIndex: opts.tabIndex ?? 0,
    _display: opts.display ?? 'block',
    _visibility: opts.visibility ?? 'visible',
    hasAttribute: (attr: string) => attr === 'hidden' && Boolean(opts.hidden),
    getAttribute: (attr: string) => (attr === 'aria-hidden' && opts.ariaHidden ? 'true' : null),
    closest: (sel: string) => (opts.inert && sel.includes('inert') ? {} : null),
    focus() { focused.push(name); doc.activeElement = this },
  })

  const g = globalThis as unknown as Record<string, unknown>
  const prevStyle = g.getComputedStyle
  const prevWin = g.window
  const prevDoc = g.document
  g.getComputedStyle = (el: { _display?: string; _visibility?: string }) => ({
    display: el._display ?? 'block',
    visibility: el._visibility ?? 'visible',
  })

  try {
    const a = makeBtn('first')
    const mid = makeBtn('mid')
    const hidden = makeBtn('hidden', { hidden: true })
    const ariaHid = makeBtn('ariaHid', { ariaHidden: true })
    const inertEl = makeBtn('inert', { inert: true })
    const dispNone = makeBtn('dispNone', { display: 'none' })
    const visHid = makeBtn('visHid', { visibility: 'hidden' })
    const neg = makeBtn('neg', { tabIndex: -1 })
    const b = makeBtn('last')
    const outside = makeBtn('outside')
    doc.activeElement = b
    const container = {
      ownerDocument: doc,
      querySelectorAll: () => [a, mid, hidden, ariaHid, inertEl, dispNone, visHid, neg, b],
      contains: (el: unknown) => el === a || el === mid || el === b,
      focus() { focused.push('container') },
    } as unknown as HTMLElement

    assert.equal(getFocusableElements(container).length, 3)

    // Non-Tab / modifier / null container ignored
    assert.equal(trapFocusKeydown({ key: 'Enter', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, preventDefault() {} } as unknown as KeyboardEvent, container), false)
    assert.equal(trapFocusKeydown({ key: 'Tab', shiftKey: false, altKey: true, ctrlKey: false, metaKey: false, preventDefault() {} } as unknown as KeyboardEvent, container), false)
    assert.equal(trapFocusKeydown({ key: 'Tab', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, preventDefault() {} } as unknown as KeyboardEvent, null), false)

    // Empty container falls back to focusing container itself
    const emptyContainer = {
      ownerDocument: doc,
      querySelectorAll: () => [],
      contains: () => false,
      focus() { focused.push('empty-container') },
    } as unknown as HTMLElement
    assert.equal(trapFocusKeydown({ key: 'Tab', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, preventDefault() {} } as unknown as KeyboardEvent, emptyContainer), true)
    assert.equal(focused.at(-1), 'empty-container')

    // Active element in middle lets browser handle Tab / Shift+Tab naturally
    doc.activeElement = mid
    assert.equal(trapFocusKeydown({ key: 'Tab', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, preventDefault() {} } as unknown as KeyboardEvent, container), false)
    assert.equal(trapFocusKeydown({ key: 'Tab', shiftKey: true, altKey: false, ctrlKey: false, metaKey: false, preventDefault() {} } as unknown as KeyboardEvent, container), false)

    // Forward Tab on last element wraps to first
    doc.activeElement = b
    let prevented = false
    assert.equal(trapFocusKeydown({ key: 'Tab', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, preventDefault() { prevented = true } } as unknown as KeyboardEvent, container), true)
    assert.equal(prevented, true)
    assert.equal(focused.at(-1), 'first')

    // Backward Shift+Tab on first element wraps to last
    prevented = false
    assert.equal(trapFocusKeydown({ key: 'Tab', shiftKey: true, altKey: false, ctrlKey: false, metaKey: false, preventDefault() { prevented = true } } as unknown as KeyboardEvent, container), true)
    assert.equal(prevented, true)
    assert.equal(focused.at(-1), 'last')

    // Outside focus wraps back inside on Tab & Shift+Tab
    doc.activeElement = outside
    assert.equal(trapFocusKeydown({ key: 'Tab', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, preventDefault() {} } as unknown as KeyboardEvent, container), true)
    assert.equal(focused.at(-1), 'first')
    doc.activeElement = outside
    assert.equal(trapFocusKeydown({ key: 'Tab', shiftKey: true, altKey: false, ctrlKey: false, metaKey: false, preventDefault() {} } as unknown as KeyboardEvent, container), true)
    assert.equal(focused.at(-1), 'last')

    // Roving tablist navigation: ArrowRight, ArrowLeft wrap, Home, End, missing current, empty tabs, unhandled key, currentTarget fallback
    const tabs = ['export', 'import'] as const
    let active: 'export' | 'import' = 'export'
    const tabBtns = [makeBtn('tab-export'), makeBtn('tab-import')]
    const tabHost = { querySelectorAll: () => tabBtns } as unknown as HTMLElement
    const tabEv = (k: string, extra: Record<string, unknown> = {}) => ({
      key: k, isComposing: false, keyCode: 0, altKey: false, ctrlKey: false, metaKey: false,
      currentTarget: tabHost, preventDefault() {}, ...extra,
    }) as unknown as KeyboardEvent

    assert.equal(handleTablistKeydown(tabEv('ArrowRight'), tabs, active, next => { active = next }, tabHost), true)
    assert.equal(active, 'import')
    assert.equal(focused.at(-1), 'tab-import')

    assert.equal(handleTablistKeydown(tabEv('ArrowLeft'), tabs, 'export', next => { active = next }), true)
    assert.equal(active, 'import')
    assert.equal(focused.at(-1), 'tab-import')

    assert.equal(handleTablistKeydown(tabEv('Home'), tabs, active, next => { active = next }, tabHost), true)
    assert.equal(active, 'export')
    assert.equal(handleTablistKeydown(tabEv('End'), tabs, active, next => { active = next }, tabHost), true)
    assert.equal(active, 'import')

    // Unknown current tab falls back cleanly on ArrowRight / ArrowLeft
    assert.equal(handleTablistKeydown(tabEv('ArrowRight'), tabs, 'missing' as 'export', next => { active = next }, tabHost), true)
    assert.equal(active, 'export')
    assert.equal(handleTablistKeydown(tabEv('ArrowLeft'), tabs, 'missing' as 'export', next => { active = next }, tabHost), true)
    assert.equal(active, 'import')

    // Unhandled key, empty tabs, and IME composing return false
    assert.equal(handleTablistKeydown(tabEv('Enter'), tabs, active, next => { active = next }, tabHost), false)
    assert.equal(handleTablistKeydown(tabEv('ArrowRight'), [], 'export', () => {}, tabHost), false)
    assert.equal(handleTablistKeydown(tabEv('ArrowRight', { isComposing: true, keyCode: 229 }), tabs, active, next => { active = next }, tabHost), false)

    // prefersReducedMotion checks dataset.motion then matchMedia
    g.document = { documentElement: { dataset: { motion: 'reduced' } } }
    assert.equal(prefersReducedMotion(), true)
    g.document = { documentElement: { dataset: { motion: 'full' } } }
    g.window = { matchMedia: () => ({ matches: true }) }
    assert.equal(prefersReducedMotion(), true)
    g.window = { matchMedia: () => ({ matches: false }) }
    assert.equal(prefersReducedMotion(), false)
  } finally {
    g.getComputedStyle = prevStyle
    g.window = prevWin
    g.document = prevDoc
  }
})

test('todayDate formats local ISO dates and registers/cleans up visibilitychange listeners cleanly', () => {
  assert.equal(currentLocalIsoDate(new Date(2026, 0, 5)), '2026-01-05')
  assert.equal(currentLocalIsoDate(new Date(2026, 11, 25)), '2026-12-25')

  // Safe in Node without window/document
  const ssrRef = useTodayIso()
  assert.match(ssrRef.value, /^\d{4}-\d{2}-\d{2}$/)

  // Registers and cleans up cleanly inside a Vue effectScope when window/document exist
  const g = globalThis as unknown as Record<string, unknown>
  const prevWin = g.window
  const prevDoc = g.document
  const listeners = new Map<string, Set<() => void>>()
  g.window = globalThis
  g.document = {
    visibilityState: 'visible',
    addEventListener(name: string, fn: () => void) {
      let set = listeners.get(name)
      if (!set) listeners.set(name, set = new Set())
      set.add(fn)
    },
    removeEventListener(name: string, fn: () => void) {
      listeners.get(name)?.delete(fn)
    },
  }
  try {
    const scope = effectScope()
    scope.run(() => {
      const today = useTodayIso()
      assert.equal(listeners.get('visibilitychange')?.size, 1)
      today.value = '1999-01-01'
      for (const fn of listeners.get('visibilitychange') ?? []) fn()
      assert.equal(today.value, currentLocalIsoDate())
    })
    scope.stop()
    assert.equal(listeners.get('visibilitychange')?.size, 0)
  } finally {
    g.window = prevWin
    g.document = prevDoc
  }
})
