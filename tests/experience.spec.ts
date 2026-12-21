import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { gotoPage, reloadPage, newCoveredPage, openOptions, artifact, capture, changeCardStatus, closeCoveredPage, expect, inspectSelected, openMap, openMind, openWorkspace, requestJSON, test } from './fixture'
import type { Change, Snapshot, Task } from '../web/src/model'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const backupImportRoute = (url: URL) => url.pathname === '/api/backup/import' || url.pathname.startsWith('/api/backup/import/')

test('backs up a workspace and imports independent copies with the original attachments', async (
  { app, page, context, request, diagnostics }, info,
) => {
  await openMap(page, app)
  const active = page.locator('[data-task="2"]')
  await active.click()
  await page.keyboard.press('d')
  await expect(active).toHaveAttribute('data-state', 'done')
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeVisible()
  const original = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 48
    canvas.height = 30
    canvas.getContext('2d')!.fillRect(4, 5, 22, 16)
    const png = await new Promise<Blob>(resolve => canvas.toBlob(file => resolve(file!)))
    return [...new Uint8Array(await png.arrayBuffer())]
  }))
  const attached = await request.post(app + '/api/tasks/3/images?name=backup-proof.png', {
    data: original, headers: { Origin: app, 'Content-Type': 'application/octet-stream' },
  })
  expect(attached.status()).toBe(201)
  const settings = await newCoveredPage(context)
  try {
    await settings.setViewportSize({ width: 704, height: 484 })
    await gotoPage(settings, app + '/?window=settings')
    await settings.getByRole('tab', { name: '数据' }).click()
    const data = settings.getByRole('tabpanel', { name: '数据' })
    await expect(data).toHaveCSS('opacity', '1')
    await expect(data.getByRole('button', { name: '保存备份…', exact: true })).toBeVisible()
    await capture(settings, info, 'workspace-data-settings.png')
    const saved = settings.waitForEvent('download')
    await data.getByRole('button', { name: '保存备份…' }).click()
    const download = await saved
    expect(download.suggestedFilename()).toMatch(/^weave-.*\.parallel$/)
    const backup = await readFile((await download.path())!)
    expect(backup.subarray(0, 15).toString()).toBe('SQLite format 3')

    const file = data.getByLabel('备份文件')
    const damaged = Buffer.from(backup)
    const imageOffset = damaged.indexOf(original)
    const idat = original.indexOf(Buffer.from('IDAT'))
    expect(imageOffset).toBeGreaterThan(0)
    expect(idat).toBeGreaterThan(0)
    damaged[imageOffset + idat + 4] ^= 0xff
    const before = await requestJSON<Snapshot>(request, app, '/api/workspace')
    const rejected = settings.waitForResponse(response => backupImportRoute(new URL(response.url())) && response.status() === 422)
    await file.setInputFiles({ name: '图片损坏.parallel', mimeType: 'application/octet-stream', buffer: damaged })
    await data.getByRole('button', { name: '导入副本' }).click()
    diagnostics.expected((await rejected).url(), 422)
    await expect(data.getByRole('alert')).toContainText('备份中的图片「backup-proof.png」无法打开')
    expect(await requestJSON<Snapshot>(request, app, '/api/workspace')).toEqual(before)
    await artifact(info, 'backup-image-error.png', await settings.screenshot({ animations: 'disabled' }), 'image/png')

    await file.setInputFiles({ name: download.suggestedFilename(), mimeType: 'application/octet-stream', buffer: backup })
    let posted = 0
    let checked = 0
    await settings.route(backupImportRoute, async route => {
      if (route.request().method() === 'GET') {
        if (++checked !== 1) { await route.continue(); return }
        diagnostics.expected(route.request().url(), 503)
        await route.fulfill({ status: 503, json: { error: '暂时无法读取回执。' } })
        return
      }
      if (++posted !== 1) { await route.continue(); return }
      const committed = await route.fetch()
      expect(committed.status()).toBe(201)
      diagnostics.expected(route.request().url(), 502)
      await route.fulfill({ status: 502, json: { error: '导入回执暂不可用。' } })
    })
    await data.getByRole('button', { name: '导入副本' }).click()
    await expect.poll(async () => (await requestJSON<Snapshot>(request, app, '/api/workspace')).revision).toBe(before.revision + 1)
    const committed = await requestJSON<Snapshot>(request, app, '/api/workspace')
    expect(committed.tasks).toHaveLength(24)
    await artifact(info, 'commit-before-lost-import-reply.json', JSON.stringify({
      before: before.revision, committed: committed.revision, tasks: committed.tasks.length,
    }), 'application/json')
    await expect(data.getByRole('alert')).toContainText('导入结果尚未确认')
    await artifact(info, 'backup-import-retry.png', await settings.screenshot({ animations: 'disabled' }), 'image/png')
    await data.getByRole('button', { name: /^(重试导入|导入副本)$/ }).click()
    await expect(data.getByRole('status')).toHaveText('已导入 3 个项目、12 项任务和 1 张图片。')
    const retried = await requestJSON<Snapshot>(request, app, '/api/workspace')
    await artifact(info, 'import-retry.json', JSON.stringify({
      posted, checked, revision: retried.revision, tasks: retried.tasks.length,
    }), 'application/json')
    expect(retried).toEqual(committed)
    expect(posted, 'checking the receipt must not upload the backup again').toBe(1)
    const nav = await openWorkspace(page)
    await expect(nav.getByRole('button', { name: /FluentRead（副本）/ })).toBeVisible()
    const undo = await page.evaluate(() => window.dispatchEvent(
      new CustomEvent('parallel:command', { detail: 'undo', cancelable: true }),
    ))
    expect(undo).toBe(true)
    const state = await requestJSON<Snapshot>(request, app, '/api/workspace')
    expect(state.tasks).toHaveLength(24)
    const copiedProject = state.projects.find(p => p.name === 'FluentRead（副本）')!
    const copied = state.tasks.find(t => t.projectId === copiedProject.id && t.title === '截图复评与验收')!
    const prerequisite = state.tasks.find(t => t.id === copied.parentId)!
    expect(prerequisite.projectId).toBe(copiedProject.id)
    expect(copied.dependsOn).toEqual([prerequisite.id])
    const detail = await requestJSON<Task>(request, app, '/api/tasks/' + copied.id)
    expect(detail.images?.[0].name).toBe('backup-proof.png')
    const restored = await request.get(app + '/api/tasks/' + copied.id + '/images/' + detail.images![0].id)
    expect(await restored.body()).toEqual(original)
  } finally { await closeCoveredPage(settings) }
})

test('recovers a committed backup import after its settings window closes before the reply', async (
  { app, page, context, request }, info,
) => {
  await openMind(page, app, '?project=1&task=2')
  const card = page.locator('[data-task="2"]')
  await card.press('d')
  await expect(card).toHaveAttribute('data-state', 'done')
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeVisible()
  const navigation = await openWorkspace(page)
  const copied = navigation.getByRole('button', { name: /FluentRead（副本）/ })
  const prepared = await request.post(app + '/api/backup', { headers: { Origin: app } })
  expect(prepared.status()).toBe(201)
  const { url } = await prepared.json()
  const download = await request.get(app + url)
  const backup = { name: '重开设置.parallel', mimeType: 'application/octet-stream', buffer: await download.body() }
  const showData = async (window: Page) => {
    await gotoPage(window, app + '/?window=settings')
    await window.getByRole('tab', { name: '数据' }).click()
    return window.getByRole('tabpanel', { name: '数据' })
  }
  const committed = Promise.withResolvers<string>()
  const releaseReply = Promise.withResolvers<void>()
  const settings = await newCoveredPage(context)
  try {
    const data = await showData(settings)
    await settings.route(backupImportRoute, async route => {
      if (route.request().method() !== 'POST') { await route.continue(); return }
      const response = await route.fetch()
      if (response.status() !== 201) {
        committed.reject(new Error('Backup import did not commit: ' + response.status()))
        await route.fulfill({ response })
        return
      }
      committed.resolve(route.request().url())
      await releaseReply.promise
      if (!settings.isClosed()) await route.fulfill({ response })
    })
    await data.getByLabel('备份文件').setInputFiles(backup)
    await data.getByRole('button', { name: '导入副本' }).click()
    const originalRequest = await committed.promise
    const before = await requestJSON<Snapshot>(request, app, '/api/workspace')
    expect(before.tasks).toHaveLength(24)
    await expect(data.getByRole('status')).toHaveText('正在导入…')
    await expect(copied).toBeVisible()
    const priorUndoRetired = await page.evaluate(() => window.dispatchEvent(
      new CustomEvent('parallel:command', { detail: 'undo', cancelable: true }),
    ))
    expect(priorUndoRetired, 'a committed import retires the prior undo before settings receives the reply').toBe(true)
    expect(await requestJSON<Snapshot>(request, app, '/api/workspace')).toEqual(before)
    await settings.getByRole('tab', { name: '通用', exact: true }).click()
    await settings.getByRole('tab', { name: '数据', exact: true }).click()
    await expect(data.getByRole('status')).toHaveText('正在导入…')
    await closeCoveredPage(settings)
    releaseReply.resolve()

    const reopened = await newCoveredPage(context)
    try {
      const reads: string[] = [], uploads: string[] = []
      reopened.on('request', req => {
        if (backupImportRoute(new URL(req.url()))) (req.method() === 'GET' ? reads : uploads).push(req.url())
      })
      const recovered = await showData(reopened)
      const status = recovered.getByRole('status')
      await expect(status).toHaveText('已导入 3 个项目、12 项任务和 0 张图片。')
      expect(reads).toEqual([originalRequest])
      expect(uploads).toEqual([])
      expect(await requestJSON<Snapshot>(request, app, '/api/workspace')).toEqual(before)
      await artifact(info, 'recovered-import.png', await reopened.screenshot({ animations: 'disabled' }), 'image/png')

      await recovered.getByLabel('备份文件').setInputFiles(backup)
      await recovered.getByRole('button', { name: '导入副本' }).click()
      await expect.poll(async () => (await requestJSON<Snapshot>(request, app, '/api/workspace')).tasks.length).toBe(36)
      await expect(status).toHaveText('已导入 3 个项目、12 项任务和 0 张图片。')
      expect(uploads).toHaveLength(1)
      expect(uploads[0]).not.toBe(originalRequest)
    } finally { await closeCoveredPage(reopened) }
  } finally {
    releaseReply.resolve()
    if (!settings.isClosed()) await closeCoveredPage(settings)
  }
})

test('settings use shortcuts and menu access, preserve a draft, persist choices and restore defaults', async ({ app, page }) => {
  await openMap(page, app)
  const topic = page.locator('[data-task="2"]')
  await topic.click()
  await page.keyboard.press('F2')
  await page.getByLabel('主题标题').fill('切换设置前的草稿')
  await page.keyboard.press(mod + '+,')
  const dialog = page.getByRole('dialog', { name: '设置' })
  await expect(dialog).toBeVisible()
  await expect(topic).toContainText('切换设置前的草稿')
  await dialog.getByLabel('下次启动打开').selectOption('board')
  await dialog.getByRole('tab', { name: '画布' }).click()
  await dialog.getByLabel('画布背景').selectOption('dots')
  await dialog.getByRole('tab', { name: '动效' }).click()
  await dialog.getByLabel('动效风格').selectOption('reduced')
  await expect(page.locator('.app-shell')).toHaveAttribute('data-motion', 'reduced')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.mind-stage')).toHaveAttribute('data-background', 'dots')
  await expect(page.getByTestId('mind-scroll')).toBeFocused()
  await reloadPage(page)
  await expect(page.locator('.mind-stage')).toHaveAttribute('data-background', 'dots')
  await gotoPage(page, app + '/?desktop=1')
  await expect(page.getByTestId('board-card')).not.toHaveCount(0)
  await (await openOptions(page)).getByRole('button', { name: /^设置/ }).click()
  await expect(dialog.getByLabel('下次启动打开')).toHaveValue('board')
  await dialog.getByRole('tab', { name: '画布' }).click()
  await expect(dialog.getByLabel('画布背景')).toHaveValue('dots')
  await dialog.getByRole('tab', { name: '动效' }).click()
  await expect(dialog.getByLabel('动效风格')).toHaveValue('reduced')
  await dialog.getByRole('button', { name: '恢复默认设置' }).click()
  await dialog.getByRole('button', { name: '确认恢复' }).click()
  await expect(dialog.getByLabel('动效风格')).toHaveValue('expressive')
  await dialog.getByRole('tab', { name: '画布' }).click()
  await expect(dialog.getByLabel('画布背景')).toHaveValue('plain')
  await dialog.getByRole('tab', { name: '通用' }).click()
  await expect(dialog.getByLabel('下次启动打开')).toHaveValue('mind')
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(page.getByRole('button', { name: '工作区选项' })).toBeFocused()
  await gotoPage(page, app + '/?desktop=1')
  await expect(page.getByTestId('mind-scroll')).toHaveAttribute('data-layout', 'mind')
})

test('reduces canvas and CSS motion immediately without changing the system setting', async ({ app, page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openMap(page, app)
  const viewport = page.getByTestId('mind-scroll')
  const topic = page.locator('[data-task="2"]')
  await page.keyboard.press(mod + '+,')
  await page.getByRole('tab', { name: '动效' }).click()
  await page.getByLabel('动效风格').selectOption('reduced')
  await page.keyboard.press('Escape')
  await expect(topic).toHaveCSS('transition-duration', '0s')
  await topic.click()
  await expect(viewport).toHaveAttribute('data-pulsing', 'false')
  await page.keyboard.press('Space')
  await expect(topic).toHaveAttribute('aria-expanded', 'false')
  await expect(viewport).toHaveAttribute('data-moving', 'false')
  await page.keyboard.press(mod + '+,')
  await page.getByRole('tab', { name: '动效' }).click()
  await page.getByLabel('动效风格').selectOption('expressive')
  await page.keyboard.press('Escape')
  await expect(topic).not.toHaveCSS('transition-duration', '0s')
})

test('uses workspace shortcuts for search, new task and fit with a single dialog at a time', async ({ app, page }) => {
  await openMap(page, app)
  await page.keyboard.press(mod + '+f')
  const search = page.getByRole('searchbox', { name: '搜索任务' })
  await expect(search).toBeFocused()
  await search.fill('翻译')
  await expect(page.getByTestId('mind-node').filter({ hasText: '实现浏览器翻译入口' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(search).toHaveCount(0)
  const zoom = page.getByRole('group', { name: '画布缩放' })
  await page.keyboard.press(mod + '+=')
  await expect(zoom.getByLabel('导图缩放比例')).toHaveText('115%')
  const menu = await openOptions(page)
  await page.keyboard.press(mod + '+0')
  await expect(menu).toHaveCount(0)
  await expect(zoom.getByLabel('导图缩放比例')).not.toHaveText('115%')
  await page.keyboard.press(mod + '+1')
  await expect(zoom.getByLabel('导图缩放比例')).toHaveText('100%')
  await page.keyboard.press(mod + '+n')
  const creation = page.getByRole('dialog', { name: '新建任务' })
  await expect(creation).toBeVisible()
  await page.keyboard.press(mod + '+,')
  await expect(creation).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(1)
})

test('shows completion immediately on the card, board and detail, and undo restores the prior state', async ({ app, page }) => {
  await openMap(page, app)
  const card = page.locator('[data-task="2"]')
  const dependent = page.locator('[data-task="3"]')
  await card.click()
  await changeCardStatus(page, card, '已完成')
  await expect(card).toHaveAttribute('data-state', 'done')
  await expect(card).toHaveCSS('background-color', 'rgb(216, 238, 224)')
  await expect(card.locator('.mind-label')).toHaveCSS('text-decoration-line', 'none')
  await expect(dependent).toHaveAttribute('data-state', 'done')
  await expect(page.getByRole('status').filter({ hasText: '已标记完成' })).toBeVisible()
  await expect(card).toBeFocused()
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(card).toHaveAttribute('data-state', 'doing')
  await expect(card.locator('.mind-label')).toHaveCSS('text-decoration-line', 'none')
  await expect(dependent).toHaveAttribute('data-state', 'blocked')
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toHaveCount(0)
  await card.click()
  await inspectSelected(page)
  const details = page.getByRole('complementary', { name: '任务详情' })
  await details.getByLabel('更新状态').selectOption('done')
  await expect(details).toHaveAttribute('data-state', 'done')
  await expect(details.getByLabel('更新状态')).toHaveValue('done')
  await expect(details.getByRole('heading', { name: '实现浏览器翻译入口' })).toHaveCSS('text-decoration-line', 'none')
  await gotoPage(page, app + '/?view=board&task=2')
  const boardCard = page.locator('[data-testid="board-card"][data-task="2"]')
  await expect(boardCard).toHaveAttribute('data-state', 'done')
  await expect(page.getByRole('region', { name: '已完成', exact: true }).locator('[data-testid="board-card"][data-task="2"]')).toBeVisible()
  await expect(boardCard.locator('.board-title')).toHaveCSS('text-decoration-line', 'none')
  await details.getByLabel('更新状态').selectOption('todo')
  await expect(boardCard).toHaveAttribute('data-state', 'todo')
})

test('retains the existing card state and permits retry when the status request fails', async ({ app, page, diagnostics }) => {
  await openMap(page, app)
  const card = page.locator('[data-task="2"]')
  await card.click()
  const endpoint = app + '/api/tasks/2/status'
  diagnostics.expected(endpoint, 503)
  await page.route(endpoint, route => route.fulfill({ status: 503, json: { error: '状态暂时无法保存，请重试。' } }), { times: 1 })
  await changeCardStatus(page, card, '已完成')
  await expect(page.getByRole('alert')).toContainText('状态暂时无法保存')
  await expect(card).toHaveAttribute('data-state', 'doing')
  await expect(page.locator('[data-task="3"]')).toHaveAttribute('data-state', 'blocked')
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toHaveCount(0)
  await changeCardStatus(page, card, '已完成')
  await expect(card).toHaveAttribute('data-state', 'done')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('recovers committed completion and undo when their replies are lost', async ({ app, page, request, diagnostics }, info) => {
  await openMap(page, app)
  const read = () => requestJSON<Snapshot>(request, app, '/api/workspace')
  const before = await read()
  const card = page.locator('[data-task="2"]')
  const dependent = page.locator('[data-task="3"]')
  const path = app + '/api/tasks/2/status'
  const committed: number[] = []
  diagnostics.expected(path, 502, 2)
  await page.route(path, async route => {
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    committed.push(((await response.json()) as Change).revision)
    await route.fulfill({ status: 502, json: { error: '任务修改的回执未收到' } })
  }, { times: 2 })

  await card.click()
  await page.keyboard.press('d')
  await expect(card).toHaveAttribute('data-state', 'done')
  await expect(dependent).toHaveAttribute('data-state', 'done')
  await expect(card).toBeFocused()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: '已标记完成' })).toBeVisible()
  const saved = await read()
  expect(saved.revision).toBe(before.revision + 1)
  expect(saved.tasks.find(task => task.id === 3)).toEqual(before.tasks.find(task => task.id === 3))
  await artifact(info, 'completion-after-receipt.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')

  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(card).toHaveAttribute('data-state', 'doing')
  await expect(dependent).toHaveAttribute('data-state', 'blocked')
  await expect(card).toBeFocused()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '重做', exact: true })).toBeVisible()
  expect((await read()).revision).toBe(before.revision + 2)
  expect(committed).toEqual([before.revision + 1, before.revision + 2])
})

test('keeps a newer task edit when an earlier completion receipt arrives late', async ({ app, page, request, context, diagnostics }) => {
  await openMap(page, app)
  const before = await requestJSON<Snapshot>(request, app, '/api/workspace')
  const card = page.locator('[data-task="2"]')
  const path = app + '/api/tasks/2/status'
  diagnostics.expected(path, 502)
  await page.route(path, async route => {
    expect((await route.fetch()).ok()).toBe(true)
    await route.fulfill({ status: 502, json: { error: '任务修改的回执未收到' } })
  }, { times: 1 })
  const receipt = Promise.withResolvers<Change>()
  const release = Promise.withResolvers<void>()
  await page.route(app + '/api/task-writes/*', async route => {
    try {
      const response = await route.fetch()
      receipt.resolve(await response.json())
      await release.promise
      await route.fulfill({ response })
    } catch (error) {
      receipt.reject(error)
      throw error
    }
  }, { times: 1 })

  try {
    await card.click()
    await page.keyboard.press('d')
    expect((await receipt.promise).revision).toBe(before.revision + 1)
    const other = await newCoveredPage(context)
    await openMap(other, app)
    await expect(other.locator('[data-task="2"]')).toHaveAttribute('data-state', 'done')
    await other.locator('[data-task="2"]').click()
    await other.keyboard.press('F2')
    await other.getByLabel('主题标题').fill('随后提交的主题标题')
    await other.keyboard.press('Enter')
    await expect(card).toContainText('随后提交的主题标题')
    await expect(card).toHaveAttribute('data-state', 'done')
  } finally {
    release.resolve()
  }

  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '无法撤销' })).toBeVisible()
  await expect(card).toContainText('随后提交的主题标题')
  const persisted = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(persisted.revision).toBe(before.revision + 2)
  expect(persisted.tasks.find(task => task.id === 2)).toMatchObject({ title: '随后提交的主题标题', status: 'done' })
})

test('updates a peer while an earlier workspace read is still pending', async ({ app, page, context }) => {
  await openMap(page, app)
  const other = await newCoveredPage(context)
  await openMap(other, app)
  const original = page.locator('[data-task="2"]')
  await expect(original).toHaveAttribute('data-state', 'doing')

  const snapshotRead = Promise.withResolvers<number>()
  const releaseResponse = Promise.withResolvers<void>()
  await page.route(url => url.origin === app && url.pathname === '/api/workspace', async route => {
    const previous = await route.fetch()
    snapshotRead.resolve(previous.status())
    await releaseResponse.promise
    await route.fulfill({ response: previous })
  }, { times: 1 })
  const previousResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/workspace')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))

  try {
    expect(await snapshotRead.promise).toBe(204)
    const card = other.locator('[data-task="2"]')
    await card.click()
    await other.keyboard.press('d')
    await expect(card).toHaveAttribute('data-state', 'done')
    await expect(original).toHaveAttribute('data-state', 'done')
    await expect(page.locator('[data-task="3"]')).toHaveAttribute('data-state', 'done')
  } finally {
    releaseResponse.resolve()
  }

  expect((await previousResponse).status()).toBe(204)
  await expect(original).toHaveAttribute('data-state', 'done')
})

test('reads a current snapshot across windows if a committed revision was missed', async ({ app, page, context, request }) => {
  await openMap(page, app)
  const other = await newCoveredPage(context)
  await openMap(other, app)
  const before = await requestJSON<Snapshot>(request, app, '/api/workspace')
  const changedOutside = before.tasks.find(task => task.id === 2)!
  const response = await request.patch(app + '/api/tasks/2/status', {
    headers: { Origin: app }, data: { version: changedOutside.version, status: 'done' },
  })
  expect(response.ok()).toBe(true)
  expect((await response.json()).revision).toBe(before.revision + 1)
  await expect(page.locator('[data-task="2"]')).toHaveAttribute('data-state', 'doing')

  const peerTask = other.locator('[data-task="10"]')
  await expect(peerTask).toHaveAttribute('data-state', 'doing')
  await peerTask.click()
  const recover = page.waitForResponse(response => {
    const url = new URL(response.url())
    return url.pathname === '/api/workspace' && url.searchParams.get('knownRevision') === String(before.revision)
  }, { timeout: 6000 })
  const [received] = await Promise.all([recover, other.keyboard.press('d')])
  expect(received.status()).toBe(200)
  const recovered = await received.json() as Snapshot
  expect(recovered.revision).toBe(before.revision + 2)
  expect(recovered.tasks.find(task => task.id === 3)).toEqual(before.tasks.find(task => task.id === 3))
  await expect(page.locator('[data-task="2"]')).toHaveAttribute('data-state', 'done')
  await expect(page.locator('[data-task="3"]')).toHaveAttribute('data-state', 'done')
  await expect(page.locator('[data-task="10"]')).toHaveAttribute('data-state', 'done')
})

test('does not undo a completed task that changed in another window', async ({ app, page, context }) => {
  await openMap(page, app)
  const card = page.locator('[data-task="2"]')
  await card.click()
  await page.keyboard.press('d')
  await expect(card).toHaveAttribute('data-state', 'done')
  const other = await newCoveredPage(context)
  await openMap(other, app, '?task=2')
  const sameCard = other.locator('[data-task="2"]')
  await sameCard.click()
  await other.keyboard.press('F2')
  await other.getByLabel('主题标题').fill('已从另一窗口修改')
  await other.keyboard.press('Enter')
  await expect(card).toContainText('已从另一窗口修改')
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '无法撤销' })).toBeVisible()
  await expect(card).toHaveAttribute('data-state', 'done')
})

test('keeps keyboard undo after the notice expires and lets titles undo their own edits', async ({ app, page }) => {
  await openMap(page, app)
  await page.clock.install()
  const card = page.locator('[data-task="2"]')
  await card.click()
  await page.keyboard.press('d')
  await expect(card).toHaveAttribute('data-state', 'done')
  const undo = page.getByRole('button', { name: '撤销', exact: true })
  await expect(undo).toBeVisible()
  await page.clock.fastForward(8100)
  await expect(undo).toHaveCount(0)

  await page.keyboard.press('F2')
  const editor = page.getByLabel('主题标题')
  await expect(editor).toBeFocused()
  const original = await editor.inputValue()
  await page.keyboard.type('x')
  await expect(editor).toHaveValue('x')
  const handled = await page.evaluate(() => !window.dispatchEvent(
    new CustomEvent('parallel:command', { detail: 'undo', cancelable: true }),
  ))
  expect(handled).toBe(false)
  await page.keyboard.press(mod + '+z')
  await expect(editor).toHaveValue(original)
  await page.keyboard.press('Escape')
  await expect(card).toBeFocused()
  await expect(card).toHaveAttribute('data-state', 'done')

  await page.keyboard.press(mod + '+z')
  await expect(card).toHaveAttribute('data-state', 'doing')
  await expect(page.locator('[data-task="3"]')).toHaveAttribute('data-state', 'blocked')
})

test('redoes a completed task with the standard shortcut and preserves the next undo', async ({ app, page }, info) => {
  await openMap(page, app)
  await page.clock.install()
  const card = page.locator('[data-task="2"]')
  const dependent = page.locator('[data-task="3"]')
  await card.click()
  await page.keyboard.press('d')
  await expect(card).toHaveAttribute('data-state', 'done')
  await page.keyboard.press(mod + '+z')
  await expect(card).toHaveAttribute('data-state', 'doing')
  await expect(dependent).toHaveAttribute('data-state', 'blocked')
  const redo = page.getByRole('button', { name: '重做', exact: true })
  await expect(redo).toBeVisible()
  await artifact(info, 'redo-toast.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
  await page.clock.fastForward(8100)
  await expect(redo).toHaveCount(0)

  await page.keyboard.press('F2')
  const title = page.getByLabel('主题标题')
  await expect(title).toBeFocused()
  const original = await title.inputValue()
  await page.keyboard.type('x')
  await page.keyboard.press(mod + '+z')
  await expect(title).toHaveValue(original)
  await page.keyboard.press(mod + '+Shift+z')
  await expect(title).toHaveValue('x')
  await page.keyboard.press('Escape')
  await expect(card).toBeFocused()
  await expect(card).toHaveAttribute('data-state', 'doing')

  await page.keyboard.press(mod + '+Shift+z')
  await expect(card).toHaveAttribute('data-state', 'done')
  await expect(dependent).toHaveAttribute('data-state', 'done')
  await expect(card).toBeFocused()
  await page.keyboard.press(mod + '+z')
  await expect(card).toHaveAttribute('data-state', 'doing')
})

test('a redo can retry after a transient save failure', async ({ app, page, diagnostics }) => {
  await openMap(page, app)
  const card = page.locator('[data-task="2"]')
  await card.click()
  await page.keyboard.press('d')
  await expect(card).toHaveAttribute('data-state', 'done')
  await page.keyboard.press(mod + '+z')
  const redo = page.getByRole('button', { name: '重做', exact: true })
  await expect(redo).toBeEnabled()
  const endpoint = app + '/api/tasks/2/status'
  diagnostics.expected(endpoint, 503)
  await page.route(endpoint, route => route.fulfill({ status: 503, json: { error: '状态暂时无法保存，请重试。' } }), { times: 1 })
  await redo.click()
  await expect(page.getByRole('alert')).toContainText('状态暂时无法保存')
  await expect(card).toHaveAttribute('data-state', 'doing')
  await redo.click()
  await expect(card).toHaveAttribute('data-state', 'done')
  await expect(card).toBeFocused()
})

test('rejects a stale redo if another window has updated the same task', async ({ app, page, request, diagnostics }) => {
  await openMap(page, app)
  const card = page.locator('[data-task="2"]')
  await card.click()
  await page.keyboard.press('d')
  await expect(card).toHaveAttribute('data-state', 'done')
  await page.keyboard.press(mod + '+z')
  await expect(card).toHaveAttribute('data-state', 'doing')
  const redo = page.getByRole('button', { name: '重做', exact: true })
  await expect(redo).toBeEnabled()

  const task = await requestJSON<Task>(request, app, '/api/tasks/2')
  const changed = await request.patch(app + '/api/tasks/2/title', {
    headers: { Origin: app }, data: { version: task.version, title: '另一窗口保存的标题' },
  })
  expect(changed.ok()).toBe(true)
  await expect(card).not.toContainText('另一窗口保存的标题')
  diagnostics.expected(app + '/api/tasks/2/status', 409)
  await redo.click()
  await expect(page.getByRole('status').filter({ hasText: '无法重做' })).toBeVisible()
  await expect(card).toContainText('另一窗口保存的标题')
  await expect(card).toHaveAttribute('data-state', 'doing')
  await expect(redo).toHaveCount(0)
})

test('replays saved titles without losing earlier history and clears redo on a new edit', async ({ app, page }) => {
  await openMap(page, app)
  const card = page.locator('[data-task="2"]')
  const other = page.locator('[data-task="1"]')
  const original = '确认翻译交互方案'
  const command = (detail: 'undo' | 'redo') => page.evaluate(detail => !window.dispatchEvent(
    new CustomEvent('parallel:command', { detail, cancelable: true }),
  ), detail)
  const rename = async (title: string) => {
    await other.click()
    await page.keyboard.press('F2')
    await page.getByLabel('主题标题').fill(title)
    await page.keyboard.press('Enter')
    await expect(other).toContainText(title)
    await expect(other).toBeFocused()
  }
  await card.click()
  await page.keyboard.press('d')
  await expect(card).toHaveAttribute('data-state', 'done')
  await rename('补充翻译方案')

  expect(await command('undo')).toBe(true)
  await expect(other).toContainText(original)
  await expect(other).toBeFocused()
  await expect(card).toHaveAttribute('data-state', 'done')
  expect(await command('undo')).toBe(true)
  await expect(card).toHaveAttribute('data-state', 'doing')
  await expect(card).toBeFocused()
  await page.keyboard.press(mod + '+Shift+z')
  await expect(card).toHaveAttribute('data-state', 'done')
  await page.keyboard.press(mod + '+Shift+z')
  await expect(other).toContainText('补充翻译方案')
  await page.keyboard.press(mod + '+z')
  await expect(other).toContainText(original)
  await rename('重新整理翻译方案')
  expect(await command('redo')).toBe(false)
  await page.keyboard.press(mod + '+z')
  await expect(other).toContainText(original)
  await page.keyboard.press(mod + '+z')
  await expect(card).toHaveAttribute('data-state', 'doing')
})
