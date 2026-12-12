import { test as base, expect } from '@playwright/test'
import type { Page, APIRequestContext, BrowserContext, Locator, TestInfo } from '@playwright/test'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { gotoPage, recordBrowserCoverage } from './browser-coverage'
export { closeCoveredPage, newCoveredPage, recordBrowserCoverage, gotoPage, reloadPage, goBackPage, goForwardPage } from './browser-coverage'

interface Options {
  app: string
  demo: boolean
  preview: boolean
  example: boolean
  diagnostics: { expected: (path: string, status: number, count?: number) => void }
}

const sessions = new Map<string, string>()

export async function attachWorkspaceSession(context: BrowserContext, app: string) {
  const keys = sessions.get(app)
  if (!keys) throw new Error('No isolated workspace session')
  await context.addInitScript(({ app, keys }) => {
    if (location.origin === app && !location.hash.startsWith('#weave-session=')) sessionStorage.setItem('weave.ui-session', keys)
  }, { app, keys })
}

export const test = base.extend<Options>({
  demo: [true, { option: true }],
  preview: [false, { option: true }],
  example: [false, { option: true }],
  app: async ({ demo, preview, example, context }, use, info) => {
    const directory = await mkdtemp(join(tmpdir(), 'parallel-e2e-'))
    const profile = preview ? ['-preview'] : demo ? ['-demo'] : []
    const content = demo || example ? [] : ['-empty']
    const keys = randomBytes(64).toString('hex')
    const child = spawn(resolve(process.env.PARALLEL_BIN ?? '.parallel'),
      ['-port', '0', '-open=false', '-db', join(directory, 'test.db'), ...profile, ...content],
      { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WEAVE_UI_SESSION: keys } },
    )
    let stdout = ''
    let stderr = ''
    const closed = once(child, 'close').catch(() => [])
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    let timer: ReturnType<typeof setTimeout> | undefined
    let started = false
    let finishCoverage: Awaited<ReturnType<typeof recordBrowserCoverage>>
    let origin: string | undefined
    try {
      const address = await new Promise<string>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out starting the test server')), 7000)
        child.once('error', reject)
        child.once('exit', code => reject(new Error('Test server exited: ' + code + '\n' + stderr)))
        child.stdout.on('data', chunk => {
          stdout += String(chunk)
          const url = stdout.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
          if (url) resolve(url)
        })
      })
      clearTimeout(timer)
      started = true
      origin = address
      sessions.set(address, keys)
      await attachWorkspaceSession(context, address)
      finishCoverage = await recordBrowserCoverage(context, address, info)
      await use(address)
    } finally {
      clearTimeout(timer)
      if (origin) sessions.delete(origin)
      // Close the per-test browser context first, including any speculative sockets.
      try {
        try { await finishCoverage?.() }
        finally { await context.close({ reason: 'Parallel app fixture completed' }) }
      } finally {
        const shutdownStarted = performance.now()
        const running = () => child.exitCode === null && child.signalCode === null && child.pid !== undefined
        let termination = 'already exited'
        if (running()) {
          termination = 'SIGTERM'
          child.kill('SIGTERM')
        }
        const deadline = setTimeout(() => {
          if (running()) {
            termination = 'SIGKILL'
            child.kill('SIGKILL')
          }
        }, 6_500)
        const [code, signal] = await closed
        clearTimeout(deadline)
        const shutdownMs = Math.round(performance.now() - shutdownStarted)
        await rm(directory, { recursive: true, force: true })
        const removed = await stat(directory).then(() => false, (e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOENT') return true
          throw e
        })
        await artifact(info, 'server.log', stdout + stderr, 'text/plain')
        await artifact(info, 'server-lifecycle.json', JSON.stringify({
          pid: child.pid, databaseDirectory: directory, termination, code, signal, removed, shutdownMs,
        }, null, 2) + '\n', 'application/json')
        expect(removed, 'isolated database directory removed').toBe(true)
        if (started) expect({ code, signal }, 'workspace service closed cleanly').toEqual({ code: 0, signal: null })
      }
    }
  },
  request: async ({ app, playwright }, use) => {
    const context = await playwright.request.newContext({
      extraHTTPHeaders: { 'X-Weave-UI-Session': sessions.get(app)!.slice(0, 64) },
    })
    try { await use(context) }
    finally { await context.dispose() }
  },
  diagnostics: [async ({ page, context }, use, info) => {
    const records: { kind: string; text: string; page: string; line?: number }[] = []
    const allowed = new Map<string, number>()
    const normalizeDiagnosticURL = (raw: string) => {
      try {
        const parsed = new URL(raw)
        parsed.searchParams.delete('resourceKey')
        return parsed.toString()
      } catch {
        return raw
      }
    }
    const responseKey = (url: string, status: number) => normalizeDiagnosticURL(url) + '\n' + status
    function listen(p: Page) {
      p.on('pageerror', e => records.push({ kind: 'exception', text: e.stack ?? e.message, page: p.url() }))
      p.on('console', e => {
        if (e.type() === 'warning' || e.type() === 'error') {
          records.push({ kind: e.type(), text: e.text(), page: e.location().url || p.url(), line: e.location().lineNumber })
        }
      })
    }
    listen(page)
    context.on('page', listen)
    await use({ expected: (path, status, count = 1) => {
      const key = responseKey(path, status)
      allowed.set(key, (allowed.get(key) ?? 0) + count)
    } })
    const unexpected = records.filter(item => {
      if (item.kind !== 'error' || !item.text.startsWith('Failed to load resource:')) return true
      const status = item.text.match(/status of (\d{3})\b/)?.[1]
      if (!status) return true
      const key = responseKey(item.page, Number(status))
      const count = allowed.get(key) ?? 0
      if (!count) return true
      allowed.set(key, count - 1)
      return false
    })
    await artifact(info, 'browser-diagnostics.json', JSON.stringify({ records, unexpected }, null, 2), 'application/json')
    expect(unexpected, 'browser console warnings and exceptions').toEqual([])
  }, { auto: true }],
})

export { expect }

export async function requestJSON<T>(request: APIRequestContext, app: string, path: string, data?: unknown) {
  const method = data === undefined ? 'GET' : 'POST'
  const response = await request.fetch(app + path, { method, headers: { Origin: app }, data })
  expect(response.ok(), method + ' ' + path).toBe(true)
  return await response.json() as T
}

async function openDiagram(page: Page, app: string, view: 'map' | 'mind', query: string) {
  const search = new URLSearchParams(query)
  search.set('view', view)
  await gotoPage(page, app + '/' + (search.size ? '?' + search : ''))
  const diagram = page.getByTestId('mind-scroll')
  await expect(diagram).toHaveAttribute('data-ready', 'true')
  await expect(diagram).toHaveAttribute('data-layout', view)
}

export function openMap(page: Page, app: string, query = '') { return openDiagram(page, app, 'map', query) }
export function openMind(page: Page, app: string, query = '') { return openDiagram(page, app, 'mind', query) }

export function followDependencyLink(page: Page) {
  return page.evaluate(() => {
    const route = new URL(location.href)
    route.searchParams.set('view', 'map')
    history.pushState(null, '', route)
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
}

export function mapCards(page: Page) { return page.locator('.mind-node[data-task]') }

export function measureCanvasReveal(view: Locator) {
  return view.evaluateHandle(el => {
    const calls = { scrolls: 0, boundsReads: 0 }
    el.scrollTo = new Proxy(el.scrollTo, {
      apply(method, receiver, args) {
        calls.scrolls++
        return Reflect.apply(method, receiver, args)
      },
    })
    el.getBoundingClientRect = new Proxy(el.getBoundingClientRect, {
      apply(method, receiver, args) {
        calls.boundsReads++
        return Reflect.apply(method, receiver, args)
      },
    })
    return calls
  })
}

export async function openWorkspace(page: Page) {
  const drawer = page.getByRole('complementary', { name: '工作区导航' })
  if (!await drawer.isVisible()) await page.getByRole('button', { name: '打开工作区导航' }).click()
  return drawer
}

export async function openOptions(page: Page) {
  const options = page.getByRole('region', { name: '工作区选项' })
  if (!await options.isVisible()) await page.getByRole('button', { name: '工作区选项', exact: true }).click()
  return options
}

export async function openZoomControls(page: Page) {
  await (await openOptions(page)).getByRole('button', { name: '画布缩放', exact: true }).click()
  return page.getByRole('group', { name: '画布缩放' })
}

export async function inspectSelected(page: Page) {
  await expect(page.locator('.mind-node[data-task][aria-selected="true"]')).toBeVisible()
  await openTopicActions(page)
  await page.getByRole('button', { name: '打开任务详情', exact: true }).click()
  await expect(page.getByRole('complementary', { name: '任务详情' })).toBeVisible()
}

export async function openTopicActions(page: Page) {
  const touchMenu = page.getByRole('button', { name: '更多主题操作' })
  if (await touchMenu.isVisible()) await touchMenu.click()
  else await page.locator('.mind-node[aria-selected="true"]').click({ button: 'right' })
}

export async function changeCardStatus(page: Page, card: Locator, status: string) {
  await card.getByRole('button', { name: /^更改状态 / }).click()
  await page.getByRole('group', { name: '任务状态', exact: true }).getByRole('button', { name: status, exact: true }).click()
}

export async function artifact(info: TestInfo,
  name: string, body: string | Buffer, type: string) {
  await info.attach(name, { body, contentType: type })
  const directory = process.env.PARALLEL_EVIDENCE
  if (!directory) return
  const suite = join(directory, info.title.replace(/[^a-z0-9-]+/gi, '-').replace(/^-|-$/g, ''))
  await mkdir(suite, { recursive: true })
  await writeFile(join(suite, name), body)
}

export async function addTaskField(editor: Locator, name: '备注' | '来源链接' | '前置任务') {
  await editor.getByRole('button', { name: '添加内容', exact: true }).click()
  await editor.getByRole('group', { name: '可添加内容' }).getByRole('button', { name, exact: true }).click()
}

export async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const options = { animations: 'disabled', scale: 'css', caret: 'hide' } as const
  await artifact(info, name, await page.screenshot(options), 'image/png')
  if (!process.env.PARALLEL_CAPTURE_ONLY) {
    await expect(page).toHaveScreenshot(name, { ...options, maxDiffPixelRatio: .001 })
  }
}
