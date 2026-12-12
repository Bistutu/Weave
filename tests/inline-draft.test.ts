import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readInlineDraft, resolveInlineDraft, resolveStartDraft, restoreInlineDraft, resumeInlineDraft } from '../web/src/inlineDraftRecord.ts'
import type { InlineDraft } from '../web/src/inlineDraft.ts'
import type { Project, Task } from '../web/src/model.ts'
import { outline } from '../web/src/outline.ts'
import { withOutlineDraft } from '../web/src/outlineProjections.ts'

const title = '稍后继续'
const requestId = '8ef36d57-38d9-4ca4-92c2-b4e4a0c32b7c'
const create: InlineDraft = { title, placement: { projectId: 1, parentId: 2, afterId: 3 }, requestId }
const rename: InlineDraft = { title, taskId: 3, version: 2 }
const read = (data: unknown) => readInlineDraft(JSON.stringify(data))

test('checkpoints a title with its task version or exact sibling placement and creation ID', () => {
  assert.deepEqual(read({ ...rename, savedAt: 5 }), { draft: rename, savedAt: 5 })
  const receipt = read({ ...create, savedAt: -1 })
  assert.equal(receipt?.savedAt, 0)
  assert.deepEqual(JSON.parse(JSON.stringify(receipt?.draft)), create)
  assert.equal(read({ title, placement: { projectId: 1, parentId: 0, beforeId: 1 } })?.draft.title, title)
})

test('ignores invalid titles, versions, placements and receipt IDs', () => {
  assert.equal(readInlineDraft(null), undefined)
  assert.equal(readInlineDraft('x'.repeat(2049)), undefined)
  assert.equal(readInlineDraft('{'), undefined)
  for (const data of [null, [], {}, { title: 22 }, { ...rename, title: ' ' }, { ...rename, title: 'a'.repeat(141) },
    { ...rename, taskId: 0 }, { ...rename, version: 0 }, { ...create, requestId: 'bad' }, { ...create, requestId: 4 }]) {
    assert.equal(read(data), undefined)
  }
  for (const change of [{ projectId: 0 }, { parentId: -1 }, { afterId: 0 }, { beforeId: 0 }, { beforeId: 4 }]) {
    assert.equal(read({ ...create, placement: { ...create.placement, ...change } }), undefined)
  }
})

test('locates a recovered title inside the visible branch and preserves its original placement', () => {
  const projects: Project[] = [{ id: 1, name: '测试', color: 'blue', version: 1 }, { id: 2, name: '其他', color: 'green', version: 1 }]
  const parent: Task = { id: 2, projectId: 1, parentId: 0, position: 1, title: '父主题', status: 'todo', owner: '', dependsOn: [], version: 1 }
  const child: Task = { ...parent, id: 3, parentId: 2, title: '原标题', version: 3 }
  const tasks = [parent, child]
  const branch = outline(projects, tasks, { branch: 2 })
  assert.deepEqual(resolveInlineDraft(branch, rename), { key: 't3', task: child })
  assert.deepEqual(resolveInlineDraft(branch, create), { key: 'draft', placement: create.placement, requestId })
  assert.equal(resolveInlineDraft(outline(projects, tasks, { projectId: 2 }), rename), undefined)
  assert.equal(resolveInlineDraft(outline(projects, tasks, { projectId: 2 }), create), undefined)
  assert.equal(resolveInlineDraft(outline(projects, []), rename), undefined)
  assert.equal(resolveInlineDraft(outline(projects, [child]), create), undefined)
  const moved = outline([projects[1]], [{ ...parent, projectId: 2 }, { ...child, projectId: 2 }], { branch: 2 })
  const recovered = resolveInlineDraft(moved, create)
  assert.deepEqual(recovered, { key: 'draft', placement: create.placement, requestId })
  const rendered = withOutlineDraft(moved, create.placement)
  assert.deepEqual(rendered.topics.get('t2')?.children, ['t3', 'draft'])
  assert.equal(rendered.topics.get('draft')?.project, projects[1])
  assert.equal(rendered.topics.get('draft')?.projectId, 2)
  let cleared = 0
  const slot = { checkpoint() {}, clear() { cleared++ }, release() {} }
  assert.deepEqual(restoreInlineDraft(branch, { ...slot, restored: rename }), {
    edit: { key: 't3', task: { ...child, version: 2 } }, title, changed: true, notice: '主题已在另一窗口更新。',
  })
  assert.deepEqual(restoreInlineDraft(branch, { ...slot, restored: { ...rename, version: 3 } }), {
    edit: { key: 't3', task: child }, title, changed: false, notice: '',
  })
  assert.deepEqual(restoreInlineDraft(branch, { ...slot, restored: create }), {
    edit: { key: 'draft', placement: create.placement, requestId }, title, changed: false, notice: '提交待确认，按回车重试。',
  })
  assert.equal(restoreInlineDraft(branch, slot), undefined)
  assert.equal(restoreInlineDraft(outline(projects, tasks, { projectId: 2 }), { ...slot, restored: rename }), undefined)
  assert.equal(restoreInlineDraft(branch, { ...slot, restored: { ...rename, title: ' 原标题 ' } }), undefined)
  assert.equal(cleared, 1)
})

test('resumes a persisted inline draft and releases the lock when the graph is gone or unrecoverable', async context => {
  const saved = new Map<string, string>()
  const bookmarks = new Map<string, string>()
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const makeStorage = (map: Map<string, string>) => ({
    get length() { return map.size },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v) },
    removeItem: (k: string) => { map.delete(k) },
  })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: makeStorage(saved), sessionStorage: makeStorage(bookmarks) },
  })
  context.after(() => {
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin)
    else Reflect.deleteProperty(globalThis, 'window')
  })

  const projects: Project[] = [{ id: 1, name: '测试', color: 'blue', version: 1 }]
  const parent: Task = { id: 2, projectId: 1, parentId: 0, position: 1, title: '父主题', status: 'todo', owner: '', dependsOn: [], version: 1 }
  const child: Task = { ...parent, id: 3, parentId: 2, title: '原标题', version: 2 }
  const graph = outline(projects, [parent, child])
  const scope = 'parallel.topicDraft.mind:workspace'
  saved.set(scope + '.slot1', JSON.stringify({ ...rename, savedAt: 10 }))
  bookmarks.set(scope, scope + '.slot1')

  let adoptedTitle = ''
  await resumeInlineDraft(scope, () => graph, async (slot, draft) => {
    adoptedTitle = draft.title
    slot.release()
  })
  assert.equal(adoptedTitle, title)

  // Missing graph cancels before adopting and releases the slot.
  let called = false
  await resumeInlineDraft(scope, () => undefined, async () => { called = true })
  assert.equal(called, false)

  // Unmatching graph fails restore and releases the slot cleanly.
  await resumeInlineDraft(scope, () => outline(projects, [parent]), async () => { called = true })
  assert.equal(called, false)
})

test('resolveStartDraft resolves sibling, child, project fallback, and workspace creation', () => {
  const projects: Project[] = [{ id: 1, name: '测试', color: 'blue', version: 1 }]
  const parent: Task = { id: 2, projectId: 1, parentId: 0, position: 1, title: '父主题', status: 'todo', owner: '', dependsOn: [], version: 1 }
  const graph = outline(projects, [parent])
  let created = 0, clearedBranch = 0, clearedFilters = 0
  const calls = [() => created++, () => clearedBranch++, () => clearedFilters++] as const

  assert.equal(resolveStartDraft(graph, 'after', 'missing', null, false, ...calls), undefined)
  assert.equal(resolveStartDraft(graph, 'after', 'workspace', null, false, ...calls), undefined)
  assert.equal(created, 1)
  assert.deepEqual(resolveStartDraft(graph, 'before', 'p1', null, false, ...calls), {
    key: 'draft', placement: { projectId: 1, parentId: 0, beforeId: 2 },
  })
  assert.deepEqual(resolveStartDraft(graph, 'after', 't2', 2, true, ...calls), {
    key: 'draft', placement: { projectId: 1, parentId: 0, afterId: 2 },
  })
  assert.equal(clearedBranch, 1)
  assert.equal(clearedFilters, 1)
})
