import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { gunzipSync } from 'node:zlib'
import type { BrowserContext, Page, TestInfo } from '@playwright/test'
import { RUNTIME_MODULE_ID } from 'rolldown'
import { closeCoveredPage, gotoPage, newCoveredPage, recordBrowserCoverage, reloadPage } from './browser-coverage.ts'
import { checkedBuild } from '../tools/browser-coverage/build.mjs'
import { compilerChunks } from '../tools/browser-coverage/build-maps.mjs'

const origin = 'http://127.0.0.1:8000'

test('recognizes only Vite and Rolldown helper modules as unmapped compiler chunks', () => {
  const preload = '\0vite/preload-helper.js'
  const chunk = (fileName: string, moduleIds: string[]) => ({ type: 'chunk', fileName, moduleIds })
  assert.deepEqual(compilerChunks({
    runtime: chunk('assets/rolldown-runtime.js', [RUNTIME_MODULE_ID]),
    preload: chunk('assets/preload-helper.js', [preload]),
    mixed: chunk('assets/main.js', [preload, '/web/src/main.ts']),
    similarName: chunk('assets/preload-helper-abc.js', ['/web/src/preload-helper.js']),
    asset: { type: 'asset', fileName: 'assets/main.css' },
  }), ['assets/rolldown-runtime.js', 'assets/preload-helper.js'])
})

test('verifies unmapped compiler helpers while requiring mappings for app code', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'parallel-coverage-build-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const assets = join(directory, 'assets')
  await mkdir(assets)
  const appScript = 'export const app = 1;'
  const runtime = 'export const compilerHelper = 1;'
  const binary = join(directory, 'service')
  await writeFile(binary, appScript + runtime)
  await writeFile(join(assets, 'index.js'), appScript)
  await writeFile(join(assets, 'runtime.js'), runtime)
  const source = join(import.meta.dirname, '../web/src/taskImageDrop.ts')
  await writeFile(join(assets, 'index.js.map'), JSON.stringify({
    sources: [source], sourcesContent: [await readFile(source, 'utf8')],
  }))
  await assert.rejects(checkedBuild(directory, binary), { code: 'ENOENT' })
  await writeFile(join(directory, 'coverage-compiler-chunks.json'), JSON.stringify(['assets/runtime.js']))
  const measured = await checkedBuild(directory, binary)
  assert.deepEqual(measured.unmappedCompilerChunks, ['runtime.js'])
  assert.equal(measured.bundles.get('runtime.js')!.includesAppSource, false)
  assert.deepEqual([...measured.mappedSources], ['web/src/taskImageDrop.ts'])
  await rm(join(assets, 'index.js.map'))
  await assert.rejects(checkedBuild(directory, binary), { code: 'ENOENT' })
})

class SimulatedPage extends EventEmitter {
  private address = 'about:blank'
  private closed = false
  private collecting = false
  private scripts: string[] = []

  url() { return this.address }
  isClosed() { return this.closed }
  async close() { this.closed = true }
  async goto(address: string) {
    this.address = new URL(address).href
    this.scripts = [this.address.endsWith('settings') ? 'SettingsWindow.js' : 'index.js']
    this.emit('domcontentloaded')
  }
  async reload() { await this.goto(this.address) }
  execute(asset: string) { this.scripts.push(asset) }

  readonly coverage = {
    startJSCoverage: async () => {
      assert.equal(this.collecting, false)
      this.collecting = true
    },
    stopJSCoverage: async () => {
      assert.equal(this.closed, false)
      assert.equal(this.collecting, true)
      this.collecting = false
      return this.scripts.map(asset => ({ url: origin + '/assets/' + asset, source: asset, functions: [] }))
    },
  }
}

test('keeps coverage from a replaced document and a settings window that closes early', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'parallel-coverage-unit-'))
  const prior = process.env.PARALLEL_UI_COVERAGE
  process.env.PARALLEL_UI_COVERAGE = directory
  t.after(async () => {
    if (prior === undefined) delete process.env.PARALLEL_UI_COVERAGE
    else process.env.PARALLEL_UI_COVERAGE = prior
    await rm(directory, { recursive: true, force: true })
  })
  const primary = new SimulatedPage()
  const page = primary as unknown as Page
  const context = { pages: () => [page], newPage: async () => new SimulatedPage() } as unknown as BrowserContext
  const info = { testId: 'reload-and-close', retry: 0, annotations: [] } as unknown as TestInfo
  const finish = await recordBrowserCoverage(context, origin, info)
  await gotoPage(page, origin)
  primary.execute('CanvasOverview.js')
  await reloadPage(page)
  const settings = await newCoveredPage(context)
  await gotoPage(settings, origin + '/?window=settings')
  await closeCoveredPage(settings)
  await finish!()

  const [file] = await readdir(directory)
  assert.deepEqual(info.annotations, [{ type: 'parallel-js-coverage', description: 'workspace' }])
  const report = JSON.parse(gunzipSync(await readFile(join(directory, file))).toString('utf8'))
  assert.equal(report.documents, 3)
  assert.deepEqual(report.scripts.map((script: { asset: string }) => script.asset),
    ['index.js', 'CanvasOverview.js', 'SettingsWindow.js', 'index.js'])
})
