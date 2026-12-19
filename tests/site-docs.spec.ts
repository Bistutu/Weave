import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import type { AddressInfo } from 'node:net'
import { artifact, expect, test as base } from './fixture'

const mimeTypes: Record<string, string> = {
  '.html': 'text/html;charset=utf-8',
  '.css': 'text/css;charset=utf-8',
  '.js': 'text/javascript;charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.txt': 'text/plain;charset=utf-8',
}

const test = base.extend<{ siteOrigin: string }>({
  siteOrigin: async ({}, use) => {
    const root = resolve(process.env.PARALLEL_SITE_DIST ?? 'site/dist')
    const server = createServer(async (req, res) => {
      const rawPath = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
      const relPath = rawPath === '/' ? 'index.html' : rawPath.replace(/^\/+/, '')
      const target = resolve(root, relPath)
      if (!target.startsWith(root + sep)) {
        res.writeHead(404).end()
        return
      }
      try {
        const body = await readFile(target)
        res.writeHead(200, { 'Content-Type': mimeTypes[extname(target)] ?? 'application/octet-stream' }).end(body)
      } catch {
        res.writeHead(404).end()
      }
    })
    await new Promise<void>((ready, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', ready)
    })
    try {
      await use('http://127.0.0.1:' + (server.address() as AddressInfo).port)
    } finally {
      await new Promise<void>(ready => {
        server.close(() => ready())
        server.closeAllConnections()
      })
    }
  },
})

test('site/dist/assets/ui-tokens.css is 100% byte-identical to web/src/ui-tokens.css', async () => {
  const [siteTokens, appTokens] = await Promise.all([
    readFile(resolve('site/dist/assets/ui-tokens.css')),
    readFile(resolve('web/src/ui-tokens.css')),
  ])
  expect(siteTokens.equals(appTokens)).toBe(true)
})

test('official site supports EN/ZH toggle, Light/Dark theme, live canvas + 4-view showcase, and mobile layout', async ({ siteOrigin, page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(siteOrigin + '/index.html')

  // Minimal 3-link header, 2-button hero, and zero horizontal overflow
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect(page.locator('header nav a')).toHaveCount(3)
  await expect(page.locator('.hero-actions a')).toHaveCount(2)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('把手头的事连成一张图')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440)

  // Verify zero broken images across the entire landing page
  const brokenImages = await page.evaluate(async () => {
    const imgs = [...document.querySelectorAll('img')]
    await Promise.all(imgs.map(img => img.complete ? Promise.resolve() : new Promise(r => {
      img.addEventListener('load', r, { once: true })
      img.addEventListener('error', r, { once: true })
      img.loading = 'eager'
    })))
    return imgs.filter(img => img.naturalWidth === 0).map(img => img.getAttribute('src'))
  })
  expect(brokenImages).toEqual([])

  // Interactive 4-View Sync Showcase + v0.9.0 layouts, HITL review & ⌘K palette on homepage
  const viewsDemo = page.locator('#views [data-weave-demo="views-sync"]')
  await expect(viewsDemo).toBeVisible()
  await expect(viewsDemo.locator('.wv-mini-map')).toHaveAttribute('data-layout', 'flextree')
  await viewsDemo.locator('[data-layout-mode="two-sided"]').click()
  await expect(viewsDemo.locator('.wv-mini-map')).toHaveAttribute('data-layout', 'two-sided')
  await viewsDemo.locator('[data-layout-mode="org"]').click()
  await expect(viewsDemo.locator('.wv-mini-map')).toHaveAttribute('data-layout', 'org')
  await viewsDemo.locator('[data-layout-mode="flextree"]').click()
  await expect(viewsDemo.locator('.wv-mini-map')).toHaveAttribute('data-layout', 'flextree')

  // Live HITL Agent Review: Approve unlocks downstream blocked task in real time
  await expect(viewsDemo.locator('[data-hitl-panel="ui"]')).toBeVisible()
  await expect(viewsDemo.locator('[data-task-id="notes"]')).toHaveAttribute('data-state', 'blocked')
  await expect(viewsDemo.locator('[data-blocked-count]')).toHaveAttribute('data-blocked-count', '2')
  await viewsDemo.locator('[data-hitl-approve="ui"]').click()
  await expect(viewsDemo.locator('[data-task-id="ui"]')).toHaveAttribute('data-state', 'done')
  await expect(viewsDemo.locator('[data-task-id="notes"]')).toHaveAttribute('data-state', 'waiting')
  await expect(viewsDemo.locator('[data-task-id="notes"]')).toHaveAttribute('data-just-unlocked', 'true')
  await expect(viewsDemo.locator('[data-blocked-count]')).toHaveAttribute('data-blocked-count', '1')
  await viewsDemo.locator('[data-demo-reset]').click()
  await expect(viewsDemo.locator('[data-task-id="notes"]')).toHaveAttribute('data-state', 'blocked')

  // Quick ⌘K command bar inside the demo jumps between views
  await viewsDemo.locator('[data-demo-cmdk-trigger]').click()
  const cmdkDialog = viewsDemo.locator('[data-demo-cmdk-dialog]')
  await expect(cmdkDialog).toBeVisible()
  const cmdkInput = cmdkDialog.locator('[data-demo-cmdk-input]')
  await cmdkInput.fill('看板')
  await cmdkInput.press('Enter')
  await expect(cmdkDialog).toBeHidden()
  await expect(viewsDemo.locator('.wv-mini-board')).toBeVisible()

  await viewsDemo.locator('[data-view-tab="dep"]').click()
  await expect(viewsDemo.locator('.wv-dep-grid')).toBeVisible()
  await viewsDemo.locator('[data-view-tab="leaves"]').click()
  await expect(viewsDemo.locator('.wv-leaves-grid')).toBeVisible()
  await viewsDemo.locator('[data-view-tab="board"]').click()
  await expect(viewsDemo.locator('.wv-mini-board')).toBeVisible()
  await viewsDemo.locator('[data-view-tab="map"]').click()

  // Live EN toggle + interactive canvas & showcase translation + persistence across reload
  await page.locator('[data-lang-toggle]').click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Weave your work')
  await expect(page.locator('.demo-root')).toHaveText('Weekend Trip')
  await expect(page.locator('#preview')).toContainText('Plan 2-day route')
  await expect(viewsDemo).toContainText('Kanban Board')

  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.locator('.demo-root')).toHaveText('Weekend Trip')

  // Light / Dark theme toggle & canvas redraw
  await page.locator('[data-theme-toggle]').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(17, 20, 25)')
  await expect.poll(() => page.locator('#preview canvas').evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(400)
  await artifact(info, 'site-en-dark-1440.png', await page.screenshot({ fullPage: true, animations: 'disabled' }), 'image/png')

  // Switch back to light + ZH via query string
  await page.locator('[data-theme-toggle]').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await page.goto(siteOrigin + '/index.html?lang=zh')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('把手头的事连成一张图')

  // Mobile 390px layout check — zero horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await artifact(info, 'site-zh-mobile-390.png', await page.screenshot({ fullPage: true, animations: 'disabled' }), 'image/png')
})

test('8-chapter bilingual docs portal supports interactive HTML diagrams, keyboard search, EN/ZH, Dark mode, and mobile drawer', async ({ siteOrigin, page, context }, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(siteOrigin + '/docs.html')

  // Default ZH docs render and zero horizontal overflow
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect(page.locator('[data-docs-article] h1')).toHaveText('快速开始')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440)

  // Navigate through all 8 categorized chapters in sidebar
  const expectedGuideIds = ['guide', 'views', 'canvas', 'shortcuts', 'details', 'backup', 'agent', 'faq']
  await expect(page.locator('[data-guide-id]')).toHaveCount(8)
  for (const id of expectedGuideIds) {
    await page.locator(`[data-guide-id="${id}"]`).click()
    await expect(page.locator(`[data-guide-id="${id}"]`)).toHaveAttribute('aria-current', 'page')
    await expect(page.locator('[data-docs-article] h1')).toBeVisible()
    await expect(page.locator('[data-docs-toc] a').first()).toBeVisible()
  }

  // Verify interactive HTML visuals render cleanly inside docs chapters
  await page.locator('[data-guide-id="views"]').click()
  const docsViewsDemo = page.locator('[data-weave-demo="views-sync"]')
  await expect(docsViewsDemo).toBeVisible()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  await expect(docsViewsDemo.locator('[data-demo-cmdk-dialog]')).toBeVisible()
  await docsViewsDemo.locator('[data-demo-cmdk-input]').fill('org')
  await docsViewsDemo.locator('[data-demo-cmdk-input]').press('Enter')
  await expect(docsViewsDemo.locator('.wv-mini-map')).toHaveAttribute('data-layout', 'org')
  await expect(page.locator('[data-weave-demo="status-anatomy"] .wv-task-card')).toHaveCount(6)

  await page.locator('[data-guide-id="canvas"]').click()
  await expect(page.locator('[data-weave-demo="drop-zone"]')).toBeVisible()

  await page.locator('[data-guide-id="shortcuts"]').click()
  await expect(page.locator('[data-weave-demo="shortcuts-sheet"] kbd').first()).toBeVisible()

  await page.locator('[data-guide-id="backup"]').click()
  await expect(page.locator('[data-weave-demo="local-arch"] .wv-flow-node')).toHaveCount(4)

  // Deep-link hash navigation to Agent guide + interactive boundary + code copy button
  await page.goto(siteOrigin + '/docs.html#agent')
  await expect(page.locator('[data-docs-article] h1')).toHaveText('连接 AI Agent（MCP）')
  await expect(page.locator('[data-weave-demo="mcp-boundary"]')).toBeVisible()
  await page.locator('[data-docs-article] .copy-btn').first().click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('WEAVE_AGENT_TOKEN')

  // Keyboard '/' search across docs
  await page.locator('[data-docs-article] h1').click()
  await page.keyboard.press('/')
  const searchInput = page.locator('[data-docs-search]')
  await expect(searchInput).toBeFocused()
  await searchInput.fill('WebView2')
  const firstResult = page.locator('.docs-search-item').first()
  await expect(firstResult).toBeVisible()
  await firstResult.click()
  await expect(page.locator('[data-docs-search-results]')).toBeHidden()

  // Live EN toggle + search in English
  await page.locator('[data-lang-toggle]').click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await page.locator('[data-guide-id="guide"]').click()
  await expect(page.locator('[data-docs-article] h1')).toHaveText('Quick Start')
  await searchInput.fill('VACUUM')
  await expect(page.locator('.docs-search-item').first()).toContainText('Backups')
  await page.locator('.docs-search-item').first().click()
  await expect(page.locator('[data-docs-article] h1')).toHaveText('Local Data, Backups & Privacy')

  // Dark theme toggle on docs portal
  await page.locator('[data-theme-toggle]').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(17, 20, 25)')
  await page.evaluate(() => window.scrollTo(0, 0))
  await artifact(info, 'docs-en-dark-1440.png', await page.screenshot({ fullPage: true, animations: 'disabled' }), 'image/png')

  // Mobile 390px layout + sidebar drawer open/close + zero overflow
  await page.locator('[data-theme-toggle]').click()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.locator('[data-docs-menu]').click()
  await expect(page.locator('[data-docs-sidebar]')).toHaveAttribute('data-open', 'true')
  await page.locator('[data-guide-id="agent"]').click()
  await expect(page.locator('[data-docs-sidebar]')).toHaveAttribute('data-open', 'false')
  await expect(page.locator('[data-docs-article] h1')).toHaveText('AI Agents & MCP')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await artifact(info, 'docs-mobile-390.png', await page.screenshot({ fullPage: true, animations: 'disabled' }), 'image/png')
})

test('hydrates live GitHub Releases with OS detection, SHA256SUMS link, EN/ZH sync, and graceful fallback', async ({ siteOrigin, page }) => {
  const mockRelease = {
    tag_name: 'v0.9.0',
    html_url: 'https://github.com/Bistutu/Weave/releases/tag/v0.9.0',
    published_at: '2026-12-19T12:00:00Z',
    assets: [
      { name: 'weave-0.9.0-42-macos-universal-app.zip', size: 19240000, browser_download_url: 'https://github.com/Bistutu/Weave/releases/download/v0.9.0/weave-0.9.0-42-macos-universal-app.zip' },
      { name: 'weave-0.9.0-42-windows-amd64-preview.zip', size: 11800000, browser_download_url: 'https://github.com/Bistutu/Weave/releases/download/v0.9.0/weave-0.9.0-42-windows-amd64-preview.zip' },
      { name: 'weave-0.9.0-42-windows-arm64-preview.zip', size: 11200000, browser_download_url: 'https://github.com/Bistutu/Weave/releases/download/v0.9.0/weave-0.9.0-42-windows-arm64-preview.zip' },
      { name: 'weave_0.9.0-42_amd64.deb', size: 10900000, browser_download_url: 'https://github.com/Bistutu/Weave/releases/download/v0.9.0/weave_0.9.0-42_amd64.deb' },
      { name: 'weave_0.9.0-42_arm64.deb', size: 10500000, browser_download_url: 'https://github.com/Bistutu/Weave/releases/download/v0.9.0/weave_0.9.0-42_arm64.deb' },
      { name: 'SHA256SUMS.txt', size: 512, browser_download_url: 'https://github.com/Bistutu/Weave/releases/download/v0.9.0/SHA256SUMS.txt' },
    ],
  }

  await page.route('https://api.github.com/repos/Bistutu/Weave/releases/latest', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockRelease) }),
  )

  // 1. macOS visitor sees macOS Universal recommended first + live v0.9.0 badge + SHA256SUMS.txt
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(siteOrigin + '/index.html?liveReleases=1&os=macos#download')
  const downloads = page.locator('#download .platforms')
  await expect(downloads).toHaveAttribute('data-live-status', 'ready')
  await expect(downloads.locator('[data-live-release-tag]')).toHaveText('v0.9.0')
  await expect(downloads.locator('article.platform').first()).toHaveAttribute('data-platform-os', 'macos')
  await expect(downloads.locator('article.platform').first()).toHaveAttribute('data-recommended', 'true')
  await expect(downloads.locator('[data-release-asset="weave-0.9.0-42-macos-universal-app.zip"]')).toHaveClass(/\bprimary\b/)
  await expect(downloads.locator('[data-release-checksums]')).toHaveAttribute(
    'href',
    'https://github.com/Bistutu/Weave/releases/download/v0.9.0/SHA256SUMS.txt',
  )

  // Live EN toggle re-renders hydrated release cards without losing live assets
  await page.locator('[data-lang-toggle]').click()
  await expect(downloads.locator('[data-release-asset="weave-0.9.0-42-macos-universal-app.zip"]')).toHaveText('Download for macOS')
  await expect(downloads.locator('[data-release-checksums]')).toContainText('SHA256SUMS.txt')

  // 2. Windows ARM64 visitor sees Windows promoted first with ARM64 as primary
  await page.goto(siteOrigin + '/index.html?liveReleases=1&os=windows&arch=arm64&lang=zh#download')
  await expect(downloads).toHaveAttribute('data-live-status', 'ready')
  await expect(downloads.locator('article.platform').first()).toHaveAttribute('data-platform-os', 'windows')
  await expect(downloads.locator('[data-release-asset="weave-0.9.0-42-windows-arm64-preview.zip"]')).toHaveClass(/\bprimary\b/)

  // 3. Linux x64 visitor sees Linux promoted first with amd64 .deb as primary
  await page.goto(siteOrigin + '/index.html?liveReleases=1&os=linux&arch=amd64&lang=zh#download')
  await expect(downloads).toHaveAttribute('data-live-status', 'ready')
  await expect(downloads.locator('article.platform').first()).toHaveAttribute('data-platform-os', 'linux')
  await expect(downloads.locator('[data-release-asset="weave_0.9.0-42_amd64.deb"]')).toHaveClass(/\bprimary\b/)

  // 4. Empty or unavailable release assets gracefully fall back to direct GitHub Releases link instead of dead placeholder text
  await page.unroute('https://api.github.com/repos/Bistutu/Weave/releases/latest')
  await page.route('https://api.github.com/repos/Bistutu/Weave/releases/latest', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tag_name: 'v0.9.0', assets: [] }) }),
  )
  await page.goto(siteOrigin + '/index.html?liveReleases=1&lang=zh#download')
  await expect(downloads).toHaveAttribute('data-live-status', 'fallback')
  await expect(downloads.locator('[data-release-fallback-link]')).toHaveAttribute(
    'href',
    'https://github.com/Bistutu/Weave/releases/latest',
  )
  await expect(downloads).not.toContainText('安装包暂未上架。')

  // Zero horizontal overflow on 390px mobile
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
