import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cardTitleHeight, clampCardHeight, clampCardWidth, defaultCardHeight, defaultCardWidth, hasCardPreview } from '../web/src/cardWidths.ts'

test('provides one default width for each card size', () => {
  assert.equal(defaultCardWidth('compact'), 204)
  assert.equal(defaultCardWidth('roomy'), 236)
  assert.equal(defaultCardHeight(13), 61)
  assert.equal(defaultCardHeight(14), 62)
  assert.equal(defaultCardHeight(18), 66)
  assert.equal(defaultCardHeight(8), 58)
})

test('rounds and bounds widths and heights selected with the resize grips', () => {
  assert.equal(clampCardWidth(380.8), 381)
  assert.equal(clampCardWidth(999), 388)
  assert.equal(clampCardWidth(20), 128)
  assert.equal(clampCardHeight(68.4), 68)
  assert.equal(clampCardHeight(20), 54)
  assert.equal(clampCardHeight(400), 120)
  assert.equal(hasCardPreview(undefined), false)
  assert.equal(hasCardPreview({}), false)
  assert.equal(hasCardPreview({ noteSnippet: '要点' }), true)
  assert.equal(hasCardPreview({ imageCount: 2 }), true)
  assert.equal(hasCardPreview({ hasLink: true }), true)
})

test('keeps the one-line height and reserves rows for explicit line breaks', () => {
  assert.equal(cardTitleHeight('任'.repeat(10), 176, 64), 64)
  assert.equal(cardTitleHeight('任'.repeat(10), 176, 64, 18), 86)
  assert.equal(cardTitleHeight('任'.repeat(11), 176, 64), 82)
  assert.equal(cardTitleHeight('约会 📅', 128, 84), 84)
  // Wide ASCII glyphs and word boundaries wrap cleanly without clipping.
  assert.equal(cardTitleHeight('WWWWWWWW WW', 128, 64), 82)
  assert.equal(cardTitleHeight('alpha beta gamma delta epsilon', 128, 64), 100)
  assert.equal(cardTitleHeight('alpha beta gamma delta epsilon', 128, 64, 14, 10), 118)
  for (const separator of ['\r\n', '\r', '\n', '\u2028', '\u2029']) {
    assert.equal(cardTitleHeight('甲' + separator + '乙', 176, 64), 82)
  }
})
