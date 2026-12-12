import { goBackPage, goForwardPage, gotoPage, reloadPage, newCoveredPage, openOptions, openZoomControls, artifact, closeCoveredPage, expect, followDependencyLink, inspectSelected, measureCanvasReveal, openMap, openMind, openTopicActions, openWorkspace, requestJSON, test } from './fixture'
import type { APIRequestContext, Page } from '@playwright/test'
import { frameTiming } from './frame-pacing'
import { workspaceNotice } from '../web/src/workspaceChanges'
import type { Change } from '../web/src/model'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const fitShortcut = mod + '+0'

async function canvasPosition(page: Page) {
  return page.getByTestId('mind-scroll').evaluate(el => ({
    top: el.scrollTop,
    left: el.scrollLeft,
    zoom: new DOMMatrixReadOnly(getComputedStyle(el.querySelector('.mind-plane')!).transform).a,
  }))
}

test('keeps project connectors while other projects change and updates cross-project blockers', async ({ app, page, request }, info) => {
  const external = await requestJSON<Change>(request, app, '/api/tasks', { projectId: 2, status: 'todo', titles: ['确认外部素材'] })
  const prerequisite = external.tasks![0]
  const added = await requestJSON<Change>(request, app, '/api/tasks', {
    projectId: 1, parentId: 2, dependsOn: [prerequisite.id], status: 'todo', titles: ['核对项目素材'],
  })
  const id = added.tasks![0].id
  await openMind(page, app, '?project=1&task=' + id)
  const card = page.locator('[data-task="' + id + '"]')
  await expect(card).toHaveAttribute('data-state', 'blocked')
  const count = (await openWorkspace(page)).locator('.project-item').filter({ hasText: 'GoMusic' }).locator('small')
  const oldCount = Number(await count.textContent())
  const frame = () => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const publish = (change: Change) => page.evaluate(data => {
    const channel = new BroadcastChannel('parallel-workspace')
    channel.postMessage(data)
    channel.close()
  }, workspaceNotice(change))
  await frame()
  const ink = await page.locator('.mind-ink').evaluateHandle(canvas => {
    const context = (canvas as HTMLCanvasElement).getContext('2d')!
    const clear = context.clearRect
    let paints = 0
    context.clearRect = (...args) => { paints++; clear.call(context, ...args) }
    return { count: () => paints, restore: () => { context.clearRect = clear } }
  })
  try {
    await publish(await requestJSON<Change>(request, app, '/api/tasks', { projectId: 2, status: 'todo', titles: ['其他项目待办'] }))
    await expect(count).toHaveText(String(oldCount + 1))
    await frame()
    const unrelated = await ink.evaluate(probe => probe.count())

    const response = await request.patch(app + '/api/tasks/' + prerequisite.id + '/status', {
      headers: { Origin: app }, data: { status: 'done', version: prerequisite.version },
    })
    expect(response.ok()).toBe(true)
    await publish(await response.json() as Change)
    await expect(card).toHaveAttribute('data-state', 'todo')
    await frame()
    const unblocked = await ink.evaluate(probe => probe.count())

    await card.press('d')
    await expect(card).toHaveAttribute('data-state', 'done')
    await frame()
    const completed = await ink.evaluate(probe => probe.count())
    await artifact(info, 'project-connector-paints.json', JSON.stringify({ unrelated, unblocked: unblocked - unrelated,
      completed: completed - unblocked }, null, 2), 'application/json')
    expect(unrelated, 'unrelated project changes leave the project canvas intact').toBe(0)
    expect(unblocked, 'cross-project blockers update without replacing the hierarchy ink').toBe(unrelated)
    expect(completed, 'in-project completion updates the visible structure').toBeGreaterThan(unblocked)
  } finally {
    await ink.evaluate(probe => probe.restore())
    await ink.dispose()
  }
})

test('reuses mounted cards across scroll bands and keeps the focused task', async ({ app, page, request }) => {
  const { projects: [{ id: projectId }] } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects',
    { name: '滚动复评', color: 'blue' })
  const { tasks } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
    projectId, status: 'todo', titles: Array.from({ length: 48 }, (_, i) => '滚动任务 ' + (i + 1)),
  })
  await openMind(page, app, '?project=' + projectId)
  const viewport = page.getByTestId('mind-scroll')
  await viewport.evaluate(view => { view.scrollTop = 96 })
  await expect(viewport).toHaveAttribute('aria-owns', /canvas-t/)
  const scroll = await viewport.evaluate(async (view, ids) => {
    const cards = () => [...view.querySelectorAll<HTMLElement>('.mind-node[data-task]')]
    const pinned = view.querySelector<HTMLElement>('[data-task="' + ids[0] + '"]')!
    const first = pinned.getBoundingClientRect()
    const firstTop = first.top - view.getBoundingClientRect().top + view.scrollTop
    const rowStep = view.querySelector('[data-task="' + ids[1] + '"]')!.getBoundingClientRect().top - first.top
    pinned.focus({ preventScroll: true })
    async function scrollTo(top: number) {
      view.scrollTop = top
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const nodes = cards()
      const elements = new Map(nodes.map(node => [Number(node.dataset.task), node]))
      const expected = ids.filter((_, index) => {
        const y = firstTop + index * rowStep
        return y + first.height > view.scrollTop && y < view.scrollTop + view.clientHeight
      })
      return { elements, covered: expected.every(id => elements.has(id)) }
    }
    const start = await scrollTo(96)
    const within = await scrollTo(184)
    const next = await scrollTo(488)
    const far = await scrollTo(1400)
    return {
      retained: start.elements.size === within.elements.size &&
        [...start.elements].every(([id, node]) => node === within.elements.get(id)),
      reused: [...next.elements].some(([id, node]) => !within.elements.has(id) && [...within.elements.values()].includes(node)),
      covered: start.covered && within.covered && next.covered && far.covered,
      pinned: document.activeElement === pinned && far.elements.get(ids[0]) === pinned,
      logicalOrder: view.getAttribute('aria-owns')?.split(' ').filter(id => /^canvas-t/.test(id))
        .join(' ') === ids.filter(id => far.elements.has(id)).map(id => 'canvas-t' + id).join(' '),
    }
  }, tasks.map(task => task.id))
  expect(scroll).toEqual({ retained: true, reused: true, covered: true, pinned: true, logicalOrder: true })
  await viewport.getByRole('treeitem', { name: '滚动任务 21', exact: true }).click()
  await page.keyboard.press('F2')
  await expect(page.getByRole('textbox', { name: '主题标题' })).toHaveValue('滚动任务 21')
})

async function seedDenseConnections(app: string, request: APIRequestContext) {
  const { projects: [{ id: projectId }] } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects',
    { name: '连线滚动复评', color: 'blue' })
  const { tasks: [{ id: prerequisite }] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks',
    { projectId, status: 'done', titles: ['准备工作'] })
  for (let batch = 0; batch < 3; batch++) await requestJSON(request, app, '/api/tasks', {
    projectId, status: 'todo', dependsOn: [prerequisite],
    titles: Array.from({ length: 100 }, (_, index) => '并行工作 ' + (batch * 100 + index + 1)),
  })
  return { projectId, prerequisite }
}

test('keeps dense connectors aligned while scrolling and repaints beyond the cached region', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 900, height: 670 })
  const { projectId, prerequisite } = await seedDenseConnections(app, request)
  const asset = /\/assets\/canvasDenseInk-[^/]+\.js$/
  let waitingForInk = false
  let releaseInk!: () => void
  const inkGate = new Promise<void>(resolve => { releaseInk = resolve })
  await page.route(asset, async route => {
    waitingForInk = true
    await inkGate
    await route.continue()
  })
  const view = page.getByTestId('mind-scroll')
  let paintedBeforeIndex = false
  let repaintedOnLoad = false
  try {
    await openMap(page, app, '?project=' + projectId)
    expect(waitingForInk).toBe(false)
    const firstScrollPaints = await view.evaluate(async element => {
      const ctx = element.querySelector<HTMLCanvasElement>('.mind-ink')!.getContext('2d')!
      const clear = ctx.clearRect
      let paints = 0
      ctx.clearRect = (...args) => { paints++; clear.apply(ctx, args) }
      try {
        element.scrollTop = 112
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        return paints
      } finally { ctx.clearRect = clear }
    })
    await expect.poll(() => waitingForInk).toBe(true)
    expect(firstScrollPaints).toBe(0)
    await view.evaluate(element => {
      element.scrollTop = 1260
      return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    paintedBeforeIndex = await view.evaluate((element, source) => {
      const ink = element.querySelector<HTMLCanvasElement>('.mind-ink')!
      const raster = ink.getBoundingClientRect()
      const frame = element.getBoundingClientRect()
      const target = [...element.querySelectorAll<HTMLElement>('[data-task]')].find(card => {
        const bounds = card.getBoundingClientRect()
        return Number(card.dataset.task) !== source && bounds.top > frame.top + 118 && bounds.bottom < frame.bottom
      })!.getBoundingClientRect()
      const density = ink.width / raster.width
      const x = Math.floor((target.left - raster.left) * density) - 9
      const y = Math.floor((target.top + target.height / 2 - raster.top) * density) - 3
      return ink.getContext('2d')!.getImageData(x, y, 8, 6).data.some((value, i) => i % 4 === 3 && value > 50)
    }, prerequisite)
    expect(paintedBeforeIndex).toBe(true)
    await view.evaluate(element => {
      const ctx = element.querySelector<HTMLCanvasElement>('.mind-ink')!.getContext('2d')!
      const clear = ctx.clearRect
      ctx.clearRect = (...args) => {
        ctx.clearRect = clear
        element.setAttribute('data-index-repaint', 'true')
        clear.apply(ctx, args)
      }
    })
    const loaded = page.waitForResponse(asset)
    releaseInk()
    await (await loaded).finished()
    await view.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    repaintedOnLoad = await view.getAttribute('data-index-repaint') === 'true'
    expect(repaintedOnLoad).toBe(false)
  } finally { releaseInk() }
  await page.unroute(asset)
  await view.evaluate(element => {
    element.scrollTop = 0
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  const measured = await view.evaluate(async (view, prerequisite) => {
    const ink = view.querySelector<HTMLCanvasElement>('.mind-ink')!
    const ctx = ink.getContext('2d')!
    const clear = ctx.clearRect
    let paints = 0
    ctx.clearRect = (...args) => { paints++; clear.apply(ctx, args) }
    const buffer = document.createElement('canvas')
    buffer.width = 8
    buffer.height = 6
    const pixels = buffer.getContext('2d', { willReadFrequently: true })!
    const hit = (card: HTMLElement) => {
      const marker = card.getBoundingClientRect()
      const raster = ink.getBoundingClientRect()
      const density = ink.width / raster.width
      const x = (marker.left-raster.left)*density - buffer.width - 1
      const y = (marker.top+marker.height/2-raster.top)*density - buffer.height/2
      pixels.clearRect(0, 0, buffer.width, buffer.height)
      pixels.drawImage(ink, x, y, buffer.width, buffer.height, 0, 0, buffer.width, buffer.height)
      return pixels.getImageData(0, 0, buffer.width, buffer.height).data.some((value, i) => i % 4 === 3 && value > 50)
    }
    const visibleTarget = () => {
      const frame = view.getBoundingClientRect()
      return [...view.querySelectorAll<HTMLElement>('.mind-node[data-task]')].find(card => {
        const box = card.getBoundingClientRect()
        return Number(card.dataset.task) !== prerequisite && box.top > frame.top + 118 &&
          box.bottom < frame.bottom && box.left > frame.left + 8
      })!
    }
    async function scrollTo(top: number) {
      view.scrollTop = top
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }
    try {
      const card = visibleTarget()
      const firstInkTop = ink.getBoundingClientRect().top
      const firstCardTop = card.getBoundingClientRect().top
      const rasterWidth = ink.getBoundingClientRect().width
      const viewWidth = view.clientWidth
      const initial = hit(card)
      await scrollTo(112)
      const movedTogether = Math.abs((ink.getBoundingClientRect().top-firstInkTop) -
        (card.getBoundingClientRect().top-firstCardTop)) < .5
      const retained = paints === 0 && hit(card)
      await scrollTo(1260)
      const jumped = view.scrollTop === 1260 && paints > 0 && hit(visibleTarget())
      await scrollTo(0)
      paints = 0
      for (let i = 1; i <= 18; i++) await scrollTo(i * 140)
      const forwardPaints = paints
      const forwardAligned = hit(visibleTarget())
      for (let i = 17; i >= 0; i--) await scrollTo(i * 140)
      const returnAligned = hit(visibleTarget())
      await scrollTo(840)
      const crossed = paints
      for (const top of [760, 840, 760]) await scrollTo(top)
      const shortReversalReusedInk = paints === crossed && hit(visibleTarget())
      return { rasterWidth, viewWidth, initial, movedTogether, retained, jumped, forwardPaints, forwardAligned,
        returnAligned, shortReversalReusedInk }
    } finally { ctx.clearRect = clear }
  }, prerequisite)
  await artifact(info, 'dense-connector-scroll.json', JSON.stringify({ paintedBeforeIndex, repaintedOnLoad, ...measured }, null, 2), 'application/json')
  expect(measured).toMatchObject({
    initial: true, movedTogether: true, retained: true, jumped: true, forwardAligned: true, returnAligned: true,
    shortReversalReusedInk: true,
  })
  expect(measured.rasterWidth).toBeLessThan(measured.viewWidth / 2)
  expect(measured.forwardPaints).toBeGreaterThan(0)
  expect(measured.forwardPaints).toBeLessThan(5)
})

test.describe('retina connector scrolling', () => {
  test.use({ deviceScaleFactor: 2 })

  test('reuses sparse connectors and releases the bitmap when the branch folds', async ({ app, page, request }, info) => {
    await page.setViewportSize({ width: 1100, height: 840 })
    const { projects: [{ id: projectId }] } = await requestJSON<{ projects: { id: number }[] }>(request, app,
      '/api/projects', { name: '出游清单', color: 'blue' })
    const { tasks: [parent, source] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
      projectId, status: 'todo', titles: ['安排路线', '查看天气', ...Array.from({ length: 46 }, (_, i) => '出游待办 ' + (i + 1))],
    })
    const { tasks: [child] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
      projectId, parentId: parent.id, status: 'todo', titles: ['预订车票'],
    })
    await openMind(page, app, '?project=' + projectId)
    const view = page.getByTestId('mind-scroll')
    const ink = view.locator('.mind-ink')
    const branch = view.locator('[data-task="' + parent.id + '"]')
    const destination = view.locator('[data-task="' + child.id + '"]')
    const measure = (tops: number[]) => view.evaluate(async (el, { tops, childId }) => {
      const canvas = el.querySelector<HTMLCanvasElement>('.mind-ink')!
      const context = canvas.getContext('2d')!
      const clear = context.clearRect
      let paints = 0
      let clearedPixels = 0
      context.clearRect = (x, y, width, height) => {
        paints++
        clearedPixels += width * height
        clear.call(context, x, y, width, height)
      }
      const sample = document.createElement('canvas')
      sample.width = 8
      sample.height = 6
      const probe = sample.getContext('2d', { willReadFrequently: true })!
      const hasArrow = () => {
        const child = el.querySelector('[data-task="' + childId + '"]')?.getBoundingClientRect()
        if (!child || !canvas.width) return false
        const area = canvas.getBoundingClientRect()
        const density = canvas.width / area.width
        probe.clearRect(0, 0, 8, 6)
        probe.drawImage(canvas, (child.left - area.left)*density - 9, (child.top + child.height/2 - area.top)*density - 3,
          8, 6, 0, 0, 8, 6)
        return probe.getImageData(0, 0, 8, 6).data.some((value, i) => i % 4 === 3 && value > 50)
      }
      try {
        const initialArrow = hasArrow()
        for (const top of tops) {
          el.scrollTop = top
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        }
        return { paints, clearedPixels, initialArrow, finalArrow: hasArrow(), bitmapPixels: canvas.width*canvas.height,
          scrollTop: el.scrollTop }
      } finally { context.clearRect = clear }
    }, { tops, childId: child.id })

    const sparse = await measure([14, 28, 42, 56, 70, 84])
    const offscreen = await measure([1700, 1780])
    const returned = await measure([0])
    await branch.click()
    await page.keyboard.press('Space')
    await expect(branch).toHaveAttribute('aria-expanded', 'false')
    await expect(destination).toHaveCount(0)
    const flat = await measure([140, 280, 420, 560, 700, 840])

    await view.evaluate(el => el.scrollTo(0, 0))
    const weather = view.locator('[data-task="' + source.id + '"]')
    const start = (await weather.boundingBox())!
    const area = (await view.boundingBox())!
    await page.mouse.move(start.x + start.width/2, start.y + start.height/2)
    await page.mouse.down()
    await page.mouse.move(area.x + area.width*.85, area.y + area.height*.6, { steps: 8 })
    await expect(view).toHaveAttribute('data-drag-preview', 'free')
    await expect.poll(() => ink.evaluate((canvas: HTMLCanvasElement) => canvas.width * canvas.height)).toBeGreaterThan(0)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(view).not.toHaveAttribute('data-drag-preview')
    const afterDrag = await measure([0])

    await branch.click()
    await page.keyboard.press('ArrowRight')
    await expect(destination).toBeInViewport()
    const reopened = await measure([0])
    await artifact(info, 'sparse-and-flat-ink.json', JSON.stringify({ sparse, offscreen, returned, flat, afterDrag, reopened }, null, 2),
      'application/json')
    expect(sparse).toMatchObject({ paints: 0, clearedPixels: 0, initialArrow: true, finalArrow: true, scrollTop: 84 })
    expect(sparse.bitmapPixels).toBeLessThan(50_000)
    expect(offscreen).toMatchObject({ paints: 0, bitmapPixels: 0, scrollTop: 1780 })
    expect(returned.finalArrow).toBe(true)
    expect(flat).toMatchObject({ paints: 0, clearedPixels: 0, bitmapPixels: 0, scrollTop: 840 })
    expect(afterDrag.bitmapPixels).toBe(0)
    expect(reopened.finalArrow).toBe(true)
    await artifact(info, 'reopened-connector.png', await view.screenshot({ scale: 'css' }), 'image/png')
  })

  test('keeps the connector bitmap within budget and reuses it during a long pan', async ({ app, page, request }, info) => {
    await page.setViewportSize({ width: 1650, height: 1180 })
    const { projectId } = await seedDenseConnections(app, request)
    await openMap(page, app, '?project=' + projectId)
    const stats = await page.getByTestId('mind-scroll').evaluate(async view => {
      const ink = view.querySelector<HTMLCanvasElement>('.mind-ink')!
      const context = ink.getContext('2d')!
      const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      view.scrollTo(0, 0)
      await settle()
      const { clientWidth: width, clientHeight: height, scrollWidth, scrollHeight } = view
      const wantedPixels = Math.min(width+768, scrollWidth)*Math.min(height+768, scrollHeight)*devicePixelRatio**2
      let largest = 0
      let clears = 0
      let pixels = 0
      let covered = true
      const original = context.clearRect
      context.clearRect = (x, y, w, h) => {
        clears++
        pixels += w*h
        largest = Math.max(largest, w*h)
        original.call(context, x, y, w, h)
      }
      try {
        for (let i = 1; i <= 12; i++) {
          view.scrollTo(0, i*140)
          await settle()
          const top = parseFloat(ink.style.top)
          covered &&= top <= view.scrollTop && top + parseFloat(ink.style.height) >= view.scrollTop+height
        }
      } finally { context.clearRect = original }
      return { width, height, density: devicePixelRatio, wantedPixels, largest, clears, pixels, covered, top: view.scrollTop }
    })
    await artifact(info, 'retina-connector-scroll.json', JSON.stringify(stats, null, 2) + '\n', 'application/json')
    expect(stats.density).toBe(2)
    expect(stats.wantedPixels).toBeGreaterThan(10_000_000)
    expect(stats.largest).toBeLessThanOrEqual(10_000_000)
    expect(stats.top).toBe(1680)
    expect(stats.covered).toBe(true)
    expect(stats.clears).toBeGreaterThan(0)
    expect(stats.clears).toBeLessThan(7)
    expect(stats.pixels).toBeLessThan(12*stats.width*stats.height*stats.density**2)
  })
})

test('shows a static dense branch without loading drag code when opening the minimap', async ({ app, page, request }) => {
  await page.setViewportSize({ width: 900, height: 670 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const pointerScripts: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (/\/canvasDrop-[^/]+\.js$/.test(path)) pointerScripts.push(path)
  })
  const { projectId, prerequisite } = await seedDenseConnections(app, request)
  await openMap(page, app, '?project=' + projectId)
  const view = page.getByTestId('mind-scroll')
  const source = view.locator(`[data-task="${prerequisite}"]`)
  await source.hover()
  await expect(source).toHaveAttribute('data-in-flow', 'true')
  await expect(view).toHaveAttribute('data-pulsing', 'false')
  await view.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const options = await openOptions(page)
  await options.getByRole('button', { name: '小地图', exact: true }).click()
  await expect(page.getByRole('group', { name: '小地图导航' })).toBeFocused()
  expect(pointerScripts).toEqual([])
})

test('keeps dense static ink while the traced branch pulses', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 900, height: 670 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.clock.install()
  const { projectId, prerequisite } = await seedDenseConnections(app, request)
  await openMap(page, app, '?project=' + projectId)
  const view = page.getByTestId('mind-scroll')
  const source = view.locator(`[data-task="${prerequisite}"]`)
  const card = (await source.boundingBox())!
  const overlay = view.locator('.mind-ink-overlay')
  await expect(overlay).toHaveCount(0)
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
  await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2)
  await expect(view).toHaveAttribute('data-pulsing', 'false')
  await page.clock.runFor(624)
  await expect(view).toHaveAttribute('data-pulsing', 'true')
  await page.clock.runFor(64)

  const instrument = await view.evaluateHandle(el => {
    const base = el.querySelector<HTMLCanvasElement>('.mind-ink')!
    const ctx = base.getContext('2d')!
    const clear = ctx.clearRect
    let basePaints = 0
    ctx.clearRect = (...args) => { basePaints++; clear.apply(ctx, args) }
    const overlay = () => el.querySelector<HTMLCanvasElement>('.mind-ink-overlay')
    return {
      read() {
        const canvas = overlay()
        return { basePaints, overlayPixels: canvas ? canvas.width * canvas.height : 0 }
      },
      restore() { ctx.clearRect = clear },
    }
  })
  await page.clock.runFor(240)
  await expect(view).toHaveAttribute('data-pulsing', 'true')
  await expect(view.getByRole('treeitem', { name: '并行工作 1', exact: true })).toHaveAttribute('data-in-flow', 'true')
  const counts = await instrument.evaluate(probe => probe.read())
  await instrument.evaluate(probe => probe.restore())
  await instrument.dispose()
  await artifact(info, 'dense-pulse-paints.json', JSON.stringify(counts, null, 2), 'application/json')
  await artifact(info, 'dense-pulse.png', await view.screenshot({ scale: 'css' }), 'image/png')
  expect(counts.basePaints).toBeLessThanOrEqual(1)
  expect(counts.overlayPixels).toBeGreaterThan(0)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.runFor(32)
  await expect(view).toHaveAttribute('data-pulsing', 'false')
  await expect(source).toHaveAttribute('data-in-flow', 'true')
  await expect(overlay).toBeVisible()
  const layer = await overlay.evaluateHandle(node => node as HTMLCanvasElement)
  await page.mouse.move(2, 2)
  await page.clock.runFor(32)
  await expect(overlay).toHaveCount(0)
  expect(await layer.evaluate(canvas => [canvas.width, canvas.height, canvas.isConnected])).toEqual([0, 0, false])
  await layer.dispose()
  await page.clock.resume()
})

test('moves the dense drag cue without redrawing static ink and clears it on cancel', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 900, height: 670 })
  await page.clock.install()
  const { projectId, prerequisite } = await seedDenseConnections(app, request)
  await openMap(page, app, '?project=' + projectId)
  const view = page.getByTestId('mind-scroll')
  const source = view.locator(`[data-task="${prerequisite}"]`)
  await expect(source).toHaveAttribute('draggable', 'true')
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
  const drag = await view.evaluateHandle((el, id) => {
    const source = el.querySelector<HTMLElement>(`[data-task="${id}"]`)!
    const native = new DataTransfer()
    const viewport = el.getBoundingClientRect()
    const base = el.querySelector<HTMLCanvasElement>('.mind-ink')!
    const ctx = base.getContext('2d')!
    const clear = ctx.clearRect
    let basePaints = 0
    ctx.clearRect = (...args) => { basePaints++; clear.apply(ctx, args) }
    const positions = [.23, .4, .57, .7].map(ratio => ({
      x: Math.round(viewport.left + viewport.width * .86), y: Math.round(viewport.top + viewport.height * ratio),
    }))
    const overlay = () => el.querySelector<HTMLCanvasElement>('.mind-ink-overlay')
    const sample = document.createElement('canvas')
    sample.width = sample.height = 1
    const probe = sample.getContext('2d', { willReadFrequently: true })!
    const send = (target: Element, type: string, point = positions[0]) => target.dispatchEvent(new DragEvent(type, {
      bubbles: true, cancelable: true, dataTransfer: native, clientX: point.x, clientY: point.y,
    }))
    return {
      start() { send(source, 'dragstart') },
      move(index: number) { send(el, 'dragover', positions[index]) },
      pan() { el.scrollTop = 130; el.dispatchEvent(new Event('scroll')) },
      cancel() { send(source, 'dragend') },
      count: () => basePaints,
      pixel(index: number) {
        const canvas = overlay() ?? base
        if (!canvas.width) return 0
        const rect = canvas.getBoundingClientRect()
        const { x, y } = positions[index]
        const dpr = canvas.width / rect.width
        probe.clearRect(0, 0, 1, 1)
        probe.drawImage(canvas, Math.floor((x - rect.x) * dpr), Math.floor((y - rect.y) * dpr), 1, 1, 0, 0, 1, 1)
        return probe.getImageData(0, 0, 1, 1).data[3]
      },
      restore() { ctx.clearRect = clear },
    }
  }, prerequisite)
  await drag.evaluate(gesture => gesture.start())
  await expect(source).toHaveClass(/being-dragged/)
  await drag.evaluate(gesture => gesture.move(0))
  await expect(view).toHaveAttribute('data-drag-preview', 'free')
  await expect.poll(async () => {
    await page.clock.runFor(16)
    return drag.evaluate(gesture => gesture.pixel(0))
  }).toBeGreaterThan(180)
  const before = await drag.evaluate(gesture => gesture.count())
  const firstVisible = await drag.evaluate(gesture => gesture.pixel(0))
  for (let index = 1; index < 4; index++) {
    await drag.evaluate((gesture, point) => gesture.move(point), index)
    await page.clock.runFor(32)
  }
  await drag.evaluate(gesture => gesture.pan())
  await page.clock.runFor(32)
  const observed = await drag.evaluate(gesture => ({
    basePaints: gesture.count(), previousMarker: gesture.pixel(0), latestMarker: gesture.pixel(3),
  }))
  await artifact(info, 'dense-drag-paints.json', JSON.stringify({ firstVisible, ...observed, basePaints: observed.basePaints - before }, null, 2), 'application/json')
  await artifact(info, 'dense-drag-preview.png', await view.screenshot({ scale: 'css' }), 'image/png')
  expect(firstVisible).toBeGreaterThan(180)
  expect(observed.latestMarker).toBeGreaterThan(180)
  expect(observed.previousMarker).toBe(0)
  expect(observed.basePaints - before).toBeLessThanOrEqual(1)
  const overlay = view.locator('.mind-ink-overlay')
  const layer = await overlay.evaluateHandle(node => node as HTMLCanvasElement)
  await drag.evaluate(gesture => { gesture.cancel(); gesture.restore() })
  await drag.dispose()
  await page.clock.runFor(32)
  await expect(view).not.toHaveAttribute('data-drag-preview')
  await expect(overlay).toHaveCount(0)
  expect(await layer.evaluate(canvas => [canvas.width, canvas.height, canvas.isConnected])).toEqual([0, 0, false])
  await layer.dispose()
  await page.clock.resume()
})

test('opens the minimap on demand and pans the canvas by drag and keyboard', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 900, height: 680 })
  await requestJSON(request, app, '/api/tasks', {
    projectId: 1, status: 'todo', titles: Array.from({ length: 36 }, (_, i) => '定位任务 ' + (i + 1)),
  })
  await openMind(page, app, '?project=1')
  const view = page.getByTestId('mind-scroll')
  const panel = page.getByRole('region', { name: '小地图', exact: true })
  await expect(panel).toHaveCount(0)
  const options = await openOptions(page)
  const showMinimap = options.getByRole('button', { name: '小地图', exact: true })
  const loaded = () => page.evaluate(() => performance.getEntriesByType('resource')
    .some(entry => /\/CanvasOverview-[^/]+\.js$/.test(entry.name)))
  expect(await loaded()).toBe(false)
  await showMinimap.hover()
  await expect.poll(loaded).toBe(true)
  await expect(panel).toHaveCount(0)
  await showMinimap.click()
  const surface = panel.getByRole('group', { name: '小地图导航' })
  await expect(surface).toBeFocused()
  await expect(options).toHaveCount(0)
  await expect(panel.getByRole('button')).toHaveCount(0)
  await expect(panel).toHaveCSS('transform', 'none')
  const track = (await surface.boundingBox())!
  const bounds = (await view.boundingBox())!
  expect(track.x).toBeLessThan(bounds.x + 35)
  expect(track.y + track.height).toBeGreaterThan(bounds.y + bounds.height - 30)

  const target = await view.evaluate(el => {
    const view = el.getBoundingClientRect()
    const box = [...el.querySelectorAll('[data-task][aria-label^="定位任务"]')]
      .map(card => card.getBoundingClientRect())
      .filter(card => card.bottom < view.bottom).at(-1)!
    return { x: box.x - view.x + box.width / 2, y: box.y - view.y + box.height / 2,
      expectedTop: box.y - view.y + box.height / 2 - el.clientHeight / 2,
      width: el.scrollWidth, height: el.scrollHeight }
  })
  expect(target.expectedTop).toBeGreaterThan(60)
  const before = await canvasPosition(page)
  expect(before.top).toBe(0)
  await page.mouse.click(track.x + target.x / target.width * track.width, track.y + target.y / target.height * track.height)
  await expect.poll(async () => (await canvasPosition(page)).top, { message: 'clicking a miniature card centers it' })
    .toBeCloseTo(target.expectedTop, -1)
  expect((await canvasPosition(page)).zoom).toBe(before.zoom)

  const outline = (await panel.locator('.overview-viewport').boundingBox())!
  await page.mouse.move(outline.x + outline.width / 2, outline.y + outline.height / 2)
  await page.mouse.down()
  await page.mouse.move(track.x + track.width / 2, track.y + track.height * .77, { steps: 8 })
  await page.mouse.up()
  await expect.poll(async () => (await canvasPosition(page)).top).toBeGreaterThan(900)
  const position = await canvasPosition(page)
  await surface.press('ArrowUp')
  await expect.poll(async () => (await canvasPosition(page)).top).toBeLessThan(position.top - 200)
  await artifact(info, 'canvas-minimap.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
  const hideMinimap = (await openOptions(page)).getByRole('button', { name: '小地图', exact: true })
  await expect(hideMinimap).toHaveAttribute('aria-pressed', 'true')
  await hideMinimap.click()
  await expect(panel).toHaveCount(0)
  await expect(view).toBeFocused()
  expect((await canvasPosition(page)).top).toBeGreaterThan(0)
  await (await openOptions(page)).getByRole('button', { name: '小地图', exact: true }).click()
  await expect(surface).toBeFocused()
  await surface.press('Escape')
  await expect(panel).toHaveCount(0)
  await reloadPage(page)
  await expect(view).toHaveAttribute('data-ready', 'true')
  await expect(panel).toHaveCount(0)
})

test('opens the minimap with M in the canvas without intercepting title editing', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const view = page.getByTestId('mind-scroll')
  const panel = page.getByRole('region', { name: '小地图', exact: true })
  const surface = panel.getByRole('group', { name: '小地图导航' })
  await view.focus()
  await page.keyboard.press('m')
  await expect(surface).toBeFocused()
  await page.keyboard.press('m')
  await expect(panel).toHaveCount(0)
  await expect(view).toBeFocused()
  const card = page.locator('[data-task="2"]')
  await card.focus()
  await page.keyboard.press('F2')
  const editor = page.getByRole('textbox', { name: '主题标题' })
  await editor.fill('map')
  await editor.press('End')
  await editor.press('m')
  await expect(editor).toHaveValue('mapm')
  await expect(panel).toHaveCount(0)
  await editor.press('Escape')
})

test('jumps to short projects on either side of a dense minimap section', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 900, height: 680 })
  for (let batch = 0; batch < 3; batch++) {
    await requestJSON(request, app, '/api/tasks', {
      projectId: 2, status: 'todo', titles: Array.from({ length: 200 }, (_, i) => '歌单整理 ' + (batch * 200 + i + 1)),
    })
  }
  await openMind(page, app)
  const view = page.getByTestId('mind-scroll')
  await (await openOptions(page)).getByRole('button', { name: '小地图', exact: true }).click()
  const panel = page.getByRole('region', { name: '小地图', exact: true })
  const ink = panel.locator('canvas')
  await expect(panel.getByRole('group', { name: '小地图导航' })).toBeFocused()
  await expect(panel).toHaveCSS('transform', 'none')
  await artifact(info, 'uneven-minimap.png', await panel.screenshot({ animations: 'disabled' }), 'image/png')

  async function jump(color: 'violet' | 'amber') {
    const box = (await ink.boundingBox())!
    const visible = await ink.evaluate((el: HTMLCanvasElement, color) => {
      const { width, height } = el
      const buffer = document.createElement('canvas')
      Object.assign(buffer, { width, height })
      const context = buffer.getContext('2d', { willReadFrequently: true })!
      context.drawImage(el, 0, 0)
      const pixels = context.getImageData(0, 0, width, height).data
      let best = { x: 0, y: 0, size: 0 }
      for (let x = 0; x < width; x++) {
        const rows: number[] = []
        for (let y = 0; y < height; y++) {
          const i = (y * width + x) * 4
          const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2]
          if (pixels[i + 3] > 32 && (color === 'violet' ? b > r + 20 && r > g + 10 : r > g + 30 && g > b + 27)) rows.push(y)
        }
        if (rows.length / height > best.size) {
          best = { x: (x + .5) / width, y: (rows[Math.floor(rows.length / 2)] + .5) / height, size: rows.length / height }
        }
      }
      return best
    }, color)
    expect(visible.size * box.height, 'short project remains visible and clickable').toBeGreaterThan(1.5)
    await page.mouse.click(box.x + box.width * visible.x, box.y + box.height * visible.y)
  }

  const initialZoom = (await canvasPosition(page)).zoom
  await jump('amber')
  await expect(view.locator('[data-task="9"]')).toBeInViewport()
  await expect(view.locator('[data-task="1"]')).toHaveCount(0)
  await page.setViewportSize({ width: 550, height: 680 })
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await jump('violet')
  await expect(view.locator('[data-task="1"]')).toBeInViewport()
  await artifact(info, 'compact-uneven-minimap.png', await panel.screenshot({ animations: 'disabled' }), 'image/png')
  const thumb = (await panel.locator('.overview-viewport').boundingBox())!
  const track = (await ink.boundingBox())!
  const x = thumb.x + thumb.width / 2
  await page.mouse.move(x, thumb.y + thumb.height / 2)
  await page.mouse.down()
  await page.mouse.move(x, track.y + track.height * .7, { steps: 6 })
  await page.mouse.up()
  await expect.poll(() => view.evaluate(el => el.scrollTop / el.scrollHeight)).toBeGreaterThan(.6)
  expect((await canvasPosition(page)).zoom).toBe(initialZoom)
})

test('keeps the minimap grip anchored across uneven project bands', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 900, height: 680 })
  await page.clock.install()
  for (let batch = 0; batch < 25; batch++) {
    await requestJSON(request, app, '/api/tasks', {
      projectId: 2, status: 'todo', titles: Array.from({ length: 200 }, (_, i) => '旅行待办 ' + (batch * 200 + i + 1)),
    })
  }
  await openMind(page, app)
  const view = page.getByTestId('mind-scroll')
  await view.focus()
  await page.keyboard.press('m')
  const surface = page.getByRole('group', { name: '小地图导航' })
  const marker = surface.locator('.overview-viewport')
  await expect(surface).toBeFocused()
  const track = (await surface.boundingBox())!
  const scrollTop = () => view.evaluate(el => el.scrollTop)

  // Clicking the displayed edge of a minimum-height marker is a grab at the current position.
  const rest = await view.evaluate(el => {
    el.scrollTop = Math.round(el.scrollHeight * .39)
    return el.scrollTop
  })
  await expect.poll(async () => (await marker.boundingBox())!.y - track.y).toBeGreaterThan(24)
  const small = (await marker.boundingBox())!
  await page.mouse.click(small.x + small.width / 2, small.y + small.height - 1)
  const afterClick = await scrollTop()
  await view.evaluate(el => el.scrollTo(0, 0))
  await expect.poll(async () => (await marker.boundingBox())!.y - track.y).toBeLessThan(1)

  const thumb = (await marker.boundingBox())!
  const grabFraction = .82
  const grip = { x: thumb.x + thumb.width / 2, y: thumb.y + grabFraction * thumb.height }
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
  const measurements = await surface.evaluateHandle(el => {
    const read = el.getBoundingClientRect
    let reads = 0
    el.getBoundingClientRect = () => { reads++; return read.call(el) }
    return { count: () => reads, reset: () => { reads = 0 }, restore: () => { el.getBoundingClientRect = read } }
  })
  await page.mouse.move(grip.x, grip.y)
  await page.mouse.down()
  await measurements.evaluate(g => g.reset())

  const frames: { pointer: number; scroll: number; error: number; reads: number }[] = []
  for (const fraction of [.25, .5, .78]) {
    const pointer = track.y + track.height * fraction
    const previous = (await marker.boundingBox())!.y
    await page.mouse.move(grip.x, pointer, { steps: 18 })
    const reads = await measurements.evaluate(g => g.count())
    await measurements.evaluate(g => g.reset())
    await page.clock.runFor(64)
    await expect.poll(async () => {
      await page.clock.runFor(32)
      return (await marker.boundingBox())!.y
    }).not.toBe(previous)
    const rect = (await marker.boundingBox())!
    frames.push({ pointer, scroll: await scrollTop(), reads, error: Math.abs(rect.y + rect.height * grabFraction - pointer) })
    await measurements.evaluate(g => g.reset())
  }
  const beforeRelease = await scrollTop()
  await page.mouse.up()
  await page.clock.runFor(64)
  const afterRelease = await scrollTop()
  await measurements.evaluate(g => g.restore())
  await measurements.dispose()
  await page.clock.resume()
  await artifact(info, 'minimap-grip.json', JSON.stringify({ rest, afterClick, frames, beforeRelease, afterRelease }, null, 2), 'application/json')
  expect(afterClick).toBe(rest)
  expect(frames.map(frame => frame.reads)).toEqual([0, 0, 0])
  expect(frames.every(frame => frame.error < 1)).toBe(true)
  expect(frames[2].scroll).toBeGreaterThan(frames[1].scroll)
  expect(afterRelease).toBe(beforeRelease)
  await artifact(info, 'minimap-grip.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
})

test('shows branch and completed-column controls on a resting canvas', async ({ app, page, request }, info) => {
  await requestJSON(request, app, '/api/tasks', { projectId: 1, status: 'done', titles: ['已完成验证'] })
  await openMind(page, app, '?project=1')
  await page.mouse.move(1, 85)
  const branch = page.getByRole('button', { name: '折叠 实现浏览器翻译入口' })
  const completed = page.getByRole('button', { name: '收起同级 2 项已完成' })
  await expect(branch).toBeVisible()
  await expect(completed).toBeVisible()
  await artifact(info, 'fold-controls.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  await completed.click()
  const summary = page.getByRole('treeitem', { name: '展开 2 项已完成' })
  await expect(summary).toBeFocused()
  await expect(page.locator('[data-task="2"]')).toBeVisible()
  await summary.click()
  await expect(completed).toBeVisible()
})

test('stacks completed siblings without folding an adjacent branch at the same depth', async ({ app, page, request }, info) => {
  const { projects: [project] } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects', {
    name: '旅行准备', color: 'blue',
  })
  const { tasks: [outbound, returnTrip] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
    projectId: project.id, status: 'todo', titles: ['去程', '回程'],
  })
  await requestJSON(request, app, '/api/tasks', {
    projectId: project.id, parentId: outbound.id, status: 'done', titles: ['买好去程车票', '确认去程座位'],
  })
  await requestJSON(request, app, '/api/tasks', {
    projectId: project.id, parentId: outbound.id, status: 'todo', titles: ['核对发车站'],
  })
  await requestJSON(request, app, '/api/tasks', {
    projectId: project.id, parentId: returnTrip.id, status: 'done', titles: ['买好回程车票', '确认回程座位'],
  })
  await openMind(page, app, '?project=' + project.id)
  const outboundCard = page.getByRole('treeitem', { name: '买好去程车票', exact: true })
  const returnCard = page.getByRole('treeitem', { name: '买好回程车票', exact: true })
  const fold = page.getByRole('button', { name: '收起同级 2 项已完成' })
  await expect(fold).toHaveCount(2)
  await page.locator('.mind-mark').filter({ has: outboundCard }).getByRole('button', { name: '收起同级 2 项已完成' }).click()
  const stack = page.getByRole('treeitem', { name: '展开 2 项已完成' })
  await expect(stack).toBeFocused()
  await expect(outboundCard).toHaveCount(0)
  await expect(returnCard).toBeVisible()
  await expect(page.getByRole('treeitem', { name: '核对发车站', exact: true })).toBeVisible()
  await artifact(info, 'completed-sibling-stack.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  await stack.press('Enter')
  await expect(outboundCard).toBeFocused()
  await expect(fold).toHaveCount(2)

  await page.locator('.mind-mark').filter({ has: outboundCard }).getByRole('button', { name: '收起同级 2 项已完成' }).click()
  const followUp = page.getByRole('treeitem', { name: '核对发车站', exact: true })
  await followUp.press('d')
  const updated = page.getByRole('treeitem', { name: '展开 3 项已完成' })
  await expect(updated).toBeFocused()
  await expect(returnCard).toBeVisible()
  await updated.press('Enter')
  await expect(outboundCard).toBeFocused()
  await expect(followUp).toHaveAttribute('data-state', 'done')

  await followUp.press('d')
  await expect(followUp).toHaveAttribute('data-state', 'todo')
  await page.locator('.mind-mark').filter({ has: outboundCard }).getByRole('button', { name: '收起同级 2 项已完成' }).click()
  await followUp.click()
  await inspectSelected(page)
  const details = page.getByRole('complementary', { name: '任务详情' })
  await details.getByLabel('更新状态').selectOption('done')
  await expect(details).toHaveAttribute('data-state', 'done')
  await expect(details.getByRole('heading', { name: '核对发车站', exact: true })).toBeVisible()
  await expect(updated).toHaveAttribute('aria-selected', 'true')
  await expect(followUp).toHaveCount(0)
})

async function seedTailBranch(app: string, request: APIRequestContext) {
  for (let batch = 0; batch < 2; batch++) {
    await requestJSON(request, app, '/api/tasks', { projectId: 1, status: 'todo',
      titles: Array.from({ length: 140 }, (_, i) => '规划 ' + (batch * 140 + i + 1)) })
  }
  const { tasks: [parent, next] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks',
    { projectId: 1, status: 'todo', titles: ['末尾分支', '分支之后的事项'] })
  await requestJSON(request, app, '/api/tasks', { projectId: 1, parentId: parent.id, status: 'todo',
    titles: Array.from({ length: 6 }, (_, i) => '末尾子任务 ' + (i + 1)) })
  return { parent, next }
}

test('animates a fold near the bottom of a large outline and settles once', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 960, height: 660 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const { parent, next } = await seedTailBranch(app, request)
  await openMind(page, app, '?project=1')
  const view = page.getByTestId('mind-scroll')
  const card = view.locator(`[data-task="${parent.id}"]`)
  await view.evaluate(el => el.scrollTo(0, el.scrollHeight))
  await expect(card).toBeInViewport()
  await card.click()
  await page.mouse.move(1, 1)
  await expect(view).toHaveAttribute('data-pulsing', 'false')
  const sampled = await view.evaluate(async (el, { parent, next }) => {
    const node = el.querySelector<HTMLElement>(`[data-task="${parent.id}"]`)!
    const point = () => ({ top: el.scrollTop,
      anchor: node.getBoundingClientRect().top,
      following: el.querySelector(`[data-task="${next.id}"]`)?.getBoundingClientRect().top ?? null,
      moving: (el as HTMLElement).dataset.moving === 'true',
      ghosts: el.querySelectorAll('.mind-ghost').length })
    function sampleFrames(count: number) {
      return new Promise<(ReturnType<typeof point> & { time: number })[]>(resolve => {
        const samples: (ReturnType<typeof point> & { time: number })[] = []
        const capture = (time: number) => {
          samples.push({ time, ...point() })
          if (samples.length === count) resolve(samples)
          else requestAnimationFrame(capture)
        }
        requestAnimationFrame(capture)
      })
    }
    const idle = await sampleFrames(24)
    const before = point()
    const pressedAt = performance.now()
    node.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: ' ' }))
    return { idle, before, pressedAt, frames: await sampleFrames(52) }
  }, { parent, next })
  const animated = sampled.frames.filter(frame => frame.moving && frame.ghosts)
  const intervals = (frames: typeof sampled.frames) => frames.slice(1).map((frame, i) => frame.time - frames[i].time)
  const anchorDrift = Math.max(...sampled.frames.map(frame => Math.abs(frame.anchor - sampled.before.anchor)))
  await artifact(info, 'fold-tail-frames.json', JSON.stringify({ ...sampled, anchorDrift,
    pacing: { idle: frameTiming(intervals(sampled.idle)), folding: animated.length > 1 ? frameTiming(intervals(animated)) : null },
  }, null, 2), 'application/json')
  await expect(card).toHaveAttribute('aria-expanded', 'false')
  await expect(card).toBeFocused()
  expect(animated.length, 'visible motion is present in a large outline').toBeGreaterThan(4)
  expect(anchorDrift, 'the selected card stays in place throughout the fold').toBeLessThan(1)
  expect(sampled.frames.every(frame => frame.top === sampled.before.top), 'folding does not move the viewport').toBe(true)
  const settled = sampled.frames.slice(-8)
  expect(settled.every(frame => !frame.moving && frame.ghosts === 0)).toBe(true)
})

test('holds the viewport through a bottom fold and a missed frame, then releases it after panning back', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 960, height: 660 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.clock.install()
  const { parent, next } = await seedTailBranch(app, request)
  await openMind(page, app, '?project=1')
  const view = page.getByTestId('mind-scroll')
  const card = view.locator(`[data-task="${parent.id}"]`)
  await view.evaluate(el => el.scrollTo(0, el.scrollHeight))
  await expect(card).toBeInViewport()
  await card.click()
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
  await artifact(info, 'tail-before.png', await view.screenshot({ animations: 'disabled' }), 'image/png')
  const trace = await view.evaluateHandle((el, { parent, next }) => {
    const card = el.querySelector(`[data-task="${parent.id}"]`)!
    const following = el.querySelector(`[data-task="${next.id}"]`)!
    const snapshot = () => ({
      top: el.scrollTop, height: el.scrollHeight, y: card.getBoundingClientRect().top,
      following: following.getBoundingClientRect().top,
      ghosts: el.querySelectorAll('.mind-ghost').length,
    })
    const frames: ReturnType<typeof snapshot>[] = []
    function capture() {
      frames.push(snapshot())
      if (frames.length < 52) requestAnimationFrame(capture)
    }
    requestAnimationFrame(capture)
    return { before: snapshot(), frames }
  }, { parent, next })
  await card.press('Space')
  await expect(card).toHaveAttribute('aria-expanded', 'false')
  await page.clock.fastForward(216)
  await page.clock.runFor(850)
  const sampled = await trace.jsonValue()
  await trace.dispose()
  await artifact(info, 'tail-anchored-frames.json', JSON.stringify(sampled, null, 2), 'application/json')
  await artifact(info, 'tail-after.png', await view.screenshot({ animations: 'disabled' }), 'image/png')
  const final = sampled.frames.at(-1)!
  expect(Math.max(...sampled.frames.map(frame => Math.abs(frame.y - sampled.before.y)))).toBeLessThan(2)
  expect(sampled.frames.every(frame => frame.top === sampled.before.top)).toBe(true)
  expect(sampled.frames.filter(frame => frame.ghosts).length).toBeGreaterThan(4)
  expect(final.following).toBeLessThan(sampled.before.following - 100)
  expect(final.ghosts).toBe(0)
  await expect(card).toBeFocused()
  await page.clock.resume()
  const end = await view.evaluate(el => {
    const top = el.scrollTop - el.clientHeight
    el.scrollTo(0, top)
    return top
  })
  await expect.poll(() => view.evaluate(el => el.scrollHeight)).toBeLessThan(final.height)
  const returned = await view.evaluate(el => ({ top: el.scrollTop, height: el.scrollHeight }))
  expect(returned.top).toBe(end)
  await artifact(info, 'tail-returned.json', JSON.stringify(returned, null, 2), 'application/json')
})

test('releases each scroll axis after folding at the bottom-right corner', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 960, height: 660 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { projects: [{ id: projectId }] } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects',
    { name: '旅行清单', color: 'blue' })
  const create = (titles: string[], parentId?: number) => requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks',
    { projectId, parentId, status: 'todo', titles })
  const { tasks } = await create([...Array.from({ length: 26 }, (_, i) => '行程 ' + (i + 1)), '返程'])
  let parent = tasks.at(-1)!
  for (const title of ['列车', '车站换乘', '备用路线']) {
    const { tasks: [child] } = await create([title], parent.id)
    parent = child
  }
  const { tasks: [route] } = await create(['地铁', '公交', '步行', '打车', '租车'], parent.id)
  await create(['站台位置'], route.id)

  await openMind(page, app, '?project=' + projectId)
  const view = page.getByTestId('mind-scroll')
  const card = view.locator(`[data-task="${parent.id}"]`)
  await view.evaluate(el => el.scrollTo(el.scrollWidth, el.scrollHeight))
  await expect(card).toBeInViewport()
  await card.evaluate(el => (el as HTMLElement).focus({ preventScroll: true }))
  const measure = () => view.evaluate(el => ({
    left: el.scrollLeft, top: el.scrollTop, width: el.scrollWidth, height: el.scrollHeight,
  }))
  const before = await measure()
  expect(before.left).toBeGreaterThan(0)
  expect(before.top).toBeGreaterThan(0)
  const anchor = (await card.boundingBox())!
  await card.press('Space')
  await expect(card).toHaveAttribute('aria-expanded', 'false')
  const folded = await measure()
  const foldedAnchor = (await card.boundingBox())!
  expect(Math.abs(foldedAnchor.x - anchor.x)).toBeLessThan(1)
  expect(Math.abs(foldedAnchor.y - anchor.y)).toBeLessThan(1)

  await view.evaluate(el => el.scrollTo(0, el.scrollTop))
  await expect.poll(async () => (await measure()).width).toBeLessThan(folded.width)
  const horizontal = await measure()
  expect(horizontal).toMatchObject({ left: 0, top: folded.top, height: folded.height })
  await view.evaluate(el => el.scrollTo(0, 0))
  await expect.poll(async () => (await measure()).height).toBeLessThan(folded.height)
  const returned = await measure()
  expect(returned).toMatchObject({ left: 0, top: 0, width: horizontal.width })
  await expect(card).toBeFocused()
  await artifact(info, 'fold-corner-geometry.json', JSON.stringify({ before, folded, horizontal, returned }, null, 2), 'application/json')
})

for (const expanding of [true, false]) test(expanding ? 'reveals newly expanded card titles only after their rows clear'
  : 'keeps titles separate while collapsing a branch', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 1140, height: 820 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const { projects: [{ id: projectId }] } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects',
    { name: '周末出游', color: 'blue' })
  type Task = { id: number }
  const create = (titles: string[], parentId?: number) => requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks',
    { projectId, parentId, status: 'todo', titles })
  const { tasks: [first, second] } = await create(['出门前', '返程后'])
  const { tasks: children } = await create(['订车票', '检查行李', '下载离线地图', '决定雨天的备用路线'], first.id)
  const { tasks: [retained] } = await create(['备份照片'], second.id)
  await page.clock.install()
  await openMind(page, app, '?project=' + projectId)
  const view = page.getByTestId('mind-scroll')
  const branch = view.locator(`[data-task="${first.id}"]`)
  await branch.focus()
  if (expanding) {
    await branch.press('Space')
    await expect(branch).toHaveAttribute('aria-expanded', 'false')
  }
  await expect(view).toHaveAttribute('data-moving', 'false')
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 500))

  const trace = await view.evaluateHandle((el, ids) => {
    const measure = (mark: Element) => {
      const { x, y, width, height } = mark.getBoundingClientRect()
      return { title: mark.querySelector('.mind-label')?.textContent, x, y, width, height, alpha: Number(getComputedStyle(mark).opacity) }
    }
    const card = (id: number) => {
      const mark = el.querySelector(`[data-task="${id}"]`)?.closest('.mind-mark')
      return mark ? measure(mark) : null
    }
    const read = () => {
      const existing = card(ids.retained)!
      const visible = ids.expanding ? ids.children.map(card).filter(node => node !== null)
        : Array.from(el.querySelectorAll('.mind-ghost'), measure)
      const painted = [existing, ...visible].filter(node => node.alpha >= .05)
      const overlaps = painted.flatMap((node, index) => painted.slice(index + 1).filter(other =>
        Math.min(node.x + node.width, other.x + other.width) - Math.max(node.x, other.x) > 1 &&
        Math.min(node.y + node.height, other.y + other.height) - Math.max(node.y, other.y) > 1)
        .map(other => [node.title, other.title]))
      const hit = document.elementFromPoint(existing.x + existing.width / 2, existing.y + existing.height / 2)
        ?.closest('[data-task]')?.getAttribute('data-task')
      return { existing, visible, overlaps, hit,
        anchorY: card(ids.first)!.y, top: el.scrollTop, moving: (el as HTMLElement).dataset.moving === 'true' }
    }
    const frames: (ReturnType<typeof read> & { time: number })[] = []
    function sample(time: number) {
      frames.push({ time, ...read() })
      if (frames.length < 42) requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
    return { before: read(), frames }
  }, { first: first.id, children: children.map(task => task.id), retained: retained.id, expanding })
  await branch.press('Space')
  await expect(branch).toHaveAttribute('aria-expanded', String(expanding))
  await page.clock.runFor(96)
  await artifact(info, 'branch-first-phase.png', await view.screenshot({ scale: 'css' }), 'image/png')
  await page.clock.runFor(176)
  await artifact(info, 'branch-second-phase.png', await view.screenshot({ scale: 'css' }), 'image/png')
  await page.clock.runFor(550)
  const { before, frames } = await trace.jsonValue()
  await trace.dispose()
  await artifact(info, 'branch-frame-geometry.json', JSON.stringify({ before, frames }, null, 2), 'application/json')
  const animated = frames.filter(frame => frame.moving)
  expect(animated.length).toBeGreaterThan(6)
  expect(animated.some(frame => frame.visible.some(node => node.alpha >= .05 && node.alpha < .95))).toBe(true)
  expect(animated.flatMap(frame => frame.overlaps), 'animated titles stay clear of each other').toEqual([])
  expect(animated.every(frame => frame.hit === String(retained.id)), 'the existing card stays clickable as it moves').toBe(true)
  expect(animated.every(frame => frame.top === before.top && Math.abs(frame.anchorY - before.anchorY) < 1)).toBe(true)
  expect(frames.at(-1)!.visible).toHaveLength(expanding ? children.length : 0)
  expect(frames.at(-1)!.visible.every(node => node.alpha === 1)).toBe(true)
  await expect(branch).toBeFocused()
  await expect(view).toHaveAttribute('data-moving', 'false')
})

test('keeps connectors and departing cards continuous through overlapping folds', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 1140, height: 860 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const { projects: [{ id: projectId }] } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects',
    { name: '周末安排', color: 'blue' })
  type TaskLabel = { id: number; title: string }
  const create = (titles: string[], parentId?: number) => requestJSON<{ tasks: TaskLabel[] }>(request, app, '/api/tasks',
    { projectId, parentId, status: 'todo', titles })
  const { tasks: [first, second] } = await create(['出发准备', '返程以后'])
  const { tasks: [, child] } = await create(['检查行李', '下载离线地图'], first.id)
  const { tasks: [otherChild] } = await create(['整理照片', '归还行李'], second.id)
  await page.clock.install()
  await openMind(page, app, '?project=' + projectId)
  const view = page.getByTestId('mind-scroll')
  const parent = view.locator('[data-task="' + first.id + '"]')
  const next = view.locator('[data-task="' + second.id + '"]')
  await parent.focus()
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
  type Card = { left: number; row: number; alpha: number }
  const examine = (marker?: Card) => view.evaluate((el, data) => {
    const shown = (id: number) => el.querySelector('[data-task="' + id + '"]')?.closest<HTMLElement>('.mind-mark')
    const departing = (title: string) => [...el.querySelectorAll<HTMLElement>('.mind-ghost')]
      .find(node => node.querySelector('.mind-label')?.textContent === title)
    const card = (element: HTMLElement | undefined | null): Card | null => {
      if (!element) return null
      const box = element.getBoundingClientRect()
      return { left: box.left, row: box.top + box.height/2, alpha: Number(getComputedStyle(element).opacity) }
    }
    const ink = el.querySelector<HTMLCanvasElement>('.mind-ink')!
    const rect = ink.getBoundingClientRect()
    const ratio = ink.width/rect.width
    const sample = document.createElement('canvas')
    sample.width = Math.ceil(12*ratio)
    sample.height = Math.ceil(6*ratio)
    const source = sample.getContext('2d', { willReadFrequently: true })!
    const arrow = (point: Card | null | undefined) => {
      if (!point) return 0
      const x = Math.round((point.left-rect.left-13)*ratio)
      const y = Math.round((point.row-rect.top-3)*ratio)
      source.clearRect(0, 0, sample.width, sample.height)
      source.drawImage(ink, x, y, sample.width, sample.height, 0, 0, sample.width, sample.height)
      const pixels = source.getImageData(0, 0, sample.width, sample.height).data
      return pixels.filter((byte, index) => index%4 === 3 && byte > 24).length
    }
    const live = card(shown(data.child.id))
    const retiring = card(departing(data.child.title))
    return { live, retiring, other: card(departing(data.otherChild.title)), marker: arrow(data.marker ?? live),
      departingInk: arrow(retiring), scroll: el.scrollTop }
  }, { child, otherChild, marker })

  const initial = await examine()
  await parent.press('Space')
  await expect(parent).toHaveAttribute('aria-expanded', 'false')
  await page.clock.runFor(80)
  const firstFold = await examine(initial.live!)
  await artifact(info, 'fold-link-in-flight.png', await page.screenshot({ scale: 'css' }), 'image/png')

  await next.press('Space')
  await expect(next).toHaveAttribute('aria-expanded', 'false')
  const adjoiningFold = await examine()
  await page.clock.runFor(48)
  const beforeReverse = await examine()
  await parent.press('Space')
  await expect(parent).toHaveAttribute('aria-expanded', 'true')
  const reversed = await examine()
  await page.clock.runFor(800)
  const settled = await examine()
  await artifact(info, 'overlapping-fold-frames.json',
    JSON.stringify({ initial, firstFold, adjoiningFold, beforeReverse, reversed, settled }, null, 2) + '\n', 'application/json')

  expect(initial.marker).toBeGreaterThan(0)
  expect(firstFold.retiring!.left).toBeLessThan(initial.live!.left-14)
  expect(firstFold.departingInk).toBeGreaterThan(0)
  expect(firstFold.marker, 'ink no longer ends at the old card').toBe(0)
  expect(adjoiningFold.retiring).toEqual(firstFold.retiring)
  expect(adjoiningFold.other).not.toBeNull()
  expect(reversed.live).toEqual(beforeReverse.retiring)
  expect(reversed.other).toEqual(beforeReverse.other)
  expect(settled.retiring).toBeNull()
  expect(settled.other).toBeNull()
  expect(settled.scroll).toBe(initial.scroll)
  await expect(parent).toBeFocused()
  await expect(view).toHaveAttribute('data-moving', 'false')
})

test('anchors a completed column near the end of a canvas with reduced motion', async ({ app, page, request }) => {
  await page.setViewportSize({ width: 960, height: 660 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { projects: [{ id: projectId }] } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects',
    { name: '验收末尾的归档', color: 'blue' })
  await requestJSON(request, app, '/api/tasks', { projectId, status: 'todo',
    titles: Array.from({ length: 25 }, (_, index) => '推进事项 ' + (index + 1)) })
  const { tasks: [first] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks',
    { projectId, status: 'done', titles: ['已验收', '已归档'] })
  await requestJSON(request, app, '/api/tasks', { projectId, status: 'todo', titles: ['仍待检查'] })
  await openMind(page, app, '?project=' + projectId)
  const viewportModuleLoaded = () => page.evaluate(() => performance.getEntriesByType('resource')
    .some(entry => /\/foldViewport-[^/]+\.js$/.test(entry.name)))
  expect(await viewportModuleLoaded()).toBe(false)
  const view = page.getByTestId('mind-scroll')
  const card = view.locator(`[data-task="${first.id}"]`)
  await view.evaluate(el => el.scrollTo(0, el.scrollHeight))
  await expect(card).toBeInViewport()
  await card.click()
  const original = (await card.boundingBox())!
  const top = await view.evaluate(el => el.scrollTop)
  await openTopicActions(page)
  await page.getByRole('button', { name: '收起同级已完成', exact: true }).click()
  const folded = view.getByRole('treeitem', { name: '展开 2 项已完成' })
  await expect(folded).toBeFocused()
  expect(await viewportModuleLoaded()).toBe(true)
  expect(Math.abs((await folded.boundingBox())!.y - original.y)).toBeLessThan(2)
  expect(await view.evaluate(el => el.scrollTop)).toBe(top)
  await expect(view).toHaveAttribute('data-moving', 'false')
  await expect(view.getByRole('treeitem', { name: '仍待检查' })).toBeInViewport()
  await folded.press('Enter')
  await expect(card).toBeFocused()
  expect(Math.abs((await card.boundingBox())!.y - original.y)).toBeLessThan(2)
})

test('folds completed cards together with their descendants and restores everything intact on expand', async ({ app, page, request }, info) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const roots = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
    projectId: 1, status: 'done', titles: ['已完成并行主题', '已完成的同列主题'],
  })
  await requestJSON(request, app, '/api/tasks', {
    projectId: 1, parentId: roots.tasks[0].id, status: 'todo', titles: ['仍需跟进的子主题'],
  })
  await openMind(page, app, '?project=1')
  const completed = page.getByRole('treeitem', { name: '确认翻译交互方案', exact: true })
  const child = page.getByRole('treeitem', { name: '仍需跟进的子主题', exact: true })
  const view = page.getByTestId('mind-scroll')
  await expect(child).toBeVisible()
  await completed.click()
  await openTopicActions(page)
  await view.evaluate(element => {
    const observer = new MutationObserver(() => {
      if (element.querySelector('.mind-ghost')) {
        element.dataset.foldAnimated = 'true'
        observer.disconnect()
      }
    })
    observer.observe(element, { childList: true, subtree: true })
  })
  await page.getByRole('button', { name: '收起同级已完成', exact: true }).click()
  const summary = page.getByRole('treeitem', { name: '展开 4 项已完成' })
  await expect(summary).toBeFocused()
  await expect(completed).toHaveCount(0)
  await expect(child).toHaveCount(0)
  await expect(view).toHaveAttribute('data-fold-animated', 'true')
  await expect(view).toHaveAttribute('data-moving', 'false')
  await artifact(info, 'completed-column.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
  await summary.press('Enter')
  await expect(completed).toBeFocused()
  await expect(child).toBeVisible()
  await expect(summary).toHaveCount(0)
})

test('restores completed groups and working position after leaving or relaunching the canvas', async ({ app, page, request }, info) => {
  const { tasks: [done] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
    projectId: 1, status: 'done', titles: ['验收完毕', '归档完毕'],
  })
  await requestJSON(request, app, '/api/tasks', {
    projectId: 1, status: 'todo', titles: Array.from({ length: 30 }, (_, i) => '待跟进 ' + (i + 1)),
  })
  await openMind(page, app, '?project=1')
  const view = page.getByTestId('mind-scroll')
  const selection = page.getByRole('treeitem', { name: '确认翻译交互方案', exact: true })
  const summary = page.getByRole('treeitem', { name: '展开 3 项已完成' })
  await page.keyboard.press(mod + '+,')
  await page.getByRole('dialog', { name: '设置' }).getByLabel('下次启动打开').selectOption('last')
  await page.keyboard.press('Escape')

  await selection.click()
  await openTopicActions(page)
  await page.getByRole('button', { name: '收起同级已完成', exact: true }).click()
  await expect(summary).toBeVisible()
  await expect(selection).toHaveCount(0)
  await (await openWorkspace(page)).getByRole('button', { name: '看板', exact: true }).click()
  await expect(page.getByRole('region', { name: '任务看板' })).toBeVisible()
  await (await openWorkspace(page)).getByRole('button', { name: '任务导图', exact: true }).click()
  await expect(view).toHaveAttribute('data-ready', 'true')
  await expect(summary, 'returning from the board retains the folded column').toBeVisible()

  await page.keyboard.press(mod + '+=')
  await expect(page.getByLabel('导图缩放比例')).toHaveText('115%')
  await view.evaluate(el => el.scrollTo(0, 1150))
  const before = await canvasPosition(page)
  const height = await view.evaluate(el => el.scrollHeight)
  expect(before).toEqual({ left: 0, top: 1150, zoom: 1.15 })
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      const diagram = document.querySelector<HTMLElement>('[data-testid="mind-scroll"][data-ready="true"]')
      if (!diagram) return
      diagram.dataset.firstExtent = String(diagram.scrollHeight)
      observer.disconnect()
    })
    observer.observe(document, { subtree: true, attributes: true, attributeFilter: ['data-ready'] })
  })
  await gotoPage(page, app + '/?desktop=1')
  await expect(page).toHaveURL(/view=mind&project=1$/)
  await expect(view).toHaveAttribute('data-ready', 'true')
  await expect(view).toHaveAttribute('data-first-extent', String(height))
  await expect.poll(() => canvasPosition(page)).toEqual(before)
  await view.evaluate(el => el.scrollTo(0, 0))
  await expect(summary).toBeVisible()
  await expect(selection).toHaveCount(0)
  await artifact(info, 'restored-completions.png', await page.screenshot({ animations: 'disabled' }), 'image/png')

  const linked = page.locator('[data-task="' + done.id + '"]')
  await page.keyboard.press(mod + '+f')
  await page.getByRole('searchbox', { name: '搜索任务' }).fill('验收完毕')
  await expect(linked).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(summary).toBeVisible()

  await openMind(page, app, '?project=1&task=' + done.id)
  await expect(linked).toHaveAttribute('aria-selected', 'true')
  await expect(summary).toHaveCount(0)
  await openMind(page, app, '?project=1')
  await expect(summary).toBeVisible()
  await summary.click()
  await expect(selection).toBeFocused()
  await openMind(page, app, '?project=1')
  await expect(selection).toBeVisible()
  await expect(summary).toHaveCount(0)
})

test('keeps the card under the pointer throughout a burst of canvas zoom input', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 1060, height: 760 })
  const { tasks } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
    projectId: 1, status: 'todo', titles: Array.from({ length: 30 }, (_, i) => '核对发布 ' + (i + 1)),
  })
  let parentId = tasks[14].id
  let target = parentId
  for (let level = 1; level <= 9; level++) {
    const branch = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
      projectId: 1, parentId, status: 'todo', titles: ['验收节点 ' + level],
    })
    parentId = branch.tasks[0].id
    if (level === 4) target = parentId
  }
  await openMind(page, app, '?project=1&task=' + target)
  const viewport = page.getByTestId('mind-scroll')
  const card = page.locator('[data-task="' + target + '"]')
  await expect(card).toBeInViewport({ ratio: 1 })
  await card.click()
  await expect(card).toBeFocused()
  const before = await card.evaluate(el => {
    const rect = el.getBoundingClientRect()
    const clientX = rect.left + rect.width / 2
    const clientY = rect.top + rect.height / 2
    const origin = el.closest('.mind-plane')!.getBoundingClientRect()
    for (let i = 0; i < 6; i++) {
      el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -18, clientX, clientY }))
    }
    return { clientX, clientY, worldX: clientX - origin.left, worldY: clientY - origin.top }
  })
  await expect.poll(async () => (await canvasPosition(page)).zoom).toBeGreaterThan(1.1)
  const after = await viewport.evaluate((el, anchor) => {
    const plane = el.querySelector('.mind-plane')!
    const bounds = plane.getBoundingClientRect()
    const zoom = new DOMMatrixReadOnly(getComputedStyle(plane).transform).a
    return { zoom, x: bounds.left + anchor.worldX * zoom, y: bounds.top + anchor.worldY * zoom }
  }, before)
  await artifact(info, 'zoom-anchor.json', JSON.stringify({ before, after }, null, 2), 'application/json')
  expect(Math.abs(after.x - before.clientX)).toBeLessThan(2)
  expect(Math.abs(after.y - before.clientY)).toBeLessThan(2)
  await expect(card).toBeFocused()
  await artifact(info, 'zoom-anchor.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  const status = card.getByRole('button', { name: /^更改状态/ })
  const series = await status.evaluate(async el => {
    const plane = el.closest('.mind-plane')!
    const { left, width, top, height } = el.getBoundingClientRect()
    const clientX = left + width / 2
    const clientY = top + height / 2
    const widthNow = () => new DOMMatrixReadOnly(getComputedStyle(plane).transform).a
    const sample = [widthNow()]
    for (let i = 0; i < 7; i++) {
      el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, metaKey: true, deltaY: .8, clientX, clientY }))
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      sample.push(widthNow())
    }
    return sample
  })
  expect(series.every((zoom, index) => index === 0 || zoom < series[index - 1])).toBe(true)
  await expect(card).toBeFocused()
  await artifact(info, 'fine-zoom-frames.json', JSON.stringify(series, null, 2), 'application/json')

  const initialTop = (await canvasPosition(page)).top
  await page.mouse.move(before.clientX, before.clientY)
  await page.mouse.wheel(0, 135)
  await expect.poll(async () => (await canvasPosition(page)).top).toBeGreaterThan(initialTop + 100)
  expect((await canvasPosition(page)).zoom).toBeCloseTo(series.at(-1)!, 5)
})

test('reprojects cropped dense connectors during zoom and repaints sharp ink at rest', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 900, height: 670 })
  const { projectId, prerequisite } = await seedDenseConnections(app, request)
  await openMap(page, app, '?project=' + projectId)
  const view = page.getByTestId('mind-scroll')
  await view.evaluate(element => { element.scrollTop = 680 })
  await page.waitForFunction(() => performance.getEntriesByType('resource').some(entry => entry.name.includes('/assets/canvasDenseInk-')))
  const measured = await view.evaluate(async (view, prerequisite) => {
    const ink = view.querySelector<HTMLCanvasElement>('.mind-ink')!
    const plane = view.querySelector<HTMLElement>('.mind-plane')!
    const ctx = ink.getContext('2d')!
    const clear = ctx.clearRect
    const scroll = view.scrollTo
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    const settle = async () => { await frame(); await frame() }
    await settle()
    const density = Math.min(2, devicePixelRatio || 1)
    const visibleHeight = Math.round(view.clientHeight * density)
    const visiblePixels = Math.round(view.clientWidth * density) * visibleHeight
    const initialPixels = ink.width * ink.height
    const initialHeight = ink.height
    const rect = view.getBoundingClientRect()
    const clientX = rect.left + view.clientWidth / 2
    const clientY = rect.top + view.clientHeight / 2
    const origin = plane.getBoundingClientRect()
    const worldY = clientY - origin.top
    const zoomPaints: number[] = []
    const attachedArrows: boolean[] = []
    const reprojected: boolean[] = []
    const scales: number[] = []
    let drift = 0
    const probe = document.createElement('canvas')
    probe.width = 10
    probe.height = 6
    const pixels = probe.getContext('2d', { willReadFrequently: true })!
    function arrowAttached() {
      const marker = [...view.querySelectorAll<HTMLElement>('.mind-node[data-task]')]
        .find(node => {
          const box = node.getBoundingClientRect()
          return Number(node.dataset.task) !== prerequisite && box.top >= clientY && box.top < clientY + 140 &&
            box.left >= rect.left + 12 && box.left < rect.right
        })?.getBoundingClientRect()
      if (!marker) return false
      const raster = ink.getBoundingClientRect()
      const scaleX = ink.width / raster.width, scaleY = ink.height / raster.height
      const x = (marker.left - raster.left - probe.width - 1) * scaleX
      const y = (marker.top + marker.height / 2 - raster.top - probe.height / 2) * scaleY
      pixels.clearRect(0, 0, probe.width, probe.height)
      pixels.drawImage(ink, x, y, probe.width * scaleX, probe.height * scaleY, 0, 0, probe.width, probe.height)
      return pixels.getImageData(0, 0, probe.width, probe.height).data.some((value, i) => i % 4 === 3 && value > 50)
    }
    const mounted = () => view.getAttribute('aria-owns')
    const beforeScroll: (string | null)[] = []
    const zoomMounts: { moved: boolean; ready: boolean }[] = []
    view.scrollTo = new Proxy(scroll, {
      apply(target, receiver, args) {
        beforeScroll.push(mounted())
        return Reflect.apply(target, receiver, args)
      },
    })
    ctx.clearRect = (x, y, width, height) => {
      zoomPaints.push(width * height)
      clear.call(ctx, x, y, width, height)
    }
    try {
      for (let i = 0; i < 16; i++) {
        const previous = mounted()
        const paintsBefore = zoomPaints.length
        view.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true,
          deltaY: i < 8 ? -10 : 10, clientX, clientY }))
        await frame()
        const scale = new DOMMatrixReadOnly(getComputedStyle(plane).transform).a
        scales.push(scale)
        drift = Math.max(drift, Math.abs(plane.getBoundingClientRect().top + worldY * scale - clientY))
        zoomMounts.push({ moved: mounted() !== previous, ready: beforeScroll[i] === mounted() })
        attachedArrows.push(arrowAttached())
        reprojected.push(Boolean(ink.style.transform) && zoomPaints.length === paintsBefore)
      }
      const zoomPixels = zoomPaints.slice()
      await settle()
      const sharp = !ink.style.transform && arrowAttached()
      const sharpPaints = zoomPaints.slice(zoomPixels.length)
      view.scrollTop += 1800
      await settle()
      const scrollPixels = zoomPaints.slice(zoomPixels.length + sharpPaints.length)
      view.scrollTop += 8
      await settle()
      return {
        visiblePixels, visibleHeight, initialPixels, initialHeight, highest: Math.max(...scales), finalScale: scales.at(-1), drift,
        zoomPixels, reprojected, sharp, sharpPaints, scrollPixels, zoomMounts, attachedArrows, arrowAfterScroll: arrowAttached(),
        reusedNearbyScroll: zoomPaints.length === zoomPixels.length + sharpPaints.length + scrollPixels.length,
      }
    } finally {
      ctx.clearRect = clear
      view.scrollTo = scroll
    }
  }, prerequisite)
  await artifact(info, 'dense-zoom-raster.json', JSON.stringify(measured, null, 2), 'application/json')
  expect(measured.initialHeight).toBeGreaterThan(measured.visibleHeight)
  expect(measured.zoomPixels.length).toBeLessThanOrEqual(4)
  expect(measured.zoomPixels.every(pixels => pixels > 0 && pixels < measured.visiblePixels)).toBe(true)
  expect(measured.reprojected.filter(Boolean).length).toBeGreaterThanOrEqual(12)
  expect(measured.attachedArrows).toEqual(Array(16).fill(true))
  expect(measured.zoomMounts.some(frame => frame.moved)).toBe(true)
  expect(measured.zoomMounts.every(frame => frame.ready), 'viewport cards mounted before the anchored scroll').toBe(true)
  expect(measured.sharp).toBe(true)
  expect(measured.sharpPaints.length).toBeLessThanOrEqual(1)
  expect(measured.scrollPixels).toHaveLength(1)
  expect(measured.arrowAfterScroll).toBe(true)
  expect(measured.reusedNearbyScroll).toBe(true)
  expect(measured.highest).toBeGreaterThan(1.2)
  expect(measured.finalScale).toBeCloseTo(1, 3)
  expect(measured.drift).toBeLessThan(2)
})

test('aligns compact cards, wraps titles and keeps branch controls outside the card', async ({ app, page, request }, info) => {
  const project = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects',
    { name: '紧凑导图', color: 'blue' })
  const projectId = project.projects[0].id
  const topics = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks',
    { projectId, titles: ['短标题', '这是一条应该在卡片内换行的任务标题'], status: 'todo' })
  const [shortId, longId] = topics.tasks.map(task => task.id)
  const children = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks',
    { projectId, parentId: shortId, titles: ['子任务', '另一张也应在同列内对齐的子任务卡片'], status: 'todo' })
  await openMind(page, app, '?project=' + projectId)
  const task = (id: number) => page.locator('[data-task="'+id+'"]')
  const short = task(shortId)
  const long = task(longId)
  const child = task(children.tasks[0].id)
  const compact = (await short.boundingBox())!
  const wrapped = (await long.boundingBox())!
  const nextColumn = (await child.boundingBox())!
  expect(compact.width).toBe(176)
  expect(wrapped.x + wrapped.width).toBe(compact.x + compact.width)
  expect(wrapped.height).toBeGreaterThan(compact.height)
  expect(nextColumn.width).toBe(compact.width)
  expect(nextColumn.x).toBeGreaterThan(wrapped.x + wrapped.width)
  const last = (await task(children.tasks[1].id).boundingBox())!
  expect(last.x + last.width).toBe(nextColumn.x + nextColumn.width)
  await artifact(info, 'aligned-compact-cards.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  const stage = page.locator('.mind-shell')
  await expect(stage).toHaveCSS('border-top-width', '0px')
  await expect(stage).toHaveCSS('box-shadow', 'none')
  const workspaceEdge = (await page.locator('main.main-workspace').boundingBox())!.x
  expect((await stage.boundingBox())!.x).toBe(workspaceEdge)
  await short.click()
  await expect(page.getByRole('button', { name: '更多主题操作' })).toHaveCount(0)
  await expect(short.getByRole('button', { name: '更改状态 短标题' })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  const fold = page.getByRole('button', { name: '折叠 短标题' })
  expect((await fold.boundingBox())!.x).toBeGreaterThan(compact.x+compact.width)
  await fold.click()
  await expect(short).toHaveAttribute('aria-expanded', 'false')
  const expand = page.getByRole('button', { name: '展开 短标题' })
  await expect(expand).toHaveText('2')
  await expand.click()
  await expect(child).toBeVisible()
})

test('opens wide inline editors while the connected columns stay in place', async ({ app, page, request }, info) => {
  const { projects: [{ id: projectId }] } = await requestJSON<{ projects: { id: number }[] }>(
    request, app, '/api/projects', { name: '稳定编辑位置', color: 'blue' })
  const { tasks: [{ id: parent }] } = await requestJSON<{ tasks: { id: number }[] }>(
    request, app, '/api/tasks', { projectId, titles: ['短'], status: 'todo' })
  const { tasks: [{ id: child }] } = await requestJSON<{ tasks: { id: number }[] }>(
    request, app, '/api/tasks', { projectId, parentId: parent, titles: ['子'], status: 'todo' })
  await openMind(page, app, '?project=' + projectId)
  const first = page.locator('[data-task="' + parent + '"]')
  const next = page.locator('[data-task="' + child + '"]')
  const editor = page.getByRole('textbox', { name: '主题标题' })
  const form = page.getByTestId('topic-editor')
  await first.click()
  const before = (await next.boundingBox())!
  await page.keyboard.press('F2')
  await expect(editor).toBeFocused()
  expect((await editor.boundingBox())!.width).toBeGreaterThan(125)
  const leftForm = (await form.boundingBox())!
  expect(leftForm.x + leftForm.width).toBeLessThan(before.x - 4)
  expect((await next.boundingBox())!.x).toBeCloseTo(before.x, 0)
  await page.keyboard.press('Escape')
  await next.click()
  await page.keyboard.press('F2')
  await expect(editor).toBeInViewport({ ratio: .99 })
  await expect(editor).toBeFocused()
  const leftCard = (await first.boundingBox())!
  expect((await form.boundingBox())!.x).toBeGreaterThan(leftCard.x + leftCard.width + 4)
  await artifact(info, 'inline-rename.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  await page.keyboard.press('Escape')
  await expect(next).toBeFocused()
  await first.click()
  await first.press('Enter')
  await expect(editor).toBeFocused()
  const draft = (await form.boundingBox())!
  expect(draft.width).toBeGreaterThan(leftCard.width)
  expect(draft.x + draft.width).toBeLessThan(before.x - 4)
  expect((await next.boundingBox())!.x).toBeCloseTo(before.x, 0)
  await editor.press('Escape')
  await expect(first).toBeFocused()
})

test('wraps long titles inside both cards and lets the selected title be edited directly', async ({ app, page, request }, info) => {
  const { projects } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects', {
    name: '长标题复评', color: 'blue',
  })
  const title = '交付前核对窗口、任务状态、任务备注和跨平台安装说明。'.repeat(4) + ' Review WWWW.'
  const { tasks } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
    projectId: projects[0].id, status: 'todo', titles: [title, '后续任务'],
  })
  await openMind(page, app, '?project=' + projects[0].id)
  const card = page.locator('[data-task="' + tasks[0].id + '"]')
  const next = page.locator('[data-task="' + tasks[1].id + '"]')
  const fits = (selector: string) => card.locator(selector).evaluate(label => {
    const cardBox = label.parentElement!.getBoundingClientRect()
    const text = document.createRange()
    text.selectNodeContents(label)
    const lines = [...text.getClientRects()]
    return lines.length > 2 && lines.every(line => line.bottom < cardBox.bottom && line.right <= cardBox.right)
  })
  await expect(card.locator('.mind-label')).toHaveText(title)
  expect(await fits('.mind-label')).toBe(true)
  const box = (await card.boundingBox())!
  expect((await next.boundingBox())!.y).toBeGreaterThan(box.y + box.height)
  const scripts = () => page.evaluate(() => performance.getEntriesByType('resource').map(entry => entry.name))
  const editForm = expect.stringMatching(/\/assets\/InlineTopicForm-/)
  expect(await scripts()).not.toContainEqual(editForm)
  await card.click()
  await card.press('F2')
  const editor = page.getByRole('textbox', { name: '主题标题' })
  await expect(editor).toBeFocused()
  await expect(editor).toHaveValue(title)
  const field = await editor.evaluate(input => {
    const area = input as HTMLTextAreaElement
    const form = area.closest('form')!
    return { width: area.clientWidth, formWidth: form.clientWidth, scroll: area.scrollHeight - area.clientHeight }
  })
  expect(field.width).toBeGreaterThan(field.formWidth * .9)
  expect(field.scroll).toBeLessThanOrEqual(1)
  await artifact(info, 'long-title-editor.json', JSON.stringify(field, null, 2), 'application/json')
  await artifact(info, 'long-title-editor.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  const loaded = await scripts()
  expect(loaded).toContainEqual(editForm)
  expect(loaded).not.toContainEqual(expect.stringMatching(/\/assets\/inlineDraftRecord-/))
  await editor.fill(title + ' 完成')
  await editor.press('Enter')
  await expect(card.locator('.mind-label')).toHaveText(title + ' 完成')
  await artifact(info, 'long-task-title.png', await page.screenshot({ scale: 'css' }), 'image/png')
  await (await openWorkspace(page)).getByRole('button', { name: '看板', exact: true }).click()
  await expect(card.locator('.board-title')).toHaveText(title + ' 完成')
  expect(await fits('.board-title')).toBe(true)
})

test('traces only the lines after a deliberate hover and stays quiet between pulses', async ({ app, page, request }, info) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.clock.install()
  const { projects } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects', {
    name: '链路复评', color: 'blue',
  })
  const projectId = projects[0].id
  let parentId = 0
  const steps = ['计划', '设计', '实施', '验收']
  for (const title of steps) {
    const { tasks } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
      projectId, parentId, status: 'todo', titles: [title],
    })
    parentId = tasks[0].id
  }
  await requestJSON(request, app, '/api/tasks', { projectId, status: 'todo', titles: ['其他分支'] })
  await openMind(page, app, '?project=' + projectId)
  const card = (title: string) => page.getByRole('treeitem', { name: title, exact: true })
  const view = page.getByTestId('mind-scroll')
  const [first, second, third, last] = await Promise.all(steps.map(title => card(title).boundingBox()))
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
  const hover = () => page.mouse.move(third!.x + third!.width / 2, third!.y + third!.height / 2)
  await hover()
  await page.clock.runFor(480)
  await expect(card('验收')).toHaveAttribute('data-in-flow', 'true')
  await expect(view).toHaveAttribute('data-pulsing', 'false')
  const points = [
    { x: (first!.x + first!.width + second!.x) / 2, y: first!.y + first!.height / 2 - .5, channel: 1 },
    { x: (second!.x + second!.width + third!.x) / 2, y: second!.y + second!.height / 2 - .5, channel: 1 },
    { x: (third!.x + third!.width + last!.x) / 2, y: third!.y + third!.height / 2 - .5, channel: 1 },
    { x: second!.x + second!.width / 2, y: second!.y - 2, channel: 3 },
    { x: third!.x + third!.width / 2, y: third!.y - 2, channel: 3 },
    { x: last!.x + last!.width / 2, y: last!.y - 2, channel: 3 },
  ]
  const canvas = view.locator('.mind-ink')
  const probe = await canvas.evaluateHandle((ink: HTMLCanvasElement, points) => {
    const sample = document.createElement('canvas')
    sample.width = points.length
    sample.height = 1
    const ctx = sample.getContext('2d', { willReadFrequently: true })!
    return () => {
      const rect = ink.getBoundingClientRect()
      const scale = ink.width / rect.width
      ctx.clearRect(0, 0, sample.width, 1)
      points.forEach(({ x, y }, i) => ctx.drawImage(ink, Math.floor((x - rect.x) * scale),
        Math.floor((y - rect.y) * scale), 1, 1, i, 0, 1, 1))
      const pixels = ctx.getImageData(0, 0, sample.width, 1).data
      return points.map(({ channel }, i) => pixels[4 * i + channel])
    }
  }, points)
  const frames: number[][] = [await probe.evaluate(read => read())]
  await page.clock.runFor(128)
  await expect(view).toHaveAttribute('data-pulsing', 'true')
  for (let i = 0; i < 26; i++) {
    await page.clock.runFor(24)
    frames.push(await probe.evaluate(read => read()))
  }
  const peaks = points.map((_, i) => {
    const samples = frames.map(frame => frame[i])
    return { frame: samples.indexOf(Math.max(...samples)), range: Math.max(...samples) - Math.min(...samples) }
  })
  await artifact(info, 'branch-wave-frames.json', JSON.stringify({ frames, peaks }, null, 2), 'application/json')
  const linePeaks = peaks.slice(0, 3)
  expect(linePeaks.every(peak => peak.range >= 7 && peak.range < 40)).toBe(true)
  expect(linePeaks.every((peak, index) => !index || peak.frame > linePeaks[index - 1].frame)).toBe(true)
  expect(peaks.slice(3).map(peak => peak.range)).toEqual([0, 0, 0])
  for (const title of steps) await expect(card(title)).toHaveAttribute('data-in-flow', 'true')
  await expect(card('其他分支')).not.toHaveAttribute('data-in-flow')
  await artifact(info, 'full-branch-hover.png', await page.screenshot({ scale: 'css' }), 'image/png')

  await page.clock.runFor(64)
  await expect(view).toHaveAttribute('data-pulsing', 'false')
  await page.clock.runFor(1600)
  await page.mouse.move(32, 34)
  await hover()
  await page.clock.runFor(624)
  await expect(view).toHaveAttribute('data-pulsing', 'false')
  await page.clock.runFor(4800)
  await expect(view).toHaveAttribute('data-pulsing', 'false')
  await page.mouse.move(32, 34)
  await hover()
  await page.clock.runFor(624)
  await expect(view).toHaveAttribute('data-pulsing', 'true')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.runFor(32)
  await expect(view).toHaveAttribute('data-pulsing', 'false')
  await expect(card('验收')).toHaveAttribute('data-in-flow', 'true')
  expect((await probe.evaluate(read => read())).slice(3)).toEqual([0, 0, 0])
  await probe.dispose()
  await page.clock.resume()
})

test('reveals zoom controls on demand and hides them after keyboard or wheel zoom', async ({ app, page }, info) => {
  const scripts: string[] = []
  page.on('request', request => {
    if (/\/assets\/CanvasZoomControls-[^/]+\.js$/.test(new URL(request.url()).pathname)) scripts.push(request.url())
  })
  await page.clock.install()
  await openMind(page, app)
  const canvas = page.getByTestId('mind-scroll')
  const zoom = page.getByRole('group', { name: '画布缩放' })
  const percent = zoom.getByLabel('导图缩放比例')
  await expect(zoom).toHaveCount(0)
  expect(scripts).toEqual([])
  await canvas.focus()
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
  await page.keyboard.press(mod + '+=')
  await expect(percent).toHaveText('115%')
  await expect(canvas).toBeFocused()
  await page.clock.runFor(1720)
  await expect(zoom).toHaveCount(0)
  await canvas.evaluate(el => {
    const box = el.getBoundingClientRect()
    el.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, ctrlKey: true, deltaY: -70,
      clientX: box.left + box.width / 2, clientY: box.top + box.height / 2,
    }))
  })
  await page.clock.runFor(48)
  await expect(percent).toBeVisible()
  expect((await canvasPosition(page)).zoom).toBeGreaterThan(1.15)
  await page.clock.runFor(1720)
  await expect(zoom).toHaveCount(0)
  await page.clock.resume()

  await openZoomControls(page)
  const picker = zoom.getByRole('button', { name: '选择缩放比例' })
  const presets = zoom.getByRole('group', { name: '常用缩放比例' })
  await expect(picker).toBeFocused()
  await page.clock.runFor(1700)
  await expect(picker).toBeFocused()
  await expect(presets).toHaveCount(0)
  await picker.press('Enter')
  await expect(presets).toBeVisible()
  await picker.press('Tab')
  await expect(presets.getByRole('button', { name: '50%', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(presets.getByRole('button', { name: '75%', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(percent).toHaveText('75%')
  expect((await canvasPosition(page)).zoom).toBe(.75)
  await expect(presets).toHaveCount(0)
  await expect(picker).toBeFocused()
  await picker.click()
  await expect(presets.getByRole('button', { name: '75%', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(presets).toHaveCSS('opacity', '1')
  await artifact(info, 'zoom-presets.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  await picker.press('Escape')
  await expect(presets).toHaveCount(0)
  await expect(picker).toBeFocused()
  await picker.press('Escape')
  await expect(zoom).toHaveCount(0)
  await expect(canvas).toBeFocused()
  await page.mouse.move(20, 12)
  await page.keyboard.press(mod + '+1')
  await expect(percent).toHaveText('100%')
  expect((await canvasPosition(page)).zoom).toBe(1)
  await expect(canvas).toBeFocused()
  await page.clock.runFor(1720)
  await expect(zoom).toHaveCount(0)
  await openZoomControls(page)
  await picker.click()
  await expect(presets).toBeVisible()
  await page.mouse.click(832, 20)
  await expect(zoom).toHaveCount(0)
  expect(scripts).toHaveLength(1)
})

test('coalesces gesture zoom and its controls into one rendered frame', async ({ app, page }, info) => {
  await page.clock.install()
  await openMind(page, app)
  const canvas = page.getByTestId('mind-scroll')
  const controls = page.getByRole('group', { name: '画布缩放' })
  const percent = controls.getByLabel('导图缩放比例')
  await canvas.focus()
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
  await page.keyboard.press(mod + '+=')
  await expect(percent).toHaveText('115%')
  await page.clock.runFor(1720)
  await expect(controls).toHaveCount(0)

  const probe = await canvas.evaluateHandle(el => {
    let hideTimers = 0
    let scrollWrites = 0
    const setTimeout = window.setTimeout
    const scrollTo = el.scrollTo
    window.setTimeout = (handler, delay, ...args) => {
      if (delay === 1500) hideTimers++
      return setTimeout(handler, delay, ...args)
    }
    el.scrollTo = new Proxy(scrollTo, {
      apply(target, receiver, args) {
        scrollWrites++
        return Reflect.apply(target, receiver, args)
      },
    })
    const bounds = el.getBoundingClientRect()
    const x = bounds.left + bounds.width / 2
    const y = bounds.top + bounds.height / 2
    return {
      async gesture() {
        for (let i = 0; i < 4; i++) {
          el.dispatchEvent(new WheelEvent('wheel', {
            bubbles: true, cancelable: true, ctrlKey: true, deltaY: -12, clientX: x, clientY: y,
          }))
          await Promise.resolve()
          window.dispatchEvent(new CustomEvent('parallel:canvas-zoom', { detail: { delta: .03, x, y } }))
          await Promise.resolve()
        }
      },
      read: () => ({ hideTimers, scrollWrites }),
      restore() {
        window.setTimeout = setTimeout
        el.scrollTo = scrollTo
      },
    }
  })
  const read = async () => ({
    ...await probe.evaluate(value => value.read()),
    zoom: (await canvasPosition(page)).zoom,
    controls: await controls.count(),
  })

  try {
    await probe.evaluate(value => value.gesture())
    const pending = await read()
    await page.clock.runFor(32)
    const painted = await read()
    await artifact(info, 'gesture-frames.json', JSON.stringify({ pending, painted }, null, 2), 'application/json')
    expect(pending).toEqual({ hideTimers: 0, scrollWrites: 0, zoom: 1.15, controls: 0 })
    expect(painted).toMatchObject({ hideTimers: 1, scrollWrites: 1, controls: 1 })
    expect(painted.zoom).toBeCloseTo(1.15 * Math.exp(.24), 4)
    await expect(percent).toHaveText('146%')
    await page.clock.runFor(1720)
    await expect(controls).toHaveCount(0)
  } finally {
    await probe.evaluate(value => value.restore())
    await probe.dispose()
    await page.clock.resume()
  }
})

test('leaves room to pan past both canvas edges and keeps controls available through the menu', async ({ app, page, request }) => {
  await page.setViewportSize({ width: 860, height: 720 })
  const { projects } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects', { name: '宽画布', color: 'blue' })
  let parentId = 0
  for (let n = 1; n <= 7; n++) {
    const { tasks } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
      projectId: projects[0].id, status: 'todo', parentId, titles: ['阶段 ' + n],
    })
    parentId = tasks[0].id
  }
  await openMind(page, app, '?project=' + projects[0].id)
  const view = page.getByTestId('mind-scroll')
  const zoom = await openZoomControls(page)
  await expect(zoom).toBeVisible()
  const edges = () => view.evaluate(el => {
    const plane = el.querySelector('.mind-plane')!.getBoundingClientRect()
    const frame = el.getBoundingClientRect()
    return { left: plane.left - frame.left, right: frame.left + el.clientWidth - plane.right }
  })
  await view.evaluate(el => el.scrollTo(0, 0))
  expect((await edges()).left).toBeGreaterThan(45)
  await view.evaluate(el => el.scrollTo(el.scrollWidth, 0))
  expect((await edges()).right).toBeGreaterThan(45)
  await zoom.getByRole('button', { name: '缩小导图' }).click()
  await expect(zoom.getByLabel('导图缩放比例')).toHaveText('85%')
  const snugWidth = await view.evaluate(el => {
    const plane = el.querySelector<HTMLElement>('.mind-plane')!
    return Math.ceil(plane.offsetWidth * .85 - el.clientWidth + window.innerWidth + 4)
  })
  await page.setViewportSize({ width: snugWidth, height: 720 })
  await expect.poll(() => view.evaluate(el => {
    const plane = el.querySelector('.mind-plane')!.getBoundingClientRect()
    return Math.abs(el.clientWidth - plane.width - 4)
  })).toBeLessThan(3)
  await view.evaluate(el => el.scrollTo(0, 0))
  expect((await edges()).left).toBeGreaterThan(45)
  await view.evaluate(el => el.scrollTo(el.scrollWidth, 0))
  expect((await edges()).right).toBeGreaterThan(45)
  const freshWidth = await view.evaluate(el =>
    el.querySelector<HTMLElement>('.mind-plane')!.offsetWidth - el.clientWidth + window.innerWidth + 4)
  await page.setViewportSize({ width: freshWidth, height: 720 })
  await page.addInitScript(() => localStorage.removeItem('parallel.canvasPositions'))
  await openMind(page, app, '?project=' + projects[0].id)
  await expect.poll(async () => {
    const { left, right } = await edges()
    return Math.min(left, right)
  }).toBeGreaterThanOrEqual(1)
  const centered = await edges()
  expect(centered.left).toBeCloseTo(centered.right, 0)
})

test('fits a long outline at reading size while keeping the selected task in view and focused', async ({ app, page, request }) => {
  await page.setViewportSize({ width: 1150, height: 810 })
  const project = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects',
    { name: '长导图', color: 'blue' })
  const projectId = project.projects[0].id
  const added = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
    projectId, status: 'todo', titles: Array.from({ length: 48 }, (_, i) => '并行计划 ' + (i+1)),
  })
  const last = page.locator('[data-task="' + added.tasks.at(-1)!.id + '"]')
  await openMind(page, app, '?project=' + projectId)
  const viewport = page.getByTestId('mind-scroll')
  const shrink = (await openZoomControls(page)).getByRole('button', { name: '缩小导图' })
  for (let i = 0; i < 4; i++) await shrink.click()
  await expect(page.getByLabel('导图缩放比例')).toHaveText('40%')
  await viewport.evaluate(el => el.scrollTo(0, el.scrollHeight))
  await last.click()
  await expect(last).toBeFocused()
  const overviewWidth = (await last.boundingBox())!.width

  await page.keyboard.press(fitShortcut)
  await expect(last).toHaveAttribute('aria-selected', 'true')
  await expect(last).toBeInViewport({ ratio: 1 })
  await expect(last).toBeFocused()
  await expect.poll(async () => (await last.boundingBox())!.width).toBeCloseTo(overviewWidth / .4, 0)
  expect(await viewport.evaluate(el => el.scrollTop)).toBeGreaterThan(2000)
})

for (const input of ['shortcut', 'wheel gesture'] as const) {
  test(`keeps the newer ${input} zoom when the first fit module finishes loading`, async ({ app, page }) => {
    await page.setViewportSize({ width: 1150, height: 810 })
    await openMind(page, app, '?project=1&task=2')
    const card = page.locator('[data-task="2"]')
    await card.focus()
    const fitAsset = /\/assets\/canvasFit-[^/]+\.js$/
    const requested = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    await page.route(fitAsset, async route => {
      requested.resolve()
      await release.promise
      await route.continue()
    }, { times: 1 })
    const received = page.waitForResponse(response => fitAsset.test(response.url()) && response.ok())
    let chosen: Awaited<ReturnType<typeof canvasPosition>>
    try {
      await page.keyboard.press(fitShortcut)
      await requested.promise
      if (input === 'shortcut') await page.keyboard.press(mod + '+=')
      else await page.getByTestId('mind-scroll').dispatchEvent('wheel', {
        bubbles: true, cancelable: true, ctrlKey: true, deltaY: -80, clientX: 480, clientY: 230,
      })
      await expect.poll(async () => (await canvasPosition(page)).zoom).toBeCloseTo(input === 'shortcut' ? 1.15 : 1.2214, 4)
      chosen = await canvasPosition(page)
    } finally {
      release.resolve()
    }
    await page.evaluate(url => import(url).then(() => undefined), (await received).url())
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    expect(await canvasPosition(page)).toEqual(chosen)
    await expect(card).toBeFocused()

    await page.keyboard.press(fitShortcut)
    await expect.poll(async () => (await canvasPosition(page)).zoom).toBe(1)
  })
}

test('retains the selected branch when a deep outline cannot fit across the window', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 860, height: 730 })
  const project = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects',
    { name: '多层导图', color: 'blue' })
  const projectId = project.projects[0].id
  let parentId = 0
  for (let layer = 1; layer <= 8; layer++) {
    const { tasks } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks',
      { projectId, parentId, titles: ['子主题 ' + layer], status: 'todo' })
    parentId = tasks[0].id
  }
  const last = page.locator('[data-task="' + parentId + '"]')
  await openMind(page, app, '?project=' + projectId + '&task=' + parentId)
  await expect(last).toBeInViewport({ ratio: 1 })
  const originalWidth = (await last.boundingBox())!.width
  const zoom = await openZoomControls(page)
  await zoom.getByRole('button', { name: '选择缩放比例' }).click()
  await zoom.getByRole('button', { name: '适应画布' }).click()
  await expect(last).toHaveAttribute('aria-selected', 'true')
  await expect(last).toBeInViewport({ ratio: 1 })
  await expect.poll(async () => (await last.boundingBox())!.width).toBeCloseTo(originalWidth * .9, 0)
  expect(await page.getByTestId('mind-scroll').evaluate(el => el.scrollLeft)).toBeGreaterThan(400)
  if (process.env.PARALLEL_EVIDENCE) {
    await artifact(info, 'fit-branch.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  }
})

test('keeps visible keyboard focus in place and scrolls once to an offscreen sibling', async ({ app, page, request }, info) => {
  const { projects: [{ id: projectId }] } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects',
    { name: '周末行程', color: 'blue' })
  const { tasks } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
    projectId, status: 'todo', titles: Array.from({ length: 48 }, (_, i) => '出游事项 ' + (i + 1)),
  })
  await openMind(page, app, '?project=' + projectId + '&task=' + tasks[0].id)
  const card = (index: number) => page.locator('[data-task="' + tasks[index].id + '"]')
  await card(0).focus()
  await expect(card(1)).toBeInViewport({ ratio: 1 })
  const position = await canvasPosition(page)
  const probe = await measureCanvasReveal(page.getByTestId('mind-scroll'))
  try {
    await page.keyboard.press('ArrowDown')
    await expect(card(1)).toBeFocused()
    const visible = await probe.jsonValue()
    const visiblePosition = await canvasPosition(page)
    await page.keyboard.press('End')
    await expect(card(47)).toBeFocused()
    await expect(card(47)).toBeInViewport({ ratio: 1 })
    const total = await probe.jsonValue()
    const offscreen = { scrolls: total.scrolls - visible.scrolls, boundsReads: total.boundsReads - visible.boundsReads }
    await artifact(info, 'keyboard-camera-work.json', JSON.stringify({ visible, offscreen, position, visiblePosition,
      destination: await canvasPosition(page) }, null, 2), 'application/json')
    expect(visiblePosition).toEqual(position)
    expect(visible.scrolls).toBe(0)
    expect(visible.boundsReads).toBe(1)
    expect(offscreen.scrolls).toBe(1)
    expect(offscreen.boundsReads).toBe(1)
  } finally { await probe.dispose() }
})

test('reveals the complete focused card beneath the compact workspace controls', async ({ app, page, request }) => {
  await page.setViewportSize({ width: 1080, height: 780 })
  const { projects: [{ id: projectId }] } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects', {
    name: '桌面端发布前回归验收与截图复评计划', color: 'blue',
  })
  const { tasks } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
    projectId, titles: Array.from({ length: 20 }, (_, i) => '排查任务 ' + (i+1)), status: 'todo',
  })
  await openMind(page, app, '?project=' + projectId)
  const view = page.getByTestId('mind-scroll')
  await view.evaluate(el => el.scrollTo(0, 450))
  await page.locator('[data-task="' + tasks[7].id + '"]').click()
  const above = page.locator('[data-task="' + tasks[6].id + '"]')
  const initialTop = await above.evaluate(card => {
    const view = card.closest<HTMLElement>('.mind-scroll')!
    const tools = document.querySelector('.workspace-context')!.getBoundingClientRect()
    view.scrollTop += card.getBoundingClientRect().top - tools.bottom + 12
    return view.scrollTop
  })
  const toolbar = page.locator('.workspace-context')
  const controls = (await toolbar.boundingBox())!
  const hidden = (await above.boundingBox())!
  expect(hidden.x).toBeLessThan(controls.x + controls.width)
  expect(hidden.x + hidden.width).toBeGreaterThan(controls.x)
  expect(hidden.y).toBeLessThan(controls.y + controls.height)
  await page.keyboard.press('ArrowUp')
  await expect(above).toBeFocused()
  const bottom = await toolbar.evaluate(el => el.getBoundingClientRect().bottom)
  await expect.poll(async () => (await above.boundingBox())!.y).toBeGreaterThanOrEqual(bottom + 6)
  expect(initialTop - (await canvasPosition(page)).top).toBeLessThan(40)
})

test('lets the desktop canvas and detail stay visible together while switching tasks', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 1280, height: 810 })
  const { projects } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects',
    { name: '任务发布流程', color: 'blue' })
  const projectId = projects[0].id
  const stages = ['梳理需求', '确认实施范围', '建立回归用例', '完成改动', '复评操作与截图', '准备交付']
  let parentId = 0
  for (const title of stages) {
    const { tasks } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
      projectId, parentId, titles: [title], status: 'todo', notes: '记录验收结果与待确认事项。',
    })
    parentId = tasks[0].id
  }
  await openMind(page, app, '?project=' + projectId)
  const view = page.getByTestId('mind-scroll')
  const fullWidth = (await view.boundingBox())!.width
  await view.evaluate(el => { el.scrollLeft = el.scrollWidth })
  const last = page.getByRole('treeitem', { name: stages.at(-1) })
  await last.click()
  await inspectSelected(page)
  const details = page.getByRole('complementary', { name: '任务详情' })
  await expect(details).toHaveCSS('transform', 'none')
  const detailsLeft = (await details.boundingBox())!.x
  await expect.poll(async () => (await last.boundingBox())!.x + (await last.boundingBox())!.width)
    .toBeLessThanOrEqual(detailsLeft)
  await expect(last).toBeInViewport({ ratio: 1 })
  const canvas = (await view.boundingBox())!
  expect(canvas.width).toBeLessThan(fullWidth)
  expect(canvas.x + canvas.width).toBeCloseTo(detailsLeft, 0)
  if (process.env.PARALLEL_EVIDENCE) {
    await artifact(info, 'canvas-and-detail.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  }
  await page.setViewportSize({ width: 850, height: 810 })
  await expect.poll(async () => {
    const box = (await view.boundingBox())!
    return Math.abs(box.x + box.width - (await details.boundingBox())!.x)
  }).toBeLessThan(1)
  await expect(last).toBeInViewport({ ratio: 1 })
  await page.setViewportSize({ width: 1280, height: 810 })
  const previous = page.getByRole('treeitem', { name: stages.at(-2) })
  await previous.click()
  await expect(details.getByRole('heading', { name: stages.at(-2) })).toBeVisible()
  await expect(previous).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(details.getByRole('heading', { name: stages.at(-1) })).toBeVisible()
  await expect(last).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(details).toHaveCount(0)
  await expect(last).toBeFocused()
  await expect.poll(async () => (await view.boundingBox())!.width).toBe(fullWidth)
})

test('animates related detail content without moving the canvas or panel', async ({ app, page }, info) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openMind(page, app, '?project=1&task=1')
  await inspectSelected(page)
  const panel = page.getByRole('complementary', { name: '任务详情' })
  await expect(panel.getByRole('button', { name: '关闭任务详情' })).toBeFocused()
  await expect(panel).toHaveCSS('transform', 'none')
  await expect(panel.getByLabel('更新状态')).toBeEnabled()
  const motion = await panel.evaluate(async element => {
    const bounds = element.getBoundingClientRect().toJSON()
    const map = document.querySelector<HTMLElement>('[data-testid="mind-scroll"]')!
    const start = { left: map.scrollLeft, top: map.scrollTop, width: map.clientWidth }
    element.querySelector<HTMLButtonElement>('[data-related-task="2"]')!.click()
    const frames = []
    for (let index = 0; index < 23; index++) {
      await new Promise(resolve => requestAnimationFrame(resolve))
      const content = element.querySelector<HTMLElement>('.inspector-content')!
      frames.push({
        opacity: Number(getComputedStyle(content).opacity), x: element.getBoundingClientRect().x,
        left: map.scrollLeft, top: map.scrollTop, width: map.clientWidth,
      })
    }
    return { bounds, start, frames }
  })
  expect(new Set(motion.frames.map(frame => frame.opacity)).size).toBeGreaterThan(3)
  expect(motion.frames.at(-1)?.opacity).toBe(1)
  for (const { x, opacity, ...camera } of motion.frames) {
    expect(x).toBe(motion.bounds.x)
    expect(camera).toEqual(motion.start)
  }
  await expect(panel.getByRole('heading', { name: '实现浏览器翻译入口' })).toBeFocused()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.locator('.app-shell')).toHaveAttribute('data-motion', 'reduced')
  await panel.getByRole('button', { name: '返回上一项任务' }).click()
  await expect(panel.getByRole('button', { name: '实现浏览器翻译入口' })).toBeFocused()
  await expect(panel.locator('.inspector-content')).toHaveCSS('animation-name', 'none')
  await artifact(info, 'related-detail-frames.json', JSON.stringify(motion, null, 2), 'application/json')
})

test('remembers separate project positions through navigation, history, search and the board', async ({ app, page, request }) => {
  await page.setViewportSize({ width: 1150, height: 810 })
  for (const projectId of [1, 2]) {
    const { tasks } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', { projectId,
      titles: Array.from({ length: 40 }, (_, i) => '计划 ' + (i+1)), status: 'todo',
    })
    if (projectId === 1) {
      let parentId = tasks[22].id
      for (let depth = 1; depth <= 7; depth++) {
        const next = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks',
          { projectId, parentId, titles: ['阶段 ' + depth], status: 'todo' })
        parentId = next.tasks[0].id
      }
    }
  }
  await openMind(page, app, '?project=1')
  const view = page.getByTestId('mind-scroll')
  const switchProject = async (name: string) => {
    const nav = await openWorkspace(page)
    await nav.getByRole('button', { name: new RegExp('^' + name) }).click()
    await expect(page.locator('.document-scope')).toHaveText(name)
  }
  const zoom = async (command: '放大导图' | '缩小导图', percent: string) => {
    await page.keyboard.press(mod + (command === '放大导图' ? '+=' : '+-'))
    await expect(page.getByLabel('导图缩放比例')).toHaveText(percent)
  }

  await zoom('放大导图', '115%')
  await view.evaluate(el => el.scrollTo(240, 1700))
  const reading = await canvasPosition(page)
  expect(reading).toEqual({ left: 240, top: 1700, zoom: 1.15 })
  await switchProject('GoMusic')
  await expect.poll(async () => (await canvasPosition(page)).top).toBe(0)
  await zoom('缩小导图', '100%')
  await view.evaluate(el => el.scrollTo(0, 900))
  const music = await canvasPosition(page)

  await switchProject('FluentRead')
  await expect.poll(() => canvasPosition(page)).toEqual(reading)
  await goBackPage(page)
  await expect.poll(() => canvasPosition(page)).toEqual(music)
  await goForwardPage(page)
  await expect.poll(() => canvasPosition(page)).toEqual(reading)

  await (await openWorkspace(page)).getByRole('button', { name: '看板', exact: true }).click()
  await expect(page.getByRole('region', { name: '任务看板' })).toBeVisible()
  await (await openWorkspace(page)).getByRole('button', { name: '任务导图', exact: true }).click()
  await expect.poll(() => canvasPosition(page)).toEqual(reading)

  const switchLayout = async (layout: 'map' | 'mind') => {
    if (layout === 'map') await followDependencyLink(page)
    else await (await openWorkspace(page)).getByRole('button', { name: '任务导图', exact: true }).click()
    await expect(view).toHaveAttribute('data-layout', layout)
  }
  await switchLayout('map')
  await zoom('缩小导图', '100%')
  await view.evaluate(el => el.scrollTo(0, 500))
  const dependencyView = await canvasPosition(page)
  expect(dependencyView.top).toBe(500)
  await switchLayout('mind')
  await expect.poll(() => canvasPosition(page)).toEqual(reading)
  await switchLayout('map')
  await expect.poll(() => canvasPosition(page)).toEqual(dependencyView)
  await switchLayout('mind')
  await expect.poll(() => canvasPosition(page)).toEqual(reading)

  await page.keyboard.press(mod + '+f')
  const search = page.getByRole('searchbox', { name: '搜索任务' })
  await search.fill('确认翻译')
  await expect(page.getByText('确认翻译交互方案', { exact: true })).toBeVisible()
  await search.fill('未匹配的任务名称')
  await expect(page.getByRole('heading', { name: '没有匹配的任务' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect.poll(() => canvasPosition(page)).toEqual(reading)

  await reloadPage(page)
  await expect.poll(() => canvasPosition(page)).toEqual(reading)
})

test('returns from details and a focused branch to the working position and card', async ({ app, page, request }, info) => {
  const added = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
    projectId: 1, titles: Array.from({ length: 40 }, (_, i) => '验收计划 ' + (i+1)), status: 'todo',
  })
  const anchorId = added.tasks[25].id
  await requestJSON(request, app, '/api/tasks', { projectId: 1, parentId: anchorId, titles: ['补充测试证据'], status: 'todo' })
  await openMind(page, app, '?project=1')
  const view = page.getByTestId('mind-scroll')
  await view.evaluate(el => el.scrollTo(0, 1900))
  const anchor = page.locator(`[data-task="${anchorId}"]`)
  await anchor.click()
  const full = await canvasPosition(page)
  await inspectSelected(page)
  await page.getByRole('button', { name: '关闭任务详情' }).click()
  await expect(anchor).toBeFocused()
  expect(await canvasPosition(page)).toEqual(full)

  await page.keyboard.press('f')
  await expect(page).toHaveURL(new RegExp('branch=' + anchorId))
  await page.keyboard.press(mod + '+=')
  await expect(page.getByLabel('导图缩放比例')).toHaveText('115%')
  await page.getByRole('button', { name: '返回全图' }).click()
  await expect(anchor).toBeFocused()
  await expect.poll(() => canvasPosition(page)).toEqual(full)

  await page.keyboard.press('f')
  await expect(page).toHaveURL(new RegExp('branch=' + anchorId))
  await expect(anchor).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '返回全图' })).toHaveCount(0)
  await expect(anchor).toBeFocused()
  await expect.poll(() => canvasPosition(page)).toEqual(full)

  await page.keyboard.press('f')
  await expect(anchor).toBeFocused()
  await page.keyboard.press('F2')
  await page.getByRole('textbox', { name: '主题标题' }).fill('已补齐验收证据')
  await page.getByRole('button', { name: '返回全图' }).click()
  await expect(anchor).toHaveText(/已补齐验收证据/)
  await expect(anchor).toBeFocused()
  await expect.poll(() => canvasPosition(page)).toEqual(full)
  if (process.env.PARALLEL_EVIDENCE) {
    await artifact(info, 'returned-canvas.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  }
})

test('uses a shared card width after upgrade, resizing and reload', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 1100, height: 650 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.addInitScript(() => {
    localStorage.setItem('parallel.canvas.cardWidths', '{"1":160,"2":176,"3":156,"4":192}')
  })
  await openMind(page, app, '?project=1&task=2')
  const viewport = page.getByTestId('mind-scroll')
  const parent = page.locator('[data-task="2"]')
  const child = page.locator('[data-task="3"]')
  const widths = () => viewport.locator('[data-task]').evaluateAll(cards =>
    cards.map(card => card.getBoundingClientRect().width))
  await expect.poll(widths).toEqual([176, 176, 176, 176])
  const first = (await parent.boundingBox())!
  const gap = (await child.boundingBox())!.x - first.x - first.width
  const frame = (await viewport.boundingBox())!
  await artifact(info, 'after.png', await page.screenshot({ animations: 'disabled', scale: 'css',
    clip: { x: frame.x, y: frame.y, width: 720, height: 405 } }), 'image/png')
  await parent.hover()
  const grip = parent.locator('..').getByRole('button', { name: '统一调整导图卡片宽度' })
  const handle = (await grip.boundingBox())!
  const x = handle.x+handle.width/2
  const y = handle.y+handle.height/2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x+136, y, { steps: 8 })
  await expect(page.locator('.mind-width-preview')).toHaveText('312 px')
  expect(await widths()).toEqual([176, 176, 176, 176])
  await viewport.evaluate(element => {
    const gaps: number[] = []
    element.addEventListener('pointerup', () => {
      const sample = () => {
        const parent = element.querySelector('[data-task="2"]')!.getBoundingClientRect()
        const child = element.querySelector('[data-task="3"]')!.getBoundingClientRect()
        gaps.push(Math.round(child.x - parent.right))
        if (gaps.length < 8) requestAnimationFrame(sample)
        else element.setAttribute('data-sampled-gaps', gaps.join(','))
      }
      requestAnimationFrame(sample)
    }, { capture: true, once: true })
  })
  await page.mouse.up()
  await expect(page.locator('.mind-width-preview')).toHaveCount(0)
  await expect(viewport).toHaveAttribute('data-sampled-gaps', Array(8).fill(Math.round(gap)).join(','))
  await expect(viewport).toHaveAttribute('data-moving', 'false')
  await expect.poll(widths).toEqual([312, 312, 312, 312])
  await page.mouse.move(frame.x + 10, frame.y + 40)
  await artifact(info, 'resized.png', await page.screenshot({ animations: 'disabled', scale: 'css',
    clip: { x: frame.x, y: frame.y, width: Math.min(856, frame.width), height: 405 } }), 'image/png')

  await reloadPage(page)
  await expect.poll(widths).toEqual([312, 312, 312, 312])
  await openMap(page, app, '?project=1&task=2')
  await expect(parent).toHaveCSS('width', '312px')
  await expect(child).toHaveCSS('width', '312px')
  await openTopicActions(page)
  await page.getByRole('button', { name: '恢复默认卡片宽度' }).click()
  await expect.poll(widths).toEqual([176, 176, 176, 176])
  const data = await requestJSON<{ tasks: { id: number; parentId: number }[] }>(request, app, '/api/workspace')
  expect(data.tasks.find(item => item.id === 3)?.parentId).toBe(2)
})

test('wraps mixed-length titles within aligned cards in both diagrams', async ({ app, page, request }, info) => {
  const title = '核对车票和住宿信息，再把沿途想去的地方和每天的出发时间记下来'
  await page.setViewportSize({ width: 960, height: 620 })
  const { projects: [{ id: projectId }] } = await requestJSON<{ projects: { id: number }[] }>(
    request, app, '/api/projects', { name: '周末出行', color: 'blue' })
  await requestJSON(request, app, '/api/tasks', { projectId, status: 'done', titles: ['选目的地'] })
  const { tasks: [{ id: parentId }] } = await requestJSON<{ tasks: { id: number }[] }>(request, app,
    '/api/tasks', { projectId, status: 'doing', titles: ['安排路线'] })
  await requestJSON(request, app, '/api/tasks', {
    projectId, parentId, dependsOn: [parentId], status: 'todo', titles: ['订车票', title],
  })

  const view = page.getByTestId('mind-scroll')
  const short = view.getByRole('treeitem', { name: '订车票', exact: true })
  const long = view.getByRole('treeitem', { name: title, exact: true })
  for (const [name, open] of [['hierarchy', openMind], ['dependencies', openMap]] as const) {
    await open(page, app, '?project=' + projectId)
    await expect(long).toBeInViewport()
    await expect.poll(() => view.locator('[data-task]').evaluateAll(cards =>
      cards.map(card => card.getBoundingClientRect().width))).toEqual([176, 176, 176, 176])
    const shortBox = (await short.boundingBox())!
    const longBox = (await long.boundingBox())!
    expect(longBox.x).toBeCloseTo(shortBox.x)
    expect(longBox.y).toBeGreaterThanOrEqual(shortBox.y + shortBox.height)
    const label = long.locator('.mind-label')
    await expect(label).toHaveText(title)
    const labelBox = (await label.boundingBox())!
    expect(labelBox.height).toBeGreaterThan(18)
    expect(labelBox.y).toBeGreaterThan(longBox.y)
    expect(labelBox.y + labelBox.height).toBeLessThan(longBox.y + longBox.height)
    await artifact(info, name + '.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  }
})

test('keeps a deep card in view when widening or resetting the diagram', async ({ app, page, request }) => {
  await page.setViewportSize({ width: 900, height: 640 })
  const { projects: [{ id: projectId }] } = await requestJSON<{ projects: { id: number }[] }>(
    request, app, '/api/projects', { name: '深层导图', color: 'blue' })
  let parentId = 0
  for (let depth = 0; depth < 7; depth++) {
    const { tasks: [{ id }] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks',
      { projectId, parentId, status: 'todo', titles: ['主题 ' + depth] })
    parentId = id
  }
  await openMind(page, app, '?project=' + projectId + '&task=' + parentId)
  const card = page.locator('[data-task="' + parentId + '"]')
  await expect(card).toBeInViewport({ ratio: .99 })
  const grip = card.locator('..').getByRole('button', { name: '统一调整导图卡片宽度' })
  await card.hover()
  const handle = (await grip.boundingBox())!
  const x = handle.x + handle.width / 2
  const y = handle.y + handle.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 100, y, { steps: 5 })
  await page.mouse.up()
  await expect(card).toHaveCSS('width', '276px')
  await expect(card).toBeInViewport({ ratio: .99 })
  await grip.dblclick()
  await expect(card).toHaveCSS('width', '176px')
  await expect(card).toBeInViewport({ ratio: .99 })
})

test('starts with one pinned navigation toggle and remembers when it is unpinned', async ({ app, page }) => {
  await openMind(page, app)
  const navigation = page.getByRole('complementary', { name: '工作区导航' })
  const close = navigation.getByRole('button', { name: '取消固定侧栏' })
  const open = page.getByRole('button', { name: '打开工作区导航' })
  const visibleToggles = page.locator('[data-sidebar-toggle]:visible')
  const main = page.locator('main')
  await expect(close).toBeVisible()
  await expect(open).toHaveCount(0)
  await expect(visibleToggles).toHaveCount(1)
  await expect(main).not.toHaveAttribute('inert', '')
  await expect(page.locator('.nav-scrim')).toHaveCount(0)
  await expect(navigation.getByText('本机工作区')).toHaveCount(0)
  expect((await main.boundingBox())!.x).toBeGreaterThan(200)
  await navigation.getByRole('button', { name: /^FluentRead/ }).click()
  await page.locator('[data-task="2"]').click()
  await expect(close).toBeVisible()
  await reloadPage(page)
  await expect(close).toBeVisible()
  await page.setViewportSize({ width: 690, height: 650 })
  await expect(navigation).toHaveCount(0)
  await open.click()
  await expect(main).toHaveAttribute('inert', '')
  await expect(visibleToggles).toHaveCount(1)
  await expect(open).toHaveCount(0)
  await navigation.getByRole('button', { name: '关闭工作区导航' }).click()
  await expect(open).toBeFocused()
  await page.setViewportSize({ width: 1280, height: 780 })
  await expect(close).toBeVisible()
  await close.click()
  await expect(navigation).toHaveCount(0)
  await expect(open).toBeFocused()
  await expect(visibleToggles).toHaveCount(1)
  await reloadPage(page)
  await expect(navigation).toHaveCount(0)
  await open.press('Enter')
  await expect(close).toBeVisible()
  await expect(visibleToggles).toHaveCount(1)
})

test('applies settings from a separate window immediately and can reopen the last view', async ({ app, page, context }) => {
  await openMind(page, app, '?project=1')
  const navigation = page.getByRole('complementary', { name: '工作区导航' })
  await page.getByRole('button', { name: '取消固定侧栏' }).click()
  await expect(navigation).toHaveCount(0)
  const first = page.locator('[data-task="2"]')
  const width = (await first.boundingBox())!.width
  const settings = await newCoveredPage(context)
  try {
    await gotoPage(settings, app + '/?window=settings')
    await settings.getByLabel('固定侧栏').check()
    await settings.getByRole('tab', { name: '画布' }).click()
    await settings.getByLabel('卡片宽度').selectOption('roomy')
    await settings.getByLabel('显示负责人').uncheck()
    await expect(navigation).toBeVisible()
    await expect(first.locator('.node-owner')).toHaveCount(0)
    await expect.poll(async () => (await first.boundingBox())!.width).toBeGreaterThan(width)
    await settings.getByRole('tab', { name: '通用' }).click()
    await settings.getByLabel('下次启动打开').selectOption('last')
    await page.getByRole('button', { name: '看板', exact: true }).click()
    await gotoPage(page, app + '/?desktop=1')
    await expect(page.getByTestId('board-card')).not.toHaveCount(0)
    await settings.getByLabel('固定侧栏').uncheck()
    await expect(navigation).toHaveCount(0)
    await settings.getByRole('button', { name: '恢复默认设置' }).click()
    await expect(settings.getByLabel('固定侧栏')).toBeChecked()
    await expect(navigation.getByRole('button', { name: '取消固定侧栏' })).toBeVisible()
    await settings.getByRole('tab', { name: '画布' }).click()
    await expect(settings.getByLabel('显示负责人')).toBeChecked()
  } finally { await closeCoveredPage(settings) }
})

test('resumes a focused branch at its saved zoom and pan while task links take priority', async ({ app, page, request }, info) => {
  await page.setViewportSize({ width: 1150, height: 810 })
  await requestJSON(request, app, '/api/tasks', {
    projectId: 1, parentId: 2, status: 'todo',
    titles: Array.from({ length: 28 }, (_, index) => '复评交付记录 ' + (index + 1)),
  })
  await openMind(page, app, '?project=1&branch=2&task=3')
  const guide = page.getByRole('dialog', { name: '设置' })
  await page.keyboard.press(mod + '+,')
  await guide.getByLabel('下次启动打开').selectOption('last')
  await page.keyboard.press('Escape')
  await page.keyboard.press(mod + '+=')
  await expect(page.getByLabel('导图缩放比例')).toHaveText('115%')
  const view = page.getByTestId('mind-scroll')
  await view.evaluate(el => el.scrollTo(0, 1100))
  const before = await canvasPosition(page)
  expect(before).toEqual({ left: 0, top: 1100, zoom: 1.15 })

  await gotoPage(page, app + '/?desktop=1')
  await expect(page).toHaveURL(/view=mind&branch=2&project=1&task=3$/)
  await expect(page.getByRole('button', { name: '返回全图' })).toBeVisible()
  await expect.poll(() => canvasPosition(page)).toEqual(before)
  await artifact(info, 'resumed-branch.png', await page.screenshot({ animations: 'disabled' }), 'image/png')

  await page.keyboard.press(mod + '+f')
  await page.getByRole('searchbox', { name: '搜索任务' }).fill('临时搜索词')
  await expect(page.getByRole('heading', { name: '没有匹配的任务' })).toBeVisible()
  await gotoPage(page, app + '/?desktop=1')
  await expect(page).toHaveURL(/view=mind&branch=2&project=1&task=3$/)
  await expect.poll(() => canvasPosition(page)).toEqual(before)

  await page.keyboard.press(mod + '+,')
  await guide.getByLabel('下次启动打开').selectOption('board')
  await page.keyboard.press('Escape')
  await gotoPage(page, app + '/?desktop=1&project=2&task=5')
  await expect(view).toHaveAttribute('data-layout', 'mind')
  await expect(page.locator('[data-task="5"]')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.document-scope')).toHaveText('GoMusic')
})

test('recovers the last workspace after a saved branch and project are removed elsewhere', async ({ app, page, request }) => {
  const { projects: [project] } = await requestJSON<{ projects: { id: number; version: number }[] }>(request, app, '/api/projects',
    { name: '临时验收项目', color: 'blue' })
  const { tasks: [task] } = await requestJSON<{ tasks: { id: number; version: number }[] }>(request, app, '/api/tasks',
    { projectId: project.id, status: 'todo', titles: ['临时分支'] })
  await openMind(page, app, '?project=' + project.id + '&branch=' + task.id + '&task=' + task.id)
  await page.evaluate(() => localStorage.setItem('parallel.preferences', JSON.stringify({ startupView: 'last' })))
  const remove = async (path: string, version: number) => {
    const result = await request.delete(app + '/api/' + path, { headers: { Origin: app }, data: { version } })
    expect(result.ok()).toBe(true)
  }
  await remove('tasks/' + task.id, task.version)
  await gotoPage(page, app + '/?desktop=1')
  await expect(page).toHaveURL(new RegExp('view=mind&project=' + project.id + '$'))
  await expect(page.getByRole('button', { name: '返回全图' })).toHaveCount(0)
  await expect(page.locator('.document-scope')).toHaveText('临时验收项目')
  await remove('projects/' + project.id, project.version)
  await gotoPage(page, app + '/?desktop=1')
  await expect(page).toHaveURL(/view=mind$/)
  await expect(page.getByTestId('mind-scroll')).toHaveAttribute('data-ready', 'true')
})
