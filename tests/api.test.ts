import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shallowRef } from 'vue'
import { api, ApiError, writeReplyUncertain, creationRejected, message, readSession, workspaceResourceURL } from '../web/src/api.ts'
import * as taskActions from '../web/src/taskWrites.ts'
import { projectWrites } from '../web/src/projectWrites.ts'
import { reorderProjects } from '../web/src/projectOrder.ts'
import { taskAttachments } from '../web/src/taskAttachments.ts'
import type { Change, Project, Task } from '../web/src/model.ts'
import type { HistoryStep } from '../web/src/taskUndo.ts'

const { taskWrites } = taskActions

test('sends the workspace, task, project, and attachment request contracts', async context => {
  const requests: { path: string; method?: string; type: string | null; body?: unknown }[] = []
  const result = { revision: 5, tasks: [], projects: [] }
  context.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    assert.ok(options.signal instanceof AbortSignal)
    requests.push({
      path, method: options.method, type: new Headers(options.headers).get('content-type'),
      body: typeof options.body === 'string' ? JSON.parse(options.body) : options.body,
    })
    return Response.json(path === '/api/projects/order' ? reordered : result)
  })
  const fields = { projectId: 2, owner: '我', status: 'todo' as const, dependsOn: [] }
  const task: Task = { ...fields, id: 3, version: 4, title: '任务', parentId: 2, position: 1024 }
  const project: Project = { id: 2, version: 3, name: '项目', color: 'blue' }
  const otherProject = { ...project, id: 9 }
  const projects = shallowRef([project, otherProject])
  const reordered = { revision: 5, projects: [{ ...otherProject, position: 1 }, { ...project, position: 2 }] }
  const attachment = new File(['image bytes'], '图 1.png', { type: 'image/png' })
  const taskFields = { ...fields, title: task.title, notes: '备注', placement: { parentId: 7, beforeId: 9 } }
  const { id: _projectId, ...projectFields } = project
  const requestId = '8ef36d57-38d9-4ca4-92c2-b4e4a0c32b7c'
  const created = [{ id: task.id, version: task.version }]
  const archived = [{ id: task.id, version: task.version + 1 }]
  const moves = [{ projectId: 1, parentId: 0, tasks: [{ id: task.id, version: task.version }, { id: 5, version: 2 }] }]

  assert.deepEqual(await api.snapshot(), result)
  await api.task(task.id)
  await taskWrites.addTasks({ ...fields, titles: ['第一项', '第二项'], requestId })
  await taskWrites.undoCreation(requestId, created)
  await taskWrites.redoCreation(requestId, archived)
  await taskWrites.moveTopicGroups(moves)
  await taskWrites.mutateTask(task, { kind: 'placement', value: { projectId: 2, parentId: 0 } })
  await taskWrites.mutateTask(task, { kind: 'title', value: '新标题' })
  await taskWrites.mutateTask(task, { kind: 'details', value: taskFields })
  await taskWrites.mutateTask(task, { kind: 'status', value: 'done' })
  await taskWrites.deleteTask(task.id, task.version)
  await taskWrites.restoreTask(task.id, task.version + 1)
  await projectWrites.save({ ...project, id: 0 })
  await projectWrites.save(project)
  await projectWrites.archive(project.id, project.version, 4)
  await reorderProjects(projects, project.id, 9, true, async change => {
    assert.deepEqual(change, reordered)
    projects.value = change.projects!
  }, async () => assert.fail('The order response confirms the write'), assert.fail)
  await taskAttachments.add(task.id, attachment)
  await taskAttachments.remove(task.id, 12)

  const json = 'application/json'
  const deletion = requests.find(item => item.path === '/api/tasks/3' && item.method === 'DELETE')
  const { clientId } = deletion?.body as { clientId: string }
  assert.match(clientId, /^[0-9a-f-]{36}$/)
  const taskWriteIds = requests.slice(5, 10).map(request => (request.body as { requestId: string }).requestId)
  assert.equal(new Set(taskWriteIds).size, 5)
  for (const id of taskWriteIds) assert.match(id, /^[0-9a-f-]{36}$/)
  assert.deepEqual(requests, [
    { path: '/api/workspace', method: 'GET', type: null, body: undefined },
    { path: '/api/tasks/3', method: 'GET', type: null, body: undefined },
    { path: '/api/tasks', method: 'POST', type: json, body: { ...fields, titles: ['第一项', '第二项'], requestId } },
    { path: '/api/task-creations/' + requestId, method: 'DELETE', type: json, body: { tasks: created } },
    { path: '/api/task-creations/' + requestId + '/restore', method: 'POST', type: json, body: { tasks: archived } },
    { path: '/api/tasks/placement', method: 'PATCH', type: json, body: { moves, requestId: taskWriteIds[0] } },
    { path: '/api/tasks/3/placement', method: 'PATCH', type: json, body: { projectId: 2, parentId: 0, version: 4, requestId: taskWriteIds[1] } },
    { path: '/api/tasks/3/title', method: 'PATCH', type: json, body: { title: '新标题', version: 4, requestId: taskWriteIds[2] } },
    { path: '/api/tasks/3', method: 'PUT', type: json, body: { ...taskFields, version: 4, requestId: taskWriteIds[3] } },
    { path: '/api/tasks/3/status', method: 'PATCH', type: json, body: { status: 'done', version: 4, requestId: taskWriteIds[4] } },
    { path: '/api/tasks/3', method: 'DELETE', type: json, body: { version: 4, clientId } },
    { path: '/api/tasks/3/restore', method: 'POST', type: json, body: { version: 5, clientId } },
    { path: '/api/projects', method: 'POST', type: json, body: projectFields },
    { path: '/api/projects/2', method: 'PUT', type: json, body: projectFields },
    { path: '/api/projects/2/trash', method: 'POST', type: json, body: { version: 3, taskCount: 4 } },
    { path: '/api/projects/order', method: 'PATCH', type: json, body: { before: [2, 9], order: [9, 2] } },
    { path: '/api/tasks/3/images?name=%E5%9B%BE+1.png', method: 'POST', type: 'application/octet-stream', body: attachment },
    { path: '/api/tasks/3/images/12', method: 'DELETE', type: null, body: undefined },
  ])
  assert.equal(taskAttachments.url(3, 12), '/api/tasks/3/images/12')
  assert.equal(taskAttachments.url(3, 12, 'preview'), '/api/tasks/3/images/12?preview=1')
  assert.equal(taskAttachments.url(3, 12, 'download'), '/api/tasks/3/images/12?download=1')
})

test('publishes task writes with the undo step, feedback and the creation callback', async context => {
  const task: Task = { id: 3, projectId: 2, parentId: 0, position: 1024, title: '核对原件', status: 'todo',
    owner: '', dependsOn: [], version: 4 }
  const completed: Change = { revision: 6, tasks: [{ ...task, status: 'done', version: 5 }] }
  const removed: Change = { revision: 7, removedTask: task.id, removedTasks: [task.id, 5] }
  const moves = [{ projectId: 1, parentId: 0, tasks: [{ id: task.id, version: task.version }] }]
  const moved: Change = { revision: 8, previousMoves: moves, tasks: [{ ...task, projectId: 1, version: 5 }] }
  const created: Change = { revision: 9, tasks: [{ ...task, id: 6, version: 1 }] }
  const requests: string[] = []
  const replies = [completed, completed, removed, moved, moved, moved, created]
  context.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    requests.push(options.method + ' ' + path)
    assert.ok(replies.length)
    return Response.json(replies.shift())
  })
  const effects: unknown[][] = []
  const commands = taskActions.createTaskCommands(taskActions, async (...effect) => { effects.push(effect) })
  const redoStatus: HistoryStep = { kind: 'status', value: 'done', id: task.id, version: task.version, command: 'redo', revision: 5 }
  const branch = { kind: 'group-placement', id: task.id, moves } as const
  const undo: HistoryStep = { ...branch, command: 'undo', revision: 8 }
  const redo: HistoryStep = { ...undo, command: 'redo' }
  const requestId = '8ef36d57-38d9-4ca4-92c2-b4e4a0c32b7c'
  const publish = () => {}

  await commands.writeTask(task, { kind: 'status', value: 'done' })
  await commands.writeTask(task, redoStatus, redoStatus)
  await commands.writeTask(task, { kind: 'delete', descendants: [{ id: 5, version: 2 }] })
  await commands.writeTopicGroups(moves, task.id)
  await commands.writeTopicGroups(moves, task.id, undo)
  await commands.writeTopicGroups(moves, task.id, redo)
  await commands.addTasks({ titles: [task.title], projectId: 2, parentId: 0, status: 'todo', owner: '', dependsOn: [], requestId }, publish)
  assert.deepEqual(requests, [
    'PATCH /api/tasks/3/status', 'PATCH /api/tasks/3/status', 'DELETE /api/tasks/3',
    'PATCH /api/tasks/placement', 'PATCH /api/tasks/placement', 'PATCH /api/tasks/placement', 'POST /api/tasks',
  ])
  assert.deepEqual(effects, [
    [completed, { id: 3, version: 5, kind: 'status', value: 'todo' }, '已标记完成', undefined, undefined],
    [completed, { id: 3, version: 5, kind: 'status', value: 'todo' }, '已重做状态变更', redoStatus, undefined],
    [removed, { kind: 'restore', id: 3, version: 5, descendants: [{ id: 5, version: 3 }] }, '已删除分支', undefined, undefined],
    [moved, branch, '已移动 1 个分支', undefined, undefined],
    [moved, branch, '已恢复原位置', undo, undefined],
    [moved, branch, '已重做移动', redo, undefined],
    [created, { kind: 'remove-creation', id: 6, parentId: 0, requestId, tasks: [{ id: 6, version: 1 }] }, undefined, undefined, publish],
  ])
})

test('queries an interrupted task write by its ID without repeating the mutation', async context => {
  const status = { kind: 'status', value: 'done' } as const
  const task = { id: 3, version: 4 }
  const result = { revision: 6, tasks: [{ id: 3, version: 5, status: 'done' }] }
  const offline = new TypeError('Network error')
  const replies = [
    new Response('{', { status: 200 }), Response.json(result),
    Response.json({ error: '任务已更新' }, { status: 409 }),
    Response.json({ error: '暂时无法保存' }, { status: 503 }), new Response(null, { status: 204 }),
    offline, Response.json({ error: '查询失败' }, { status: 503 }),
  ]
  const methods: string[] = []
  let latestId: string
  context.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    const method = options.method!
    methods.push(method)
    if (method === 'PATCH') {
      assert.equal(path, '/api/tasks/3/status')
      latestId = JSON.parse(options.body as string).requestId
    } else {
      assert.equal(path, '/api/task-writes/' + latestId)
      assert.equal(options.body, undefined)
    }
    const reply = replies.shift()!
    if (reply instanceof Error) throw reply
    return reply
  })
  assert.deepEqual(await taskWrites.mutateTask(task, status), result)
  await assert.rejects(taskWrites.mutateTask(task, status), { status: 409 })
  await assert.rejects(taskWrites.mutateTask(task, status), { status: 503, message: '暂时无法保存' })
  await assert.rejects(taskWrites.mutateTask(task, status), error => error === offline)
  assert.deepEqual(methods, ['PATCH', 'GET', 'PATCH', 'PATCH', 'GET', 'PATCH', 'GET'])
})

test('retries a task archive write once with the same version and window ID', async context => {
  const calls: { path: string; body: RequestInit['body']; signal: RequestInit['signal'] }[] = []
  const result = { revision: 6, removedTask: 3, replayed: true, reload: true }
  const replies = [
    new Response('{', { status: 200 }),
    Response.json(result),
    Response.json({ error: '任务已更新' }, { status: 409 }),
    Response.json({ error: '请稍后重试' }, { status: 502 }),
    Response.json({ error: '仍未收到回执' }, { status: 503 }),
  ]
  context.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    calls.push({ path, body: options.body, signal: options.signal })
    return replies.shift()!
  })
  assert.deepEqual(await taskWrites.deleteTask(3, 4), result)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].body, calls[0].body)
  assert.notEqual(calls[1].signal, calls[0].signal)
  await assert.rejects(taskWrites.restoreTask(3, 5), { status: 409 })
  assert.equal(calls.length, 3)
  await assert.rejects(taskWrites.restoreTask(3, 5), { status: 503 })
  assert.equal(calls.length, 5)
  assert.equal(calls[3].path, '/api/tasks/3/restore')
  assert.equal(calls[4].body, calls[2].body)
  assert.equal(writeReplyUncertain(new TypeError('Network error')), true)
  assert.equal(writeReplyUncertain(new ApiError(408, '超时')), true)
  assert.equal(writeReplyUncertain(new ApiError(422, '无法恢复')), false)
})

test('preserves typed API error details and reports invalid responses and connection failures', async context => {
  const responses = [
    Response.json({ error: '任务已更新' }, { status: 409 }),
    new Response('unavailable', { status: 503 }),
    Response.json(null),
  ]
  const offline = new TypeError('Network error')
  context.mock.method(globalThis, 'fetch', async () => {
    const response = responses.shift()
    if (response) return response
    throw offline
  })
  await assert.rejects(api.snapshot(), error =>
    error instanceof ApiError && error.status === 409 && message(error) === '任务已更新')
  await assert.rejects(api.snapshot(), { status: 503, message: '读取本地数据失败，请重试。' })
  await assert.rejects(api.snapshot(), { status: 200, message: '读取本地数据失败，请重试。' })
  await assert.rejects(api.snapshot(), error => error === offline)
  assert.equal(message(offline), '暂时无法连接 Weave，请确认应用仍在运行。')
})

test('distinguishes a rejected creation from a result that still needs to be checked', async context => {
  context.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: '提交编号已使用', code: 'creation_conflict' }, { status: 409 }))
  const creation = taskWrites.addTasks({ projectId: 1, titles: ['任务'], status: 'todo', owner: '', dependsOn: [] })
  await assert.rejects(creation, error =>
    error instanceof ApiError && error.code === 'creation_conflict' && !creationRejected(error))
  for (const status of [409, 422]) assert.equal(creationRejected(new ApiError(status, '请修改')), true)
  for (const error of [new ApiError(200, '读取失败'), new ApiError(503, '暂时无法保存'), new TypeError('Network error')]) {
    assert.equal(creationRejected(error), false)
  }
})

test('checks the current workspace revision before reading a new snapshot', async context => {
  const latest = { format: 2, revision: 1, projects: [], tasks: [] }
  const responses = [new Response(null, { status: 204 }), Response.json(latest), new Response(null, { status: 204 })]
  const paths: string[] = []
  context.mock.method(globalThis, 'fetch', async (path: string) => {
    paths.push(path)
    return responses.shift()!
  })

  assert.equal(await api.snapshot(0), undefined)
  assert.deepEqual(await api.snapshot(0), latest)
  await assert.rejects(api.snapshot(), { status: 204, message: '读取本地数据失败，请重试。' })
  assert.deepEqual(paths, ['/api/workspace?knownRevision=0', '/api/workspace?knownRevision=0', '/api/workspace'])
})

test('extracts the launch UI session from location hash, persists it, and signs resource URLs', context => {
  const token = 'a'.repeat(64) + 'b'.repeat(64)
  const descriptors = ['window', 'location', 'history', 'sessionStorage'].map(name =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  context.after(() => {
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  })

  assert.equal(readSession(), undefined)
  const store = new Map<string, string>()
  const replaced: string[] = []
  Object.defineProperty(globalThis, 'window', { configurable: true, value: globalThis })
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { hash: '#weave-session=' + token, pathname: '/', search: '?view=mind' },
  })
  Object.defineProperty(globalThis, 'history', {
    configurable: true,
    value: { state: null, replaceState(_s: unknown, _t: string, url: string) { replaced.push(url) } },
  })
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
  })
  assert.equal(readSession(), token)
  assert.deepEqual(replaced, ['/?view=mind'])
  assert.equal(store.get('weave.ui-session'), token)
  assert.equal(workspaceResourceURL('/api/export', token), '/api/export?resourceKey=' + 'b'.repeat(64))
  assert.equal(workspaceResourceURL('/api/tasks/1/images/2?preview=1', token),
    '/api/tasks/1/images/2?preview=1&resourceKey=' + 'b'.repeat(64))
  assert.equal(workspaceResourceURL('/brand.svg', token), '/brand.svg')
  assert.equal(workspaceResourceURL('/api/export', undefined), '/api/export')

  // Reads persisted session when URL hash is absent, and falls back when sessionStorage throws.
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { hash: '', pathname: '/', search: '' } })
  assert.equal(readSession(), token)
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    get() { throw new Error('denied') },
  })
  assert.equal(readSession(), undefined)
})
