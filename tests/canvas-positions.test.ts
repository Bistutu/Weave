import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canvasPositionsKey, createCanvasPositions } from '../web/src/canvasPositions.ts'

test('keeps independent positions for projects and branches while ignoring filtered views', () => {
  const cache = createCanvasPositions()
  const project = { left: 30, top: 1700, zoom: 1.15 }
  const branch = { left: 0, top: 0, zoom: .9 }
  cache.remember('p1', project)
  cache.remember('t6', branch)
  cache.remember(null, { left: 0, top: 3, zoom: 1 })
  assert.equal(cache.get('p1'), project)
  assert.equal(cache.get('t6'), branch)
  assert.equal(cache.get(null), undefined)
  assert.equal(cache.get('p2'), undefined)
})

test('keeps recently left canvases when the workspace has many branches', () => {
  const cache = createCanvasPositions()
  const position = { left: 0, top: 40, zoom: 1 }
  for (let i = 1; i <= 64; i++) cache.remember('t' + i, position)
  const recent = { left: 44, top: 200, zoom: .85 }
  cache.remember('t1', recent)
  cache.remember('t65', position)
  assert.equal(cache.get('t1'), recent)
  assert.equal(cache.get('t2'), undefined)
  assert.equal(cache.get('t65'), position)
})

test('merges positions saved by different windows and skips identical writes', () => {
  let raw: string | null = null
  let writes = 0
  const storage = {
    getItem: (key: string) => key === canvasPositionsKey ? raw : null,
    setItem(key: string, value: string) { assert.equal(key, canvasPositionsKey); raw = value; writes++ },
  }
  const first = createCanvasPositions(storage)
  const second = createCanvasPositions(storage)
  const panned = { left: 20, top: 450, zoom: 1.15 }
  const overview = { left: 0, top: 0, zoom: .85 }
  first.remember('mind:p1', panned)
  second.remember('map:p1', overview)
  first.remember('mind:p1', panned)
  assert.equal(writes, 2)
  assert.deepEqual(second.get('mind:p1'), panned)
  const reopened = createCanvasPositions(storage)
  assert.deepEqual(reopened.get('mind:p1'), panned)
  assert.deepEqual(reopened.get('map:p1'), overview)
})

test('drops malformed offsets while keeping valid canvases and tolerates unavailable storage', () => {
  let raw = JSON.stringify([
    null, [2, {}], ['bad'], ['negative', { left: -1, top: 0, zoom: 1 }],
    ['missing', { left: 0, zoom: 1 }], ['negative-top', { left: 0, top: -1, zoom: 1 }],
    ['small', { left: 0, top: 0, zoom: .25 }], ['large', { left: 0, top: 0, zoom: 2 }],
    ['string', { left: 0, top: 0, zoom: '1' }], ['valid', { left: 3, top: 12, zoom: .85 }],
  ])
  const storage = {
    getItem: () => raw,
    setItem() { throw new Error('read only') },
  }
  const cache = createCanvasPositions(storage)
  for (const key of ['bad', 'negative', 'missing', 'negative-top', 'small', 'large', 'string']) {
    assert.equal(cache.get(key), undefined)
  }
  assert.deepEqual(cache.get('valid'), { left: 3, top: 12, zoom: .85 })
  raw = '{'
  assert.equal(createCanvasPositions(storage).get('valid'), undefined)
  cache.remember('local', { left: 3, top: 12, zoom: .85 })
  assert.deepEqual(cache.get('local'), { left: 3, top: 12, zoom: .85 })
})
