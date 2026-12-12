import type { Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { attachWorkspaceSession, gotoPage, artifact, closeCoveredPage, expect, followDependencyLink, recordBrowserCoverage, test } from './fixture'

type Frame = { time: number; moving: boolean; pulsing: boolean; ghosts: number; opacity: number | null; x: number; y: number;
  distanceFromParent: number | null; completionOpacity: number | null }
async function sample(page: Page, input: 'click' | 'keydown' | 'popstate') {
  await page.evaluate(input => {
    const drawing = document.querySelector<HTMLElement>('[data-testid="mind-scroll"]')!
    const host = window as Window & { nextFrames?: Promise<Frame[]> }
    host.nextFrames = new Promise(resolve => {
      const frames: Frame[] = []
      function draw(time: number) {
        const ghost = drawing.querySelector<HTMLElement>('.mind-ghost')
        const node = drawing.querySelector<HTMLElement>('[data-mind-key="t3"]')?.parentElement
        const element = ghost ?? node
        const complete = drawing.querySelector('[data-task="2"] .mind-state[data-state="done"]')
        const rect = element?.getBoundingClientRect()
        const parent = ghost && drawing.querySelector('[data-task="2"]')?.getBoundingClientRect()
        frames.push({ time, moving: drawing.dataset.moving === 'true', pulsing: drawing.dataset.pulsing === 'true',
          ghosts: drawing.querySelectorAll('.mind-ghost').length,
          opacity: element ? Number(getComputedStyle(element).opacity) : null,
          x: rect?.left ?? 0, y: rect?.top ?? 0,
          distanceFromParent: rect && parent ? Math.hypot(rect.left-parent.left, rect.top-parent.top) : null,
          completionOpacity: complete ? Number(getComputedStyle(complete).opacity) : null })
        // Sample elapsed time so 60 Hz and 120 Hz browsers observe the same animation window.
        if (time-frames[0].time < 950) requestAnimationFrame(draw)
        else resolve(frames)
      }
      // Start once the input reaches the page, even if Playwright has to wait before sending it.
      ;(input === 'popstate' ? window : document).addEventListener(input, () => requestAnimationFrame(draw), { capture: true, once: true })
    })
  }, input)
}
async function frames(page: Page): Promise<Frame[]> {
  return await page.evaluate(() => (window as Window & { nextFrames?: Promise<Frame[]> }).nextFrames!)
}

test('animates expansion and folding in real frames and records the authoring interaction', async ({ app, browser }, info) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 780 }, locale: 'zh-CN', reducedMotion: 'no-preference',
    recordVideo: { dir: info.outputPath('video'), size: { width: 1280, height: 780 } },
  })
  await attachWorkspaceSession(context, app)
  let finishCoverage: Awaited<ReturnType<typeof recordBrowserCoverage>>
  const page = await context.newPage()
  const browserErrors: string[] = []
  page.on('pageerror', error => browserErrors.push(error.message))
  page.on('console', message => { if (['warning', 'error'].includes(message.type())) browserErrors.push(message.text()) })
  try {
    finishCoverage = await recordBrowserCoverage(context, app, info, 'motion')
    await gotoPage(page, app)
    const viewport = page.getByTestId('mind-scroll')
    await expect(viewport).toHaveAttribute('data-ready', 'true')
    const topic = page.locator('[data-mind-key="t2"]')
    await sample(page, 'click')
    await topic.click()
    await expect(topic).toBeFocused()
    const selection = await frames(page)
    expect(selection.filter(frame => frame.pulsing).length).toBeGreaterThan(6)
    await expect(viewport).toHaveAttribute('data-pulsing', 'false', { timeout: 1500 })
    await sample(page, 'keydown')
    await page.keyboard.press('Space')
    const folding = await frames(page)
    const fade = folding.filter(frame => frame.ghosts > 0)
    expect(fade.length).toBeGreaterThan(3)
    expect(new Set(fade.map(frame => frame.opacity)).size).toBeGreaterThan(3)
    expect(fade.some(frame => frame.opacity !== null && frame.opacity > .04 && frame.opacity < .85)).toBe(true)
    expect(fade[0].distanceFromParent! - fade.at(-1)!.distanceFromParent!).toBeGreaterThan(12)
    await expect(page.locator('[data-mind-key="t3"]')).toHaveCount(0)
    await expect(topic).toBeFocused()

    await sample(page, 'keydown')
    await page.keyboard.press('ArrowRight')
    const expanding = await frames(page)
    const incoming = expanding.filter(frame => frame.moving && frame.opacity !== null)
    expect(incoming.length).toBeGreaterThan(3)
    expect(incoming.some(frame => frame.opacity! < .85)).toBe(true)
    await expect(viewport).toHaveAttribute('data-moving', 'false', { timeout: 1500 })
    await expect(page.locator('.mind-mark:has(> [data-mind-key="t3"])')).toHaveCSS('opacity', '1')

    await page.keyboard.press('Enter')
    const input = page.getByRole('textbox', { name: '主题标题' })
    await expect(input).toBeFocused()
    await page.keyboard.type('Review layout', { delay: 42 })
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('mind-node').filter({ hasText: 'Review layout' })).toBeFocused()
    await page.locator('.mind-node[aria-selected="true"]').click({ button: 'right' })
    await page.getByRole('button', { name: '聚焦分支' }).click()
    await expect(page.getByRole('button', { name: '返回全图' })).toBeVisible()
    await page.getByRole('button', { name: '返回全图' }).click()
    await expect(topic).toBeVisible()
    const before = (await page.locator('[data-task="3"]').boundingBox())!.x
    await sample(page, 'popstate')
    await followDependencyLink(page)
    await expect(viewport).toHaveAttribute('data-layout', 'map')
    const switching = await frames(page)
    await expect(viewport).toHaveAttribute('data-moving', 'false', { timeout: 1500 })
    const after = (await page.locator('[data-task="3"]').boundingBox())!.x
    expect(after - before).toBeGreaterThan(100)
    expect(switching.filter(frame => frame.moving && frame.x > before + 8 && frame.x < after - 8).length).toBeGreaterThan(3)

    await topic.click()
    await sample(page, 'keydown')
    await page.keyboard.press('d')
    const completion = await frames(page)
    expect(completion.filter(frame => frame.completionOpacity !== null && frame.completionOpacity > 0 && frame.completionOpacity < 1).length)
      .toBeGreaterThan(2)
    await expect(topic).toHaveAttribute('data-state', 'done')
    await expect(page.locator('[data-task="3"]')).toHaveAttribute('data-state', 'done')

    const clip = page.video()!
    await closeCoveredPage(page)
    await artifact(info, 'mind-motion.webm', await readFile(await clip.path()), 'video/webm')
    await artifact(info, 'motion-frames.json', JSON.stringify({ selection, folding, expanding, switching, completion, browserErrors }, null, 2), 'application/json')
    expect(browserErrors).toEqual([])
  } finally {
    try { await finishCoverage?.() }
    finally { await context.close() }
  }
})

test('respects reduced motion while keeping exactly the same fold and edit semantics', async ({ app, page }) => {
  await gotoPage(page, app)
  const viewport = page.getByTestId('mind-scroll')
  await expect(viewport).toHaveAttribute('data-ready', 'true')
  const parent = page.locator('[data-mind-key="t2"]')
  await parent.click()
  await sample(page, 'keydown')
  await page.keyboard.press('Space')
  const values = await frames(page)
  expect(values.some(frame => frame.moving || frame.pulsing || frame.ghosts)).toBe(false)
  await expect(parent).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('[data-mind-key="t3"]')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('topic-editor')).toHaveCSS('animation-name', 'none')
})
