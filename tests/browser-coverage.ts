import { createHash } from 'node:crypto'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { BrowserContext, Page, TestInfo } from '@playwright/test'

type CoverageEntry = Awaited<ReturnType<Page['coverage']['stopJSCoverage']>>[number]
type ScriptCoverage = { asset: string; sha256: string; functions: CoverageEntry['functions'] }
const checkpoints = new WeakMap<Page, { finish: () => Promise<void>; beforeNavigation: () => Promise<void> }>()
const collectors = new WeakMap<BrowserContext, (page: Page) => Promise<void>>()

export async function newCoveredPage(context: BrowserContext) {
  const page = await context.newPage()
  await collectors.get(context)?.(page)
  return page
}

export async function closeCoveredPage(page: Page) {
  try { await checkpoints.get(page)?.finish() }
  finally { await page.close() }
}

function navigate<T>(page: Page, action: () => Promise<T>) {
  const capture = checkpoints.get(page)
  return capture ? capture.beforeNavigation().then(action) : action()
}
export const gotoPage = (page: Page, ...args: Parameters<Page['goto']>) => navigate(page, () => page.goto(...args))
export const reloadPage = (page: Page, ...args: Parameters<Page['reload']>) => navigate(page, () => page.reload(...args))
export const goBackPage = (page: Page, ...args: Parameters<Page['goBack']>) => navigate(page, () => page.goBack(...args))
export const goForwardPage = (page: Page, ...args: Parameters<Page['goForward']>) => navigate(page, () => page.goForward(...args))

export async function recordBrowserCoverage(context: BrowserContext, origin: string, info: TestInfo, segment = 'workspace') {
  const directory = process.env.PARALLEL_UI_COVERAGE
  if (!directory) return
  info.annotations.push({ type: 'parallel-js-coverage', description: segment })
  const pages = new Map<Page, () => void>()
  const scripts: ScriptCoverage[] = []
  const failures: unknown[] = []
  let documents = 0

  async function snapshot(page: Page) {
    if (page.isClosed()) throw new Error('An App page closed before JavaScript coverage was collected.')
    const entries = await page.coverage.stopJSCoverage()
    for (const entry of entries) {
      if (!entry.url.startsWith(origin + '/assets/')) continue
      const asset = new URL(entry.url).pathname.slice('/assets/'.length)
      if (!/^[\w.-]+\.js$/.test(asset) || typeof entry.source !== 'string') {
        throw new Error('Browser coverage is missing the source of ' + asset)
      }
      scripts.push({ asset, functions: entry.functions, sha256: createHash('sha256').update(entry.source).digest('hex') })
    }
  }

  async function finish(page: Page) {
    const navigation = pages.get(page)
    if (!navigation) return
    pages.delete(page)
    page.off('domcontentloaded', navigation)
    checkpoints.delete(page)
    await snapshot(page)
  }

  async function start(page: Page) {
    const navigation = () => { if (page.url().startsWith(origin + '/')) documents++ }
    await page.coverage.startJSCoverage({ resetOnNavigation: false })
    page.on('domcontentloaded', navigation)
    pages.set(page, navigation)
    checkpoints.set(page, {
      finish: () => finish(page),
      async beforeNavigation() {
        if (!page.url().startsWith(origin + '/')) return
        // Capture before a reload or history traversal can discard its renderer's script records.
        await snapshot(page)
        await page.coverage.startJSCoverage({ resetOnNavigation: false })
      },
    })
  }
  for (const page of context.pages()) await start(page)
  collectors.set(context, start)
  return async () => {
    collectors.delete(context)
    for (const page of pages.keys()) {
      try { await finish(page) } catch (error) { failures.push(error) }
    }
    if (failures.length) throw new AggregateError(failures, 'Could not collect this App case coverage.')
    await mkdir(directory, { recursive: true })
    const id = createHash('sha256').update(info.testId).digest('hex')
    const report = { id: info.testId, retry: info.retry, segment, documents, scripts }
    const file = join(directory, `${id}-${info.retry}-${segment}.json.gz`)
    await writeFile(file + '.tmp', gzipSync(JSON.stringify(report), { level: 1 }))
    await rename(file + '.tmp', file)
  }
}
