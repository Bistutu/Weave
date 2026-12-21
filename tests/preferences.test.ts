import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultPreferences, preferencesKey, readPreferences, storePreferences } from '../web/src/preferences.ts'
import { launchWorkspace, recallWorkspace, rememberWorkspace, workspaceSessionKey } from '../web/src/workspaceSession.ts'
import { isWorkspaceCommand, shortcutCommand } from '../web/src/workspaceCommands.ts'
import { isEditingTarget, isSaveShortcut, shortcutLabel, shortcutName, shortcutText } from '../web/src/shortcuts.ts'
import { openNativeSettings } from '../web/src/desktopHost.ts'
import { parseView, viewQuery } from '../web/src/model.ts'
import { workspaceViews } from '../web/src/workspaceViews.ts'

function storage(values: Record<string, string> = {}) {
  const items = new Map(Object.entries(values))
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value) },
  }
}

test('preserves legacy canvas paper, migrates and round-trips all supported preferences', () => {
  const old = storage({ 'parallel.canvas.background': 'dots' })
  assert.deepEqual(readPreferences(old), { ...defaultPreferences, background: 'dots' })
  const selected = { ...defaultPreferences, background: 'plain', startupView: 'board', motion: 'quiet',
    sidebarPinned: true, cardSize: 'roomy', cardWidth: 248, cardFontSize: 18, showOwner: false, showLevels: false } as const
  storePreferences(old, selected)
  assert.deepEqual(readPreferences(old), selected)
  assert.equal(readPreferences(storage({ [preferencesKey]: '{"reduceMotion":true}' })).motion, 'reduced')
  assert.equal(readPreferences(storage({ [preferencesKey]: '{"reduceMotion":true,"motion":"expressive"}' })).motion, 'expressive')
})

test('applies only the shared width and normalizes stored custom sizes', () => {
  const read = (raw: string) => readPreferences(storage({
    'parallel.canvas.cardWidths': '{"1":160,"2":300}',
    [preferencesKey]: raw,
  }))
  assert.equal(read('{"cardSize":"roomy"}').cardSize, 'roomy')
  assert.equal(read('{"cardSize":"roomy"}').cardWidth, null)
  for (const [width, expected] of [['"248"', null], ['1e999', null], ['120', 128], ['248.6', 249], ['900', 388]] as const) {
    assert.equal(read('{"cardWidth":'+width+'}').cardWidth, expected)
  }
})

test('uses defaults for malformed or unavailable preferences', () => {
  for (const bad of ['{', 'null', '"wrong"', '{"background":"dark","startupView":"other","reduceMotion":"yes","cardFontSize":48}']) {
    assert.deepEqual(readPreferences(storage({ [preferencesKey]: bad })), defaultPreferences)
  }
  const unavailable = {
    getItem() { throw new Error('denied') },
    setItem() { throw new Error('denied') },
  }
  assert.deepEqual(readPreferences(unavailable), defaultPreferences)
  assert.doesNotThrow(() => storePreferences(unavailable, defaultPreferences))
})

test('pins navigation by default and preserves a saved unpinned workspace', () => {
  assert.equal(readPreferences(storage()).sidebarPinned, true)
  assert.equal(readPreferences(storage({ [preferencesKey]: '{"sidebarPinned":"false"}' })).sidebarPinned, true)
  assert.equal(readPreferences(storage({ [preferencesKey]: '{"sidebarPinned":false}' })).sidebarPinned, false)
})

test('resumes a complete desktop route while giving a chosen startup view or explicit link priority', () => {
  const saved = storage()
  const route = '?view=mind&branch=7&project=4&task=8'
  rememberWorkspace(saved, route)
  assert.deepEqual(launchWorkspace('?desktop=1', 'last', saved), { state: parseView(route), resumed: true })
  assert.deepEqual(launchWorkspace('?desktop=1', 'board', saved), { state: parseView('?view=board'), resumed: false })
  for (const field of ['view', 'project', 'branch', 'task', 'filter', 'owner', 'q']) {
    assert.equal(launchWorkspace('?desktop=1&' + field + '=1', 'last', saved), undefined)
  }
  assert.equal(launchWorkspace('?project=1', 'last', saved), undefined)
  rememberWorkspace(saved, '')
  assert.deepEqual(launchWorkspace('?desktop=1', 'last', saved), { state: parseView('?view=mind'), resumed: true })
  rememberWorkspace(saved, '')
  assert.equal(saved.getItem(workspaceSessionKey), '')
})

test('reads a legacy view and discards malformed or transient saved routes', () => {
  const saved = storage({ 'parallel.lastView': 'board' })
  assert.equal(launchWorkspace('?desktop=1', 'last', saved)?.state.view, 'board')
  for (const value of ['?view=broken', '?view=board&task=no', '?q=临时搜索', '?filter=blocked', '?owner=我']) {
    saved.setItem(workspaceSessionKey, value)
    assert.deepEqual(launchWorkspace('?desktop=1', 'last', saved), { state: parseView('?view=board'), resumed: false })
  }
  saved.setItem('parallel.lastView', 'broken')
  assert.equal(launchWorkspace('?desktop=1', 'last', saved)?.state.view, 'mind')
  const unavailable = {
    getItem() { throw new Error('denied') },
    setItem() { throw new Error('denied') },
  }
  assert.equal(launchWorkspace('?desktop=1', 'last', unavailable)?.state.view, 'mind')
  assert.doesNotThrow(() => rememberWorkspace(unavailable, '?project=1'))
})

test('starts in a primary workspace, opens deep links to auxiliary views, and falls back legacy map/leaves to mind', () => {
  for (const view of Object.keys(workspaceViews)) {
    const preferences = readPreferences(storage({ [preferencesKey]: JSON.stringify({ startupView: view }) }))
    const primary = view === 'board' || view === 'outline' || view === 'today' ? view : 'mind'
    assert.equal(launchWorkspace('?desktop=1', preferences.startupView, storage())?.state.view, primary)
    assert.equal(launchWorkspace('?desktop=1', 'last', storage({ 'parallel.lastView': view }))?.state.view, primary)
    const route = parseView(`?view=${view}&project=4&branch=5`)
    assert.equal(route.view, view)
    assert.equal(route.branch, view === 'board' ? null : 5)
    assert.deepEqual(parseView(viewQuery(route)), route)
  }
  for (const legacy of ['map', 'leaves', 'constructor']) {
    assert.equal(parseView(`?view=${legacy}`).view, 'mind')
    assert.equal(readPreferences(storage({ [preferencesKey]: JSON.stringify({ startupView: legacy }) })).startupView, 'mind')
    assert.equal(launchWorkspace('?desktop=1', 'last', storage({ 'parallel.lastView': legacy }))?.state.view, 'mind')
  }
})

test('retains independent unfiltered workspaces and opens legacy task links in the hierarchy', () => {
  const saved = storage()
  const mind = '?view=mind&branch=7&project=4&task=8'
  const board = '?view=board&project=9&task=10'
  rememberWorkspace(saved, mind, 'mind')
  rememberWorkspace(saved, board, 'board')
  assert.deepEqual(recallWorkspace(saved, 'mind'), parseView(mind))
  assert.deepEqual(recallWorkspace(saved, 'board'), parseView(board))
  assert.deepEqual(recallWorkspace(saved), parseView(board))

  saved.setItem(workspaceSessionKey, '?project=4&task=8')
  assert.deepEqual(recallWorkspace(saved), parseView('?view=mind&project=4&task=8'))
  saved.setItem(workspaceSessionKey + '.mind', '?view=board')
  saved.setItem(workspaceSessionKey + '.board', '?view=board&filter=ready')
  assert.equal(recallWorkspace(saved, 'mind'), undefined)
  assert.equal(recallWorkspace(saved, 'board'), undefined)
})

test('uses the installed native settings bridge with a browser fallback', () => {
  const calls: string[] = []
  const native = { _wails: { invoke: (message: string) => { calls.push(message) } } }
  assert.equal(openNativeSettings(native), true)
  assert.equal(openNativeSettings({ ...native, webkit: { messageHandlers: {
    parallelSettings: { postMessage: action => { calls.push(action) } },
  } } }), true)
  assert.equal(openNativeSettings({ _wails: {}, webkit: { messageHandlers: {} } }), false)
  assert.deepEqual(calls, ['wails:event:emit:parallel-settings', 'show'])
})

test('matches the menu and web shortcuts and ignores IME or extra modifiers', () => {
  const event = (key: string, overrides: Partial<KeyboardEvent> = {}) => ({
    key, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 0, ...overrides,
  })
  assert.equal(shortcutCommand(event(',')), 'settings')
  assert.equal(shortcutCommand(event(',', { metaKey: false, ctrlKey: true })), 'settings')
  assert.equal(shortcutCommand(event('N')), 'newTask')
  assert.equal(shortcutCommand(event('F')), 'search')
  assert.equal(shortcutCommand(event('k', { metaKey: false, ctrlKey: true })), 'palette')
  assert.equal(shortcutCommand(event('0')), 'fit')
  assert.equal(shortcutCommand(event('1')), 'zoomActual')
  assert.equal(shortcutCommand(event('1', { shiftKey: true })), undefined)
  assert.equal(shortcutCommand(event('+', { shiftKey: true })), 'zoomIn')
  assert.equal(shortcutCommand(event('=')), 'zoomIn')
  assert.equal(shortcutCommand(event('-', { metaKey: false, ctrlKey: true })), 'zoomOut')
  assert.equal(shortcutCommand(event('Z')), 'undo')
  assert.equal(shortcutCommand(event('z', { metaKey: false, ctrlKey: true })), 'undo')
  assert.equal(shortcutCommand(event('z', { shiftKey: true })), 'redo')
  assert.equal(shortcutCommand(event('Z', { metaKey: false, ctrlKey: true, shiftKey: true }), false), 'redo')
  assert.equal(shortcutCommand(event('y', { ctrlKey: true, metaKey: false }), false), 'redo')
  assert.equal(shortcutCommand(event('y', { ctrlKey: true, metaKey: false }), true), undefined)
  assert.equal(shortcutCommand(event('y'), false), undefined)
  assert.equal(shortcutCommand(event('z', { isComposing: true })), undefined)
  for (const flags of [{ altKey: true }, { shiftKey: true }, { isComposing: true }, { keyCode: 229 }, { metaKey: false }]) {
    assert.equal(shortcutCommand(event(',', flags)), undefined)
  }
  for (const value of ['settings', 'newTask', 'search', 'palette', 'fit', 'zoomActual', 'zoomIn', 'zoomOut', 'undo', 'redo']) assert.equal(isWorkspaceCommand(value), true)
  for (const value of ['constructor', 'toString', 'quit', null, {}, 1]) assert.equal(isWorkspaceCommand(value), false)
})

test('uses Mac symbols and accessible key names, or conventional PC labels', () => {
  assert.deepEqual(shortcutText(['Shift', 'Enter'], true), { label: '⇧ ↩', name: 'Shift + Return' })
  assert.deepEqual(shortcutText(['Shift', 'Tab'], true), { label: '⇧ ⇥', name: 'Shift + Tab' })
  assert.deepEqual(shortcutText(['Alt', '→'], true), { label: '⌥ →', name: 'Option + →' })
  assert.deepEqual(shortcutText(['CmdOrCtrl', ','], true), { label: '⌘ ,', name: 'Command + ,' })
  assert.deepEqual(shortcutText(['CmdOrCtrl', ','], false), { label: 'Ctrl + ,', name: 'Ctrl + ,' })
  assert.deepEqual(shortcutText(['Ctrl', '滚动'], true), { label: '⌃ 滚动', name: 'Control + 滚动' })
  assert.deepEqual(shortcutText(['Shift', 'Enter'], false), { label: 'Shift + Enter', name: 'Shift + Enter' })
  assert.deepEqual(shortcutText(['CmdOrCtrl', 'F'], false), { label: 'Ctrl + F', name: 'Ctrl + F' })
  assert.deepEqual(shortcutText(['CmdOrCtrl', 'Z'], true), { label: '⌘ Z', name: 'Command + Z' })
  assert.deepEqual(shortcutText(['CmdOrCtrl', 'Z'], false), { label: 'Ctrl + Z', name: 'Ctrl + Z' })
  assert.deepEqual(shortcutText(['Shift', 'CmdOrCtrl', 'Z'], true), { label: '⇧ ⌘ Z', name: 'Shift + Command + Z' })
  const settings = shortcutText(['CmdOrCtrl', ','])
  assert.equal(shortcutLabel('CmdOrCtrl', ','), settings.label)
  assert.equal(shortcutName('CmdOrCtrl', ','), settings.name)
})

test('uses the submit shortcut without consuming newlines, composition or repeated key events', () => {
  const event = {
    key: 'Enter', keyCode: 13, isComposing: false, repeat: false,
    metaKey: true, ctrlKey: false, shiftKey: false, altKey: false,
  }
  assert.equal(isSaveShortcut(event), true)
  assert.equal(isSaveShortcut({ ...event, metaKey: false, ctrlKey: true }), true)
  for (const flags of [{ key: 'Tab' }, { isComposing: true }, { keyCode: 229 }, { repeat: true }, { metaKey: false },
    { shiftKey: true }, { altKey: true }]) {
    assert.equal(isSaveShortcut({ ...event, ...flags }), false)
  }
  assert.deepEqual(shortcutText(['CmdOrCtrl', 'Enter'], true), { label: '⌘ ↩', name: 'Command + Return' })
  assert.deepEqual(shortcutText(['CmdOrCtrl', 'Enter'], false), { label: 'Ctrl + Enter', name: 'Ctrl + Enter' })
  const prevEl = globalThis.Element
  class FakeElement {
    hit: boolean
    constructor(hit: boolean) { this.hit = hit }
    closest() { return this.hit ? this : null }
  }
  globalThis.Element = FakeElement as unknown as typeof Element
  try {
    assert.equal(isEditingTarget(null), false)
    assert.equal(isEditingTarget(new FakeElement(false) as unknown as EventTarget), false)
    assert.equal(isEditingTarget(new FakeElement(true) as unknown as EventTarget), true)
  } finally { globalThis.Element = prevEl }
})
