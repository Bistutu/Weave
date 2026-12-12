import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import type { AddressInfo } from 'node:net'
import { defaultCardWidth } from '../web/src/cardWidths'
import { artifact, capture, expect, test as base } from './fixture'

const types: Record<string, string> = {
  '.html': 'text/html;charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.zip': 'application/zip',
  '.deb': 'application/vnd.debian.binary-package', '.json': 'application/json', '.txt': 'text/plain;charset=utf-8',
}

const test = base.extend<{ presentation: string }>({
  presentation: async ({}, use) => {
    const productRoot = resolve(process.env.PARALLEL_SITE_DIST ?? 'site/dist')
    const server = createServer(async (request, response) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname
      const product = path.startsWith('/product/')
      const file = product ? resolve(productRoot, path.slice('/product/'.length)) : path.slice(1)
      if (product ? !file.startsWith(productRoot + sep) : !/^(ui-kit\/|web\/(src\/[^/]+\.css$|public\/brand\.svg$))/.test(file)) {
        response.writeHead(404).end()
        return
      }
      try {
        const filename = resolve(file)
        const contentType = types[extname(file)] ?? 'application/octet-stream'
        if (request.method === 'HEAD') {
          const details = await stat(filename)
          response.writeHead(details.isFile() ? 200 : 404, {
            'Content-Type': contentType, 'Content-Length': details.size,
          }).end()
        } else {
          const content = await readFile(filename)
          response.writeHead(200, { 'Content-Type': contentType }).end(content)
        }
      } catch { response.writeHead(404).end() }
    })
    await new Promise<void>((ready, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', ready)
    })
    try { await use('http://127.0.0.1:' + (server.address() as AddressInfo).port) }
    finally {
      await new Promise<void>(ready => {
        server.close(() => ready())
        server.closeAllConnections()
      })
    }
  },
})

test('product preview shows real assets and supports keyboard tabs', async ({ presentation, page }, info) => {
  await page.goto(presentation + '/product/index.html')
  const headline = page.getByRole('heading', { level: 1 })
  await expect(headline).toHaveText('把手头的事连成一张图')
  await expect(page).toHaveTitle('Weave · 把手头的事连成一张图')
  await expect(page.getByText(/安排旅行、搬家、学习或工作项目/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Weave 首页' })).toHaveText('Weave')
  await expect(page.getByRole('contentinfo')).toContainText('Weave')
  const preview = page.getByRole('region', { name: '可操作的任务画布演示' })
  await expect(preview.locator('.demo-root')).toHaveText('周末出游')
  await expect(preview.locator('[data-demo-task]')).toHaveCount(4)
  expect((await preview.locator('[data-demo-task]').first().boundingBox())!.width).toBeLessThan(170)
  await expect.poll(() => preview.locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.width)).toBeGreaterThan(500)
  const headlineBox = (await headline.boundingBox())!
  expect((await preview.boundingBox())!.x).toBeGreaterThan(headlineBox.x + headlineBox.width)
  await expect(preview).toBeInViewport({ ratio: .95 })
  const canvas = page.getByRole('tabpanel', { name: '任务画布' }).locator('img')
  await expect(canvas).toHaveAttribute('src', 'assets/details.png')
  await expect.poll(() => canvas.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1536)
  await capture(page, info, 'site-hero-desktop.png')
  await artifact(info, 'product-desktop.png', await page.screenshot({ fullPage: true, animations: 'disabled' }), 'image/png')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await expect(preview.locator('.preview-compact-title')).toBeVisible()
  await expect(preview.locator('.preview-compact-title')).toContainText('周末出游')
  await expect(preview).toBeInViewport({ ratio: .95 })
  const mobileHeadline = (await headline.boundingBox())!
  expect((await preview.boundingBox())!.y).toBeGreaterThan(mobileHeadline.y + mobileHeadline.height)
  await capture(page, info, 'site-hero-mobile.png')
  await artifact(info, 'product-mobile-canvas.png', await preview.screenshot({ animations: 'disabled' }), 'image/png')

  await page.getByRole('link', { name: '试试画布' }).press('Enter')
  await expect(preview).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(preview.getByRole('button', { name: /规划两天路线/ })).toBeFocused()
  const original = page.waitForEvent('popup')
  await page.getByRole('link', { name: '查看任务画布原图' }).click()
  const screenshot = await original
  await expect(screenshot).toHaveURL(/assets\/details\.png$/)
  await expect.poll(() => screenshot.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1536)
  await screenshot.close()

  const tabs = page.getByRole('tablist', { name: '产品功能' })
  await tabs.getByRole('tab', { name: '任务画布' }).press('End')
  await expect(tabs.getByRole('tab', { name: '独立设置' })).toBeFocused()
  const settings = page.getByRole('tabpanel', { name: '独立设置' })
  await expect.poll(() => settings.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await artifact(info, 'product-mobile.png', await page.screenshot({ fullPage: true, animations: 'disabled' }), 'image/png')
  await page.setViewportSize({ width: 320, height: 760 })
  const downloads = page.getByRole('region', { name: '下载 Weave', exact: true })
  await page.getByRole('link', { name: '下载桌面版' }).click()
  await expect(page).toHaveURL(/#download$/)
  await expect(downloads).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  const themeToggle = page.locator('[data-theme-toggle]')
  await themeToggle.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(17, 20, 25)')
  await themeToggle.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
})

test('serves desktop downloads only when a release is staged', async ({ presentation, page }, info) => {
  await page.goto(presentation + '/product/index.html#download')
  const downloads = page.getByRole('region', { name: '下载 Weave', exact: true })
  const releaseId = await downloads.locator('.platforms').getAttribute('data-release')
  const expectedRelease = process.env.PARALLEL_EXPECTED_SITE_RELEASE
  const macOnly = process.env.PARALLEL_EXPECTED_SITE_MAC_ONLY === '1'
  const configuredTargets = (process.env.PARALLEL_EXPECTED_SITE_TARGETS || undefined)?.split(',')
  if (expectedRelease) expect(releaseId).toBe(expectedRelease)
  if (macOnly || configuredTargets) expect(releaseId).not.toBeNull()
  if (releaseId === null) {
    await expect(downloads.getByText('安装包暂未上架。', { exact: true })).toBeVisible()
    await expect(downloads.getByRole('link')).toHaveCount(0)
    return
  }
  expect(releaseId).toMatch(/^\d+\.\d+\.\d+-[1-9]\d*(?:-preview-[a-f0-9]{12})?$/)
  const basePath = `downloads/${releaseId}`
  const release = await page.request.get(`${presentation}/product/${basePath}/release.json`)
  expect(release.ok()).toBe(true)
  const manifest = await release.json()
  const { version, build, minimumMacOS } = manifest
  const preview = manifest.preview === true
  const macAsset = manifest.downloads.find((asset: { platform: string }) => asset.platform === 'macos')
  const macArch = preview ? macAsset.architecture : 'universal'
  const macArchitectures: Record<string, string> = { arm64: 'Apple Silicon', x86_64: 'Intel', universal: 'Apple Silicon 和 Intel' }
  const releaseVersion = `${version}-${build}`
  expect(releaseId).toBe(preview ? `${releaseVersion}-preview-${macAsset.sha256.slice(0, 12)}` : releaseVersion)
  expect(minimumMacOS).toMatch(/^\d+(?:\.\d+)+$/)
  const macTarget = `macos/${macArch}`
  const macLink = preview ? '下载 Mac 预览版' : '下载 Mac 版'
  const guide = preview ? /Weave Preview\.app.*独立的任务和图片目录/ : /Weave Demo\.app/
  const names = {
    [macTarget]: [macLink, `weave-${releaseId}-macos-${macArch}-app.zip`],
    'windows/amd64': ['下载 Windows x64 预览版', `weave-${releaseId}-windows-amd64-preview.zip`],
    'windows/arm64': ['下载 Windows ARM64 预览版', `weave-${releaseId}-windows-arm64-preview.zip`],
    'linux/amd64': ['下载 Linux x64 预览版', `weave_${releaseId}_amd64.deb`],
    'linux/arm64': ['下载 Linux ARM64 预览版', `weave_${releaseId}_arm64.deb`],
  }
  const expectedTargets = (configuredTargets ?? (preview || macOnly ? [macTarget] : Object.keys(names))).sort()
  const expectedPlatforms = new Set(expectedTargets.map(target => target.split('/')[0]))
  await expect(downloads.locator('article.platform')).toHaveCount(expectedPlatforms.size)
  await expect(downloads.locator('article a[download]')).toHaveCount(expectedTargets.length)
  await page.setViewportSize({ width: 320, height: 760 })
  const macGuide = downloads.getByText('安装说明', { exact: true })
  await macGuide.press('Enter')
  await expect(downloads.getByText(guide)).toBeVisible()
  await macGuide.press('Enter')
  await expect(downloads.getByText(guide)).toBeHidden()
  if (expectedPlatforms.has('windows')) {
    const windowsGuide = downloads.getByText('选择架构与安装', { exact: true })
    await windowsGuide.press('Enter')
    await expect(downloads.getByRole('link', { name: 'Microsoft WebView2' })).toBeVisible()
    await windowsGuide.press('Enter')
  }
  const linuxTargets = (['linux/amd64', 'linux/arm64'] as const).filter(target => expectedTargets.includes(target))
  if (linuxTargets.length) {
    await downloads.getByText('安装 Debian 版', { exact: true }).press('Enter')
    await expect(downloads.locator('code')).toHaveCount(linuxTargets.length)
    for (const target of linuxTargets) {
      await expect(downloads.getByText(`sudo apt install ./${names[target][1]}`, { exact: true })).toBeVisible()
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await artifact(info, 'install-guide-mobile.png', await downloads.screenshot({ animations: 'disabled' }), 'image/png')

  await page.setViewportSize({ width: 1280, height: 800 })
  const mac = downloads.locator('article').filter({ has: page.getByRole('heading', { name: 'macOS', exact: true }) })
  const editionLabel = preview ? '预览版 · ' : ''
  const architectureLabel = preview ? ` · ${macArchitectures[macArch]}` : ''
  await expect(downloads.locator('.release-build')).toHaveText(`${editionLabel}${version} · 构建 ${build}`)
  await expect(mac.getByText(`macOS ${minimumMacOS.replace(/\.0$/, '')}+${architectureLabel}`, { exact: true })).toBeVisible()

  expect(manifest.downloads.map((asset: { platform: string; architecture: string }) =>
    asset.platform + '/' + asset.architecture).sort()).toEqual(expectedTargets)
  const verified = []
  for (const asset of manifest.downloads) {
    const [label, filename] = names[`${asset.platform}/${asset.architecture}` as keyof typeof names]
    expect(asset.name).toBe(filename)
    const href = `${basePath}/${filename}`
    const link = downloads.getByRole('link', { name: label, exact: true })
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute('href', href)
    await expect(link).toHaveAttribute('download', '')
    const head = await page.request.head(`${presentation}/product/${href}`)
    expect(head.ok()).toBe(true)
    expect(head.headers()['content-type']).toBe(types[extname(filename)])
    expect(Number(head.headers()['content-length'])).toBe(asset.bytes)
    const downloading = page.waitForEvent('download')
    await link.click()
    const file = await downloading
    expect(file.suggestedFilename()).toBe(filename)
    const bytes = await readFile((await file.path())!)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    expect(bytes.length).toBe(asset.bytes)
    expect(sha256).toBe(asset.sha256)
    expect(bytes.subarray(0, filename.endsWith('.deb') ? 8 : 2).toString())
      .toBe(filename.endsWith('.deb') ? '!<arch>\n' : 'PK')
    verified.push({ filename, bytes: bytes.length, sha256 })
  }
  const checksums = downloads.getByRole('link', { name: '下载校验和', exact: true })
  await expect(checksums).toHaveAttribute('href', basePath + '/SHA256SUMS.txt')
  const checksumFile = await page.request.get(`${presentation}/product/${basePath}/SHA256SUMS.txt`)
  expect(await checksumFile.text()).toBe(verified.map(asset => `${asset.sha256}  ${asset.filename}\n`).join(''))
  await artifact(info, 'verified-site-downloads.json', JSON.stringify({ version, build, verified }, null, 2), 'application/json')
  await artifact(info, 'product-downloads-desktop.png', await downloads.screenshot({ animations: 'disabled' }), 'image/png')
})

test('opens the verified image review screenshots from the features tabs', async ({ presentation, page }, info) => {
  await page.goto(presentation + '/product/index.html')
  const tabs = page.getByRole('tablist', { name: '产品功能' })
  const reviewTab = tabs.getByRole('tab', { name: '图片附件', exact: true })
  await tabs.getByRole('tab', { name: '任务进度' }).press('ArrowRight')
  await expect(reviewTab).toBeFocused()
  await expect(reviewTab).toHaveAttribute('aria-selected', 'true')
  const panel = page.getByRole('tabpanel', { name: '图片附件' })
  await expect(panel.getByRole('heading', { name: '把图片留在任务里' })).toBeVisible()
  const screenshot = panel.getByRole('img')
  const naturalWidth = () => screenshot.evaluate((image: HTMLImageElement) => image.naturalWidth)
  const options = { animations: 'disabled', scale: 'css', caret: 'hide' } as const
  await expect.poll(naturalWidth).toBe(860)
  await artifact(info, 'site-image-review-desktop.png', await panel.screenshot(options), 'image/png')
  if (!process.env.PARALLEL_CAPTURE_ONLY) {
    await expect(panel).toHaveScreenshot('site-image-review-desktop.png', { ...options, maxDiffPixelRatio: .001 })
  }
  const opened = page.waitForEvent('popup')
  await panel.getByRole('link', { name: '查看桌面图片预览原图' }).click()
  const original = await opened
  await expect(original).toHaveURL(/assets\/image-review-desktop\.png$/)
  await expect.poll(() => original.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(860)
  await original.close()

  await page.setViewportSize({ width: 320, height: 760 })
  await expect.poll(naturalWidth).toBe(341)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  expect(await tabs.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await artifact(info, 'site-image-review-narrow.png', await panel.screenshot(options), 'image/png')
  if (!process.env.PARALLEL_CAPTURE_ONLY) {
    await expect(panel).toHaveScreenshot('site-image-review-narrow.png', { ...options, maxDiffPixelRatio: .001 })
  }
})

test('moves a live preview task across branches, updates progress and supports keyboard undo', async ({ presentation, page }, info) => {
  await page.goto(presentation + '/product/index.html')
  const preview = page.getByRole('region', { name: '可操作的任务画布演示' })
  const source = preview.getByRole('button', { name: /确认集合时间/ })
  const destination = preview.locator('[data-demo-branch="departure"]')
  const departure = preview.getByRole('group', { name: '出发准备分支' })
  const itinerary = preview.getByRole('group', { name: '行程安排分支' })
  await source.hover()
  const target = (await destination.boundingBox())!
  await page.mouse.down()
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 10 })
  await expect(destination).toHaveAttribute('data-target', '')
  await artifact(info, 'website-drag-target.png', await preview.screenshot({ animations: 'disabled' }), 'image/png')
  await page.mouse.up()
  await expect(departure.getByRole('button', { name: /确认集合时间/ })).toBeVisible()
  await expect(preview.getByRole('status')).toHaveText('已移动到「出发准备」')
  await expect(preview.getByRole('complementary')).toBeHidden()
  await preview.getByRole('button', { name: '撤销' }).press('Enter')
  await expect(itinerary.getByRole('button', { name: /确认集合时间/ })).toBeFocused()
  await page.setViewportSize({ width: 1060, height: 844 })
  const detail = preview.getByRole('complementary', { name: '演示任务详情' })
  await source.press('Enter')
  await expect(detail).toBeVisible()
  await expect(preview.locator('.preview-body')).toHaveCSS('flex-direction', 'column')
  expect(await preview.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(Math.ceil((await preview.boundingBox())!.width))
  await page.keyboard.press('Escape')
  await expect(detail).toBeHidden()
  await page.setViewportSize({ width: 390, height: 844 })
  await source.press('Enter')
  await expect(detail.getByRole('heading', { name: '确认集合时间' })).toBeVisible()
  await detail.getByRole('button', { name: '标记完成' }).click()
  await expect(preview.getByText('2 / 4 完成')).toBeVisible()
  await expect(source).toHaveAttribute('data-state', 'done')
  await preview.getByRole('button', { name: '撤销' }).press('Enter')
  await expect(source).toHaveAttribute('data-state', 'review')
  await detail.getByRole('combobox', { name: '所属分支' }).selectOption('departure')
  await expect(departure.getByRole('button', { name: /确认集合时间/ })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.keyboard.press('Escape')
  await expect(detail).toBeHidden()
  await expect(source).toBeFocused()
})

test('scrolls the mobile site when a vertical touch starts on a demo card', async ({ presentation, page, context }, info) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const input = await context.newCDPSession(page)
  try {
    await input.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
    await page.goto(presentation + '/product/index.html')
    const preview = page.locator('#preview')
    const card = preview.locator('[data-demo-task="meeting"]')
    await expect(preview.getByText('横向拖卡片换分支，轻点查看详情', { exact: true })).toBeVisible()
    await expect(card).toBeInViewport()
    const box = (await card.boundingBox())!
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    const scrollTop = () => page.evaluate(() => window.scrollY)
    const before = await scrollTop()
    await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (let step = 1; step <= 8; step++) {
      await input.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - 23 * step }] })
    }
    const during = { y: await scrollTop(), drag: await card.getAttribute('data-dragging') !== null }
    await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await artifact(info, 'mobile-card-swipe.json', JSON.stringify({ before, during, after: await scrollTop() }), 'application/json')
    await expect.poll(scrollTop, { timeout: 2_000 }).toBeGreaterThan(before + 80)
    expect(during.drag).toBe(false)
    await expect(preview.locator('[data-demo-list="itinerary"]').locator('[data-demo-task="meeting"]')).toHaveCount(1)
    await expect(preview.getByRole('complementary')).toBeHidden()
    await expect(page.locator('.demo-ghost')).toHaveCount(0)

    await page.evaluate(() => new Promise<void>(resolve => {
      let last = window.scrollY
      let stable = 0
      const settle = () => {
        if (window.scrollY === last) stable += 1
        else { last = window.scrollY; stable = 0 }
        if (stable >= 3) resolve()
        else requestAnimationFrame(settle)
      }
      requestAnimationFrame(settle)
    }))
    await card.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }))
    const hasScrolled = (await card.boundingBox())!
    await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [
      { x: hasScrolled.x + hasScrolled.width / 2, y: hasScrolled.y + hasScrolled.height / 2 },
    ] })
    await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(preview.getByRole('heading', { name: '确认集合时间', exact: true })).toBeVisible()
  } finally { await input.detach() }
})

test('drags across branches by touch on a compact screen and respects reduced motion', async ({ presentation, page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto(presentation + '/product/index.html')
  const preview = page.locator('#preview')
  await preview.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)))
  const source = preview.locator('[data-demo-task="meeting"]')
  const branch = preview.locator('[data-demo-branch="departure"]')
  const from = (await source.boundingBox())!
  const to = (await branch.boundingBox())!
  expect(from.width).toBeLessThan(168)
  await source.evaluate(element => {
    const card = element as HTMLElement
    let last = card.parentElement
    const observer = new MutationObserver(() => {
      if (card.parentElement === last) return
      last = card.parentElement
      card.dataset.testMotion = card.getAnimations().some(animation => animation.playState === 'running') ? 'animated' : 'immediate'
    })
    observer.observe(card.closest('.demo-graph')!, { subtree: true, childList: true })
  })
  const x = from.x + from.width / 2
  const y = from.y + from.height / 2
  const dx = to.x + to.width / 2 - x
  const dy = to.y + to.height / 2 - y
  const input = await context.newCDPSession(page)
  await input.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  for (let step = 1; step <= 8; step++) {
    await input.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * step / 8, y: y + dy * step / 8 }] })
  }
  await expect(branch).toHaveAttribute('data-target', '')
  await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(preview.locator('[data-demo-list="departure"]').locator('[data-demo-task="meeting"]')).toBeVisible()
  await expect(source).toHaveAttribute('data-test-motion', 'animated')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await preview.getByRole('button', { name: '撤销' }).press('Enter')
  await expect(source).toHaveAttribute('data-test-motion', 'immediate')
  await input.detach()
})

test('UI examples reuse the app colors, copy the card and play the shared transitions', async ({ presentation, page, context }, info) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto(presentation + '/ui-kit/index.html')
  await expect(page.getByRole('heading', { name: '界面样例' })).toBeVisible()
  const map = page.locator('.sample-map')
  const cards = map.locator('.mind-node')
  await expect(cards).toHaveCount(2)
  for (const card of await cards.all()) await expect(card).toHaveCSS('width', defaultCardWidth('compact') + 'px')
  const shortTitle = (await cards.first().locator('.mind-label').boundingBox())!
  const longTitle = (await cards.last().locator('.mind-label').boundingBox())!
  expect(longTitle.height).toBeGreaterThan(shortTitle.height)
  const completed = page.locator('#states [data-state="done"]')
  await expect(completed).toHaveCSS('background-color', 'rgb(238, 248, 241)')
  await expect(completed.locator('.mind-label')).toHaveCSS('text-decoration-line', 'none')
  await page.getByRole('button', { name: '复制卡片示例' }).click()
  await expect(page.getByRole('status')).toHaveText('已复制')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('data-state="done"')
  await page.getByRole('button', { name: '复制设计变量' }).click()
  await expect(page.getByRole('status')).toHaveText('已复制')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('--ui-brand: #324e78')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(':root[data-theme="dark"]')
  await expect(page.locator('#controls .mind-completed-group')).toBeVisible()
  await expect(page.locator('#controls .board-card')).toBeVisible()
  await page.getByRole('group', { name: '预览主题' }).getByRole('button', { name: '深色' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(17, 20, 25)')
  await artifact(info, 'ui-kit-dark.png', await page.screenshot({ fullPage: true, animations: 'disabled' }), 'image/png')
  await page.getByRole('group', { name: '预览主题' }).getByRole('button', { name: '浅色' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.getByRole('tab', { name: '通用' }).press('ArrowDown')
  await expect(page.getByRole('tabpanel', { name: '画布' })).toBeVisible()
  await page.getByLabel('动效风格').selectOption('quiet')
  await page.getByRole('button', { name: '播放预览' }).click()
  await expect(page.locator('#motion-sample .preview-child')).toHaveCSS('animation-duration', '0.41s')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.locator('#motion-sample .preview-child')).toHaveCSS('animation-duration', '0s')
  await artifact(info, 'ui-kit.png', await page.screenshot({ fullPage: true, animations: 'disabled' }), 'image/png')
  await page.setViewportSize({ width: 390, height: 800 })
  await expect(map).toHaveCSS('flex-direction', 'column')
  expect(await map.evaluate(element => element.scrollWidth)).toBe(defaultCardWidth('compact'))
})
