import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { nextTick, shallowRef } from 'vue'
import type { Change, Project } from '../web/src/model.ts'
import { projectWrites } from '../web/src/projectWrites.ts'
import { clearProjectHint, previewProjectDrop, reorderProjects } from '../web/src/projectOrder.ts'

const orderedProjects = (ids: number[]): Project[] => ids.map((id, index) => ({
  id, name: '项目 ' + id, version: 1, color: 'blue', position: index + 1,
}))
type Order = { before: number[]; order: number[] }

function projectOrdering(context: TestContext, reply: (order: Order) => Promise<Response>) {
  const projects = shallowRef(orderedProjects([1, 2, 3, 4]))
  const writes: Order[] = []
  const notices: string[] = []
  let adopted: number[] | undefined
  let serverOrder = [1, 2, 3, 4]
  let refreshed = 0
  context.mock.method(globalThis, 'fetch', (url: string, options: RequestInit) => {
    assert.equal(url, '/api/projects/order')
    assert.equal(options.method, 'PATCH')
    const order = JSON.parse(String(options.body)) as Order
    writes.push(order)
    return reply(order)
  })
  const accept = async (change: Change) => {
    projects.value = adopted ? orderedProjects(adopted) : change.projects!
  }
  const refresh = async () => {
    refreshed++
    projects.value = orderedProjects(serverOrder)
  }
  return {
    writes, notices,
    setServerOrder: (ids: number[]) => { serverOrder = ids },
    adoptNewerOrder: (ids: number[]) => { adopted = ids },
    refreshes: () => refreshed,
    current: () => projects.value.map(project => project.id),
    move: (id: number, anchor?: number, after = false) =>
      reorderProjects(projects, id, anchor, after, accept, refresh, text => notices.push(text)),
  }
}

const accepted = ({ order }: Order) => Response.json({ revision: 3, projects: orderedProjects(order) })

test('serializes a second move after recovering the committed first order from a lost response', async context => {
  const first = Promise.withResolvers<Response>()
  const state = projectOrdering(context, order => state.writes.length === 1 ? first.promise : Promise.resolve(accepted(order)))
  const saving = state.move(4)
  const queued = state.move(4)
  assert.deepEqual(state.writes, [{ before: [1, 2, 3, 4], order: [1, 2, 4, 3] }])
  state.setServerOrder([1, 2, 4, 3])
  first.reject(new TypeError('Reply disconnected'))
  await Promise.all([saving, queued])
  assert.equal(state.refreshes(), 1)
  assert.deepEqual(state.notices, [])
  assert.deepEqual(state.writes[1], { before: [1, 2, 4, 3], order: [1, 4, 2, 3] })
  assert.deepEqual(state.current(), [1, 4, 2, 3])
})

test('refreshes the list and stops queued moves when the first result is unconfirmed', async context => {
  const first = Promise.withResolvers<Response>()
  const state = projectOrdering(context, () => first.promise)
  const saving = state.move(4)
  const queued = state.move(4)
  first.reject(new TypeError('Reply disconnected'))
  await Promise.all([saving, queued])
  assert.equal(state.refreshes(), 1)
  assert.deepEqual(state.current(), [1, 2, 3, 4])
  assert.deepEqual(state.notices, ['暂时无法连接 Weave，请确认应用仍在运行。'])
  assert.equal(state.writes.length, 1)
})

test('stops queued moves on a conflict and accepts a fresh gesture from the refreshed order', async context => {
  const first = Promise.withResolvers<Response>()
  const state = projectOrdering(context, order => state.writes.length === 1 ? first.promise : Promise.resolve(accepted(order)))
  const saving = state.move(4)
  const queued = state.move(4)
  state.setServerOrder([2, 1, 3, 4])
  first.resolve(Response.json({ error: '项目顺序已被修改' }, { status: 409 }))
  await Promise.all([saving, queued])
  assert.equal(state.refreshes(), 1)
  assert.deepEqual(state.current(), [2, 1, 3, 4])
  assert.deepEqual(state.notices, ['项目顺序已更新，请重新排序。'])
  assert.equal(state.writes.length, 1)
  await state.move(4, 1, false)
  assert.deepEqual(state.writes[1], { before: [2, 1, 3, 4], order: [2, 4, 1, 3] })
})

test('cancels a queued move when another window publishes a newer order', async context => {
  const first = Promise.withResolvers<Response>()
  const state = projectOrdering(context, () => first.promise)
  const saving = state.move(4)
  const queued = state.move(4)
  state.adoptNewerOrder([4, 1, 2, 3])
  first.resolve(accepted(state.writes[0]))
  await Promise.all([saving, queued])
  assert.equal(state.writes.length, 1)
  assert.deepEqual(state.current(), [4, 1, 2, 3])
  assert.deepEqual(state.notices, ['项目顺序已更新，请重新排序。'])
})

test('skips project reorder writes for invalid anchors and no-op moves', async context => {
  const state = projectOrdering(context, async () => assert.fail('No order should be sent'))
  await state.move(4, 4)
  await state.move(5)
  await state.move(1)
  await state.move(4, undefined, true)
  await state.move(1, 5)
  await state.move(1, 2)
  assert.deepEqual(state.current(), [1, 2, 3, 4])
  assert.deepEqual(state.notices, [])
  assert.equal(state.writes.length, 0)
})

test('returns focus after a project row moves and keeps a newly focused control', async context => {
  const document = { activeElement: null as unknown, body: {} }
  const otherControl = {}
  const row = {
    isConnected: true,
    ownerDocument: document,
    matches: (selector: string) => selector === '.project-item',
    focus: context.mock.fn(() => { document.activeElement = row }),
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true })
  context.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  const projects = shallowRef(orderedProjects([1, 2, 3]))
  context.mock.method(globalThis, 'fetch', async (_: string, options: RequestInit) => accepted(JSON.parse(String(options.body))))
  for (const { connected, focused, expected } of [
    { connected: true, focused: document.body, expected: row },
    { connected: true, focused: otherControl, expected: otherControl },
    { connected: false, focused: document.body, expected: document.body },
  ]) {
    projects.value = orderedProjects([1, 2, 3])
    document.activeElement = row
    row.isConnected = true
    await reorderProjects(projects, 3, undefined, false, async change => {
      projects.value = change.projects!
      await nextTick()
      document.activeElement = focused
      row.isConnected = connected
    }, async () => assert.fail('The reorder is current'), assert.fail)
    await nextTick()
    assert.equal(document.activeElement, expected)
  }
  assert.equal(row.focus.mock.callCount(), 1)
  assert.deepEqual(row.focus.mock.calls[0].arguments, [{ preventScroll: true }])
})

test('shows the insertion side and clears the hint when leaving a project row', context => {
  class DragTarget {}
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Node')
  Object.defineProperty(globalThis, 'Node', { value: DragTarget, configurable: true })
  context.after(() => {
    clearProjectHint()
    if (original) Object.defineProperty(globalThis, 'Node', original)
    else Reflect.deleteProperty(globalThis, 'Node')
  })
  const child = new DragTarget()
  function projectRow(top: number) {
    return {
      dataset: {} as DOMStringMap,
      contains: (target: unknown) => target === child,
      getBoundingClientRect: () => ({ top, height: 30 }),
      removeAttribute(name: string) { if (name === 'data-project-drop') delete this.dataset.projectDrop },
    }
  }
  const first = projectRow(40)
  const second = projectRow(70)
  const dataTransfer = { dropEffect: 'none' }
  const drag = (clientY: number) => ({ clientY, dataTransfer }) as DragEvent
  previewProjectDrop(drag(47), first as unknown as HTMLElement)
  assert.equal(first.dataset.projectDrop, 'before')
  assert.equal(dataTransfer.dropEffect, 'move')
  clearProjectHint({ relatedTarget: child } as unknown as DragEvent)
  assert.equal(first.dataset.projectDrop, 'before')
  previewProjectDrop(drag(95), second as unknown as HTMLElement)
  assert.equal(first.dataset.projectDrop, undefined)
  assert.equal(second.dataset.projectDrop, 'after')
  clearProjectHint({ relatedTarget: new DragTarget() } as unknown as DragEvent)
  assert.equal(second.dataset.projectDrop, undefined)
})

test('projectWrites.restore posts the archived project version to trash restore', async context => {
  const calls: Array<{ url: string; method?: string; body?: string }> = []
  context.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls.push({ url, method: options.method, body: String(options.body) })
    return Response.json({ revision: 9, reload: true })
  })
  const reply = await projectWrites.restore(7, 3)
  assert.equal(reply.revision, 9)
  assert.deepEqual(calls, [{ url: '/api/trash/projects/7/restore', method: 'POST', body: JSON.stringify({ version: 3 }) }])
})
