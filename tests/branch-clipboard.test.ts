import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { ApiError } from '../web/src/api.ts'
import { copyPlan, prepareClipboardPlan, readPlan } from '../web/src/branchClipboard.ts'
import { commitClipboardPlan, submitClipboardPlan } from '../web/src/clipboardSubmission.ts'
import { outline } from '../web/src/outline.ts'
import { undoForPlanCreation } from '../web/src/taskUndoActions.ts'
import type { Task } from '../web/src/model.ts'

const root: Task = {
  id: 1, title: '准备验收', parentId: 0, projectId: 1, position: 1, status: 'done', owner: '', version: 1, dependsOn: [],
}
const child: Task = {
  ...root, id: 2, title: '复核截图', parentId: 1, status: 'review', owner: '我', dependsOn: [1, 3], notes: '确认中文断行',
}
const graph = outline([{ id: 1, name: '发布', color: 'blue', version: 1 }], [root, child])

test('copies raw checkboxes and restores the hierarchy from indented Markdown', () => {
  const text = copyPlan(graph, [root], 'markdown')
  assert.equal(text, '- [x] 准备验收\n  - [ ] 复核截图')
  assert.deepEqual(readPlan(text).map(item => [item.title, item.status, item.parent]),
    [['准备验收', 'done', undefined], ['复核截图', 'todo', 't1']])
  assert.equal(readPlan('1. 发布\r\n\t* [X] 打包\r\n2. 回归')[1].parent, 't1')
})

test('Weave JSON carries original statuses, task metadata and only dependencies inside the copy', () => {
  const [, item] = readPlan(copyPlan(graph, [root], 'json'))
  assert.deepEqual(item, {
    key: 't2', title: '复核截图', status: 'review', owner: '我', notes: '确认中文断行', parent: 't1', dependsOnKeys: ['t1'],
  })
  assert.throws(() => readPlan('{"items": []}'), /Weave/)
  assert.throws(() => readPlan(' - 任务\n'.repeat(201)), /200/)
})

test('a retry stays bound to its branch when page storage is unavailable', async context => {
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get() { throw new Error('storage denied') } })
  context.after(() => {
    if (storage) Object.defineProperty(globalThis, 'sessionStorage', storage)
    else Reflect.deleteProperty(globalThis, 'sessionStorage')
  })
  const requests: { projectId: number; parentId: number; requestId: string }[] = []
  context.mock.method(globalThis, 'fetch', async (_path: string, options: RequestInit) => {
    requests.push(JSON.parse(String(options.body)))
    if (requests.length === 1) return Response.json({ unexpected: true })
    if (requests.length === 2) throw new TypeError('request timed out')
    return Response.json({ revision: 2, tasks: [child] })
  })
  const plan = prepareClipboardPlan('预订车票', 1, 1)
  await assert.rejects(submitClipboardPlan(plan), /再次粘贴相同内容/)
  const separate = await submitClipboardPlan({ ...plan, parentId: 3 })
  separate.finish()
  const recovered = await submitClipboardPlan(plan)
  recovered.finish()
  const next = await submitClipboardPlan(plan)
  next.finish()
  const [original, retry, otherBranch, recoveredRequest, later] = requests
  assert.equal(original.requestId, retry.requestId)
  assert.notEqual(otherBranch.requestId, original.requestId)
  assert.equal(recoveredRequest.requestId, original.requestId)
  assert.notEqual(later.requestId, original.requestId)
})

test('a definitive rejection releases only its paste attempt', async context => {
  const requests: string[] = []
  context.mock.method(globalThis, 'fetch', async (_path: string, options: RequestInit) => {
    requests.push(JSON.parse(String(options.body)).requestId)
    if (requests.length === 1) return Response.json({ error: '任务标题过长' }, { status: 422 })
    return Response.json({ revision: 2, tasks: [child] })
  })
  const plan = prepareClipboardPlan('任务', 1)
  await assert.rejects(submitClipboardPlan(plan), error => error instanceof ApiError && error.status === 422)
  assert.equal(requests.length, 1)
  const next = await submitClipboardPlan(plan)
  next.finish()
  assert.notEqual(requests[0], requests[1])
})

test('recovers a saved checkpoint and clears only the request it confirmed', async context => {
  const plan = prepareClipboardPlan('整理相册', 2)
  const hash = createHash('sha256').update(JSON.stringify([plan.projectId, plan.parentId, plan.items])).digest('hex')
  const key = 'weave.clipboard-paste.v1.' + hash
  const id = '8ef36d57-38d9-4ca4-92c2-b4e4a0c32b7c'
  const saved = new Map([[key, id]])
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true, value: { getItem: saved.get.bind(saved), setItem: saved.set.bind(saved), removeItem: saved.delete.bind(saved) },
  })
  context.after(() => {
    if (prior) Object.defineProperty(globalThis, 'sessionStorage', prior)
    else Reflect.deleteProperty(globalThis, 'sessionStorage')
  })
  const responses = [
    { revision: -1, tasks: [child] },
    { revision: 2, tasks: 'not a task list' },
    { revision: 2, tasks: [] },
    { revision: 2, replayed: true },
    { revision: 3, tasks: [child] },
  ]
  context.mock.method(globalThis, 'fetch', async () => Response.json(responses.shift()))
  await assert.rejects(submitClipboardPlan(plan), /再次粘贴相同内容/)
  const confirmed = await submitClipboardPlan(plan)
  assert.equal(confirmed.requestId, id)
  assert.equal(confirmed.change.replayed, true)
  assert.equal(saved.get(key), id)
  confirmed.finish()
  assert.equal(saved.has(key), false)

  saved.set(key, 'corrupt checkpoint')
  const next = await submitClipboardPlan(plan)
  assert.notEqual(next.requestId, id)
  assert.notEqual(next.requestId, 'corrupt checkpoint')
  confirmed.finish()
  assert.equal(saved.get(key), next.requestId)
  next.finish()
  assert.equal(saved.has(key), false)
})

test('an acknowledged paste can only undo the whole unedited batch', () => {
  const inbox = prepareClipboardPlan('任务', 0)
  assert.equal(inbox.projectId, 0)
  assert.equal(inbox.parentId, 0)
  assert.throws(() => prepareClipboardPlan('任务', 0, 2), /位置无效/)
  assert.throws(() => prepareClipboardPlan('任务', -1), /位置无效/)
  const initial = { revision: 1, tasks: [root, child] }
  const original = undoForPlanCreation(initial, 2, 'receipt')
  assert.equal(original?.requestId, 'receipt')
  assert.deepEqual(undoForPlanCreation({ ...initial, replayed: true }, 2, 'receipt'), original)
  assert.equal(undoForPlanCreation({ ...initial, replayed: true, tasks: [child] }, 2, 'receipt'), undefined)
  assert.equal(undoForPlanCreation({ revision: 2, replayed: true }, 2, 'receipt'), undefined)
  assert.equal(undoForPlanCreation({ ...initial, replayed: true, tasks: [{ ...root, version: 2 }, child] }, 2, 'receipt'), undefined)
})

test('commits a clipboard plan through the task command pipeline with feedback and busy guards', async context => {
  const replies = [
    { revision: 5, tasks: [root, child] },
    { revision: 5, replayed: true, tasks: [root, child] },
    { revision: 6, replayed: true, tasks: [] },
    { revision: 7, tasks: [root] },
  ]
  context.mock.method(globalThis, 'fetch', async () => Response.json(replies.shift()))
  const feedback: string[] = []
  let finished = 0
  const commit = async (request: () => Promise<any>, inverse: any, describe: any, _replay: any, published?: () => void) => {
    const saved = await request()
    inverse(saved, { undoForPlanCreation })
    feedback.push(describe(undefined, saved))
    published?.()
    finished++
    return saved
  }
  const fresh = await commitClipboardPlan('- [ ] A\n- [ ] B', { projectId: 1, parentId: 0 }, commit as any)
  assert.equal(fresh.revision, 5)
  const replayed = await commitClipboardPlan('- [ ] A\n- [ ] B', { projectId: 1, parentId: 0 }, commit as any)
  assert.equal(replayed.replayed, true)
  const removed = await commitClipboardPlan('- [ ] A\n- [ ] B', { projectId: 1, parentId: 0 }, commit as any)
  assert.deepEqual(removed.tasks, [])
  assert.deepEqual(feedback, ['已粘贴 2 项任务', '已核对上次粘贴', '已核对上次粘贴，原任务已移除'])
  assert.equal(finished, 3)

  await assert.rejects(
    commitClipboardPlan('- [ ] C', { projectId: 1, parentId: 0 }, (async () => undefined) as any),
    error => error instanceof ApiError && error.status === 409,
  )
})
