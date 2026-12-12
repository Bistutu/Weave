import assert from 'node:assert/strict'
import { test } from 'node:test'
import { anchoredScroll, clampCanvasZoom, horizontalCanvasOrigin, wheelZoomDelta } from '../web/src/canvasZoom.ts'

test('keeps the same world point under the anchor as scale and canvas origin change', () => {
  const scroll = { x: 460, y: 780 }
  const anchor = { x: 340, y: 240 }
  const previousOrigin = { x: 68, y: 51 }
  const origin = { x: 0, y: 12 }
  assert.deepEqual(anchoredScroll(scroll, anchor, previousOrigin, origin, 1.25), { x: 575, y: 983.25 })
  const zoomed = anchoredScroll(scroll, anchor, previousOrigin, origin, 1.25)
  assert.deepEqual(anchoredScroll(zoomed, anchor, origin, previousOrigin, .8), scroll)
})

test('normalizes pixel, line and page wheel deltas and preserves fine movement', () => {
  assert.equal(wheelZoomDelta(-16, 0, 720), .04)
  assert.equal(wheelZoomDelta(-1, 1, 720), .04)
  assert.equal(wheelZoomDelta(1, 2, 720), -1.8)
  assert.equal(wheelZoomDelta(-.8, 0, 720), .002)
  assert.equal(clampCanvasZoom(1.005), 1.005)
  assert.equal(clampCanvasZoom(.1), .35)
  assert.equal(clampCanvasZoom(9), 1.6)
})

test('leaves pan room near a snug fit while small diagrams fit without scrolling', () => {
  assert.ok(640 + 2 * horizontalCanvasOrigin(640, 900, 2) <= 900)
  assert.equal(horizontalCanvasOrigin(640, 900, 3), 130)
  assert.equal(horizontalCanvasOrigin(895, 900, 3), 96)
  assert.equal(horizontalCanvasOrigin(910, 900, 3), 96)
  assert.equal(horizontalCanvasOrigin(400, 0, 2), 0)
})
