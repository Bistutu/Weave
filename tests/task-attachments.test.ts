import assert from 'node:assert/strict'
import { test } from 'node:test'
import { imageFeedback, isUploadingImages, observeImageUploads, replayImages, taskAttachments, undoForImages, uploadTaskImages } from '../web/src/taskAttachments.ts'
import type { Change } from '../web/src/model.ts'

const image = new File(['image bytes'], '截图.png', { type: 'image/png' })

test('checks image capacity and size before uploading bytes', async context => {
  const requests: [string, string | undefined][] = []
  context.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    requests.push([path, options.method])
    return Response.json({ images: Array.from({ length: 7 }, (_, id) => ({ id, name: '一张图片' })) })
  })
  const apply = async () => assert.fail('No images were saved')
  assert.deepEqual(await uploadTaskImages(2, [], apply), { added: 0 })
  const tooLarge = new File(['image bytes'], '大图.png', { type: 'image/png' })
  Object.defineProperty(tooLarge, 'size', { value: 10 * 1024 * 1024 + 1 })
  const sizeError = await uploadTaskImages(2, [tooLarge], apply)
  assert.match(sizeError.error!, /10 MB/)
  const limitError = await uploadTaskImages(2, [image, image], apply)
  assert.match(limitError.error!, /8 张/)
  assert.deepEqual(requests, [['/api/tasks/2', 'GET']])
  assert.equal(isUploadingImages(2), false)
})

test('keeps uploads separate by task and releases a partially successful batch', async context => {
  const states: [number, boolean][] = []
  const stopObserving = observeImageUploads((id, uploading) => states.push([id, uploading]))
  context.after(stopObserving)
  const firstRequest = Promise.withResolvers<void>()
  const releaseFirst = Promise.withResolvers<Response>()
  const applied: Change[] = []
  const apply = async (change: Change) => { applied.push(change) }
  const attached = (revision: number, taskId: number, imageId: number) => ({
    revision, imageChange: { taskId, imageIds: [imageId], attached: true },
  })
  const sent: string[] = []
  context.mock.method(globalThis, 'fetch', async (path: string) => {
    sent.push(path)
    if (sent.length === 1) {
      firstRequest.resolve()
      return releaseFirst.promise
    }
    if (path.includes('/tasks/3/')) return Response.json(attached(3, 3, 31))
    if (sent.length === 3) return Response.json({ error: '暂时无法添加' }, { status: 503 })
    if (path.startsWith('/api/task-writes/')) return new Response(null, { status: 204 })
    return Response.json(attached(5, 2, 22))
  })
  const batch = uploadTaskImages(2, [image, image], apply, 0)
  await firstRequest.promise
  assert.equal(isUploadingImages(2), true)
  try {
    const repeated = await uploadTaskImages(2, [image], apply, 0)
    assert.match(repeated.error!, /正在添加/)
    assert.deepEqual(await uploadTaskImages(3, [image], apply, 0), { added: 1 })
    assert.deepEqual(applied, [attached(3, 3, 31)])
  } finally {
    releaseFirst.resolve(Response.json(attached(4, 2, 21)))
  }
  assert.deepEqual(await batch, { added: 1, error: '已添加 1 张图片。暂时无法添加' })
  assert.equal(isUploadingImages(2), false)
  assert.equal(isUploadingImages(3), false)
  assert.deepEqual(applied, [attached(3, 3, 31), attached(4, 2, 21)])
  assert.deepEqual(await uploadTaskImages(2, [image], apply, 1), { added: 1 })
  assert.deepEqual(applied, [attached(3, 3, 31), attached(4, 2, 21), attached(5, 2, 22)])
  assert.deepEqual(states, [[2, true], [3, true], [3, false], [2, false], [2, true], [2, false]])
})

test('uses the same replay receipt after a reply and its first lookup both fail', async context => {
  const detached = { revision: 12, imageChange: { taskId: 2, imageIds: [1, 3], attached: false } }
  const step = undoForImages(detached)!
  const restored = { revision: 13, imageChange: { ...detached.imageChange, attached: true } }
  const ids: string[] = []
  context.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (options.method === 'GET') {
      assert.equal(path, '/api/task-writes/' + ids[0])
      return new Response(null, { status: 204 })
    }
    assert.equal(path, '/api/tasks/2/images')
    const input = JSON.parse(String(options.body))
    assert.deepEqual(input.imageIds, [1, 3])
    assert.equal(input.attach, true)
    ids.push(input.requestId)
    return ids.length === 1 ? Response.json({ error: '本地读取暂不可用' }, { status: 503 }) : Response.json(restored)
  })
  await assert.rejects(replayImages(step), { status: 503 })
  assert.deepEqual(await replayImages(step), restored)
  assert.equal(ids[0], ids[1])
  assert.equal(undoForImages({ revision: 13 }), undefined)
})

test('keeps the committed revisions of both pictures while grouping their undo', async context => {
  const writes = [3, 5].map(revision => ({ revision, imageChange: { taskId: 2, imageIds: [revision], attached: true } }))
  let sent = 0
  context.mock.method(globalThis, 'fetch', async () => Response.json(writes[sent++]))
  let applied: { change: Change; receipts?: readonly Change[] } | undefined
  const uploaded = await uploadTaskImages(2, [image, image], async (change, receipts) => { applied = { change, receipts } }, 0)
  assert.deepEqual(uploaded, { added: 2 })
  assert.deepEqual(applied, {
    change: { revision: 5, imageChange: { taskId: 2, imageIds: [3, 5], attached: true } },
    receipts: writes,
  })
})

test('formats image feedback messages and surfaces errors from reading current task images', async context => {
  assert.equal(imageFeedback({ taskId: 1, imageIds: [1], attached: true }), '已添加图片')
  assert.equal(imageFeedback({ taskId: 1, imageIds: [1, 2], attached: true }), '已添加 2 张图片')
  assert.equal(imageFeedback({ taskId: 1, imageIds: [1], attached: true }, true), '已恢复图片')
  assert.equal(imageFeedback({ taskId: 1, imageIds: [1, 2], attached: false }), '已移除 2 张图片')
  assert.equal(imageFeedback({ taskId: 1, imageIds: [1], attached: false }), '已移除图片')
  assert.equal(taskAttachments.url(3, 12, undefined, 2), '/api/tasks/3/images/12?retry=2')
  assert.equal(taskAttachments.url(3, 12, 'preview', 1), '/api/tasks/3/images/12?preview=1&retry=1')

  context.mock.method(globalThis, 'fetch', async () => Response.json({ error: '任务不存在' }, { status: 404 }))
  const failed = await uploadTaskImages(99, [image], async () => assert.fail('should not apply'))
  assert.deepEqual(failed, { added: 0, error: '任务不存在' })
  assert.equal(isUploadingImages(99), false)
})
