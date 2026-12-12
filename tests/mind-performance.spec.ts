import { gotoPage, requestJSON, artifact, expect, measureCanvasReveal, test } from './fixture'
import type { Snapshot } from '../web/src/model'
import { frameIntervals, frameTiming, percentile } from './frame-pacing'

test.use({ demo: false })

type EntryTiming = { pressed: number; published?: number; focused?: number }

function elapsedMetric(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>, key: string) {
  const from = before.get(key), to = after.get(key)
  if (from === undefined || to === undefined) throw new Error('Missing renderer metric ' + key)
  return to - from
}

function milliseconds(seconds: number) {
  return Number((seconds * 1000).toFixed(2))
}

function rendererTime(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>) {
  const duration = (key: string) => milliseconds(elapsedMetric(before, after, key))
  return {
    rendererCpuMs: duration('TaskDuration'),
    scriptCpuMs: duration('ScriptDuration'),
    browserLayoutCpuMs: duration('LayoutDuration'),
    styleCpuMs: duration('RecalcStyleDuration'),
  }
}

test('5000-topic interactive outline with scroll and sustained keyboard entry', async ({ app, page, request }, info) => {
  test.setTimeout(90_000)
  const blankFrames = await frameIntervals(page, 18)
  const blankFrameMs = frameTiming(blankFrames)
  await artifact(info, 'blank-frame-pacing.json', JSON.stringify({ ...blankFrameMs, intervals: blankFrames }, null, 2) + '\n', 'application/json')
  for (let projectIndex = 1; projectIndex <= 10; projectIndex++) {
    const project = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects',
      { name: '并行项目 ' + projectIndex, color: projectIndex%2 ? 'blue' : 'violet' })
    const projectId = project.projects[0].id
    const groups = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks',
      { projectId, status: 'doing', titles: Array.from({ length: 5 }, (_, i) => '计划 ' + projectIndex+'.'+(i+1)) })
    for (const [index, parent] of groups.tasks.entries()) {
      await requestJSON(request, app, '/api/tasks', { projectId, parentId: parent.id, status: 'todo', dependsOn: [parent.id],
        titles: Array.from({ length: 99 }, (_, i) => '主题 ' + projectIndex+'.'+(index+1)+'.'+(i+1)) })
    }
  }
  const initial = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(initial.tasks).toHaveLength(5000)
  expect(initial.tasks.filter(task => task.parentId)).toHaveLength(4950)
  const view = page.getByTestId('mind-scroll')
  const starts: number[] = []
  for (let i = 0; i < 5; i++) {
    await gotoPage(page, app + '/?view=mind&sample=' + i)
    await expect(view).toHaveAttribute('data-ready', 'true')
    starts.push(await page.evaluate(() => performance.getEntriesByName('parallel-mind-ready').at(-1)!.startTime))
  }
  const idleFrames = await frameIntervals(page, 18)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable', { timeDomain: 'threadTicks' })
  const profiling = process.env.PARALLEL_PROFILE_TRACE === '1'
  if (profiling) {
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.setSamplingInterval', { interval: 4000 })
  }
  async function rendererMetrics() {
    return new Map((await cdp.send('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]))
  }
  async function work() {
    const cpu = (await rendererMetrics()).get('TaskDuration')
    if (cpu === undefined) throw new Error('No renderer performance metrics')
    return cpu
  }
  const startWork = await work()
  const pan = await view.evaluate(async el => {
    const samples: number[] = []
    let last = 0
    let maxMounted = 0
    for (let i = 0; i < 98; i++) {
      const time = await new Promise<number>(resolve => requestAnimationFrame(resolve))
      if (i > 6) samples.push(time-last)
      last = time
      el.scrollTo(250 + (i%50)*15, i*172)
      if (i%4 === 0) maxMounted = Math.max(maxMounted, el.querySelectorAll('[data-testid="mind-node"]').length)
    }
    return { samples, maxMounted, traversedPx: el.scrollTop }
  })
  const afterPan = await work()
  const cpuPerFrameMs = Math.round((afterPan - startWork)*1000/98*100)/100
  if (profiling) await cdp.send('Profiler.start')
  const beforeZoom = await rendererMetrics()
  const zoom = await view.evaluate(async el => {
    const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve))
    const plane = el.querySelector('.mind-plane')!
    const ink = el.querySelector<HTMLCanvasElement>('.mind-ink')!.getContext('2d')!
    const bounds = el.getBoundingClientRect()
    const card = [...el.querySelectorAll<HTMLElement>('[data-task]')].find(node => {
      const rect = node.getBoundingClientRect()
      return rect.left >= bounds.left && rect.right <= bounds.right &&
        rect.top >= bounds.top + bounds.height / 3 && rect.bottom <= bounds.bottom - bounds.height / 3
    })!
    card.focus({ preventScroll: true })
    const cardRect = card.getBoundingClientRect()
    const clientX = cardRect.left + cardRect.width / 2
    const clientY = cardRect.top + cardRect.height / 2
    const worldY = clientY - plane.getBoundingClientRect().top
    const scales: number[] = []
    const intervals: number[] = []
    let rasterRedraws = 0
    let rasterPixels = 0
    let largestRaster = 0
    let maxDrift = 0
    let last = await frame()
    const clear = ink.clearRect
    ink.clearRect = (x, y, width, height) => {
      const pixels = width * height
      rasterRedraws++
      rasterPixels += pixels
      largestRaster = Math.max(largestRaster, pixels)
      clear.call(ink, x, y, width, height)
    }
    try {
      for (let i = 0; i < 60; i++) {
        const step = i === 0 || i === 59 ? 10 : .8
        for (let sample = 0; sample < 3; sample++) {
          el.dispatchEvent(new WheelEvent('wheel', {
            clientX, clientY, bubbles: true, cancelable: true, ctrlKey: true, deltaY: i < 30 ? -step : step,
          }))
        }
        const time = await frame()
        if (i >= 4) intervals.push(time - last)
        last = time
        const scale = new DOMMatrixReadOnly(getComputedStyle(plane).transform).a
        scales.push(scale)
        maxDrift = Math.max(maxDrift, Math.abs(plane.getBoundingClientRect().top + worldY * scale - clientY))
      }
    } finally {
      ink.clearRect = clear
    }
    return { intervals, highest: Math.max(...scales), last: scales.at(-1)!, maxDrift, focused: document.activeElement === card,
      raster: { redraws: rasterRedraws, clearedPixels: rasterPixels, largest: largestRaster } }
  })
  const afterZoom = await rendererMetrics()
  const zoomWork = {
    ...rendererTime(beforeZoom, afterZoom),
    cpuPerFrameMs: milliseconds(elapsedMetric(beforeZoom, afterZoom, 'TaskDuration') / 60),
    layouts: elapsedMetric(beforeZoom, afterZoom, 'LayoutCount'),
    styleUpdates: elapsedMetric(beforeZoom, afterZoom, 'RecalcStyleCount'),
    raster: zoom.raster,
  }
  if (profiling) {
    const { profile } = await cdp.send('Profiler.stop')
    await artifact(info, 'zoom-renderer.cpuprofile', JSON.stringify(profile), 'application/json')
  }
  const idleFrameMs = frameTiming(idleFrames)
  const panFrameMs = frameTiming(pan.samples)
  const zoomFrameMs = frameTiming(zoom.intervals)
  await artifact(info, 'outline-pacing.json', JSON.stringify({
    topics: 5000, parentLinks: 4950, blankFrameMs, idleFrameMs,
    pan: { ...panFrameMs, cpuPerFrameMs, mounted: pan.maxMounted, scroll: pan.traversedPx },
    zoom: { ...zoomFrameMs, ...zoomWork, anchorDriftPx: zoom.maxDrift },
    intervals: { blank: blankFrames, idle: idleFrames, pan: pan.samples, zoom: zoom.intervals },
  }, null, 2) + '\n', 'application/json')
  expect(zoomWork.raster.redraws, 'dense connector redraws over 60 continuous zoom frames').toBeLessThan(12)

  await page.keyboard.press('ControlOrMeta+f')
  const search = page.getByRole('searchbox', { name: '搜索任务' })
  await expect(search).toBeFocused()
  const searchWork = await work()
  const searchSamples = await search.evaluate(async (input, ids) => {
    const field = input as HTMLInputElement
    const view = document.querySelector('[data-testid="mind-scroll"]')!
    const canvas = view.closest('.mind-shell')!
    const measurements: { id: number; update: number; elapsed: number }[] = []
    for (const id of ids) {
      const result = () => !canvas.hasAttribute('hidden') && view.querySelector(`[data-task="${id}"]:not(.context)`)
      const started = performance.now()
      field.value = '#' + id
      field.dispatchEvent(new Event('input', { bubbles: true }))
      await Promise.resolve()
      // Include the lazy filter module in the first result's timing.
      if (!measurements.length && !result()) {
        await new Promise<void>((resolve, reject) => {
          const observer = new MutationObserver(() => {
            if (!result()) return
            clearTimeout(timeout)
            observer.disconnect()
            resolve()
          })
          const timeout = setTimeout(() => {
            observer.disconnect()
            reject(new Error('Missing first search result #' + id))
          }, 6000)
          observer.observe(canvas, { attributes: true, childList: true, subtree: true })
        })
      }
      const update = performance.now() - started
      const nextFrame = await new Promise<number>(resolve => requestAnimationFrame(() => resolve(performance.now())))
      if (!result()) throw new Error('Missing search result #' + id)
      measurements.push({ id, update, elapsed: nextFrame - started })
    }
    return measurements
  }, [501, 5000, 4205, 1498, 2706, 4999, 2200, 3708, 4002, 1260, 3475, 2105])
  const searchCpuMs = Number(((await work() - searchWork) * 1000).toFixed(2))
  const following = searchSamples.slice(1)
  const searchTiming = { queries: searchSamples.length, cpuMs: searchCpuMs, firstMs: searchSamples[0].elapsed,
    updateP50: percentile(following.map(sample => sample.update), .5),
    updateP95: percentile(following.map(sample => sample.update), .95),
    frameWaitP95: percentile(following.map(sample => sample.elapsed - sample.update), .95),
    followingP95: percentile(following.map(sample => sample.elapsed), .95), samples: searchSamples }
  await artifact(info, 'outline-search.json', JSON.stringify(searchTiming, null, 2), 'application/json')
  await expect(search).toBeFocused()
  expect.soft(searchTiming.followingP95, 'search result updates after the first query').toBeLessThan(100)
  await gotoPage(page, app + '/?view=mind&project=1&task=1')
  await expect(view).toHaveAttribute('data-ready', 'true')
  await page.locator('[data-mind-key="t1"]').focus()
  await page.evaluate(() => {
    const host = window as Window & { draftTime?: number[]; entries?: EntryTiming[] }
    host.draftTime = []
    host.entries = []
    let draftMark = 0
    let saving: { editor: HTMLElement; timing: EntryTiming } | undefined
    const observer = new MutationObserver(() => {
      if (saving && saving.timing.published === undefined && !saving.editor.isConnected) {
        saving.timing.published = performance.now()
      }
    })
    observer.observe(document.querySelector('.mind-scroll')!, { childList: true, subtree: true })
    document.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return
      const element = event.target as HTMLElement
      if (element.hasAttribute('data-mind-key')) draftMark = performance.now()
      if (element.hasAttribute('data-topic-editor')) {
        saving = { editor: element, timing: { pressed: performance.now() } }
        host.entries!.push(saving.timing)
      }
    }, { capture: true })
    document.addEventListener('focusin', event => {
      const element = event.target as HTMLElement
      if (draftMark && element.hasAttribute('data-topic-editor')) {
        host.draftTime!.push(performance.now()-draftMark)
        draftMark = 0
      }
      if (saving && element.hasAttribute('data-mind-key')) {
        const focused = performance.now()
        saving.timing.published ??= focused
        saving.timing.focused = focused
        saving = undefined
      }
    })
  })
  const revealCalls = await measureCanvasReveal(view)
  if (profiling) await cdp.send('Profiler.start')
  const beforeEntry = await rendererMetrics()
  for (let i = 0; i < 40; i++) {
    const title = '连续输入 · 结论 ' + String(i+1).padStart(2,'0')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('textbox', { name: '主题标题' })).toBeFocused()
    await page.keyboard.insertText(title)
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('mind-node').filter({ hasText: title })).toBeFocused()
  }
  const afterEntry = await rendererMetrics()
  const cameraWork = await revealCalls.jsonValue()
  await revealCalls.dispose()
  const entryWork = rendererTime(beforeEntry, afterEntry)
  if (profiling) {
    const { profile } = await cdp.send('Profiler.stop')
    await artifact(info, 'entry-renderer.cpuprofile', JSON.stringify(profile), 'application/json')
  }
  await cdp.detach()
  const measured = await page.evaluate(() => {
    const host = window as Window & { draftTime?: number[]; entries?: EntryTiming[] }
    const fetches = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
      .filter(entry => entry.initiatorType === 'fetch' && entry.startTime >= host.entries![0].pressed - 1)
    const requests = fetches.filter(entry => new URL(entry.name).pathname === '/api/tasks')
      .map(entry => ({ request: entry.startTime, response: entry.responseEnd }))
    const workspaceReads = fetches.filter(entry => new URL(entry.name).pathname === '/api/workspace').map(entry => entry.startTime)
    return { draft: host.draftTime!, entries: host.entries!, requests, workspaceReads }
  })
  const finalSnapshot = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(finalSnapshot.tasks).toHaveLength(5040)
  expect(finalSnapshot.tasks.filter(task => task.title.startsWith('连续输入')).length).toBe(40)
  expect(measured.draft).toHaveLength(40)
  expect(measured.entries).toHaveLength(40)
  expect(measured.requests).toHaveLength(40)
  const phases = measured.entries.map(({ pressed, published, focused }, index) => {
    const { request, response } = measured.requests[index]
    expect(request).toBeGreaterThanOrEqual(pressed - 1)
    expect(response).toBeGreaterThanOrEqual(request)
    expect(published).toBeGreaterThanOrEqual(response - 1)
    expect(focused).toBeGreaterThanOrEqual(published!)
    return {
      prepare: Math.max(0, request - pressed), localRequest: response - request,
      publish: Math.max(0, published! - response), focus: focused! - published!, total: focused! - pressed,
      workspaceReads: measured.workspaceReads.filter(time => time >= pressed && time < (measured.entries[index+1]?.pressed ?? Infinity)).length,
    }
  })
  await artifact(info, 'continuous-entry.json', JSON.stringify(phases, null, 2) + '\n', 'application/json')
  const metrics = {
    topics: 5000, parentLinks: 4950, projects: 10,
    mapReadyMs: { attempts: starts.length, median: Math.round([...starts].sort((a,b) => a-b)[2]), max: Math.round(Math.max(...starts)) },
    blankFrameMs, idleFrameMs,
    pan: { p95: panFrameMs.p95, frames: pan.samples.length, cpuPerFrameMs, mounted: pan.maxMounted, scroll: pan.traversedPx },
    zoom: { p95: zoomFrameMs.p95, frames: zoom.intervals.length, ...zoomWork, highest: zoom.highest,
      finalScale: zoom.last, anchorDriftPx: Number(zoom.maxDrift.toFixed(2)), focused: zoom.focused },
    keyboard: {
      attempts: measured.draft.length, draftFocusP95Ms: percentile(measured.draft, .95),
      ...entryWork,
      cameraWork,
      saveAndFocusP95Ms: percentile(phases.map(sample => sample.total), .95),
      workspaceReads: measured.workspaceReads.length,
      prepareP95Ms: percentile(phases.map(sample => sample.prepare), .95),
      localRequestP95Ms: percentile(phases.map(sample => sample.localRequest), .95),
      publishP95Ms: percentile(phases.map(sample => sample.publish), .95),
      focusP95Ms: percentile(phases.map(sample => sample.focus), .95),
    },
  }
  await artifact(info, 'mind-metrics.json', JSON.stringify(metrics, null, 2), 'application/json')
  console.log(JSON.stringify(metrics))
  expect(metrics.mapReadyMs.max).toBeLessThan(1000)
  const clock = `blank P95 ${blankFrameMs.p95} ms, idle P95 ${idleFrameMs.p95} ms`
  expect.soft(metrics.pan.p95, `outline scroll frame pacing (${clock})`).toBeLessThan(34)
  expect(metrics.pan.cpuPerFrameMs).toBeGreaterThan(0)
  expect(metrics.pan.cpuPerFrameMs).toBeLessThan(12)
  expect(metrics.pan.mounted).toBeLessThan(150)
  expect(metrics.pan.scroll).toBeGreaterThan(10000)
  expect.soft(metrics.zoom.p95, `outline zoom frame pacing (${clock})`).toBeLessThan(34)
  expect(metrics.zoom.highest).toBeGreaterThan(1.15)
  expect(metrics.zoom.finalScale).toBeCloseTo(1, 3)
  expect(metrics.zoom.anchorDriftPx).toBeLessThan(4)
  expect(metrics.zoom.focused).toBe(true)
  expect(metrics.keyboard.draftFocusP95Ms).toBeLessThan(75)
  expect(metrics.keyboard.saveAndFocusP95Ms).toBeLessThan(180)
  expect(metrics.keyboard.rendererCpuMs).toBeGreaterThan(0)
})
