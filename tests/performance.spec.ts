import { readFile, readdir } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { performance } from 'node:perf_hooks'
import { startupScriptBudget } from '../tools/build-frontend.mjs'
import type { APIRequestContext, Page } from '@playwright/test'
import type { Snapshot, Status, Task } from '../web/src/model'
import { gotoPage, reloadPage, newCoveredPage, closeCoveredPage, addTaskField, artifact, expect, mapCards, openMap, openMind, openOptions, openTopicActions, openWorkspace, requestJSON, test } from './fixture'
import { frameIntervals, frameTiming, percentile } from './frame-pacing'

test.use({ demo: false })

const settingsScriptBudget = 69 * 1024
const standaloneSettingsBudget = 32 * 1024
const inlineScriptBudget = 2 * 1024
const taskWriteScriptBudget = 4 * 1024
const taskFormBudget = 5 * 1024
const draftDecoderBudget = 1024
const draftStorageScript = /\/assets\/draftStorage-[^/]+\.js$/
const taskDraftRecordScript = /\/assets\/taskDraftRecord-[^/]+\.js$/

function loadedAssets(page: Page, extension: '.js' | '.css') {
  return page.evaluate(suffix => performance.getEntriesByType('resource')
    .map(entry => new URL(entry.name).pathname)
    .filter(path => path.startsWith('/assets/') && path.endsWith(suffix)).map(path => path.slice('/assets/'.length)), extension)
}

function loadedScripts(page: Page) { return loadedAssets(page, '.js') }

async function seedWeekendTask(request: APIRequestContext, app: string) {
  const { projects: [project] } = await requestJSON<Pick<Snapshot, 'projects'>>(request, app, '/api/projects', {
    name: '周末出行', color: 'blue',
  })
  const { tasks: [task] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: project.id, status: 'todo', titles: ['确认集合地点'],
  })
  return task
}

function measuredAssets(request: APIRequestContext, app: string, files: string[]) {
  return Promise.all([...new Set(files)].map(async file => {
    const response = await request.get(app + '/assets/' + file)
    expect(response.ok(), file).toBe(true)
    return { file, gzipBytes: gzipSync(await response.body()).length }
  }))
}

test('loads the canvas and general settings within the cold startup budget', async ({ app, page, request }, info) => {
  await seedWeekendTask(request, app)
  await openMind(page, app)
  const startup = new Set(await loadedScripts(page))
  const stylesBefore = await loadedAssets(page, '.css')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
  const settings = page.getByRole('dialog', { name: '设置' })
  await expect(settings.getByLabel('下次启动打开')).toBeVisible()
  await expect(settings.locator('.settings-layout')).toHaveCSS('display', 'grid')

  const scripts = await measuredAssets(request, app, await loadedScripts(page))
  const startupStyles = await measuredAssets(request, app, stylesBefore)
  const settingsStyles = await measuredAssets(request, app, (await loadedAssets(page, '.css')).filter(file => !stylesBefore.includes(file)))
  const workspaceBytes = scripts.filter(script => startup.has(script.file)).reduce((total, script) => total + script.gzipBytes, 0)
  const settingsBytes = scripts.reduce((total, script) => total + script.gzipBytes, 0)
  await artifact(info, 'startup-and-settings.json', JSON.stringify({
    workspaceBytes, settingsBytes, scripts, startupStyles, settingsStyles,
  }, null, 2), 'application/json')
  expect(workspaceBytes).toBeGreaterThan(0)
  expect(workspaceBytes).toBeLessThan(startupScriptBudget)
  expect(settingsBytes).toBeGreaterThan(workspaceBytes)
  expect(settingsBytes).toBeLessThan(settingsScriptBudget)
  expect(scripts.map(script => script.file)).not.toContainEqual(expect.stringMatching(/^(canvasDenseInk|clipboardSubmission|desktopHost|outlineProjections|terminalTopics)-/))
  expect(stylesBefore).not.toContainEqual(expect.stringMatching(/^WorkspaceSettingsDialog-/))
  expect(settingsStyles.map(style => style.file)).toContainEqual(expect.stringMatching(/^WorkspaceSettingsDialog-.*\.css$/))
})

test('loads a standalone settings window without starting the workspace', async ({ app, page, request }, info) => {
  const workspaceRequests: string[] = []
  page.on('request', req => {
    const path = new URL(req.url()).pathname
    if (path === '/api/workspace') workspaceRequests.push(path)
  })
  await gotoPage(page, app + '/?window=settings')
  const settings = page.getByRole('main', { name: 'Weave 设置', exact: true })
  await expect(settings.getByLabel('下次启动打开')).toBeVisible()
  const scripts = await measuredAssets(request, app, await loadedScripts(page))
  const gzipBytes = scripts.reduce((total, script) => total + script.gzipBytes, 0)
  await artifact(info, 'standalone-settings-startup.json', JSON.stringify({ gzipBytes, scripts, workspaceRequests }, null, 2), 'application/json')
  await artifact(info, 'standalone-settings.png', await page.screenshot({ scale: 'css' }), 'image/png')
  const files = scripts.map(script => script.file)
  expect(files).toContainEqual(expect.stringMatching(/^settings-/))
  expect(files).not.toContainEqual(expect.stringMatching(/^index-/))
  expect(gzipBytes).toBeLessThan(standaloneSettingsBudget)
  expect(workspaceRequests).toEqual([])
  await expect(page).toHaveTitle('Weave · 设置')
})

test('loads replay only on the first undo and reuses it for redo', async ({ app, page, request }, info) => {
  const task = await seedWeekendTask(request, app)
  await openMap(page, app)
  const card = page.getByRole('treeitem', { name: task.title, exact: true })
  const startup = await loadedScripts(page)
  await card.press('d')
  await expect(card).toHaveAttribute('data-state', 'done')
  const afterWrite = await loadedScripts(page)
  const write = await measuredAssets(request, app, afterWrite.filter(file => !startup.includes(file)))
  const writeBytes = write.reduce((sum, script) => sum + script.gzipBytes, 0)

  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  await card.press(modifier + '+z')
  await expect(card).toHaveAttribute('data-state', 'todo')
  const afterUndo = await loadedScripts(page)
  const onUndo = afterUndo.filter(file => !afterWrite.includes(file))
  await card.press(modifier + '+Shift+z')
  await expect(card).toHaveAttribute('data-state', 'done')
  const onRedo = (await loadedScripts(page)).filter(file => !afterUndo.includes(file))
  await artifact(info, 'task-write-and-replay.json', JSON.stringify({ writeBytes, write, onUndo, onRedo }, null, 2), 'application/json')
  expect(afterWrite).not.toContainEqual(expect.stringMatching(/^(taskHistoryReplay|workspacePeerChanges)-/))
  expect(writeBytes).toBeGreaterThan(0)
  expect(writeBytes).toBeLessThan(taskWriteScriptBudget)
  expect(onUndo).toContainEqual(expect.stringMatching(/^taskHistoryReplay-/))
  expect(onRedo).not.toContainEqual(expect.stringMatching(/^taskHistoryReplay-/))
})

test('recovers a peer status update while keeping the current draft when validation cannot load', async (
  { app, context, page, request, diagnostics }, info,
) => {
  const task = await seedWeekendTask(request, app)
  const { revision } = await requestJSON<{ revision: number }>(request, app, '/api/tasks', {
    projectId: task.projectId, status: 'todo', titles: ['核对出发时间'],
  })
  await openMind(page, app)
  const peer = await newCoveredPage(context)
  const finishRequest = Promise.withResolvers<void>()
  let decoderURL: string | undefined
  const reads: string[] = []
  try {
    await peer.route(/\/assets\/workspacePeerChanges-[^/]+\.js$/, async route => {
      decoderURL = route.request().url()
      diagnostics.expected(decoderURL, 503)
      await finishRequest.promise
      await route.fulfill({ status: 503 })
    }, { times: 1 })
    await openMind(peer, app)
    await peer.getByRole('treeitem', { name: '核对出发时间', exact: true }).press('F2')
    const draft = peer.getByRole('textbox', { name: '主题标题' })
    await draft.fill('核对出发时间（草稿）')
    const originalRoute = peer.url()
    expect(decoderURL).toBeUndefined()
    peer.on('request', request => {
      const url = new URL(request.url())
      if (url.pathname === '/api/workspace') reads.push(url.search)
    })

    const writerCard = page.getByRole('treeitem', { name: task.title, exact: true })
    const peerCard = peer.getByRole('treeitem', { name: task.title, exact: true })
    await writerCard.press('d')
    await expect(writerCard).toHaveAttribute('data-state', 'done')
    await expect.poll(() => decoderURL).toBeDefined()
    await expect(peerCard).toHaveAttribute('data-state', 'todo')
    expect(reads).toEqual([])

    finishRequest.resolve()
    await expect(peerCard).toHaveAttribute('data-state', 'done')
    await expect(draft).toBeFocused()
    await expect(draft).toHaveValue('核对出发时间（草稿）')
    expect(peer.url()).toBe(originalRoute)
    expect(reads).toEqual(['?knownRevision=' + revision])
    await artifact(info, 'peer-recovery.json', JSON.stringify({ revision, decoderURL, reads }, null, 2), 'application/json')
  } finally {
    finishRequest.resolve()
    await peer.unrouteAll({ behavior: 'wait' })
    await closeCoveredPage(peer)
  }
})

test('loads title editing within its budget and loads saving code on submit', async ({ app, page, request }, info) => {
  const task = await seedWeekendTask(request, app)
  await openMap(page, app)
  const startup = new Set(await loadedScripts(page))
  const openedAt = performance.now()
  await page.getByRole('treeitem', { name: task.title, exact: true }).press('F2')
  const editor = page.getByRole('textbox', { name: '主题标题' })
  await expect(editor).toBeFocused()
  const openMs = Math.round(performance.now() - openedAt)
  const renamed = '确认集合站点'
  await expect(editor).toBeEditable()
  await editor.fill(renamed)
  const checkpointed = await page.evaluate(title => Object.keys(localStorage).some(key =>
    key.startsWith('parallel.topicDraft.') && JSON.parse(localStorage.getItem(key) ?? 'null')?.title === title), renamed)
  expect(checkpointed).toBe(true)
  const opened = await loadedScripts(page)
  expect(opened).not.toContainEqual(expect.stringMatching(/^(draftStorage|inlineDraftRecord|inlineWrites)-/))
  const scripts = await measuredAssets(request, app, opened.filter(file => !startup.has(file)))
  const bytes = scripts.reduce((sum, script) => sum + script.gzipBytes, 0)

  await editor.press('Enter')
  await expect(page.getByRole('treeitem', { name: renamed, exact: true })).toBeFocused()
  const onSubmit = (await loadedScripts(page)).filter(file => !opened.includes(file))
  await artifact(info, 'inline-startup.json', JSON.stringify({ openMs, bytes, scripts, onSubmit }, null, 2), 'application/json')
  expect(onSubmit).toContainEqual(expect.stringMatching(/^inlineWrites-/))
  expect(bytes).toBeGreaterThan(0)
  expect(bytes).toBeLessThan(inlineScriptBudget)
})

test('loads task draft restoration only when a form has a checkpoint', async ({ app, page, request }, info) => {
  await seedWeekendTask(request, app)
  await openMap(page, app)
  const before = new Set(await loadedScripts(page))
  const add = page.getByRole('button', { name: '新建任务', exact: true })
  const editor = page.getByRole('dialog', { name: '新建任务', exact: true })
  const title = editor.getByLabel('任务标题（每行一项）')
  await add.click()
  await expect(title).toBeFocused()
  const first = (await loadedScripts(page)).filter(file => !before.has(file))
  expect(first).not.toContainEqual(expect.stringMatching(/^(draftStorage|taskDraftRecord|TaskEditorConfirmation|taskDeletion)-/))
  const fresh = await measuredAssets(request, app, first)
  const shell = fresh.find(script => script.file.startsWith('EditorDialog-'))?.gzipBytes ?? 0
  const form = fresh.reduce((sum, script) => sum + script.gzipBytes, 0) - shell
  expect(shell).toBeGreaterThan(0)
  expect(shell).toBeLessThan(1024)
  expect(form).toBeLessThan(taskFormBudget)

  await title.fill('带上备用电池')
  await reloadPage(page)
  await expect(page.getByTestId('mind-scroll')).toHaveAttribute('data-ready', 'true')
  const beforeRecovery = new Set(await loadedScripts(page))
  const storageResponse = Promise.withResolvers<void>()
  await page.route(draftStorageScript, async route => {
    await storageResponse.promise
    await route.continue()
  }, { times: 1 })
  try {
    await Promise.all([
      page.waitForRequest(draftStorageScript, { timeout: 4_000 }),
      page.waitForRequest(taskDraftRecordScript, { timeout: 4_000 }),
      add.click(),
    ])
  } finally {
    storageResponse.resolve()
  }
  await expect(title).toHaveValue('带上备用电池')
  const restored = (await loadedScripts(page)).filter(file => !beforeRecovery.has(file) && !first.includes(file))
  expect(restored.sort()).toEqual([expect.stringMatching(/^draftStorage-/), expect.stringMatching(/^taskDraftRecord-/)])
  const recovery = await measuredAssets(request, app, restored)
  const decoder = recovery.find(script => script.file.startsWith('taskDraftRecord-'))!.gzipBytes
  const recoveredForm = form + recovery.reduce((sum, script) => sum + script.gzipBytes, 0)
  await artifact(info, 'task-form-loading.json', JSON.stringify({ shell, form, recoveredForm, fresh, recovery }, null, 2), 'application/json')
  expect(decoder).toBeLessThan(draftDecoderBudget)
  expect(recoveredForm).toBeLessThan(taskFormBudget + draftDecoderBudget)
})

test('preserves a task draft when the recovery script fails to load', async ({ app, page, request, diagnostics }) => {
  await seedWeekendTask(request, app)
  await openMap(page, app)
  const key = 'parallel.taskDraft.new'
  const checkpoint = JSON.stringify({ taskVersion: 0, branchId: 0, values: { title: '带上备用电池' } })
  await page.evaluate(([key, checkpoint]) => localStorage.setItem(key, checkpoint), [key, checkpoint])
  await page.route(taskDraftRecordScript, async route => {
    diagnostics.expected(route.request().url(), 503)
    await route.fulfill({ status: 503 })
  }, { times: 1 })

  const add = page.getByRole('button', { name: '新建任务', exact: true })
  const title = page.getByRole('dialog', { name: '新建任务' }).getByLabel('任务标题（每行一项）')
  await add.click()
  await expect(title).toBeFocused()
  await expect(title).toBeEmpty()
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(checkpoint)

  await reloadPage(page)
  await add.click()
  await expect(title).toHaveValue('带上备用电池')
})

test('5000-task-workspace', async ({ app, context, page, request }, info) => {
  test.setTimeout(60_000)
  const stages: Status[] = ['done', 'doing', 'todo', 'waiting', 'review']
  for (let project = 1; project <= 10; project++) {
    const p = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects', {
      name: '并行项目 ' + project, color: project % 2 ? 'blue' : 'violet',
    })
    let dependsOn: number[] = []
    for (let phase = 0; phase < stages.length; phase++) {
      const titles = Array.from({ length: 100 }, (_, i) => '任务 ' + project + '.' + (phase + 1) + '.' + (i + 1) + ' · 验收回归')
      const batch = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
        projectId: p.projects[0].id, titles, dependsOn, status: stages[phase], owner: phase % 2 ? 'Codex' : '我',
      })
      dependsOn = [batch.tasks[0].id]
    }
  }

  const reads: number[] = []
  let workspaceFirstReadMs = 0
  let snapshot: Snapshot | undefined
  for (let i = 0; i < 25; i++) {
    const start = performance.now()
    snapshot = await requestJSON<Snapshot>(request, app, '/api/workspace')
    const elapsed = performance.now() - start
    if (i === 0) workspaceFirstReadMs = Math.round(elapsed * 10) / 10
    if (i > 1) reads.push(elapsed)
  }
  expect(snapshot?.tasks).toHaveLength(5000)
  expect(snapshot?.tasks.reduce((sum, t) => sum + t.dependsOn.length, 0)).toBe(4000)

  const blankFrames = await frameIntervals(page, 18)
  const navigations: number[] = []
  const initialRead = page.waitForResponse(app + '/api/workspace')
  let initialBytes = 0
  for (let i = 0; i < 5; i++) {
    await openMind(page, app, '?test=' + i)
    navigations.push(await page.evaluate(() => performance.getEntriesByName('parallel-mind-ready').at(-1)!.startTime))
    if (i === 0) initialBytes = (await (await initialRead).body()).length
  }
  const startupScripts = await loadedScripts(page)
  const coldScripts = await measuredAssets(request, app, startupScripts)
  const startupJsGzipBytes = coldScripts.reduce((sum, script) => sum + script.gzipBytes, 0)
  await artifact(info, 'large-startup.json', JSON.stringify({
    tasks: 5000, edges: 4000, startupJsGzipBytes, scripts: coldScripts,
  }, null, 2), 'application/json')
  expect(startupJsGzipBytes, 'compressed scripts loaded by the workspace canvas').toBeGreaterThan(0)
  expect(startupJsGzipBytes).toBeLessThan(startupScriptBudget)
  expect(startupScripts.some(file => /^(canvasDenseInk|taskWrites|workspaceChanges|branchFolds|foldChoices|canvasMotion|foldViewport)-/.test(file))).toBe(false)

  // Measure the first settings visit before scrolling or switching to another canvas view.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
  const settings = page.getByRole('dialog', { name: '设置' })
  await expect(settings.getByLabel('下次启动打开')).toBeVisible()
  const startupAndSettingsScripts = await loadedScripts(page)
  const settingsAssets = await measuredAssets(request, app, startupAndSettingsScripts.filter(file => !startupScripts.includes(file)))
  const startupAndSettingsJsGzipBytes = startupJsGzipBytes + settingsAssets.reduce((sum, script) => sum + script.gzipBytes, 0)
  await artifact(info, 'large-general-settings.json', JSON.stringify({
    startupAndSettingsJsGzipBytes, scripts: [...coldScripts, ...settingsAssets],
  }, null, 2), 'application/json')
  expect.soft(startupAndSettingsJsGzipBytes, 'compressed scripts loaded by the initial canvas and general settings').toBeLessThan(settingsScriptBudget)
  expect(startupAndSettingsScripts).not.toContainEqual(expect.stringMatching(/^(?:Workspace(?:Canvas|Backup|Agent)Settings|canvasDenseInk|terminalTopics)-/))
  const dialogShell = startupAndSettingsScripts.find(file => /^EditorDialog-/.test(file))
  await settings.getByRole('tab', { name: '画布', exact: true }).click()
  await expect(settings.locator('.settings-preview')).toBeVisible()
  const previewScripts = (await loadedScripts(page)).filter(file => !startupAndSettingsScripts.includes(file))
  const beforeBackup = await loadedScripts(page)
  await settings.getByRole('tab', { name: '数据' }).click()
  await expect(settings.getByRole('button', { name: '保存备份…', exact: true })).toBeVisible()
  const backupScripts = (await loadedScripts(page)).filter(file => !beforeBackup.includes(file))
  await settings.getByRole('button', { name: '完成', exact: true }).click()

  const [focusResponse] = await Promise.all([
    page.waitForResponse(response => response.url().split('?')[0] === app + '/api/workspace'),
    page.evaluate(() => window.dispatchEvent(new Event('focus'))),
  ])
  const focusRead = {
    knownRevision: new URL(focusResponse.url()).searchParams.get('knownRevision'),
    status: focusResponse.status(),
    bodyBytes: (await focusResponse.body()).length,
    initialBytes,
  }
  await artifact(info, 'focus-read.json', JSON.stringify(focusRead, null, 2) + '\n', 'application/json')
  console.log(JSON.stringify({ focusRead }))
  expect(focusRead.knownRevision).toBe(String(snapshot?.revision))
  expect(focusRead.status).toBe(204)
  expect(focusRead.bodyBytes).toBe(0)

  // Continue with the dense legacy dependency layout for the interaction measurements.
  await openMap(page, app)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable', { timeDomain: 'threadTicks' })
  async function rendererWork() {
    const metric = (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'TaskDuration')
    if (!metric) throw new Error('The browser did not report renderer task duration')
    return metric.value
  }
  const idleFrames = await frameIntervals(page, 30)
  const startWork = await rendererWork()
  const pan = await page.getByTestId('mind-scroll').evaluate(async el => {
    const context = el.querySelector<HTMLCanvasElement>('.mind-ink')!.getContext('2d')!
    const clear = context.clearRect
    let inkDraws = 0
    context.clearRect = (...args) => { inkDraws++; clear.apply(context, args) }
    const samples: number[] = []
    let previous = 0
    let maxMounted = 0
    try {
      for (let frame = 0; frame < 96; frame++) {
        const timestamp = await new Promise<number>(resolve => requestAnimationFrame(resolve))
        if (frame >= 6) samples.push(timestamp - previous)
        previous = timestamp
        el.scrollTop = frame * 140
        if (frame % 4 === 0) maxMounted = Math.max(maxMounted, el.querySelectorAll('.mind-node[data-task]').length)
      }
      return { samples, maxMounted, inkDraws, traversedPixels: el.scrollTop }
    } finally {
      context.clearRect = clear
    }
  })
  const cpuMsPerFrame = Math.round((await rendererWork() - startWork) * 1000 / 96 * 100) / 100
  await cdp.detach()
  const canvasTiming = {
    blankFrameMs: frameTiming(blankFrames), idleFrameMs: frameTiming(idleFrames), panFrameMs: frameTiming(pan.samples),
    cpuMsPerFrame, panTraversedPx: pan.traversedPixels, panInkDraws: pan.inkDraws, maxMapCardsMounted: pan.maxMounted,
  }
  await artifact(info, 'canvas-pacing.json', JSON.stringify({
    tasks: 5000, edges: 4000, ...canvasTiming, intervals: { blank: blankFrames, idle: idleFrames, pan: pan.samples },
  }, null, 2) + '\n', 'application/json')

  const canvas = page.getByTestId('mind-scroll')
  await canvas.focus()
  const reviewStarted = performance.now()
  await page.keyboard.press('l')
  await expect(canvas).toHaveAttribute('data-layout', 'leaves')
  await expect(page.locator('[data-task="1"]')).toBeInViewport()
  const terminalReviewMs = Math.round(performance.now() - reviewStarted)
  const firstReviewCards = await mapCards(page).count()
  await canvas.evaluate(element => { element.scrollTop = element.scrollHeight })
  await expect(page.locator('[data-task="5000"]')).toBeInViewport()
  const maxTerminalCardsMounted = Math.max(firstReviewCards, await mapCards(page).count())
  await page.keyboard.press('l')
  await expect(canvas).toHaveAttribute('data-layout', 'map')

  const beforeOptions = await loadedScripts(page)
  const optionsOpenedAt = performance.now()
  const options = await openOptions(page)
  await expect(options.getByLabel('按状态筛选')).toBeVisible()
  const optionsOpenMs = Math.round(performance.now() - optionsOpenedAt)
  const optionsScripts = (await loadedScripts(page)).filter(file => !beforeOptions.includes(file))
  await page.keyboard.press('Escape')
  const beforeGuide = await loadedScripts(page)
  const guideOpenedAt = performance.now()
  await page.keyboard.press('?')
  const guide = page.getByRole('dialog', { name: '导图快捷键' })
  await expect(guide.getByRole('group', { name: '导图方向键' })).toBeVisible()
  const guideOpenMs = Math.round(performance.now() - guideOpenedAt)
  const guideScripts = (await loadedScripts(page)).filter(file => !beforeGuide.includes(file))
  await page.keyboard.press('Escape')

  const beforeMotion = await loadedScripts(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect.poll(async () => (await loadedScripts(page)).some(file => /^canvasMotion-/.test(file))).toBe(true)
  const motionScripts = (await loadedScripts(page)).filter(file => !beforeMotion.includes(file))
  await page.emulateMedia({ reducedMotion: 'reduce' })

  const beforeOverview = await loadedScripts(page)
  await canvas.evaluate(el => el.scrollTo(0, 0))
  const overviewStarted = performance.now()
  const showOverview = (await openOptions(page)).getByRole('button', { name: '小地图', exact: true })
  await showOverview.evaluate(button => {
    button.addEventListener('click', () => performance.mark('minimap-click'), { capture: true, once: true })
    function record(event: FocusEvent) {
      if (!(event.target instanceof HTMLElement) || !event.target.matches('[aria-label="小地图导航"]')) return
      performance.measure('minimap-input-to-ready', 'minimap-click')
      document.removeEventListener('focusin', record)
    }
    document.addEventListener('focusin', record)
  })
  await showOverview.click()
  const overview = page.getByRole('region', { name: '小地图', exact: true })
  const navigation = overview.getByRole('group', { name: '小地图导航' })
  await expect(navigation).toBeFocused()
  const overviewOpenMs = Math.round(performance.now() - overviewStarted)
  const overviewInputMs = await page.evaluate(() => Math.round(performance.getEntriesByName('minimap-input-to-ready').at(-1)!.duration))
  await expect(overview).toHaveCSS('transform', 'none')
  const firstColumn = await canvas.evaluate(el => {
    const card = el.querySelector('[data-task="1"]')!.getBoundingClientRect()
    return (card.left - el.getBoundingClientRect().left + card.width / 2 + el.scrollLeft) / el.scrollWidth
  })
  const projectBands = await navigation.locator('canvas').evaluate((ink: HTMLCanvasElement, x) => {
    const rows = ink.getContext('2d')!.getImageData(Math.floor(ink.width * x), 0, 1, ink.height).data
    let bands = 0
    let painted = false
    for (let i = 3; i < rows.length; i += 4) {
      const active = rows[i] > 36
      if (active && !painted) bands++
      painted = active
    }
    return bands
  }, firstColumn)
  await artifact(info, 'dense-minimap.png', await overview.screenshot({ animations: 'disabled' }), 'image/png')
  expect(projectBands, 'dense cards retain a visible gap between the ten project bands').toBe(10)
  const ink = navigation.locator('canvas')
  await ink.evaluate(el => {
    const observer = new MutationObserver(() => { el.setAttribute('data-repainted', 'true'); observer.disconnect() })
    observer.observe(el, { attributes: true, attributeFilter: ['width', 'height'] })
  })
  const overviewScripts = (await loadedScripts(page)).filter(file => !beforeOverview.includes(file))
  const track = (await navigation.boundingBox())!
  const frame = (await navigation.locator('.overview-viewport').boundingBox())!
  const canvasScroll = () => canvas.evaluate(el => el.scrollTop)
  const world = await canvas.evaluate(el => ({ height: el.clientHeight, extent: el.scrollHeight }))
  expect(frame.height).toBeGreaterThan(track.height * world.height / world.extent + 1)
  expect(await canvasScroll()).toBe(0)
  const grab = { x: frame.x + frame.width / 2, y: frame.y + frame.height - 1 }
  await page.mouse.move(grab.x, grab.y)
  await page.mouse.down()
  const afterGrab = await canvas.evaluate(el => new Promise<number>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(el.scrollTop)))
  }))
  expect(afterGrab, 'grabbing the visible rim of a small viewport must preserve its position').toBe(0)
  await page.mouse.move(grab.x, grab.y + 12, { steps: 4 })
  await page.mouse.up()
  await expect.poll(canvasScroll).toBeGreaterThan(world.extent * .08)
  await page.mouse.click(grab.x, track.y + track.height / 2)
  await expect.poll(canvasScroll).toBeGreaterThan(world.extent / 3)
  expect(await ink.getAttribute('data-repainted'), 'panning moves the frame without redrawing the map').toBeNull()
  await navigation.press('Escape')
  const beforeTopicMenu = await loadedScripts(page)
  await canvas.evaluate(el => el.scrollTo(0, 0))
  await canvas.locator('[data-task][data-state="done"]').first().click()
  await openTopicActions(page)
  const foldAction = page.getByRole('button', { name: '收起同级已完成' })
  await expect(foldAction).toBeVisible()
  const beforeFolding = await loadedScripts(page)
  const topicMenuScripts = beforeFolding.filter(file => !beforeTopicMenu.includes(file))
  await foldAction.click()
  const completed = page.getByRole('treeitem', { name: /展开 .* 项已完成/ })
  await expect(completed).toBeFocused()
  const foldingScripts = (await loadedScripts(page)).filter(file => !beforeFolding.includes(file))
  await completed.click()
  const beforeTopicDialog = await loadedScripts(page)
  await openTopicActions(page)
  await page.getByRole('button', { name: '移动到…', exact: true }).click()
  const topicDialog = page.getByRole('dialog', { name: '移动主题', exact: true })
  await expect(topicDialog.getByRole('searchbox', { name: '搜索目标' })).toBeFocused()
  const topicDialogScripts = (await loadedScripts(page)).filter(file => !beforeTopicDialog.includes(file))
  await page.keyboard.press('Escape')
  await expect(topicDialog).toHaveCount(0)

  await mapCards(page).first().click()
  const beforeDeleteDialog = await loadedScripts(page)
  await openTopicActions(page)
  await page.getByRole('button', { name: '删除任务…', exact: true }).click()
  const deleteDialog = page.getByRole('dialog', { name: '删除任务', exact: true })
  await expect(deleteDialog).toBeVisible()
  const deleteDialogScripts = (await loadedScripts(page)).filter(file => !beforeDeleteDialog.includes(file))
  await page.keyboard.press('Escape')
  await expect(deleteDialog).toHaveCount(0)

  await mapCards(page).first().click()
  const beforeInline = await loadedScripts(page)
  const inlineStarted = performance.now()
  await page.keyboard.press('F2')
  await expect(page.getByRole('textbox', { name: '主题标题' })).toBeFocused()
  const inlineOpenMs = Math.round(performance.now() - inlineStarted)
  const inlineScripts = (await loadedScripts(page)).filter(file => !beforeInline.includes(file))
  await page.keyboard.press('Escape')

  await page.getByRole('group', { name: '工作区工具' }).getByRole('button', { name: '打开任务搜索' }).click()
  await page.getByRole('searchbox', { name: '搜索任务' }).fill('#5000')
  await expect(mapCards(page)).toHaveCount(1)
  await expect(mapCards(page)).toHaveAttribute('data-task', '5000')

  await gotoPage(page, app + '/?view=board')
  await expect(page.getByRole('region', { name: '任务看板' })).toBeVisible()
  const boardViewScripts = await loadedScripts(page)
  const boardOnlyScripts = boardViewScripts.filter(file => !startupScripts.includes(file))
  await gotoPage(page, app + '/?view=board&task=5000')
  await expect(page.getByRole('heading', { name: '任务 10.5.100 · 验收回归' })).toBeVisible()
  const selected = page.getByTestId('board-card').filter({ hasText: '任务 10.5.100 · 验收回归' })
  await expect(selected).toBeInViewport()
  const boardMounted = await page.getByTestId('board-card').count()
  const boardScripts = await loadedScripts(page)
  const detailsScripts = boardScripts.filter(file => !boardViewScripts.includes(file))

  const detail = page.getByRole('complementary', { name: '任务详情' })
  await detail.getByLabel('选择任务图片').setInputFiles({
    name: '卡片复评.png', mimeType: 'image/png', buffer: await selected.screenshot({ animations: 'disabled' }),
  })
  const thumbnail = detail.getByRole('button', { name: '查看图片 卡片复评.png', exact: true })
  await expect(thumbnail).toBeVisible()
  const beforeImagePreview = await loadedScripts(page)
  const imagePreviewStarted = performance.now()
  await thumbnail.click()
  const imagePreview = page.getByRole('dialog', { name: '卡片复评.png', exact: true })
  await expect(imagePreview.getByRole('img')).toHaveAttribute('data-loaded', 'true')
  const imagePreviewOpenMs = Math.round(performance.now() - imagePreviewStarted)
  const beforeEditor = await loadedScripts(page)
  const imagePreviewScripts = beforeEditor.filter(file => !beforeImagePreview.includes(file))
  await page.keyboard.press('Escape')
  await expect(imagePreview).toHaveCount(0)

  const openEditorAt = performance.now()
  await page.getByRole('button', { name: '在待验收新建任务' }).click()
  const editor = page.getByRole('dialog', { name: '新建任务' })
  await expect(editor.getByLabel('任务标题（每行一项）')).toBeFocused()
  const editorOpenMs = Math.round(performance.now() - openEditorAt)
  const formScripts = await loadedScripts(page)
  const editorScripts = formScripts.filter(file => !beforeEditor.includes(file))
  await addTaskField(editor, '前置任务')
  await expect(editor.getByLabel('前置任务', { exact: true })).toBeVisible()
  const dependencyScripts = (await loadedScripts(page)).filter(file => !formScripts.includes(file))
  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)

  await page.getByRole('button', { name: '在待验收新建任务' }).click()
  await editor.getByLabel('任务标题（每行一项）').fill('重开任务表单后继续')
  await reloadPage(page)
  const addReview = page.getByRole('button', { name: '在待验收新建任务' })
  await expect(addReview).toBeVisible()
  const beforeRecovery = await loadedScripts(page)
  await addReview.click()
  await expect(editor.getByLabel('任务标题（每行一项）')).toHaveValue('重开任务表单后继续')
  // A reload fetches the shared dialog shell again. Its budget belongs to the first dialog.
  const recoveryScripts = (await loadedScripts(page)).filter(file =>
    !beforeRecovery.includes(file) && !editorScripts.includes(file) && file !== dialogShell)
  await page.keyboard.press('Escape')
  await editor.getByRole('button', { name: '放弃修改', exact: true }).click()
  await expect(editor).toHaveCount(0)

  const beforeProject = await loadedScripts(page)
  await (await openWorkspace(page)).getByRole('button', { name: '新建项目', exact: true }).click()
  const projectEditor = page.getByRole('dialog', { name: '新建项目' })
  await expect(projectEditor.getByLabel('项目名称')).toBeFocused()
  const projectScripts = (await loadedScripts(page)).filter(file => !beforeProject.includes(file))
  await page.keyboard.press('Escape')
  await expect(projectEditor).toHaveCount(0)

  const peer = await newCoveredPage(context)
  const peerReads: Promise<{ status: number; bodyBytes: number }>[] = []
  await gotoPage(peer, app + '/?view=board&task=5000')
  const peerStatus = peer.getByLabel('更新状态')
  await expect(peerStatus).toHaveValue('blocked')
  peer.on('response', response => {
    if (new URL(response.url()).pathname === '/api/workspace') {
      peerReads.push(response.body().then(body => ({ status: response.status(), bodyBytes: body.length })))
    }
  })
  const beforeTaskWrite = await loadedScripts(page)
  const status = page.getByLabel('更新状态')
  await status.selectOption('done')
  await expect(status).toHaveValue('done')
  await expect(peerStatus).toHaveValue('done')
  const peerWorkspaceReads = await Promise.all(peerReads)
  await closeCoveredPage(peer)
  const peerWorkspaceBytes = peerWorkspaceReads.reduce((sum, read) => sum + read.bodyBytes, 0)
  const taskWriteScripts = (await loadedScripts(page)).filter(file => !beforeTaskWrite.includes(file))

  const assets = (await readdir('web/dist/assets')).filter(file => file.endsWith('.js') || file.endsWith('.svg'))
  const bytes = await Promise.all(assets.map(async file => ({
    file, gzipBytes: gzipSync(await readFile('web/dist/assets/' + file)).length,
  })))
  const jsGzipBytes = bytes.filter(asset => asset.file.endsWith('.js')).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const editorJsGzipBytes = bytes.filter(asset => editorScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const recoveryJsGzipBytes = bytes.filter(asset => recoveryScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const draftDecoderJsGzipBytes = bytes.find(asset => recoveryScripts.includes(asset.file) && asset.file.startsWith('taskDraftRecord-'))?.gzipBytes ?? 0
  const inlineJsGzipBytes = bytes.filter(asset => inlineScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const dependencyJsGzipBytes = bytes.filter(asset => dependencyScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const projectJsGzipBytes = bytes.filter(asset => projectScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const boardJsGzipBytes = bytes.filter(asset => boardOnlyScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const detailsJsGzipBytes = bytes.filter(asset => detailsScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const imagePreviewJsGzipBytes = bytes.filter(asset => imagePreviewScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const optionsJsGzipBytes = bytes.filter(asset => optionsScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const guideJsGzipBytes = bytes.filter(asset => guideScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const dialogShellJsGzipBytes = bytes.find(asset => asset.file === dialogShell)?.gzipBytes ?? 0
  const previewJsGzipBytes = bytes.filter(asset => previewScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const backupJsGzipBytes = bytes.filter(asset => backupScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const taskWriteJsGzipBytes = bytes.filter(asset => taskWriteScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const overviewJsGzipBytes = bytes.filter(asset => overviewScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const topicMenuJsGzipBytes = bytes.filter(asset => topicMenuScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const foldingJsGzipBytes = bytes.filter(asset => foldingScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const topicDialogJsGzipBytes = bytes.filter(asset => topicDialogScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const deleteDialogJsGzipBytes = bytes.filter(asset => deleteDialogScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const motionJsGzipBytes = bytes.filter(asset => motionScripts.includes(asset.file)).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const iconGzipBytes = bytes.filter(asset => asset.file.endsWith('.svg')).reduce((sum, asset) => sum + asset.gzipBytes, 0)
  const report = {
    tasks: 5000, edges: 4000, projects: 10,
    peerWorkspaceReads, peerWorkspaceBytes,
    workspaceFirstReadMs,
    workspaceApiMs: { n: reads.length, p50: percentile(reads, .50), p95: percentile(reads, .95) },
    mapReadyMs: { n: navigations.length, p50: percentile(navigations, .50), max: Math.round(Math.max(...navigations)) },
    ...canvasTiming, boardCardsMounted: boardMounted,
    terminalReviewMs, maxTerminalCardsMounted,
    startupJsGzipBytes, startupAndSettingsJsGzipBytes, jsGzipBytes, editorJsGzipBytes, dependencyJsGzipBytes,
    recoveryJsGzipBytes, draftDecoderJsGzipBytes, inlineJsGzipBytes, inlineOpenMs,
    projectJsGzipBytes, boardJsGzipBytes, detailsJsGzipBytes, imagePreviewJsGzipBytes, imagePreviewOpenMs, iconGzipBytes,
    startupScripts, startupAndSettingsScripts, backupScripts, inlineScripts, editorScripts, projectScripts, taskWriteScripts, taskWriteJsGzipBytes,
    editorOpenMs, optionsJsGzipBytes, optionsOpenMs, guideJsGzipBytes, guideOpenMs, dialogShellJsGzipBytes,
    overviewScripts, overviewJsGzipBytes, overviewOpenMs, overviewInputMs, projectBands, topicMenuJsGzipBytes, foldingJsGzipBytes,
    topicDialogJsGzipBytes, deleteDialogJsGzipBytes, motionJsGzipBytes, previewJsGzipBytes, backupJsGzipBytes,
  }
  await artifact(info, 'metrics.json', JSON.stringify(report, null, 2) + '\n', 'application/json')
  console.log(JSON.stringify(report))
  expect(peerWorkspaceBytes, 'a contiguous update in a second window does not fetch the full workspace').toBe(0)
  expect(report.workspaceApiMs.p95, 'fetch and parse a 5,000-task snapshot').toBeLessThan(220)
  expect(report.mapReadyMs.max, 'navigation to painted map').toBeLessThan(1500)
  expect.soft(report.panFrameMs.p95, `frame pacing while panning (blank P95 ${report.blankFrameMs.p95} ms, idle P95 ${report.idleFrameMs.p95} ms)`).toBeLessThan(34)
  expect(report.cpuMsPerFrame).toBeGreaterThan(0)
  expect.soft(report.cpuMsPerFrame, 'renderer thread time per frame').toBeLessThan(10)
  expect(report.panTraversedPx).toBeGreaterThan(10_000)
  expect(report.panInkDraws).toBeGreaterThan(0)
  expect(report.panInkDraws, 'static connectors reused across nearby scroll frames').toBeLessThan(48)
  expect(report.maxMapCardsMounted).toBeLessThan(100)
  expect(maxTerminalCardsMounted, 'terminal cards mounted at the beginning or end of the workspace').toBeLessThan(100)
  expect(terminalReviewMs, 'opening the review of 5,000 terminal tasks').toBeLessThan(1000)
  expect(boardMounted).toBeLessThan(70)
  expect(taskWriteScripts).toEqual(expect.arrayContaining([expect.stringMatching(/^taskWrites-/), expect.stringMatching(/^workspaceChanges-/)]))
  expect(taskWriteScripts.every(file => /^(taskWrites|taskWriteReceipt|workspaceChanges|WorkspaceNotice)-/.test(file))).toBe(true)
  expect(taskWriteJsGzipBytes).toBeGreaterThan(0)
  expect(taskWriteJsGzipBytes).toBeLessThan(taskWriteScriptBudget)
  expect(previewScripts).toContainEqual(expect.stringMatching(/^WorkspaceCanvasSettings-/))
  expect(backupScripts).toContainEqual(expect.stringMatching(/^WorkspaceBackupSettings-/))
  expect(guideJsGzipBytes, 'compressed scripts first loaded for the keyboard guide').toBeGreaterThan(0)
  expect(guideJsGzipBytes).toBeLessThan(3 * 1024)
  expect(dialogShellJsGzipBytes, 'shared dialog shell is loaded with the first dialog').toBeGreaterThan(0)
  expect(dialogShellJsGzipBytes).toBeLessThan(1024)
  expect(guideOpenMs, 'opening help with a 5,000-task workspace').toBeLessThan(600)
  expect(previewJsGzipBytes, 'scripts first loaded for the settings preview').toBeGreaterThan(0)
  expect(previewJsGzipBytes).toBeLessThan(2 * 1024)
  expect(backupJsGzipBytes, 'scripts first loaded for backup settings and recovery').toBeGreaterThan(0)
  expect(backupJsGzipBytes).toBeLessThan(4 * 1024)
  expect(optionsJsGzipBytes, 'compressed scripts first loaded for the options panel').toBeGreaterThan(0)
  expect(optionsJsGzipBytes).toBeLessThan(3 * 1024)
  expect(optionsOpenMs, 'opening options with a 5,000-task workspace').toBeLessThan(600)
  expect(overviewJsGzipBytes, 'scripts first loaded for the minimap').toBeGreaterThan(0)
  expect(overviewJsGzipBytes).toBeLessThan(3 * 1024)
  expect.soft(overviewOpenMs, 'opening the minimap on a 5,000-task workspace').toBeLessThan(600)
  expect(topicMenuJsGzipBytes, 'scripts first loaded for the topic menu').toBeGreaterThan(0)
  expect(topicMenuJsGzipBytes).toBeLessThan(3 * 1024)
  expect(foldingJsGzipBytes, 'scripts first loaded for folding completed cards').toBeGreaterThan(0)
  expect(foldingJsGzipBytes).toBeLessThan(3 * 1024)
  expect(foldingScripts).toContainEqual(expect.stringMatching(/^foldViewport-/))
  expect(topicDialogJsGzipBytes, 'scripts first loaded for topic dialogs').toBeGreaterThan(0)
  expect(topicDialogJsGzipBytes).toBeLessThan(3 * 1024)
  expect(deleteDialogScripts).toContainEqual(expect.stringMatching(/^DeleteTopicDialog-/))
  expect(deleteDialogScripts.every(file => /^(DeleteTopicDialog|taskDeletion)-/.test(file))).toBe(true)
  expect(deleteDialogJsGzipBytes).toBeLessThan(1.5 * 1024)
  expect(motionScripts).toEqual([expect.stringMatching(/^canvasMotion-/)])
  expect(motionJsGzipBytes).toBeLessThan(4 * 1024)
  expect(editorJsGzipBytes, 'additional compressed scripts on first opening the task form').toBeGreaterThan(0)
  expect(editorJsGzipBytes).toBeLessThan(taskFormBudget)
  expect([...recoveryScripts].sort()).toEqual([expect.stringMatching(/^draftStorage-/), expect.stringMatching(/^taskDraftRecord-/)])
  expect(draftDecoderJsGzipBytes, 'decoder loaded only when recovering a task form draft').toBeGreaterThan(0)
  expect(draftDecoderJsGzipBytes).toBeLessThan(draftDecoderBudget)
  expect(editorJsGzipBytes + recoveryJsGzipBytes).toBeLessThan(taskFormBudget + draftDecoderBudget)
  expect(inlineJsGzipBytes, 'additional compressed scripts on first opening an inline editor').toBeGreaterThan(0)
  expect(inlineScripts).not.toContainEqual(expect.stringMatching(/^inlineDraftRecord-/))
  expect(inlineJsGzipBytes).toBeLessThan(inlineScriptBudget)
  expect(inlineOpenMs, 'opening inline editing with a 5,000-task workspace').toBeLessThan(600)
  expect(dependencyJsGzipBytes, 'additional compressed scripts for task prerequisite search').toBeGreaterThan(0)
  expect(dependencyJsGzipBytes).toBeLessThan(2 * 1024)
  expect(projectJsGzipBytes, 'additional compressed scripts on first opening the project form').toBeGreaterThan(0)
  expect(projectJsGzipBytes).toBeLessThan(3 * 1024)
  expect(boardJsGzipBytes, 'additional compressed scripts for the board').toBeGreaterThan(0)
  expect(boardJsGzipBytes).toBeLessThan(5 * 1024)
  expect(detailsJsGzipBytes, 'additional compressed scripts for the task details').toBeGreaterThan(0)
  expect(detailsJsGzipBytes).toBeLessThan(10 * 1024)
  expect(imagePreviewScripts).toContainEqual(expect.stringMatching(/^TaskImagePreview-/))
  expect(imagePreviewJsGzipBytes, 'additional compressed scripts for the first image preview').toBeGreaterThan(0)
  expect(imagePreviewJsGzipBytes).toBeLessThan(3 * 1024)
  expect(imagePreviewOpenMs, 'opening an attachment in a 5,000-task workspace').toBeLessThan(600)
  expect(editorOpenMs, 'opening the first task form with a 5,000-task workspace').toBeLessThan(1000)
  expect(startupScripts.some(file => file.startsWith('WorkspaceSettings-'))).toBe(false)
  expect(startupScripts.some(file => file.startsWith('TaskEditor-'))).toBe(false)
  expect(startupScripts.some(file => file.startsWith('ProjectEditor-'))).toBe(false)
})
