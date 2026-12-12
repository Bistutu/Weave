import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changedTaskFields } from '../web/src/taskDraft.ts'
import { readTaskDraft } from '../web/src/taskDraftRecord.ts'
import type { TaskDraft, TaskFormValues } from '../web/src/taskDraft.ts'
import { openTaskDraft, openWorkspaceTaskDraft } from '../web/src/taskDraftStorage.ts'
import { openFreshWorkspaceDraft } from '../web/src/draftSlot.ts'
import { openSavedInlineDraft } from '../web/src/inlineDraftRecord.ts'
import type { InlineDraft } from '../web/src/inlineDraft.ts'

const values: TaskFormValues = {
  title: '批量录入', location: -7, owner: '我', notes: '', link: 'https://example.com', status: 'todo', dependsOn: [],
}
const newDraft = { taskVersion: 0, branchId: 7, values }
const editDraft = { taskVersion: 4, branchId: 0, values: { notes: '新备注', dependsOn: [1, 2] } }
const encode = (data: unknown) => JSON.stringify(data)
const decodeTaskDraft = (raw: string | null, taskId?: number) => readTaskDraft(raw, taskId)?.draft
const newScope = 'parallel.taskDraft.new'

test('accepts bounded captures and partial edits, and rejects invalid checkpoints', () => {
  assert.deepEqual(decodeTaskDraft(encode(newDraft), undefined), newDraft)
  assert.deepEqual(decodeTaskDraft(encode(editDraft), 3), editDraft)
  for (const input of [null, '', 'not JSON', 'x'.repeat(512_001), 'null', '{}', '[]']) {
    assert.equal(decodeTaskDraft(input, undefined), undefined)
  }
  assert.equal(decodeTaskDraft(encode(editDraft), undefined), undefined)
  assert.equal(decodeTaskDraft(encode(newDraft), 3), undefined)
  assert.equal(decodeTaskDraft(encode({ ...newDraft, branchId: -7 }), undefined), undefined)
  assert.equal(decodeTaskDraft(encode({ ...editDraft, branchId: 3 }), 3), undefined)
  for (const invalid of [{}, { typo: 'a' }, { title: 8 }, { title: 'a'.repeat(141) }, { owner: 'a'.repeat(41) },
    { notes: [] }, { link: 'x'.repeat(2049) }, { status: 'missing' }, { dependsOn: [0] }, { dependsOn: '1' },
    { dependsOn: new Array(201).fill(1) }, { location: '123' }, { location: 1.5 }]) {
    assert.equal(decodeTaskDraft(encode({ ...editDraft, values: invalid }), 3), undefined)
  }
})

test('diffs only edited fields and distinguishes removed, added and reordered dependencies', () => {
  const original = { ...values, dependsOn: [1, 2] }
  assert.deepEqual(changedTaskFields(original, { ...original, dependsOn: [1, 2] }), {})
  for (const dependsOn of [[1], [1, 2, 3], [2, 1]]) {
    assert.deepEqual(changedTaskFields(original, { ...original, dependsOn, title: '新标题' }), { dependsOn, title: '新标题' })
  }
})

test('restores a submitted batch with its original request and destination', () => {
  const creation = { projectId: 3, parentId: 7, requestId: '8ef36d57-38d9-4ca4-92c2-b4e4a0c32b7c' }
  const draft = { ...newDraft, creation }
  assert.deepEqual(decodeTaskDraft(encode(draft), undefined), draft)
  assert.deepEqual(decodeTaskDraft(encode({ ...editDraft, creation }), 3), editDraft)
  const inbox = { requestId: creation.requestId, projectId: 0, parentId: 0 }
  const capture = { ...newDraft, branchId: 0, values: { ...values, location: 0 }, creation: inbox }
  assert.deepEqual(decodeTaskDraft(encode(capture), undefined), capture)
  for (const invalid of [null, { ...creation, requestId: 5 }, { ...creation, requestId: 'invalid' },
    { ...creation, projectId: 0 }, { ...creation, parentId: -1 }, { ...inbox, projectId: -1 }]) {
    assert.deepEqual(decodeTaskDraft(encode({ ...newDraft, creation: invalid }), undefined), newDraft)
  }
})

function memoryStorage() {
  const entries = new Map<string, string>()
  let writes = 0
  const storage = {
    get length() { return entries.size },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { writes++; entries.set(key, value) },
    removeItem: (key: string) => { entries.delete(key) },
  }
  return { storage, entries, writes: () => writes }
}

function claimDrafts() {
  const active = new Set<string>()
  return async (key: string) => {
    if (active.has(key)) return
    active.add(key)
    return () => { active.delete(key) }
  }
}

test('keeps active drafts isolated and recovers the current window before a newer draft', async () => {
  const { storage, entries, writes } = memoryStorage()
  const claim = claimDrafts()
  const first = memoryStorage().storage
  const second = memoryStorage().storage
  const firstDraft = await openTaskDraft({ storage, bookmarks: first, claim, newId: () => 'first', clock: () => 1 })
  firstDraft.checkpoint(newDraft)
  firstDraft.checkpoint(newDraft)
  assert.equal(writes(), 1)
  // A duplicated window may have inherited the original bookmark.
  second.setItem(newScope, first.getItem(newScope)!)
  const secondDraft = await openTaskDraft({ storage, bookmarks: second, claim, newId: () => 'second', clock: () => 2 })
  assert.equal(secondDraft.restored, undefined)
  const newer = { ...newDraft, values: { ...values, title: '另一窗口的独立任务' } }
  secondDraft.checkpoint(newer)
  assert.equal(entries.size, 2)
  firstDraft.release()
  secondDraft.release()
  const resumed = await openTaskDraft({ storage, bookmarks: first, claim })
  assert.deepEqual(resumed.restored, newDraft)
  resumed.clear()
  resumed.clear()
  resumed.release()
  const other = await openTaskDraft({ storage, bookmarks: second, claim })
  assert.deepEqual(other.restored, newer)
  assert.equal(first.getItem(newScope), null)
  assert.equal(entries.size, 1)
  other.release()
})

test('a new window recovers the most recent closed draft and can still load a pre-upgrade draft', async () => {
  const { storage } = memoryStorage()
  storage.setItem(newScope, encode(newDraft))
  storage.setItem('parallel.taskDraft.3', encode(editDraft))
  const claim = claimDrafts()
  const recent = { ...newDraft, values: { title: '较新的草稿', location: 1 } }
  storage.setItem(newScope + '.newest', encode({ ...recent, savedAt: 80 }))
  storage.setItem(newScope + '.damaged', 'unreadable')
  const reopened = await openTaskDraft({ storage, claim })
  assert.deepEqual(reopened.restored, recent)
  reopened.clear()
  reopened.release()
  const legacy = await openTaskDraft({ storage, claim })
  assert.deepEqual(legacy.restored, newDraft)
  legacy.clear()
  legacy.release()
  assert.deepEqual((await openTaskDraft({ storage, claim, taskId: 3 })).restored, editDraft)
})

test('checks the value again after the lock is granted and clears only the loaded checkpoint', async () => {
  const { storage } = memoryStorage()
  const preferred = memoryStorage().storage
  const key = newScope + '.saved'
  preferred.setItem(newScope, key)
  storage.setItem(key, encode(newDraft))
  const slot = await openTaskDraft({
    storage, bookmarks: preferred, newId: () => 'fresh',
    claim: async name => { if (name === key) storage.removeItem(name); return () => {} },
  })
  assert.equal(slot.restored, undefined)
  slot.checkpoint(newDraft)
  const fresh = preferred.getItem(newScope)!
  storage.setItem(fresh, encode({ ...newDraft, values: { title: '其他保存' } }))
  slot.clear()
  slot.release()
  slot.release()
  slot.checkpoint(newDraft)
  assert.deepEqual(decodeTaskDraft(storage.getItem(fresh)), { ...newDraft, values: { title: '其他保存' } })
})

test('without shared locking a tab uses a new writer and can still reopen its own draft', async () => {
  const { storage } = memoryStorage()
  const bookmarks = memoryStorage().storage
  const oldKey = newScope + '.original'
  const freshKey = newScope + '.fresh'
  bookmarks.setItem(newScope, oldKey)
  const original = encode(newDraft)
  storage.setItem(oldKey, original)
  let blocked = true
  const retryableStorage = {
    ...storage,
    setItem(key: string, raw: string) {
      if (key === freshKey && blocked) throw new Error('write unavailable')
      storage.setItem(key, raw)
    },
  }
  const slot = await openTaskDraft({
    storage: retryableStorage, bookmarks, newId: () => 'fresh', claim: async () => { throw new Error('lock unavailable') },
  })
  assert.deepEqual(slot.restored, newDraft)
  const updated = { ...newDraft, values: { title: '修改后草稿' } }
  slot.checkpoint(updated)
  assert.equal(storage.getItem(oldKey), original)
  assert.equal(bookmarks.getItem(newScope), oldKey)
  blocked = false
  slot.checkpoint(updated)
  assert.equal(storage.getItem(oldKey), null)
  assert.deepEqual(decodeTaskDraft(storage.getItem(freshKey)), updated)
  const other = await openTaskDraft({ storage, newId: () => 'another' })
  assert.equal(other.restored, undefined)
  slot.release()
  assert.deepEqual((await openTaskDraft({ storage, bookmarks })).restored, updated)
})

test('discards only the resumed checkpoint when locking is unavailable', async () => {
  const { storage } = memoryStorage()
  const bookmarks = memoryStorage().storage
  const key = newScope + '.original'
  const original = encode(newDraft)
  for (const replaced of [false, true]) {
    storage.setItem(key, original)
    bookmarks.setItem(newScope, key)
    const slot = await openTaskDraft({ storage, bookmarks })
    assert.deepEqual(slot.restored, newDraft)
    const newer = encode({ ...newDraft, savedAt: 2 })
    if (replaced) storage.setItem(key, newer)
    slot.clear()
    assert.equal(bookmarks.getItem(newScope), null)
    assert.equal(storage.getItem(key), replaced ? newer : null)
    slot.release()
  }
})

test('keeps the form usable when storage reading, writing or clearing fails', async () => {
  const fail = (): never => { throw new Error('storage unavailable') }
  const readFailure = await openTaskDraft({ storage: { getItem: fail, setItem: fail, removeItem: fail, key: fail, length: 0 } })
  assert.equal(readFailure.restored, undefined)
  assert.doesNotThrow(() => readFailure.checkpoint(newDraft))
  assert.doesNotThrow(() => readFailure.clear())
  const changes: TaskDraft = { taskVersion: 5, branchId: 0, values: { notes: '更新' } }
  const original = await openTaskDraft({
    taskId: 3, storage: { getItem: () => encode(editDraft), setItem: fail, removeItem: fail, key: fail, length: 0 },
  })
  assert.deepEqual(original.restored, editDraft)
  assert.doesNotThrow(() => original.checkpoint(changes))
  assert.doesNotThrow(() => original.clear())
})

test('uses the browser lock manager without waiting for a busy draft', async t => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
  const localStorage = memoryStorage().storage
  const sessionStorage = memoryStorage().storage
  const held = new Set<string>()
  const locks = {
    async request(key: string, options: LockOptions, run: (lock: Lock | null) => unknown) {
      assert.equal(options.ifAvailable, true)
      if (held.has(key)) return run(null)
      held.add(key)
      try { return await run({ name: key, mode: 'exclusive' }) }
      finally { held.delete(key) }
    },
  }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage, sessionStorage } })
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks })
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks)
    else Reflect.deleteProperty(navigator, 'locks')
  })
  const first = await openWorkspaceTaskDraft()
  first.checkpoint(newDraft)
  const second = await openWorkspaceTaskDraft()
  assert.equal(second.restored, undefined)
  assert.equal(held.size, 2)
  first.release()
  second.release()
  await Promise.resolve()
  assert.equal(held.size, 0)
  const resumed = await openWorkspaceTaskDraft()
  assert.deepEqual(resumed.restored, newDraft)
  resumed.release()

  const scope = 'parallel.topicDraft.mind:t7'
  const topic = { title: '仅在导图中恢复', placement: { projectId: 1, parentId: 7 } }
  const local = await openFreshWorkspaceDraft<InlineDraft>(scope)
  local.checkpoint(topic)
  local.release()
  await Promise.resolve()
  const recovered = await openSavedInlineDraft(scope)
  assert.ok(recovered.restored)
  assert.deepEqual(JSON.parse(JSON.stringify(recovered.restored)), topic)
  recovered.clear()
  recovered.release()
})

test('still opens the form when browser storage is denied', async t => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const denied = () => { throw new Error('Storage is denied') }
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.defineProperties({}, { localStorage: { get: denied }, sessionStorage: { get: denied } }),
  })
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'window', prior)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  const slot = await openWorkspaceTaskDraft()
  assert.equal(slot.restored, undefined)
  assert.doesNotThrow(() => slot.checkpoint(newDraft))
  slot.release()
})
