import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openInkOverlay, releaseInkOverlay, selectInkOverlay } from '../web/src/canvasInkOverlay.ts'
import { appendInkSegments, denseLinkInk, paintDenseInk, reuseZoomInk, zoomInkTransform } from '../web/src/canvasDenseInk.ts'
import { appendInkArrow, clipInkArea, openInkSurface, releaseInkSurface, retainedInkArea, sparseInkArea } from '../web/src/canvasInk.ts'
import type { InkInputs, InkRaster } from '../web/src/canvasInk.ts'
import type { FlowLink, MindScene } from '../web/src/outline.ts'

test('indexes dense ink once per set of links and preserves style, rails and tips', () => {
  const links: Pick<FlowLink, 'style' | 'points'>[] = [
    { style: 'hierarchy', points: [{ x: 10, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 100 }, { x: 90, y: 100 }] },
    { style: 'pending', points: [{ x: 10, y: 60 }, { x: 90, y: 60 }] },
    { style: 'hierarchy', points: [{ x: 10, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 140 }, { x: 90, y: 140 }] },
  ]
  const ink = denseLinkInk(links)
  assert.equal(denseLinkInk(links), ink)
  assert.deepEqual([...ink.keys()], ['hierarchy', 'pending'])
  assert.deepEqual(ink.get('hierarchy'), {
    horizontal: [
      { level: 20, start: 10, end: 40 }, { level: 100, start: 40, end: 85 }, { level: 140, start: 40, end: 85 },
    ],
    vertical: [{ level: 40, start: 20, end: 140 }],
    tips: [{ x: 90, y: 100 }, { x: 90, y: 140 }],
  })
  const next = denseLinkInk([links[1]])
  assert.notEqual(next, ink)
  assert.deepEqual([...next.keys()], ['pending'])
  assert.deepEqual(next.get('pending')?.tips, [{ x: 90, y: 60 }])
})

test('clips the first index without changing line order or the visible stroke geometry', () => {
  const links: Pick<FlowLink, 'style' | 'points'>[] = [
    { style: 'pending', points: [{ x: 10, y: 260 }, { x: 60, y: 260 }] },
    { style: 'resolved', points: [{ x: 10, y: 60 }, { x: 60, y: 60 }] },
    { style: 'pending', points: [{ x: 10, y: 2 }, { x: 30, y: 2 }, { x: 30, y: 47 }, { x: 60, y: 47 }] },
    { style: 'pending', points: [{ x: 10, y: 45 }, { x: 30, y: 45 }, { x: 30, y: 80 }, { x: 60, y: 80 }] },
    { style: 'hierarchy', points: [{ x: 5, y: 20 }, { x: 15, y: 20 }, { x: 15, y: 80 },
      { x: 70, y: 80 }, { x: 70, y: 25 }, { x: 85, y: 25 }] },
  ]
  const view = { x: 20, y: 50, width: 45, height: 50 }
  const initial = denseLinkInk(links, view)
  const full = denseLinkInk(links)
  assert.notEqual(initial, full)
  assert.deepEqual([...initial.keys()], [...full.keys()])
  assert.equal(initial.get('pending')?.tips.length, 2)
  assert.equal(full.get('pending')?.tips.length, 3)
  const strokes = (ink: ReturnType<typeof denseLinkInk>) => [...ink].map(([style, geometry]) => {
    const points: string[] = []
    const path = {
      moveTo(x: number, y: number) { points.push('M' + x + ',' + y) },
      lineTo(x: number, y: number) { points.push('L' + x + ',' + y) },
    }
    appendInkSegments(path, geometry.horizontal, view)
    appendInkSegments(path, geometry.vertical, view, true)
    return [style, points]
  })
  assert.deepEqual(strokes(initial), strokes(full))
  assert.deepEqual(strokes(initial)[0], ['pending', ['M30,80', 'L55,80', 'M30,42', 'L30,80']])
  assert.deepEqual(strokes(initial)[2], ['hierarchy', ['M15,80', 'L70,80']])
  assert.equal(denseLinkInk(links, view), full)
})

test('retains a bounded bitmap on both axes even when full retina margins would exceed the limit', () => {
  const bounds = { width: 2400, height: 18000 }
  const viewport = { left: 20, top: 72, width: 1138, height: 850 }
  const density = 2
  const covers = (view: typeof viewport) => {
    const area = retainedInkArea(view, bounds.width, bounds.height, density)
    assert.ok(area.left <= view.left && area.left + area.width >= view.left + view.width)
    assert.ok(area.top <= view.top && area.top + area.height >= view.top + view.height)
    assert.ok(area.left >= 0 && area.left + area.width <= bounds.width)
    assert.ok(area.top >= 0 && area.top + area.height <= bounds.height)
    assert.ok(area.width > view.width + 200 && area.height > view.height + 200)
    assert.ok(Math.round(area.width*density)*Math.round(area.height*density) <= 10_000_000)
    return area
  }
  const first = covers(viewport)
  assert.deepEqual(covers({ ...viewport, left: 155, top: 220 }), first)
  assert.ok(covers({ ...viewport, top: 1600 }).top > first.top)
  covers({ ...viewport, left: bounds.width - viewport.width, top: bounds.height - viewport.height })
})

test('reuses spare room on the scrolling axis and accounts for fractional backing-store sizes', () => {
  const view = { left: 0, top: 400, width: 1650, height: 1180 }
  const density = 1.9
  const area = retainedInkArea(view, view.width, 5000, density)
  assert.equal(area.left, 0)
  assert.equal(area.width, view.width)
  assert.ok(area.height > view.height + 320 && area.height < view.height + 768)
  const pixels = (height: number) => Math.round(area.width*density)*Math.round(height*density)
  assert.ok(pixels(area.height) <= 10_000_000)
  assert.ok(pixels(area.height + 1) > 10_000_000)
})

test('draws exactly the viewport at its full budget and during rubber-band scrolling', () => {
  const view = { left: 0, top: 0, width: 2000, height: 1250 }
  assert.equal(retainedInkArea(view, 3000, 5000, 2), view)
  const oversized = { ...view, height: 1350 }
  assert.equal(retainedInkArea(oversized, 3000, 5000, 2), oversized)
  const beyondEdge = { left: -8, top: 140, width: 900, height: 670 }
  assert.equal(retainedInkArea(beyondEdge, 2400, 5000, 2), beyondEdge)
  const short = { ...beyondEdge, left: 0, top: 0 }
  assert.equal(retainedInkArea(short, short.width, short.height, 1), short)
})

test('crops sparse connector ink to padded world points and the retained region', () => {
  const ink = [{ points: [{ x: 180, y: 20 }, { x: 208, y: 20 }, { x: 208, y: 120 }, { x: 246, y: 120 }] }]
  const origin = { x: 36, y: 29 }
  const area = { left: 256, top: 100, width: 208, height: 700 }
  assert.deepEqual(sparseInkArea(area, ink, origin, 1.5), { left: 297, top: 100, width: 117, height: 118 })
  assert.equal(sparseInkArea({ ...area, left: 500 }, ink, origin, 1.5), undefined)
  assert.equal(sparseInkArea({ ...area, top: 360 }, ink, origin, 1.5), undefined)
})

test('keeps the retained height while clipping dense ink to the columns at a fractional zoom', () => {
  const area = { left: 0, top: 1200, width: 900, height: 1438 }
  const origin = { x: 50, y: 0 }
  const world = { left: 36, top: 0, right: 270, bottom: 18_000 }
  assert.deepEqual(clipInkArea(area, origin, 1.25, world), {
    left: 87, top: 1200, width: 309, height: 1438,
  })
  assert.equal(clipInkArea({ ...area, left: 396 }, origin, 1.25, world), undefined)
  assert.equal(clipInkArea({ ...area, top: 22_508 }, origin, 1.25, world), undefined)
})

test('reprojects dense ink only within its coverage and usable scale range', () => {
  const raster = { left: 120, top: 300, width: 320, height: 900 }
  const visible = { left: 150, top: 400, width: 340, height: 600 }
  const shift = { x: 10, y: -25 }
  assert.deepEqual(zoomInkTransform(raster, visible, shift, 1.125), { x: 25, y: 12.5, scale: 1.125 })
  assert.equal(zoomInkTransform(raster, { ...visible, left: 143 }, shift, 1.125), undefined)
  assert.equal(zoomInkTransform(raster, { ...visible, top: 307 }, shift, 1.125), undefined)
  assert.equal(zoomInkTransform(raster, { ...visible, width: 380 }, shift, 1.125), undefined)
  assert.equal(zoomInkTransform(raster, { ...visible, height: 940 }, shift, 1.125), undefined)
  assert.equal(zoomInkTransform(raster, visible, shift, .79), undefined)
  assert.equal(zoomInkTransform(raster, visible, shift, 1.26), undefined)
})

test('uses the retained ink only for the same scene and canvas', () => {
  const scene = { columns: [{ left: 36 }, { left: 270 }], height: 1600 } as MindScene
  const canvas = { style: { transform: '' } } as HTMLCanvasElement
  const origin = { x: 20, y: 10 }
  const view = { left: 160, top: 300, width: 210, height: 500 }
  const previous: InkRaster = {
    inputs: [scene, { x: 0, y: 0 }, 1, canvas],
    raster: { left: 100, top: 200, width: 320, height: 1000 },
  }
  const current: InkInputs = [scene, origin, 1.125, canvas]
  assert.equal(reuseZoomInk(previous, [{ ...scene }, origin, 1.125, canvas], view), false)
  assert.equal(reuseZoomInk(previous, [scene, origin, 1.125, undefined], view), false)
  assert.equal(reuseZoomInk(previous, current, { ...view, left: 600 }), false)
  assert.equal(canvas.style.transform, '')
  assert.equal(reuseZoomInk(previous, current, view), true)
  assert.equal(canvas.style.transform, 'translate(32.5px, 35px) scale(1.125)')
})

test('releases both canvas dimensions and its inline geometry once', () => {
  const removed: string[] = []
  const canvas = { width: 1200, height: 980, removeAttribute(name: string) { removed.push(name) } } as HTMLCanvasElement
  releaseInkSurface(canvas)
  releaseInkSurface(canvas)
  assert.deepEqual([canvas.width, canvas.height], [0, 0])
  assert.deepEqual(removed, ['style'])
})

test('activates a bounded overlay and releases its backing store when the cue ends', () => {
  let created = 0
  let attached: HTMLCanvasElement | undefined
  const base = {
    ownerDocument: { createElement() {
      created++
      return {
        width: 2500, height: 2000, style: {}, setAttribute() {}, removeAttribute() {}, getContext: () => null,
        remove() { attached = undefined },
      }
    } },
    after(layer: HTMLCanvasElement) { attached = layer },
  } as unknown as HTMLCanvasElement
  const view = { left: 0, top: 0, width: 1250, height: 1000 }

  releaseInkOverlay()
  assert.equal(selectInkOverlay(base, view, 2, false), undefined)
  assert.equal(created, 0)
  const first = selectInkOverlay(base, view, 2, true)!
  assert.equal(first, attached)
  assert.equal(selectInkOverlay(base, view, 2, true), first)
  assert.equal(created, 1)
  assert.equal(selectInkOverlay(base, { ...view, height: 1001 }, 2, true), undefined)
  assert.deepEqual([attached, first.width, first.height], [undefined, 0, 0])
  const second = selectInkOverlay(base, view, 1, true)!
  assert.notEqual(second, first)
  assert.equal(openInkOverlay(base, view, { x: 0, y: 0 }, 1, 1, true), undefined)
  assert.equal(attached, second)
  assert.equal(openInkOverlay(base, view, { x: 0, y: 0 }, 1, 1, false), undefined)
  assert.deepEqual([attached, second.width, second.height], [undefined, 0, 0])
  releaseInkOverlay(base)
})

test('clears in device pixels and aligns the view with the base world coordinates', () => {
  const calls: (string | number[])[] = []
  const ctx = {
    lineCap: 'butt',
    lineJoin: 'miter',
    resetTransform() { calls.push('reset') },
    clearRect(...position: number[]) { calls.push(position) },
    setTransform(...matrix: number[]) { calls.push(matrix) },
  }
  const canvas = { width: 0, height: 0, style: { transform: 'scale(1.1)' }, getContext: () => ctx } as unknown as HTMLCanvasElement
  const area = { left: 130, top: 52, width: 401, height: 380 }
  const origin = { x: 34, y: 24 }
  const density = 1.5
  const zoom = 1.25

  assert.equal(openInkSurface(canvas, area, origin, zoom, density), ctx)
  assert.deepEqual([canvas.width, canvas.height], [602, 570])
  assert.deepEqual(canvas.style, { left: '130px', top: '52px', width: '401px', height: '380px', transform: '' })
  assert.deepEqual(calls, ['reset', [0, 0, 602, 570], [1.875, 0, 0, 1.875, -144, -42]])
  assert.equal(ctx.lineCap, 'round')
  assert.equal(ctx.lineJoin, 'round')
  assert.equal(openInkSurface({ ...canvas, getContext: () => null } as HTMLCanvasElement, area, origin, zoom, density), undefined)
})

test('paints dense connector segments and arrowheads within the clipped viewport', context => {
  class FakePath2D {
    ops: string[] = []
    moveTo(x: number, y: number) { this.ops.push(`M${x},${y}`) }
    lineTo(x: number, y: number) { this.ops.push(`L${x},${y}`) }
    closePath() { this.ops.push('Z') }
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Path2D')
  Object.defineProperty(globalThis, 'Path2D', { value: FakePath2D, configurable: true })
  context.after(() => {
    if (previous) Object.defineProperty(globalThis, 'Path2D', previous)
    else Reflect.deleteProperty(globalThis, 'Path2D')
  })

  const arrow = new FakePath2D()
  appendInkArrow(arrow as unknown as Path2D, { x: 80, y: 40 })
  assert.deepEqual(arrow.ops, ['M80,40', 'L75,37.4', 'L75,42.6', 'Z'])

  const links: Pick<FlowLink, 'style' | 'points'>[] = [
    { style: 'hierarchy', points: [{ x: 10, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 60 }, { x: 90, y: 60 }] },
    { style: 'pending', points: [{ x: 10, y: 120 }, { x: 240, y: 120 }] },
  ]
  const dashes: number[][] = []
  const painted: { style: string; lines: string[]; tips: string[] }[] = []
  const ctx = { setLineDash(value: number[]) { dashes.push(value) } } as unknown as CanvasRenderingContext2D
  paintDenseInk(ctx, links, { x: 0, y: 0, width: 100, height: 100 }, true, (_ctx, style, lines, tips) => {
    painted.push({ style, lines: (lines as unknown as FakePath2D).ops, tips: (tips as unknown as FakePath2D).ops })
  })
  paintDenseInk(ctx, links, { x: 0, y: 0, width: 100, height: 150 }, false, (_ctx, style, lines, tips) => {
    painted.push({ style, lines: (lines as unknown as FakePath2D).ops, tips: (tips as unknown as FakePath2D).ops })
  })
  assert.deepEqual(dashes, [[], []])
  assert.equal(painted[0].style, 'hierarchy')
  assert.ok(painted[0].tips.includes('M90,60'))
  assert.equal(painted[1].style, 'pending')
  assert.deepEqual(painted[1].tips, [])
  assert.equal(painted[3].style, 'pending')
  assert.deepEqual(painted[3].tips, [])
})

test('canvasDenseInk preserves two-sided left-going links and org-chart vertical links with directional arrowheads', context => {
  class FakePath2D {
    ops: string[] = []
    moveTo(x: number, y: number) { this.ops.push(`M${x},${y}`) }
    lineTo(x: number, y: number) { this.ops.push(`L${x},${y}`) }
    closePath() { this.ops.push('Z') }
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Path2D')
  Object.defineProperty(globalThis, 'Path2D', { value: FakePath2D, configurable: true })
  context.after(() => {
    if (previous) Object.defineProperty(globalThis, 'Path2D', previous)
    else Reflect.deleteProperty(globalThis, 'Path2D')
  })

  const links: Pick<FlowLink, 'style' | 'points'>[] = [
    // Two-sided left-going branch (from right x=260 -> left x=140)
    { style: 'hierarchy', points: [{ x: 260, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 60 }, { x: 140, y: 60 }] },
    // Org-chart vertical link (from top y=120 -> bottom y=210)
    { style: 'hierarchy', points: [{ x: 300, y: 120 }, { x: 300, y: 165 }, { x: 380, y: 165 }, { x: 380, y: 210 }] },
    // Upward vertical link (from bottom y=280 -> top y=230)
    { style: 'resolved', points: [{ x: 420, y: 280 }, { x: 420, y: 230 }] },
  ]

  const ink = denseLinkInk(links)
  const hier = ink.get('hierarchy')!
  // Left-going horizontal segments preserved with 5px tip trim at x=140 -> start=145, end=200
  assert.ok(hier.horizontal.some(s => s.level === 100 && s.start === 200 && s.end === 260))
  assert.ok(hier.horizontal.some(s => s.level === 60 && s.start === 145 && s.end === 200))
  assert.ok(hier.horizontal.some(s => s.level === 165 && s.start === 300 && s.end === 380))
  // Org-chart vertical terminal segment trimmed 5px before arrowhead at y=210 -> end=205
  assert.ok(hier.vertical.some(s => s.level === 380 && s.start === 165 && s.end === 205))
  // Upward terminal segment trimmed 5px below y=230 -> start=235, end=280
  assert.deepEqual(ink.get('resolved')?.vertical, [{ level: 420, start: 235, end: 280 }])

  const painted: { style: string; lines: string[]; tips: string[] }[] = []
  const ctx = { setLineDash() {} } as unknown as CanvasRenderingContext2D
  paintDenseInk(ctx, links, { x: 0, y: 0, width: 500, height: 350 }, false, (_ctx, style, lines, tips) => {
    painted.push({ style, lines: (lines as unknown as FakePath2D).ops, tips: (tips as unknown as FakePath2D).ops })
  })
  const hierTips = painted.find(p => p.style === 'hierarchy')!.tips
  // Left-pointing arrow at (140, 60) opens to the right (x=145)
  assert.ok(hierTips.includes('M140,60') && hierTips.includes('L145,57.4') && hierTips.includes('L145,62.6'))
  // Down-pointing arrow at (380, 210) opens upward (y=205)
  assert.ok(hierTips.includes('M380,210') && hierTips.includes('L377.4,205') && hierTips.includes('L382.6,205'))
  // Up-pointing arrow at (420, 230) opens downward (y=235)
  const resTips = painted.find(p => p.style === 'resolved')!.tips
  assert.ok(resTips.includes('M420,230') && resTips.includes('L417.4,235') && resTips.includes('L422.6,235'))
})
