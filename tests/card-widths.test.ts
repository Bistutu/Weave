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
  assert.equal(cardTitleHeight('alpha beta gamma delta epsilon', 128, 64), 118)
  assert.equal(cardTitleHeight('alpha beta gamma delta epsilon', 128, 64, 14, 3), 100)
  for (const separator of ['\r\n', '\r', '\n', '\u2028', '\u2029']) {
    assert.equal(cardTitleHeight('甲' + separator + '乙', 176, 64), 82)
  }
})

test('cardTitleHeight ASCII fast path matches Unicode rules and avoids cache thrash across mixed minimum heights', () => {
  // Edge cases: empty, whitespace, repeated spaces, wide ASCII letters, long unbreakable word, CRLF, maxLines=1
  assert.equal(cardTitleHeight('', 128, 62), 62)
  assert.equal(cardTitleHeight('   ', 128, 62), 62)
  assert.equal(cardTitleHeight('alpha    beta   gamma   delta   epsilon', 128, 64), 118)
  assert.equal(cardTitleHeight('alpha beta\r\ngamma delta\n', 128, 64, 14, 3), 100)
  assert.equal(cardTitleHeight('alpha beta gamma delta epsilon', 128, 64, 14, 1), 64)
  assert.equal(cardTitleHeight('SupercalifragilisticexpialidociousTaskTitle', 128, 62, 14, 3), 98)

  // Mixed minimum heights (plain / preview / markers / both) must never thrash the line-count cache.
  const titles = Array.from({ length: 2000 }, (_, i) =>
    `Implement scalable canvas layout pass ${i} with multi-column alignment and wrapping`)
  const minimums = [62, 84, 86, 108]
  // Warm up cache with mixed minimums
  const expected = titles.map((t, i) => cardTitleHeight(t, 204, minimums[i % 4], 14, 3))
  const t0 = performance.now()
  for (let pass = 0; pass < 5; pass++) {
    for (let i = 0; i < titles.length; i++) {
      const h = cardTitleHeight(titles[i], 204, minimums[(i + pass) % 4], 14, 3)
      const delta = minimums[(i + pass) % 4] - minimums[i % 4]
      assert.equal(h, expected[i] + delta)
    }
  }
  const cachedMs = performance.now() - t0
  assert.ok(cachedMs < 40, `expected 10,000 mixed-minimum cached lookups < 40ms, got ${cachedMs.toFixed(2)}ms`)
})
