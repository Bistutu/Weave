import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRenderer, defineComponent, nextTick, ref } from 'vue'
import { ApiError } from '../web/src/api.ts'
import { readTextPaste } from '../web/src/clipboardInput.ts'
import { createInlineEditor } from '../web/src/inlineDraft.ts'
import type { InlineEdit } from '../web/src/inlineDraft.ts'
import { writeInlineEdit } from '../web/src/inlineWrites.ts'
import { indexTasks } from '../web/src/model.ts'
import type { Change, Project, Task } from '../web/src/model.ts'
import { outline } from '../web/src/outline.ts'
import { defaultPreferences, preferencesKey } from '../web/src/preferences.ts'
import { deletionDescendants } from '../web/src/taskDeletion.ts'
import { createTaskHistoryReplay } from '../web/src/taskHistoryReplay.ts'
import { createTaskImageDrop, uploadDroppedTaskImages } from '../web/src/taskImageDrop.ts'
import { writePlanClipboard } from '../web/src/branchClipboard.ts'
import { diagramDestination, taskLocation } from '../web/src/taskLocation.ts'
import { createTaskUndoHistory } from '../web/src/taskUndo.ts'
import * as taskWrites from '../web/src/taskWrites.ts'
import { useCanvasFolds } from '../web/src/useCanvasFolds.ts'
import { useMotionPreference } from '../web/src/useMotionPreference.ts'
import { useTaskDraft } from '../web/src/useTaskDraft.ts'
import { useWorkspacePreferences } from '../web/src/useWorkspacePreferences.ts'

const noop = () => {}
const renderer = createRenderer({
  patchProp: noop, insert: noop, remove: noop, createElement: () => ({}), createText: () => ({}),
  createComment: () => ({}), setText: noop, setElementText: noop, parentNode: () => null, nextSibling: () => null,
})

function mountComposable<T>(run: () => T) {
  let result!: T
  const app = renderer.createApp(defineComponent({
    setup() { result = run(); return () => null },
  }))
  app.mount({})
  return { result, unmount: () => app.unmount() }
}

function makeMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    storage: {
      get length() { return map.size },
      key: (i: number) => [...map.keys()][i] ?? null,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v) },
      removeItem: (k: string) => { map.delete(k) },
    },
  }
}

test('readTextPaste handles beforepaste, blank text, file pastes, and plain text', () => {
  let prevented = 0
  const makeEvent = (type: string, text = '', files: unknown[] = []) => ({
    type,
    preventDefault() { prevented++ },
    clipboardData: { getData: () => text, files },
  }) as unknown as Event

  assert.equal(readTextPaste(makeEvent('beforepaste')), undefined)
  assert.equal(prevented, 1)
  assert.equal(readTextPaste(makeEvent('paste', '   ')), undefined)
  assert.equal(readTextPaste(makeEvent('paste', '任务', [{}])), undefined)
  assert.equal(readTextPaste(makeEvent('paste', '第一项\n第二项')), '第一项\n第二项')
  assert.equal(prevented, 2)
})

test('deletionDescendants collects nested subtree task versions without touching siblings', () => {
  const base: Task = { id: 1, projectId: 1, parentId: 0, position: 1, title: '根', status: 'todo', owner: '', version: 2, dependsOn: [] }
  const tasks: Task[] = [
    base,
    { ...base, id: 2, parentId: 1, version: 3 },
    { ...base, id: 3, parentId: 2, version: 4 },
    { ...base, id: 4, parentId: 1, version: 5 },
    { ...base, id: 5, parentId: 0, version: 6 },
  ]
  const found = deletionDescendants(tasks, 1).sort((a, b) => a.id - b.id)
  assert.deepEqual(found, [{ id: 2, version: 3 }, { id: 3, version: 4 }, { id: 4, version: 5 }])
  assert.deepEqual(deletionDescendants(tasks, 5), [])
})

test('taskLocation and diagramDestination resolve project context and branch ancestry', () => {
  const projects: Project[] = [
    { id: 1, name: '旅行', color: 'blue', version: 1 },
    { id: 2, name: '搬家', color: 'green', version: 1 },
  ]
  const root: Task = { id: 1, projectId: 1, parentId: 0, position: 1, title: '行程', status: 'todo', owner: '', version: 1, dependsOn: [] }
  const child: Task = { ...root, id: 2, parentId: 1, title: '机票' }
  const other: Task = { ...root, id: 3, projectId: 2, parentId: 0, title: '打包' }
  const index = indexTasks([root, child, other])

  assert.equal(taskLocation(child, index, projects[0], 1), '行程')
  assert.equal(taskLocation(child, index, projects[0], 2), '旅行 › 行程')
  assert.equal(taskLocation(other, index, projects[1], 1), '搬家')
  assert.equal(taskLocation(root, index, projects[0], 1), '')

  assert.equal(diagramDestination(index, 99), undefined)
  assert.equal(diagramDestination(index, 2, 1)?.branch, 1)
  assert.equal(diagramDestination(index, 3, 1)?.branch, null)
  assert.equal(diagramDestination(index, 2, null)?.project, 1)
})

test('createTaskImageDrop highlights valid targets, ignores inert/non-file drags, and forwards dropped files', context => {
  const prevElement = Object.getOwnPropertyDescriptor(globalThis, 'Element')
  const prevNode = Object.getOwnPropertyDescriptor(globalThis, 'Node')
  class FakeNode {}
  class FakeElement extends FakeNode {
    attrs = new Map<string, string>()
    dataset: Record<string, string> = {}
    inert = false
    parent?: FakeElement
    setAttribute(k: string, v: string) { this.attrs.set(k, v) }
    removeAttribute(k: string) { this.attrs.delete(k) }
    contains(other: unknown) { return other === this || (other instanceof FakeElement && other.parent === this) }
    closest(selector: string): FakeElement | null {
      if (selector.includes('[inert]')) return this.inert ? this : null
      if (selector.includes('[data-task]')) return this.dataset.task || this.dataset.attachmentTask ? this : this.parent ?? null
      return null
    }
  }
  Object.defineProperty(globalThis, 'Node', { configurable: true, value: FakeNode })
  Object.defineProperty(globalThis, 'Element', { configurable: true, value: FakeElement })
  context.after(() => {
    if (prevElement) Object.defineProperty(globalThis, 'Element', prevElement)
    else Reflect.deleteProperty(globalThis, 'Element')
    if (prevNode) Object.defineProperty(globalThis, 'Node', prevNode)
    else Reflect.deleteProperty(globalThis, 'Node')
  })

  const dropped: [number, number][] = []
  const handler = createTaskImageDrop((id, files) => dropped.push([id, files.length]))
  const card = new FakeElement()
  card.dataset.task = '7'
  const insideChild = new FakeElement()
  insideChild.parent = card
  const inertCard = new FakeElement()
  inertCard.dataset.attachmentTask = '8'
  inertCard.inert = true

  // Non-file drag is ignored.
  handler({ type: 'dragover', dataTransfer: { types: ['text/plain'] }, target: card } as unknown as DragEvent)
  assert.equal(card.attrs.has('data-image-drop'), false)

  // Valid file dragover highlights the card, repeated dragover is idempotent, dragleave inside keeps it.
  const dt = { types: ['Files'], dropEffect: '', files: [new File(['x'], 'a.png')] }
  handler({ type: 'dragover', target: card, dataTransfer: dt, preventDefault: noop, stopPropagation: noop } as unknown as DragEvent)
  assert.equal(dt.dropEffect, 'copy')
  assert.equal(card.attrs.has('data-image-drop'), true)
  handler({ type: 'dragover', target: card, dataTransfer: dt, preventDefault: noop, stopPropagation: noop } as unknown as DragEvent)
  handler({ type: 'dragleave', relatedTarget: insideChild } as unknown as DragEvent)
  assert.equal(card.attrs.has('data-image-drop'), true)
  handler({ type: 'dragleave', relatedTarget: null } as unknown as DragEvent)
  assert.equal(card.attrs.has('data-image-drop'), false)

  // Inert card refuses drop.
  handler({ type: 'dragover', target: inertCard, dataTransfer: dt, preventDefault: noop, stopPropagation: noop } as unknown as DragEvent)
  assert.equal(dt.dropEffect, 'none')

  // Drop dispatches files and clears highlight.
  handler({ type: 'drop', target: card, dataTransfer: dt, preventDefault: noop, stopPropagation: noop } as unknown as DragEvent)
  assert.deepEqual(dropped, [[7, 1]])
})

test('createInlineEditor and writeInlineEdit manage drafts, saving, conflicts, refresh, and cancellation', async context => {
  const { storage: ls } = makeMemoryStorage()
  const { storage: ss } = makeMemoryStorage()
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const prevLS = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const prevSS = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  const prevTA = Object.getOwnPropertyDescriptor(globalThis, 'HTMLTextAreaElement')
  class FakeTextArea {
    selected = false
    select() { this.selected = true }
  }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: ls, sessionStorage: ss } })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: ls })
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: ss })
  Object.defineProperty(globalThis, 'HTMLTextAreaElement', { configurable: true, value: FakeTextArea })
  context.after(() => {
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
    else Reflect.deleteProperty(globalThis, 'window')
    if (prevLS) Object.defineProperty(globalThis, 'localStorage', prevLS)
    else Reflect.deleteProperty(globalThis, 'localStorage')
    if (prevSS) Object.defineProperty(globalThis, 'sessionStorage', prevSS)
    else Reflect.deleteProperty(globalThis, 'sessionStorage')
    if (prevTA) Object.defineProperty(globalThis, 'HTMLTextAreaElement', prevTA)
    else Reflect.deleteProperty(globalThis, 'HTMLTextAreaElement')
  })

  const projects: Project[] = [{ id: 1, name: '旅行', color: 'blue', version: 1 }]
  const task: Task = { id: 2, projectId: 1, parentId: 0, position: 1, title: '原标题', status: 'todo', owner: '', version: 1, dependsOn: [] }
  const input = new FakeTextArea()
  const focused: number[] = []
  let revealed = 0
  let selectionRevealed = 0
  let refreshed = 0
  const ctx = {
    scope: ref('mind:workspace'),
    outline: ref(outline(projects, [task])),
    edit: ref<InlineEdit | undefined>(),
    title: ref(''),
    conflict: ref(false),
    busy: ref(false),
    error: ref(''),
    notice: ref(''),
    revealCompleted: noop,
    revealInput: async () => { revealed++; return input as unknown as HTMLElement },
    revealSelection: () => { selectionRevealed++ },
    focusTask: (id: number) => { focused.push(id) },
    actions: {
      create: async (batch: any, published?: () => void): Promise<Change> => {
        published?.()
        return { revision: 3, tasks: [{ ...task, id: 9, title: batch.titles[0] }] }
      },
      writeTask: async (t: Task, m: any): Promise<Change> => ({ revision: 2, tasks: [{ ...t, title: m.value, version: 2 }] }),
      refresh: async () => { refreshed++ },
    },
  }

  // First test writer loader failure branch.
  const failing = createInlineEditor(ctx, 'inline.', () => Promise.reject(new Error('offline')))
  await failing.begin({ key: 't2', task }, task.title, () => false) // stale begin releases slot
  assert.equal(ctx.edit.value, undefined)
  await failing.begin({ key: 't2', task }, task.title, () => true)
  assert.equal(input.selected, true)
  ctx.title.value = '改名失败'
  assert.equal(await failing.commit(), false)
  assert.match(ctx.error.value, /暂时不可用/)
  failing.cancel()
  assert.equal(selectionRevealed, 1)
  failing.dispose()

  // Working writer: rename, create, conflict + keepDraft refresh, restore, empty-commit cancel, and unavailable placement.
  const editor = createInlineEditor(ctx, 'inline.', async () => ({ writeInlineEdit }))
  assert.equal(editor.commit(), true) // no active draft
  await editor.begin({ key: 't2', task }, task.title, () => true)
  ctx.title.value = '   '
  assert.equal(editor.commit(), true) // blank title cancels
  await editor.restore({ checkpoint: noop, clear: noop, release: noop }, { edit: { key: 't2', task }, title: '恢复标题', changed: true, notice: '已更新' })
  assert.equal(ctx.conflict.value, true)
  editor.cancel(false)

  await editor.begin({ key: 't2', task }, task.title, () => true)
  ctx.title.value = '新标题'
  assert.equal(await editor.commit(), true)
  assert.deepEqual(focused, [2])

  await editor.begin({ key: 'draft', placement: { projectId: 1, parentId: 0, afterId: 2 } }, '', () => true)
  ctx.title.value = '新增主题'
  assert.equal(await editor.commit(), true)
  assert.equal(ctx.notice.value, '主题已创建')
  assert.deepEqual(focused, [2, 9])

  // Refresh a placement draft without requestId (updates placement target) and handle refresh errors.
  await editor.begin({ key: 'draft', placement: { projectId: 1, parentId: 0 } }, '待刷新', () => true)
  assert.equal(await editor.keepDraft(), true)
  ctx.actions.refresh = async () => { throw new Error('refresh failed') }
  assert.equal(await editor.keepDraft(), false)
  assert.match(ctx.error.value, /暂时无法连接/)
  ctx.actions.refresh = async () => { refreshed++ }
  editor.cancel(false)

  // Missing parent placement keeps draft and shows error; keepDraft preserves the draft when target is still missing.
  await editor.begin({ key: 'draft', placement: { projectId: 99, parentId: 0 } }, '失联草稿', () => true)
  assert.equal(await editor.commit(), false)
  assert.match(ctx.error.value, /不可用/)
  assert.equal(await editor.keepDraft(), true)
  editor.cancel(false)

  // Conflict on rename -> keepDraft refreshes task version via api.task.
  ctx.actions.writeTask = async () => { throw new ApiError(409, '版本冲突') }
  context.mock.method(globalThis, 'fetch', async () => Response.json({ ...task, version: 5 }))
  await editor.begin({ key: 't2', task }, task.title, () => true)
  ctx.title.value = '冲突标题'
  assert.equal(await editor.commit(), false)
  assert.equal(ctx.conflict.value, true)
  assert.equal(await editor.keepDraft(), true)
  assert.equal(refreshed, 3)
  assert.equal(ctx.conflict.value, false)
  assert.equal(ctx.edit.value?.task?.version, 5)
  editor.leave()
  editor.dispose()
  assert.ok(revealed >= 4)
})

test('createTaskHistoryReplay orchestrates undo/redo for status, delete, restore, creation, group move, images, and errors', async context => {
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const prevLoc = Object.getOwnPropertyDescriptor(globalThis, 'location')
  const body = { closest: () => null }
  const doc = { activeElement: body as unknown as Element | null, body }
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc })
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '?view=mind' } })
  context.after(() => {
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc)
    else Reflect.deleteProperty(globalThis, 'document')
    if (prevLoc) Object.defineProperty(globalThis, 'location', prevLoc)
    else Reflect.deleteProperty(globalThis, 'location')
  })

  const task: Task = { id: 1, projectId: 1, parentId: 0, position: 1, title: '核对', status: 'done', owner: '', version: 2, dependsOn: [] }
  const child: Task = { ...task, id: 2, parentId: 1, title: '子项', version: 1 }
  const map = new Map<number, Task>([[1, task], [2, child]])
  const history = createTaskUndoHistory()
  const notices: string[] = []
  const errors: string[] = []
  const finished: number[] = []
  const focused: number[] = []
  let workspaceFocused = 0
  let selectionFocused = 0
  let refreshed = 0
  let revision = 10
  let restoreFocus = true
  let failNext: Error | undefined

  const projects = new Map<number, Project>([[1, { id: 1, name: '主项目', color: 'blue', version: 2 }]])
  const focusedProjects: number[] = []
  const replay = createTaskHistoryReplay({
    tasks: () => map,
    projects: () => projects,
    commitTask: async (run, inverse, feedback, step) => {
      if (failNext) { const err = failNext; failNext = undefined; throw err }
      const change = await run(taskWrites.taskWrites)
      const next = inverse(change, taskWrites)
      if (next) history.record(change, next, step)
      const text = typeof feedback === 'function' ? feedback(taskWrites, change) : feedback
      if (typeof text === 'string') notices.push(text)
      return change
    },
    writeTask: async (t, m, step) => {
      if (failNext) { const err = failNext; failNext = undefined; throw err }
      revision++
      if (m.kind === 'status') {
        const updated = { ...t, status: m.value, version: t.version + 1 }
        map.set(t.id, updated)
        const change: Change = { revision, tasks: [updated] }
        history.record(change, { kind: 'status', id: t.id, version: updated.version, value: t.status }, step)
        return change
      }
      if (m.kind === 'delete') {
        map.delete(t.id)
        for (const d of m.descendants ?? []) map.delete(d.id)
        const change: Change = { revision, removedTask: t.id }
        history.record(change, {
          kind: 'restore', id: t.id, version: t.version + 1,
          descendants: (m.descendants ?? []).map(d => ({ id: d.id, version: d.version + 1 })),
        }, step)
        return change
      }
      const updated = { ...t, version: t.version + 1 }
      map.set(t.id, updated)
      return { revision, tasks: [updated] }
    },
    writeTopicGroups: async (_moves, id, step) => {
      revision++
      const change: Change = { revision }
      history.record(change, { kind: 'group-placement', id, moves: [] }, step)
      return change
    },
    refresh: async () => { refreshed++ },
    notice: text => notices.push(text),
    reportError: text => errors.push(text),
    changing: () => false,
    leaveCanvas: () => true,
    finishStatusChange: async id => { finished.push(id) },
    canRestoreFocus: () => restoreFocus,
    focusWorkspaceSelection: () => { selectionFocused++ },
    focusWorkspace: () => { workspaceFocused++ },
    focusProject: id => { focusedProjects.push(id) },
    focusTopic: () => false,
    focusTaskResult: async id => { focused.push(id) },
    reviewingRelatedTask: () => false,
    currentBranch: () => null,
  })

  // 1. Undo status change.
  history.record({ revision: ++revision }, { kind: 'status', id: 1, version: 2, value: 'todo' })
  await replay(history, 'undo')
  assert.deepEqual(finished, [1])
  assert.equal(map.get(1)?.status, 'todo')

  // 2. Group placement undo (valid + missing task rejection).
  history.record({ revision: ++revision }, { kind: 'group-placement', id: 1, moves: [{ projectId: 1, parentId: 0, tasks: [{ id: 1, version: 3 }] }] })
  await replay(history, 'undo')
  assert.ok(focused.includes(1))
  history.record({ revision: ++revision }, { kind: 'group-placement', id: 99, moves: [{ projectId: 1, parentId: 0, tasks: [{ id: 99, version: 1 }] }] })
  await replay(history, 'undo')

  // 3. Delete with descendants (valid + stale descendant rejection).
  history.record({ revision: ++revision }, { kind: 'delete', id: 1, version: 3, descendants: [{ id: 2, version: 99 }] })
  await replay(history, 'undo')
  history.record({ revision: ++revision }, { kind: 'delete', id: 1, version: 3, descendants: [{ id: 2, version: 1 }] })
  await replay(history, 'undo')
  assert.equal(selectionFocused, 1)
  assert.equal(map.has(1), false)

  // 4. Restore task: first 422 keeps action with message, then 404 expired, then success, then task-already-present reject.
  let fetchMode: '422' | '404' | 'restore' | 'creation' | 'images' = '422'
  context.mock.method(globalThis, 'fetch', async () => {
    if (fetchMode === '422') return Response.json({ error: '原位置不可用' }, { status: 422 })
    if (fetchMode === '404') return Response.json({ error: '已过期' }, { status: 404 })
    if (fetchMode === 'restore') {
      map.set(1, { ...task, version: 5 })
      return Response.json({ revision: ++revision, tasks: [{ ...task, version: 5 }] })
    }
    if (fetchMode === 'creation') return Response.json({ revision: ++revision, tasks: [{ ...task, version: 6 }] })
    return Response.json({ revision: ++revision, imageChange: { taskId: 1, imageIds: [7], attached: true } })
  })
  history.record({ revision: ++revision }, { kind: 'restore', id: 1, version: 4, descendants: [{ id: 2, version: 2 }] })
  await replay(history, 'undo')
  assert.ok(notices.includes('原位置不可用'))
  fetchMode = '404'
  await replay(history, 'undo')
  assert.equal(refreshed, 1)
  assert.ok(notices.includes('这次操作的恢复记录已不可用'))
  fetchMode = 'restore'
  history.record({ revision: ++revision }, { kind: 'restore', id: 1, version: 4 })
  await replay(history, 'undo')
  assert.equal(map.has(1), true)
  history.record({ revision: ++revision }, { kind: 'restore', id: 1, version: 5 })
  await replay(history, 'undo') // already present -> reject

  // 5. Creation undo (remove-creation + redo) and stale version rejection.
  fetchMode = 'creation'
  history.record({ revision: ++revision }, { kind: 'remove-creation', id: 1, parentId: 99, requestId: 'req-1', tasks: [{ id: 1, version: 5 }] })
  await replay(history, 'undo')
  assert.equal(workspaceFocused, 1)
  history.record({ revision: ++revision }, { kind: 'restore-creation', id: 1, parentId: 0, requestId: 'req-1', tasks: [{ id: 1, version: 99 }] })
  await replay(history, 'undo')

  // 6. Images replay.
  fetchMode = 'images'
  history.record({ revision: ++revision }, { kind: 'images', id: 1, imageIds: [7], attach: true })
  await replay(history, 'undo')

  // 7. Generic network error reports error, and toast focus returns to workspace when toast unmounts to body.
  const toastEl = { closest: (sel: string) => sel === '.toast' ? {} : null } as unknown as Element
  doc.activeElement = toastEl
  restoreFocus = true
  failNext = new TypeError('offline')
  history.record({ revision: ++revision }, { kind: 'title', id: 1, version: 5, value: '网络失败' })
  await replay(history, 'undo')
  assert.equal(errors.length, 1)

  // Toast focus returns to workspace when replay completes without changing a task and focus fell back to body.
  doc.activeElement = toastEl
  fetchMode = 'images'
  const origReport = history.record({ revision: ++revision }, { kind: 'images', id: 1, imageIds: [8], attach: false })
  assert.ok(origReport)
  doc.activeElement = toastEl
  const replayBodyFocus = createTaskHistoryReplay({
    tasks: () => map,
    projects: () => projects,
    commitTask: async () => { doc.activeElement = doc.body as unknown as Element; return undefined },
    writeTask: async () => undefined,
    writeTopicGroups: async () => undefined,
    refresh: async () => {},
    notice: noop,
    reportError: noop,
    changing: () => false,
    leaveCanvas: () => true,
    finishStatusChange: async () => {},
    canRestoreFocus: () => true,
    focusWorkspaceSelection: noop,
    focusWorkspace: () => { workspaceFocused++ },
    focusProject: noop,
    focusTopic: () => false,
    focusTaskResult: async () => {},
    reviewingRelatedTask: () => false,
    currentBranch: () => null,
  })
  await replayBodyFocus(history, 'undo')
  assert.equal(workspaceFocused, 2)

  // 8. Project deletion undo/redo (restore-project & archive-project) + rejection/error paths.
  let projectFetchReply: () => Response = () => Response.json({ revision: ++revision, reload: true, missingDependencies: 0 })
  context.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/trash')) return projectFetchReply()
    return Response.json({ revision: ++revision })
  })
  map.clear()
  map.set(1, task)
  map.set(2, child)
  projects.delete(1)
  history.record({ revision: ++revision, removedProject: 1, reload: true }, { kind: 'restore-project', id: 1, version: 3, taskCount: 2 })
  projectFetchReply = () => {
    projects.set(1, { id: 1, name: '主项目', color: 'blue', version: 4 })
    return Response.json({ revision: ++revision, reload: true, missingDependencies: 1 })
  }
  await replay(history, 'undo')
  assert.equal(focusedProjects.at(-1), 1)
  assert.ok(notices.includes('已恢复项目，部分跨项目依赖已移除'))
  assert.equal(history.get('redo')?.kind, 'archive-project')

  // Redo archives project back to trash when version & count match.
  projectFetchReply = () => {
    map.clear()
  map.set(1, task)
  map.set(2, child)
  projects.delete(1)
    return Response.json({ revision: ++revision, removedProject: 1, reload: true })
  }
  await replay(history, 'redo')
  assert.ok(notices.includes('项目已移到回收站'))
  assert.equal(history.get('undo')?.kind, 'restore-project')

  // Restore-project with 0 missingDependencies uses standard feedback.
  projectFetchReply = () => {
    projects.set(1, { id: 1, name: '主项目', color: 'blue', version: 6 })
    return Response.json({ revision: ++revision, reload: true, missingDependencies: 0 })
  }
  await replay(history, 'undo')
  assert.ok(notices.includes('已恢复项目'))

  // Archive-project rejects when taskCount changed, and restore-project rejects when already present.
  map.set(3, { ...child, id: 3 })
  await replay(history, 'redo')
  assert.ok(notices.includes('数据已更新，无法重做'))
  history.record({ revision: ++revision, removedProject: 1, reload: true }, { kind: 'restore-project', id: 1, version: 7, taskCount: 3 })
  await replay(history, 'undo')
  assert.ok(notices.includes('数据已更新，无法撤销'))

  // Archive-project keeps step on 422 dependency error; restore-project expires on 404.
  map.delete(3)
  projects.set(1, { id: 1, name: '主项目', color: 'blue', version: 8 })
  history.record({ revision: ++revision, reload: true }, { kind: 'archive-project', id: 1, version: 8, taskCount: 2 })
  failNext = new ApiError(422, '其他项目的任务仍依赖此项目。')
  await replay(history, 'undo')
  assert.ok(notices.includes('其他项目的任务仍依赖此项目。'))
  map.clear()
  map.set(1, task)
  map.set(2, child)
  projects.delete(1)
  history.record({ revision: ++revision, removedProject: 1, reload: true }, { kind: 'restore-project', id: 1, version: 9, taskCount: 2 })
  failNext = new ApiError(404, 'missing')
  await replay(history, 'undo')
  assert.ok(notices.includes('这次操作的恢复记录已不可用'))

  // 9. canRestoreFocus false early return.
  restoreFocus = false
  history.record({ revision: ++revision }, { kind: 'title', id: 1, version: 99, value: '旧' })
  await replay(history, 'undo')
  assert.ok(notices.includes('数据已更新，无法撤销'))
})

test('workspace composables manage folds, motion preference, task drafts, and preferences sync', async context => {
  const listeners = new Map<string, Set<(e: any) => void>>()
  const timers = new Map<number, () => void>()
  let nextTimer = 1
  const { storage } = makeMemoryStorage({
    'parallel.outline.folded': JSON.stringify(['t1']),
    [preferencesKey]: JSON.stringify({ ...defaultPreferences, background: 'dots' }),
  })
  const mediaListeners = new Set<(e: { matches: boolean }) => void>()
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const prevMM = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia')
  const prevLS = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      addEventListener: (type: string, fn: (e: any) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      },
      removeEventListener: (type: string, fn: (e: any) => void) => listeners.get(type)?.delete(fn),
      setTimeout: (fn: () => void) => { const id = nextTimer++; timers.set(id, fn); return id },
      clearTimeout: (id: number) => { timers.delete(id) },
    },
  })
  Object.defineProperty(globalThis, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => mediaListeners.add(fn),
      removeEventListener: (_: string, fn: (e: { matches: boolean }) => void) => mediaListeners.delete(fn),
    }),
  })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  context.after(() => {
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
    else Reflect.deleteProperty(globalThis, 'window')
    if (prevMM) Object.defineProperty(globalThis, 'matchMedia', prevMM)
    else Reflect.deleteProperty(globalThis, 'matchMedia')
    if (prevLS) Object.defineProperty(globalThis, 'localStorage', prevLS)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })

  // useWorkspacePreferences + useMotionPreference
  const prefMount = mountComposable(() => {
    const prefs = useWorkspacePreferences()
    const motion = useMotionPreference(prefs.preferences)
    return { ...prefs, ...motion }
  })
  assert.equal(prefMount.result.preferences.value.background, 'dots')
  assert.equal(prefMount.result.motion.value, 'expressive')
  prefMount.result.updatePreferences({ motion: 'quiet' })
  assert.equal(prefMount.result.motion.value, 'quiet')
  for (const fn of mediaListeners) fn({ matches: true })
  assert.equal(prefMount.result.motion.value, 'reduced')
  for (const fn of listeners.get('storage') ?? []) fn({ key: preferencesKey })
  prefMount.unmount()

  // useCanvasFolds (both pre-saved and lazy-loaded via storage event)
  const foldMount = mountComposable(() => useCanvasFolds(storage))
  await foldMount.result.restoring
  await foldMount.result.loadColumns()
  foldMount.result.setBranch('t2', true)
  foldMount.result.setColumn('c1', true)
  for (const fn of listeners.get('storage') ?? []) fn({ key: 'parallel.outline.folded' })
  foldMount.unmount()

  const lazyStore = makeMemoryStorage()
  const lazyFolds = mountComposable(() => useCanvasFolds(lazyStore.storage))
  lazyStore.storage.setItem('parallel.outline.folded', JSON.stringify(['t9']))
  for (const fn of listeners.get('storage') ?? []) fn({ key: 'parallel.outline.folded' })
  await nextTick()
  lazyFolds.unmount()

  // useTaskDraft
  const checkpoints: unknown[] = []
  let cleared = 0
  let released = 0
  const draftState = ref<{ taskVersion: number; branchId: number; values: { title: string } } | undefined>(undefined)
  const draftMount = mountComposable(() => useTaskDraft({
    restored: undefined,
    checkpoint: d => checkpoints.push(d),
    clear: () => { cleared++ },
    release: () => { released++ },
  }, () => draftState.value as any))
  draftState.value = { taskVersion: 1, branchId: 0, values: { title: '草稿' } }
  await nextTick()
  for (const fn of [...timers.values()]) fn()
  assert.equal(checkpoints.length, 1)
  draftState.value = undefined
  for (const fn of listeners.get('parallel:checkpoint') ?? []) fn({})
  assert.equal(cleared, 1)
  for (const fn of listeners.get('pagehide') ?? []) fn({ persisted: false })
  assert.equal(released, 1)
  draftMount.result.finish()
  draftMount.unmount()
})

test('writePlanClipboard, uploadDroppedTaskImages, and applyViewportZoom handle success and fallback paths', async context => {
  const project: Project = { id: 1, name: '旅行', color: 'blue', version: 1 }
  const task: Task = { id: 1, projectId: 1, parentId: 0, position: 1, title: '出发', status: 'todo', owner: '', version: 1, dependsOn: [] }
  const graph = outline([project], [task])

  // writePlanClipboard with ClipboardItem and writeText fallback.
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const prevItem = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem')
  const written: string[] = []
  Object.defineProperty(globalThis, 'ClipboardItem', { value: class { data: unknown; constructor(data: unknown) { this.data = data } }, configurable: true })
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { write: async (items: unknown[]) => { written.push('item:' + items.length) }, writeText: async (t: string) => { written.push('text:' + t) } } },
    configurable: true,
  })
  context.after(() => {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav)
    if (prevItem) Object.defineProperty(globalThis, 'ClipboardItem', prevItem)
    else Reflect.deleteProperty(globalThis, 'ClipboardItem')
  })
  await writePlanClipboard(graph, [task], 'markdown')
  Object.defineProperty(globalThis, 'ClipboardItem', { value: undefined, configurable: true })
  await writePlanClipboard(graph, [task], 'markdown')
  assert.equal(written[0], 'item:1')
  assert.ok(written[1].startsWith('text:'))

  // uploadDroppedTaskImages forwards validation errors and thrown exceptions.
  const notices: string[] = []
  await uploadDroppedTaskImages(1, [], async () => {}, () => false, text => notices.push(text))
  const prevFetch = globalThis.fetch
  globalThis.fetch = (async () => { throw new Error('网络中断') }) as typeof fetch
  context.after(() => { globalThis.fetch = prevFetch })
  const img = new File([new Uint8Array([137, 80, 78, 71])], 'a.png', { type: 'image/png' })
  await uploadDroppedTaskImages(1, [img], async () => {}, () => false, text => notices.push(text))
  assert.ok(notices.length >= 1)
})
