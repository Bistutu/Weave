import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { ApiError } from '../web/src/api.ts'
import type { Change, Snapshot, Task } from '../web/src/model.ts'
import { announceWorkspaceImport } from '../web/src/useWorkspaceBackup.ts'
import { useWorkspaceSync, workspaceChannel } from '../web/src/useWorkspaceSync.ts'
import { withImagePreview } from '../web/src/taskAttachments.ts'
import { workspaceNotice } from '../web/src/workspaceChanges.ts'
import { readWorkspaceChanges } from '../web/src/workspacePeerChanges.ts'

const task: Task = {
  id: 1, projectId: 1, title: '整理资料', status: 'doing', owner: '',
  dependsOn: [], version: 1, parentId: 0, position: 1024,
}
const workspace = (revision: number, tasks = [task]): Snapshot => ({ format: 2, revision, projects: [], tasks })

test('delivers the import revision to another workspace listener', async () => {
  const receiver = new BroadcastChannel(workspaceChannel)
  try {
    const received = once(receiver, 'message', { signal: AbortSignal.timeout(2000) })
    announceWorkspaceImport(9)
    const [event] = await received
    assert.deepEqual(event.data, { importedRevision: 9 })
  } finally {
    receiver.close()
  }
})

test('accepts an import when broadcast channels are unavailable', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'BroadcastChannel')!
  Object.defineProperty(globalThis, 'BroadcastChannel', { value: undefined, configurable: true })
  try {
    assert.doesNotThrow(() => announceWorkspaceImport(9))
  } finally {
    Object.defineProperty(globalThis, 'BroadcastChannel', descriptor)
  }
})

test('publishes the view changes of ordered commits and keeps history data local', () => {
  const status: Change = { revision: 1, tasks: [task], previousPlacement: { projectId: 1, parentId: 0 } }
  const image: Change = { revision: 2, imageChange: { taskId: task.id, imageIds: [90], attached: true } }
  const notice = workspaceNotice(image, [status, image])
  assert.deepEqual(JSON.parse(JSON.stringify(notice)), {
    revision: 2, changes: [{ revision: 1, tasks: [task] }, { revision: 2, imageTask: task.id }],
  })
  assert.equal(readWorkspaceChanges(notice, 2)?.length, 2)
  assert.equal(workspaceNotice({ ...status, replayed: true }), 1)
  assert.equal(workspaceNotice({ ...image, reload: true }), 2)
})

test('validates the shape and revision of workspace notices', () => {
  const project = { id: 1, version: 1, name: '一个项目', color: 'blue' }
  const changes = [
    { revision: 4, projects: [project], tasks: [task] },
    { revision: 5, removedTask: 2 },
    { revision: 6, removedProject: 2, removedTasks: [5, 6] },
  ]
  assert.deepEqual(readWorkspaceChanges({ changes }, 6), changes)
  const incomplete = new Array(2)
  incomplete[1] = changes[2]
  const invalid = [
    null, { changes: [] }, { changes: [undefined] }, { changes: [{ revision: 6 }] },
    { changes: incomplete }, { changes: [{ revision: 6, tasks: new Array(1) }] },
    { changes: [{ revision: 6, tasks: [{ ...task, dependsOn: new Array(1) }] }] },
    { changes: [{ revision: 6, reload: true, tasks: [task] }] },
    { changes: [{ revision: 6, reload: 'true', tasks: [task] }] },
    { changes: [{ revision: 6, replayed: true, tasks: [task] }] },
    { changes: [{ revision: 0.5, tasks: [task] }] },
    { changes: [{ revision: 6, tasks: {} }] }, { changes: [{ revision: 6, tasks: [null] }] },
    { changes: [{ revision: 6, tasks: [{ ...task, status: '其他' }] }] },
    { changes: [{ revision: 6, tasks: [{ ...task, dependsOn: [0] }] }] },
    { changes: [{ revision: 6, projects: [{ ...project, color: '其他' }] }] },
    { changes: [{ revision: 6, removedTask: 0 }] }, { changes: [{ revision: 6, removedProject: '1' }] },
    { changes: [{ revision: 6, removedTasks: [null] }] }, { changes: [{ revision: 6, imageTask: 0 }] },
    { changes: [changes[0], changes[0], changes[2]] },
    { changes: [changes[2], changes[0], changes[2]] },
    { changes: changes.slice(0, 2) },
  ]
  for (const notice of invalid) assert.equal(readWorkspaceChanges(notice, 6), undefined)
})

test('applies contiguous peer updates and invalidates a picture batch only once', async () => {
  const sync = useWorkspaceSync(() => assert.fail('contiguous changes need no snapshot'), () => {})
  const unaffected = { ...task, id: 2 }
  sync.adoptSnapshot(workspace(4, [task, unaffected]))
  const updated: Task = { ...task, status: 'done', version: 2 }
  const saved = { revision: 5, tasks: [updated] }
  const imported = () => assert.fail('no import')
  const images: number[] = []
  const imageChanged = (id: number) => images.push(id)
  await sync.receive(workspaceNotice(saved), imported, imageChanged)
  assert.equal(sync.snapshot.value?.revision, 5)
  assert.deepEqual(sync.snapshot.value?.tasks, [updated, unaffected])
  assert.equal(sync.snapshot.value?.tasks[1], unaffected)
  const tasks = sync.snapshot.value?.tasks
  const first = { revision: 6, imageChange: { taskId: 1, imageIds: [12], attached: true } }
  const last = { revision: 7, imageChange: { taskId: 1, imageIds: [13], attached: true } }
  await sync.receive(workspaceNotice(last, [first, last]), imported, imageChanged)
  await sync.receive(workspaceNotice(first), imported, imageChanged)
  await sync.receive(workspaceNotice(saved), imported, imageChanged)
  assert.equal(sync.snapshot.value?.revision, 7)
  assert.equal(sync.snapshot.value?.tasks, tasks)
  assert.deepEqual(images, [1])
})

test('applies sibling positions atomically in both windows and keeps final task records authoritative', async () => {
  const first = { ...task, position: 100 }
  const second = { ...task, id: 2, title: '出发', position: 101 }
  const last = { ...task, id: 3, title: '结束', position: 300 }
  const inserted = { ...task, id: 4, title: '清点行李', position: 150 }
  const finalLast = { ...last, status: 'done' as const, position: 400, version: last.version + 1 }
  const receipt: Change = { revision: 5, reload: true, tasks: [inserted, finalLast], taskPositions: [
    { id: first.id, position: 120 }, { id: first.id, position: first.position },
    { id: second.id, position: 180 }, { id: second.id, position: 200 }, { id: last.id, position: 350 },
  ] }
  const start = workspace(4, [first, second, last])
  const local = useWorkspaceSync(() => assert.fail('position changes are complete'), () => {})
  const peer = useWorkspaceSync(() => assert.fail('the peer has a contiguous revision'), () => {})
  local.adoptSnapshot(start)
  peer.adoptSnapshot(start)
  const published: number[] = []
  const notice = await local.accept(receipt, undefined, () => published.push(local.snapshot.value!.revision))
  await peer.receive(notice, () => assert.fail('not an import'), () => assert.fail('positions do not change images'))
  assert.deepEqual(published, [5])
  for (const sync of [local, peer]) {
    assert.deepEqual(sync.snapshot.value, workspace(5, [first, { ...second, position: 200 }, finalLast, inserted]))
    assert.equal(sync.snapshot.value!.tasks[0], first)
  }
})

test('refreshes when a peer position change is invalid or references a missing task', async () => {
  const initial = workspace(4)
  const replacement = workspace(5, [{ ...task, position: 32 }])
  const reads: (number | undefined)[] = []
  const sync = useWorkspaceSync(async known => {
    reads.push(known)
    return replacement
  }, () => {})
  sync.adoptSnapshot(initial)
  const patch = { revision: 5, reload: true, taskPositions: [{ id: 99, position: 32 }] }
  for (const taskPositions of [[], [{ id: 0, position: 10 }], [{ id: 1, position: .5 }]]) {
    assert.equal(readWorkspaceChanges({ changes: [{ ...patch, taskPositions }] }, 5), undefined)
  }
  const receive = sync.receive(workspaceNotice(patch), () => {}, () => {})
  assert.equal(sync.snapshot.value, initial)
  await receive
  assert.deepEqual(reads, [4])
  assert.equal(sync.snapshot.value, replacement)
})

test('reads the workspace on invalid notices, gaps and imports and skips partially applying a batch', async () => {
  let latest = workspace(1)
  const reads: (number | undefined)[] = []
  const imports: number[] = []
  const sync = useWorkspaceSync(async known => { reads.push(known); return latest }, () => {})
  const receive = (notice: unknown) => sync.receive(notice, id => imports.push(id), () => assert.fail('snapshot supplies details'))
  await receive({ revision: 1, changes: [{ revision: 1, tasks: [task] }] })
  const original = sync.snapshot.value
  await receive(null)
  assert.deepEqual(reads, [undefined])

  latest = workspace(4)
  const first = { revision: 2, removedTask: task.id }
  const last = { revision: 4, imageChange: { taskId: task.id, imageIds: [55], attached: true } }
  const done = receive(workspaceNotice(last, [first, last]))
  assert.equal(sync.snapshot.value, original)
  await done
  assert.equal(sync.snapshot.value, latest)
  assert.deepEqual(reads, [undefined, 1])

  latest = workspace(5)
  await receive({ revision: 5, changes: [{ revision: 5, tasks: [true] }] })
  latest = workspace(6)
  await receive(6)
  latest = workspace(7)
  await receive({ importedRevision: 7 })
  await receive({ importedRevision: 6 })
  assert.deepEqual(reads, [undefined, 1, 4, 5, 6])
  assert.deepEqual(imports, [7, 6])
  assert.equal(sync.snapshot.value, latest)
})

test('applies a local batch atomically without an extra read', async () => {
  const initial = workspace(1)
  const sync = useWorkspaceSync(() => assert.fail('the local write sequence is complete'), () => {})
  sync.adoptSnapshot(initial)
  const writes = [2, 3].map(revision => ({ revision, imageChange: { taskId: 1, imageIds: [revision], attached: true } }))
  await sync.accept(writes[1], writes)
  assert.equal(sync.snapshot.value?.revision, 3)
  assert.equal(sync.snapshot.value?.tasks, initial.tasks)
})

test('notifies a local save once when its revision reaches the published snapshot', async () => {
  const started = Promise.withResolvers<void>()
  const load = Promise.withResolvers<Snapshot>()
  const sync = useWorkspaceSync(() => { started.resolve(); return load.promise }, error => { assert.equal(error, '') })
  const published: number[] = []
  const finished = () => published.push(sync.snapshot.value!.revision)
  sync.adoptSnapshot(workspace(1))
  const receipt = { revision: 3, tasks: [{ ...task, id: 2 }] }
  const saving = sync.accept(receipt, undefined, finished)
  await started.promise
  sync.adoptSnapshot(workspace(2))
  assert.deepEqual(published, [])
  load.resolve(workspace(3, [task, ...receipt.tasks]))
  const announcement = await saving
  assert.deepEqual(announcement, workspaceNotice(receipt))
  assert.deepEqual(published, [3])
  sync.adoptSnapshot(workspace(4))
  assert.deepEqual(published, [3])
  await sync.accept({ ...receipt, replayed: true }, undefined, finished)
  assert.deepEqual(published, [3, 4])
})

test('releases a pending publication listener if the refresh cannot reach the saved revision', async () => {
  const sync = useWorkspaceSync(async () => workspace(2), () => {})
  sync.adoptSnapshot(workspace(1))
  await sync.accept({ revision: 3 }, undefined, () => assert.fail('revision 3 is still unavailable'))
  assert.equal(sync.snapshot.value?.revision, 2)
  sync.adoptSnapshot(workspace(3))
})

test('coalesces refreshes and follows up when a newer revision was announced during a read', async () => {
  const previous = Promise.withResolvers<Snapshot>()
  const latest = Promise.withResolvers<Snapshot>()
  const followUp = Promise.withResolvers<void>()
  let reads = 0
  const sync = useWorkspaceSync(() => {
    if (!reads++) return previous.promise
    followUp.resolve()
    return latest.promise
  }, error => { assert.equal(error, '') })

  const refresh = sync.refresh()
  assert.equal(sync.loading.value, true)
  await Promise.resolve()
  assert.equal(reads, 1)
  assert.equal(sync.observeRevision(8), refresh)
  assert.equal(sync.observeRevision(7), refresh)
  previous.resolve(workspace(6))
  await followUp.promise
  assert.equal(sync.snapshot.value?.revision, 6)
  assert.equal(sync.loading.value, true)
  latest.resolve(workspace(8))
  await refresh
  assert.equal(reads, 2)
  assert.equal(sync.snapshot.value?.revision, 8)
  assert.equal(sync.loading.value, false)
})

test('uses a pending snapshot that already includes the announced revision', async () => {
  const response = Promise.withResolvers<Snapshot>()
  let reads = 0
  const sync = useWorkspaceSync(() => { reads++; return response.promise }, error => { assert.equal(error, '') })
  const refresh = sync.refresh()
  await Promise.resolve()
  assert.equal(sync.observeRevision(3), refresh)
  response.resolve(workspace(3))
  await refresh
  assert.equal(reads, 1)
  assert.equal(sync.snapshot.value?.revision, 3)
})

test('returns the latest workspace when a project reload completes out of order', async () => {
  const response = Promise.withResolvers<Snapshot>()
  const sync = useWorkspaceSync(() => response.promise, error => { assert.equal(error, '') })
  const reading = sync.refresh()
  const newest = workspace(4)
  assert.equal(sync.adoptSnapshot(newest), newest)
  assert.equal(sync.adoptSnapshot(workspace(3)), newest)
  assert.equal(sync.adoptSnapshot(workspace(4)), newest)
  response.resolve(workspace(2))
  await reading
  assert.equal(sync.snapshot.value, newest)
})

test('reuses the snapshot on unchanged reads and follows up on a newer revision', async () => {
  const original = workspace(0)
  const unchanged = Promise.withResolvers<undefined>()
  const reads: (number | undefined)[] = []
  const sync = useWorkspaceSync(async knownRevision => {
    reads.push(knownRevision)
    if (reads.length === 1) return original
    if (reads.length === 2) return undefined
    if (reads.length === 3) return unchanged.promise
    return workspace(1)
  }, error => { assert.equal(error, '') })
  await sync.refresh()
  await sync.refresh()
  assert.equal(sync.snapshot.value, original)
  const refreshing = sync.refresh()
  await Promise.resolve()
  assert.equal(sync.observeRevision(1), refreshing)
  unchanged.resolve(undefined)
  await refreshing
  assert.deepEqual(reads, [undefined, 0, 0, 0])
  assert.equal(sync.snapshot.value?.revision, 1)
})

test('keeps equal snapshots stable and discards a read overtaken by a local edit', async () => {
  const original = workspace(3)
  const olderRead = Promise.withResolvers<Snapshot>()
  const queue = [Promise.resolve(original), Promise.resolve(workspace(3)), olderRead.promise]
  const sync = useWorkspaceSync(() => queue.shift()!, () => {})
  await sync.refresh()
  await sync.refresh()
  assert.equal(sync.snapshot.value, original)

  const reading = sync.refresh()
  await Promise.resolve()
  const updated = { ...task, status: 'done' as const, version: 2 }
  await sync.accept({ revision: 4, tasks: [updated] })
  await sync.accept({ revision: 3, removedTask: task.id })
  olderRead.resolve(workspace(3))
  await reading
  assert.equal(sync.snapshot.value?.revision, 4)
  assert.deepEqual(sync.snapshot.value?.tasks, [updated])
  assert.equal(queue.length, 0)
})

test('reads missing revisions, ignores invalid notifications, and bounds retries with a stale response', async () => {
  let reads = 0
  let latest = workspace(0)
  const sync = useWorkspaceSync(async () => { reads++; return latest }, () => {})
  await sync.accept({ revision: 0 })
  for (const value of [0, -1, null, '4', NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(sync.observeRevision(value), undefined)
  }
  assert.equal(reads, 1)

  latest = workspace(4)
  await sync.accept({ revision: 4, removedTask: task.id })
  assert.equal(sync.snapshot.value, latest)
  await sync.observeRevision(Number.MAX_SAFE_INTEGER)
  assert.equal(sync.snapshot.value, latest)
  assert.equal(reads, 3)
  assert.equal(sync.loading.value, false)
})

test('retains data on a failed refresh and clears the error after retrying', async () => {
  let reads = 0
  let error = ''
  const sync = useWorkspaceSync(async () => {
    if (++reads === 2) throw new ApiError(503, '暂时无法读取任务')
    return workspace(reads)
  }, message => { error = message })
  await sync.refresh()
  const original = sync.snapshot.value
  await sync.observeRevision(2)
  assert.equal(sync.snapshot.value, original)
  assert.equal(sync.loading.value, false)
  assert.equal(error, '暂时无法读取任务')
  await sync.refresh()
  assert.equal(sync.loading.value, false)
  assert.equal(sync.snapshot.value?.revision, 3)
  assert.equal(error, '')
})

test('updates card image count and cover metadata on image changes and clears when emptied', async () => {
  const sync = useWorkspaceSync(() => assert.fail('image updates apply incrementally'), () => {})
  sync.adoptSnapshot(workspace(1, [task, { ...task, id: 2 }]))
  const map = () => new Map(sync.snapshot.value!.tasks.map(t => [t.id, t]))
  await sync.accept(withImagePreview({
    revision: 2,
    imageChange: { taskId: 1, imageIds: [55], attached: true, imageCount: 2, coverImageId: 55 },
  }, map()))
  assert.equal(sync.snapshot.value?.tasks[0].imageCount, 2)
  assert.equal(sync.snapshot.value?.tasks[0].coverImageId, 55)
  assert.equal(sync.snapshot.value?.tasks[1].imageCount, undefined)
  await sync.accept(withImagePreview({
    revision: 3,
    imageChange: { taskId: 1, imageIds: [55], attached: false, imageCount: 0, coverImageId: 0 },
  }, map()))
  assert.equal(sync.snapshot.value?.tasks[0].imageCount, undefined)
  assert.equal(sync.snapshot.value?.tasks[0].coverImageId, undefined)
})
