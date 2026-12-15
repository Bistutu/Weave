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

  // Interactive 4-View Sync Showcase on homepage
  const viewsDemo = page.locator('#views [data-weave-demo="views-sync"]')
  await expect(viewsDemo).toBeVisible()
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
  await expect(page.locator('[data-weave-demo="views-sync"]')).toBeVisible()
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
