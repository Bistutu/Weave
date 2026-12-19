import type { APIRequestContext, BrowserContext, Locator, Page, Route } from '@playwright/test'
import type { Change, Snapshot, Task } from '../web/src/model'
import { reloadPage, newCoveredPage, addTaskField, openOptions, artifact, expect, followDependencyLink, inspectSelected, openMind, openWorkspace, requestJSON, test } from './fixture'

function node(page: Page, title: string) {
  return page.getByTestId('mind-node').filter({ hasText: title })
}
function titleInput(page: Page) { return page.getByRole('textbox', { name: '主题标题' }) }
async function select(page: Page, title: string) {
  const el = node(page, title)
  await el.click()
  await expect(el).toBeFocused()
  return el
}
async function typeTopic(page: Page, key: string, text: string) {
  await page.keyboard.press(key)
  const input = titleInput(page)
  await expect(input).toBeFocused()
  await page.keyboard.insertText(text)
  await page.keyboard.press('Enter')
  await expect(node(page, text)).toBeFocused()
}

async function moveToProject(page: Page, card: Locator, project: string) {
  await card.click({ button: 'right' })
  await page.getByRole('button', { name: '移动到…' }).click()
  await page.getByRole('button', { name: project, exact: true }).click()
  await page.getByRole('button', { name: '移至项目顶层' }).click()
}

test('recovers a branch group drop with a lost reply and restores the original parents in one undo', async (
  { app, page, request, diagnostics }, info,
) => {
  const { tasks } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: 1, parentId: 3, status: 'todo', titles: ['分支截图证据'],
  })
  const note = tasks[0]
  const read = () => requestJSON<Snapshot>(request, app, '/api/workspace')
  const original = await read()
  await openMind(page, app)
  const first = page.locator('[data-task="1"]')
  const branch = page.locator('[data-task="3"]')
  const child = page.locator('[data-task="' + note.id + '"]')
  const destination = page.locator('[data-mind-key="p2"]')
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
  await first.click()
  await branch.click({ modifiers: [modifier] })
  await child.click({ modifiers: [modifier] })
  for (const card of [first, branch, child]) await expect(card).toHaveAttribute('aria-selected', 'true')
  await first.hover()
  await page.mouse.down()
  await hoverDropTarget(page, destination)
  await expect(destination).toHaveAttribute('data-drop', 'child')
  await artifact(info, 'selected-branch-drag.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  const drop = app + '/api/tasks/placement'
  diagnostics.expected(drop, 502)
  await page.route(drop, async route => {
    expect((await route.fetch()).ok()).toBe(true)
    await route.fulfill({ status: 502, json: { error: '分支移动的回执未收到' } })
  }, { times: 1 })
  await page.mouse.up()
  await expect(page.getByRole('status').filter({ hasText: '已移动 2 个分支' })).toBeVisible()
  const landed = await read()
  expect(landed.revision).toBe(original.revision + 1)
  const placed = (state: Snapshot, ids: number[]) => ids.map(id => {
    const task = state.tasks.find(item => item.id === id)!
    return [task.projectId, task.parentId, task.dependsOn]
  })
  const ids = [1, 3, note.id]
  expect(placed(landed, ids)).toEqual([[2, 0, []], [2, 0, [2]], [2, 3, []]])
  const siblingOrder = (state: Snapshot) => state.tasks.filter(t => t.projectId === 2 && !t.parentId)
    .sort((a, b) => a.position - b.position).map(t => t.id)
  expect(siblingOrder(landed).slice(-2)).toEqual([1, 3])
  await expect(first).toBeFocused()
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '已恢复原位置' })).toBeVisible()
  const restored = await read()
  expect(restored.revision).toBe(original.revision + 2)
  expect(placed(restored, ids)).toEqual(placed(original, ids))
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '已重做移动' })).toBeVisible()
  expect(placed(await read(), ids)).toEqual(placed(landed, ids))
})

test('selects branches with the keyboard and chooses a destination from the task menu', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1')
  const first = await select(page, '确认翻译交互方案')
  const second = node(page, '实现浏览器翻译入口')
  await page.keyboard.press('Shift+Space')
  await page.keyboard.press('ArrowDown')
  await expect(second).toBeFocused()
  await expect(second).toHaveAttribute('aria-selected', 'false')
  await page.keyboard.press('Shift+Space')
  await expect(first).toHaveAttribute('aria-selected', 'true')
  await expect(second).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Shift+F10')
  await page.getByRole('button', { name: '移动所选分支（2）…', exact: true }).click()
  const chooser = page.getByRole('dialog', { name: '移动 2 个分支' })
  await chooser.getByRole('searchbox', { name: '搜索目标' }).fill('截图复评')
  await expect(chooser.getByText('未找到可用的目标。')).toBeVisible()
  await chooser.getByRole('searchbox', { name: '搜索目标' }).clear()
  await chooser.getByRole('button', { name: 'GoMusic', exact: true }).click()
  await chooser.getByRole('button', { name: '移至项目顶层', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '已移动 2 个分支' })).toBeVisible()
  await expect(second).toBeFocused()
  const state = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(state.tasks.filter(task => [1, 2, 3, 4].includes(task.id)).map(task => task.projectId)).toEqual([2, 2, 2, 2])
  await page.keyboard.press('Escape')
  await expect(first).toHaveAttribute('aria-selected', 'false')
  await expect(second).toHaveAttribute('aria-selected', 'true')
})

test('requires a visible destination after changing a move search', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1')
  const card = await select(page, '确认翻译交互方案')
  const read = () => requestJSON<Snapshot>(request, app, '/api/workspace')
  const before = await read()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('button', { name: '移动到…', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '移动主题' })
  const submit = dialog.locator('button[type=submit]')
  const search = dialog.getByRole('searchbox', { name: '搜索目标' })
  await dialog.getByRole('button', { name: 'GoMusic', exact: true }).click()
  await expect(submit).toBeEnabled()
  await search.fill('没有这个目的地')
  await expect(dialog.getByText('未找到可用的目标。')).toBeVisible()
  await expect(submit).toBeDisabled()
  await search.press('Enter')
  await expect(dialog).toBeVisible()
  expect(await read()).toEqual(before)
  await page.keyboard.press('Escape')
  await expect(card).toBeFocused()
})

test('finds duplicate move targets by branch and confirms with the keyboard', async ({ app, page, request }, info) => {
  const title = '复核发布结果'
  const { tasks: [target] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks',
    { projectId: 2, parentId: 7, status: 'todo', titles: [title] })
  await requestJSON(request, app, '/api/tasks', { projectId: 1, parentId: 2, status: 'todo', titles: [title] })
  await page.setViewportSize({ width: 430, height: 720 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openMind(page, app, '?project=1')
  const card = await select(page, '确认翻译交互方案')
  const original = await requestJSON<Task>(request, app, '/api/tasks/1')
  await page.keyboard.press('Shift+F10')
  await page.getByRole('button', { name: '移动到…', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '移动主题' })
  const search = dialog.getByRole('searchbox', { name: '搜索目标' })
  await search.fill(title)
  const rows = dialog.locator('.move-targets button')
  await expect(rows).toHaveCount(2)
  await expect(rows.filter({ hasText: 'GoMusic › 准备发布包' })).toBeVisible()
  await expect(rows.filter({ hasText: 'FluentRead › 实现浏览器翻译入口' })).toBeVisible()
  await artifact(info, 'move-destinations-compact.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')

  await search.fill('gomusic › 准备发布包 复核发布')
  await expect(rows).toHaveCount(1)
  await search.press('ArrowDown')
  await expect(rows.first()).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('button', { name: '移动为子主题' })).toBeFocused()
  expect(await requestJSON<Task>(request, app, '/api/tasks/1')).toEqual(original)
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(card).toBeFocused()
  expect(await requestJSON<Task>(request, app, '/api/tasks/1')).toMatchObject({ projectId: 2, parentId: target.id })
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(card).toBeFocused()
  expect(await requestJSON<Task>(request, app, '/api/tasks/1')).toMatchObject({ projectId: 1, parentId: 0 })
})

test('lists all move targets in bounded pages and clears a choice when paging', async ({ app, page, request }) => {
  await requestJSON(request, app, '/api/tasks', { projectId: 2, status: 'todo',
    titles: Array.from({ length: 55 }, (_, i) => '备选位置 ' + String(i + 1).padStart(2, '0')) })
  await openMind(page, app, '?project=1')
  await select(page, '确认翻译交互方案')
  await page.keyboard.press('Shift+F10')
  await page.getByRole('button', { name: '移动到…', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '移动主题' })
  await dialog.getByRole('searchbox', { name: '搜索目标' }).fill('备选位置')
  const forward = dialog.getByRole('button', { name: '下一页目标' })
  const rows = dialog.locator('.move-targets button')
  await expect(rows).toHaveCount(24)
  await forward.click()
  await expect(rows.first()).toBeFocused()
  await forward.click()
  await expect(rows).toHaveCount(7)
  await expect(dialog.getByText('49–55 / 55')).toBeVisible()
  await dialog.getByRole('button', { name: '备选位置 55', exact: true }).click()
  const submit = dialog.getByRole('button', { name: '移动为子主题' })
  await expect(submit).toBeEnabled()
  await dialog.getByRole('button', { name: '上一页目标' }).click()
  await expect(submit).toBeDisabled()
  await expect(rows.first()).toBeFocused()
})

test('keeps every branch in place when a selected card changes during a group drag', async ({ app, page, request, diagnostics }) => {
  await openMind(page, app)
  const a = page.locator('[data-task="1"]')
  const b = page.locator('[data-task="3"]')
  await a.click()
  await b.click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
  const read = () => requestJSON<Snapshot>(request, app, '/api/workspace')
  const before = await read()
  await a.hover()
  await page.mouse.down()
  const destination = page.locator('[data-mind-key="p2"]')
  await hoverDropTarget(page, destination)
  await expect(destination).toHaveAttribute('data-drop', 'child')
  const renamed = await request.patch(app + '/api/tasks/3/title', {
    headers: { Origin: app }, data: { title: '另一窗口改了这张卡片', version: before.tasks.find(task => task.id === 3)!.version },
  })
  expect(renamed.ok()).toBe(true)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(b).toHaveText(/另一窗口改了/)
  await hoverDropTarget(page, destination)
  diagnostics.expected(app + '/api/tasks/placement', 409)
  await page.mouse.up()
  await expect(page.getByRole('alert')).toContainText('另一窗口更新')
  const after = await read()
  expect(after.revision).toBe(before.revision + 1)
  expect(after.tasks.find(task => task.id === 1)).toEqual(before.tasks.find(task => task.id === 1))
  expect(after.tasks.find(task => task.id === 3)).toMatchObject({ projectId: 1, parentId: 2, title: '另一窗口改了这张卡片' })
  await expect(a).toHaveAttribute('aria-selected', 'true')
  await expect(b).toHaveAttribute('aria-selected', 'true')
})

test('records sibling order with Enter and Shift+Enter, then creates a child with Tab', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1')
  await select(page, '实现浏览器翻译入口')
  await typeTopic(page, 'Enter', '验证回退分支')
  await typeTopic(page, 'Shift+Enter', '整理候选方案')
  await typeTopic(page, 'Tab', '写下验收要点')
  await expect(node(page, '写下验收要点')).toHaveAttribute('aria-level', '3')

  const read = await requestJSON<Snapshot>(request, app, '/api/workspace')
  const roots = read.tasks.filter(t => t.projectId === 1 && !t.parentId).sort((a,b) => a.position-b.position)
  expect(roots.map(t => t.title)).toEqual(['确认翻译交互方案','实现浏览器翻译入口','整理候选方案','验证回退分支'])
  expect(read.tasks.find(t => t.title === '写下验收要点')?.parentId).toBe(roots[2].id)
  await reloadPage(page)
  await expect(node(page, '写下验收要点')).toHaveAttribute('aria-selected', 'true')
})

test('starts the next inline save in the Enter event after checkpointing its request', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1')
  await select(page, '实现浏览器翻译入口')
  await typeTopic(page, 'Enter', '第一项验收')
  await page.keyboard.press('Enter')
  const editor = titleInput(page)
  await expect(editor).toBeFocused()
  await editor.fill('第二项验收')
  const submission = await editor.evaluate(field => {
    const fetchOriginal = window.fetch
    let sent = false
    let checkpointed = false
    window.fetch = (input, options) => {
      if (input === '/api/tasks' && options?.method === 'POST') {
        sent = true
        const { requestId, titles } = JSON.parse(String(options.body))
        checkpointed = Boolean(requestId) && Object.keys(localStorage).some(key => {
          if (!key.startsWith('parallel.topicDraft.')) return false
          const draft = JSON.parse(localStorage.getItem(key) ?? 'null')
          return draft?.requestId === requestId && draft.title === titles[0]
        })
      }
      return fetchOriginal(input, options)
    }
    try {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      return { sent, checkpointed }
    } finally { window.fetch = fetchOriginal }
  })
  await expect(node(page, '第二项验收')).toBeFocused()
  expect(submission).toEqual({ sent: true, checkpointed: true })
  const { tasks } = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(tasks.filter(task => task.title === '第二项验收')).toHaveLength(1)
})

test('keeps both maps in order when an inline save repositions existing siblings', async ({ app, page, context, request }, info) => {
  const { projects: [project] } = await requestJSON<Snapshot>(request, app, '/api/projects', { name: '周末行程', color: 'blue' })
  const create = (titles: string[], afterId?: number) => requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks',
    { projectId: project.id, status: 'todo', titles, afterId })
  const { tasks: [first] } = await create(['约好集合时间', '出发'])
  let nearest = first
  for (let i = 1; i <= 20; i++) {
    const { tasks } = await create(['准备事项 ' + i], first.id)
    nearest = tasks[0]
  }
  expect(nearest.position - first.position).toBe(1)

  const peer = await newCoveredPage(context)
  const query = '?project=' + project.id
  await openMind(peer, app, query)
  await openMind(page, app, query)
  await select(page, first.title)
  const views = [page, peer]
  const reads = [0, 0]
  for (const [index, view] of views.entries()) {
    view.on('response', response => {
      if (new URL(response.url()).pathname === '/api/workspace' && response.status() === 200) reads[index]++
    })
  }
  const sent = page.waitForResponse(response => response.url() === app + '/api/tasks' && response.request().method() === 'POST')
  const title = '下载离线地图'
  await typeTopic(page, 'Enter', title)
  await expect(node(peer, title)).toBeVisible()
  const change = await (await sent).json() as Change
  const { tasks } = await requestJSON<Snapshot>(request, app, '/api/workspace')
  const created = change.tasks![0]
  await artifact(info, 'repositioned-siblings.json', JSON.stringify({ reads, change }, null, 2) + '\n', 'application/json')
  expect(created.title).toBe(title)
  expect(change.tasks).toHaveLength(1)
  const savedNearest = tasks.find(task => task.id === nearest.id)!
  expect(change.taskPositions).toContainEqual({ id: nearest.id, position: savedNearest.position })
  expect(created.position).toBeLessThan(savedNearest.position)
  expect(reads).toEqual([0, 0])
  for (const view of views) {
    const order = await view.locator('.mind-node[data-task]').evaluateAll(cards => cards
      .map(card => ({ title: card.getAttribute('aria-label'), top: card.getBoundingClientRect().top }))
      .sort((a, b) => a.top - b.top).slice(0, 3).map(card => card.title))
    expect(order).toEqual([first.title, title, nearest.title])
  }
})

test('promotes and reorders a branch while keeping all descendants and dependency links', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1')
  await select(page, '截图复评与验收')
  await typeTopic(page, 'Tab', '保存窄屏截图')
  await select(page, '截图复评与验收')
  await page.keyboard.press('Shift+Tab')
  await expect(node(page, '截图复评与验收')).toHaveAttribute('aria-level', '2')
  await expect(node(page, '保存窄屏截图')).toHaveAttribute('aria-level', '3')
  await page.keyboard.press('Alt+ArrowUp')
  await expect(node(page, '截图复评与验收')).toHaveAttribute('aria-posinset', '2')
  const data = await requestJSON<Snapshot>(request, app, '/api/workspace')
  const moved = data.tasks.find(t => t.id === 3)!
  expect(moved.projectId).toBe(1)
  expect(moved.parentId).toBe(0)
  expect(moved.dependsOn).toEqual([2])
  expect(data.tasks.find(t => t.title === '保存窄屏截图')?.parentId).toBe(3)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(node(page, '截图复评与验收')).toBeFocused()
  await expect(node(page, '截图复评与验收')).toHaveAttribute('aria-posinset', '3')
  await expect(node(page, '保存窄屏截图')).toHaveAttribute('aria-level', '3')
})

test('edits inline, protects Chinese composition and leaves existing title on Esc', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1')
  const original = await select(page, '确认翻译交互方案')
  await page.keyboard.press('F2')
  const input = titleInput(page)
  await expect(input).toBeFocused()
  expect(await input.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, '确认翻译交互方案'.length])
  await input.evaluate(el => {
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'ji' }))
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', isComposing: true }))
  })
  await expect(input).toBeFocused()
  await input.evaluate(el => el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '辑' })))
  await input.fill('临时改名')
  await page.keyboard.press('Escape')
  await expect(original).toBeFocused()
  await original.dblclick()
  await input.fill('中文验收方案')
  await page.keyboard.press('Enter')
  await expect(node(page, '中文验收方案')).toBeFocused()
  const data = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(data.tasks.find(t => t.id === 1)?.title).toBe('中文验收方案')
  expect(data.tasks).toHaveLength(12)
})

test('blocks canvas shortcuts and cancels an inline edit while its script is loading', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1')
  const selected = await select(page, '实现浏览器翻译入口')
  const before = await requestJSON<Snapshot>(request, app, '/api/workspace')
  const asset = '**/assets/InlineTopicForm-*.js'
  const release = Promise.withResolvers<void>()
  await page.route(asset, async route => {
    await release.promise
    await route.continue()
  }, { times: 1 })
  const loading = page.waitForRequest(asset)
  const loaded = page.waitForResponse(asset)
  const editor = titleInput(page)
  try {
    await page.keyboard.press('F2')
    await loading
    await expect(editor).toHaveCount(0)
    await page.keyboard.press('d')
    await page.keyboard.press('Escape')
  } finally {
    release.resolve()
  }
  await page.evaluate(url => import(url).then(() => undefined), (await loaded).url())
  await expect(editor).toHaveCount(0)
  await expect(selected).toBeFocused()
  expect(await requestJSON<Snapshot>(request, app, '/api/workspace')).toEqual(before)

  await page.keyboard.press('F2')
  await expect(editor).toBeFocused()
  await page.keyboard.press('d')
  await expect(editor).toHaveValue('d')
  await page.keyboard.press('Escape')
  await expect(selected).toBeFocused()
  expect(await requestJSON<Snapshot>(request, app, '/api/workspace')).toEqual(before)
})

for (const dismissal of ['Escape', 'a click on the blank canvas']) {
  test('releases a draft lock granted after ' + dismissal, async ({ app, page }) => {
    await page.addInitScript(() => {
      const acquire = navigator.locks.request.bind(navigator.locks)
      let pending: (() => void) | undefined
      window.addEventListener('release-topic-lock', () => pending?.(), { once: true })
      Object.defineProperty(navigator.locks, 'request', {
        configurable: true,
        value(name: string, options: LockOptions, callback: LockGrantedCallback) {
          if (!name.startsWith('parallel.topicDraft.')) return acquire(name, options, callback)
          document.documentElement.dataset.topicLock = 'queued'
          return new Promise<void>(resolve => { pending = resolve }).then(() => acquire(name, options, callback))
            .then(value => { document.documentElement.dataset.topicLock = 'released'; return value })
        },
      })
    })
    await openMind(page, app, '?project=1')
    const selected = await select(page, '确认翻译交互方案')
    const canvas = page.getByTestId('mind-scroll')
    await page.keyboard.press('F2')
    await expect(page.locator('html')).toHaveAttribute('data-topic-lock', 'queued')
    try {
      if (dismissal === 'Escape') await page.keyboard.press('Escape')
      else {
        const box = (await canvas.boundingBox())!
        await canvas.click({ position: { x: box.width - 80, y: box.height - 70 } })
      }
    } finally {
      await page.evaluate(() => window.dispatchEvent(new Event('release-topic-lock')))
    }
    await expect(page.locator('html')).toHaveAttribute('data-topic-lock', 'released')
    await expect(titleInput(page)).toHaveCount(0)
    await expect(dismissal === 'Escape' ? selected : canvas).toBeFocused()
  })
}

async function pauseInlineDraftRecovery(page: Page) {
  const key = 'parallel.topicDraft.mind:p1'
  const saved = JSON.stringify({ title: '已保存的旧草稿', taskId: 1, version: 1 })
  await page.addInitScript(({ key, saved }) => {
    localStorage.setItem(key, saved)
    const acquire = navigator.locks.request.bind(navigator.locks)
    Object.defineProperty(navigator.locks, 'request', {
      configurable: true,
      value(name: string, options: LockOptions, callback: LockGrantedCallback) {
        if (name !== key) return acquire(name, options, callback)
        document.documentElement.dataset.draftRecovery = 'waiting'
        return new Promise<void>(resolve => window.addEventListener('release-topic-restore', () => resolve(), { once: true }))
          .then(() => acquire(name, options, callback))
          .then(value => { document.documentElement.dataset.draftRecovery = 'released'; return value })
      },
    })
  }, { key, saved })
  return {
    key, saved,
    wait: () => expect(page.locator('html')).toHaveAttribute('data-draft-recovery', 'waiting'),
    release: () => page.evaluate(() => window.dispatchEvent(new Event('release-topic-restore'))),
    released: () => expect(page.locator('html')).toHaveAttribute('data-draft-recovery', 'released'),
  }
}

for (const input of ['a card click', 'keyboard navigation']) {
  test('keeps the current selection during late draft recovery after ' + input, async ({ app, page }, info) => {
    const recovery = await pauseInlineDraftRecovery(page)
    await openMind(page, app, '?project=1')
    await recovery.wait()
    const target = node(page, '实现浏览器翻译入口')
    try {
      if (input === 'a card click') await target.click()
      else {
        await node(page, '确认翻译交互方案').focus()
        await page.keyboard.press('ArrowDown')
      }
      await expect(target).toBeFocused()
    } finally { await recovery.release() }
    await recovery.released()
    await expect(titleInput(page)).toHaveCount(0)
    await expect(target).toBeFocused()
    expect(await page.evaluate(key => localStorage.getItem(key), recovery.key)).toBe(recovery.saved)
    if (input === 'a card click') {
      await artifact(info, 'selection-after-draft-recovery.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
    }
  })
}

for (const gesture of ['wheel scroll', 'wheel zoom', 'pointer drag']) {
  test('keeps the viewport during late draft recovery after ' + gesture, async ({ app, page, request }) => {
    await requestJSON(request, app, '/api/tasks', {
      projectId: 1, status: 'todo', titles: Array.from({ length: 15 }, (_, index) => '画布回归 ' + (index + 1)),
    })
    const recovery = await pauseInlineDraftRecovery(page)
    await openMind(page, app, '?project=1')
    await recovery.wait()
    const canvas = page.getByTestId('mind-scroll')
    const bounds = (await canvas.boundingBox())!
    const pointer = { x: bounds.x + bounds.width - 90, y: bounds.y + bounds.height * .65 }
    const scrollTop = () => canvas.evaluate(el => el.scrollTop)
    let position = await scrollTop()
    try {
      if (gesture === 'wheel zoom') {
        await canvas.evaluate((el, pointer) => el.dispatchEvent(new WheelEvent('wheel', {
          bubbles: true, cancelable: true, ctrlKey: true, deltaY: -120, clientX: pointer.x, clientY: pointer.y,
        })), pointer)
        await expect(page.getByLabel('导图缩放比例')).toHaveText(/^1[1-9]\d%$/)
      } else {
        await page.mouse.move(pointer.x, pointer.y)
        if (gesture === 'wheel scroll') await page.mouse.wheel(0, 300)
        else {
          await page.mouse.down()
          await page.mouse.move(pointer.x, pointer.y - 260, { steps: 4 })
          await page.mouse.up()
        }
        await expect.poll(scrollTop).toBeGreaterThan(position + 150)
      }
      position = await scrollTop()
    } finally { await recovery.release() }
    await recovery.released()
    await expect(titleInput(page)).toHaveCount(0)
    expect(await scrollTop()).toBe(position)
    expect(await page.evaluate(key => localStorage.getItem(key), recovery.key)).toBe(recovery.saved)
  })
}

test('keeps a fresh title edit when an earlier draft recovery finishes late', async ({ app, page }) => {
  const { key, saved, wait, release, released } = await pauseInlineDraftRecovery(page)
  await openMind(page, app, '?project=1')
  await wait()
  const target = node(page, '实现浏览器翻译入口')
  const input = titleInput(page)
  let activeDraftKey: string | null = null
  try {
    await select(page, '实现浏览器翻译入口')
    await page.keyboard.press('F2')
    await expect(input).toBeFocused()
    await input.fill('正在编辑的新标题')
    activeDraftKey = await page.evaluate(key => sessionStorage.getItem(key), key)
  } finally { await release() }
  expect(activeDraftKey).toBeTruthy()
  expect(activeDraftKey).not.toBe(key)
  await released()
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('正在编辑的新标题')
  expect(await page.evaluate(key => sessionStorage.getItem(key), key)).toBe(activeDraftKey)
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(saved)
  await input.press('Escape')
  await expect(target).toBeFocused()
})

test('cancels an empty or discarded draft without changing data', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1')
  const target = await select(page, '实现浏览器翻译入口')
  await page.keyboard.press('Enter')
  await titleInput(page).fill('不会保存的草稿')
  await page.keyboard.press('Escape')
  await expect(target).toBeFocused()
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('parallel.topicDraft.')))).toEqual([])
  await reloadPage(page)
  await expect(titleInput(page)).toHaveCount(0)
  await select(page, '实现浏览器翻译入口')
  await page.keyboard.press('Tab')
  await expect(titleInput(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(target).toBeFocused()
  expect((await requestJSON<Snapshot>(request, app, '/api/workspace')).tasks).toHaveLength(12)
})

test('reuses the draft lock for successive edits and releases it on leaving the canvas', async ({ app, page }) => {
  await page.addInitScript(() => {
    const manager = navigator.locks
    const acquire = manager.request.bind(manager)
    Object.defineProperty(manager, 'request', {
      configurable: true,
      value(name: string, options: LockOptions, callback: LockGrantedCallback) {
        if (name.startsWith('parallel.topicDraft.')) document.documentElement.dataset.draftLockCount =
          String(Number(document.documentElement.dataset.draftLockCount ?? '0') + 1)
        return acquire(name, options, callback)
      },
    })
  })
  await openMind(page, app, '?project=1')
  const original = await select(page, '确认翻译交互方案')
  await page.keyboard.press('Enter')
  await titleInput(page).fill('连续录入事项')
  await page.keyboard.press('Enter')
  await expect(node(page, '连续录入事项')).toBeFocused()
  await original.click()
  await page.keyboard.press('F2')
  await expect(titleInput(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(original).toBeFocused()
  await expect(page.locator('html')).toHaveAttribute('data-draft-lock-count', '1')
  const holdsDraft = () => page.evaluate(async () => (await navigator.locks.query()).held
    ?.some(lock => lock.name?.startsWith('parallel.topicDraft.')))
  expect(await holdsDraft()).toBe(true)
  const workspace = await openWorkspace(page)
  await workspace.getByRole('button', { name: '看板', exact: true }).click()
  await expect(page.getByRole('region', { name: '任务看板' })).toBeVisible()
  await expect.poll(holdsDraft).toBe(false)
})

test('restores an unsaved inline child in its original branch after reload', async ({ app, page, request }, info) => {
  await openMind(page, app, '?project=1&branch=2')
  await select(page, '实现浏览器翻译入口')
  await page.keyboard.press('Tab')
  await titleInput(page).fill('写到一半的子主题')
  await reloadPage(page)
  const input = titleInput(page)
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('写到一半的子主题')
  const scripts = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => entry.name))
  expect(scripts).toContainEqual(expect.stringMatching(/\/assets\/inlineDraftRecord-/))
  expect((await requestJSON<Snapshot>(request, app, '/api/workspace')).tasks).toHaveLength(12)
  await expect(page.getByTestId('mind-scroll')).toHaveAttribute('data-moving', 'false')
  await artifact(info, 'restored-inline-editor.png', await page.screenshot({ animations: 'disabled' }), 'image/png')

  await input.press('Enter')
  await expect(node(page, '写到一半的子主题')).toBeFocused()
  const { tasks } = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(tasks.filter(task => task.title === '写到一半的子主题').map(task => task.parentId)).toEqual([2])
  await reloadPage(page)
  await expect(node(page, '写到一半的子主题')).toBeVisible()
  await expect(input).toHaveCount(0)
})

async function moveDraftBranch(app: string, context: BrowserContext) {
  const other = await newCoveredPage(context)
  await openMind(other, app, '?project=1&task=2')
  await moveToProject(other, node(other, '实现浏览器翻译入口'), 'GoMusic')
  await expect(other).toHaveURL(/project=2/)
}

for (const reopen of [false, true]) {
  test('keeps the unsent inline child when its parent moves ' + (reopen ? 'across reload' : 'in another window'), async (
    { app, page, context, request }, info,
  ) => {
    await openMind(page, app, '?project=1&branch=2&task=2')
    await select(page, '实现浏览器翻译入口')
    await page.keyboard.press('Tab')
    const input = titleInput(page)
    const title = '继续填写的验收步骤'
    await input.fill(title)
    await moveDraftBranch(app, context)
    await expect(page).toHaveURL(/branch=2&project=2/)
    await page.bringToFront()
    if (reopen) await reloadPage(page)
    await expect(input).toHaveValue(title)
    await expect(input).toBeFocused()
    await expect(input).toBeEditable()
    await input.press('Enter')
    const saved = node(page, title)
    await expect(saved).toBeFocused()
    const task = await requestJSON<Task>(request, app, '/api/tasks/' + await saved.getAttribute('data-task'))
    expect(task).toMatchObject({ projectId: 2, parentId: 2, title })
    await artifact(info, 'saved-child-after-move.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  })
}

test('reconciles a submitted inline child after its parent moves and a reply is lost', async (
  { app, page, context, request, diagnostics },
) => {
  await openMind(page, app, '?project=1&branch=2&task=2')
  await select(page, '实现浏览器翻译入口')
  await page.keyboard.press('Tab')
  const input = titleInput(page)
  const title = '已经保存的验收步骤'
  await input.fill(title)
  const endpoint = app + '/api/tasks'
  let original: Task | undefined
  let submitted: unknown
  diagnostics.expected(endpoint, 502)
  await page.route(endpoint, async route => {
    submitted = route.request().postDataJSON()
    const committed = await route.fetch()
    expect(committed.status()).toBe(201)
    original = ((await committed.json()) as Change).tasks?.[0]
    await route.fulfill({ status: 502, json: { error: '提交结果未收到' } })
  }, { times: 1 })
  await input.press('Enter')
  await expect(page.getByRole('alert')).toContainText('提交结果未收到')
  expect(original).toMatchObject({ projectId: 1, parentId: 2 })
  await moveDraftBranch(app, context)
  await expect(page).toHaveURL(/branch=2&project=2/)
  await page.bringToFront()
  await reloadPage(page)
  await expect(input).toHaveValue(title)
  await expect(input).toHaveAttribute('readonly', '')
  const replay = page.waitForResponse(response => response.url() === endpoint && response.request().method() === 'POST')
  await input.press('Enter')
  const reply = await replay
  expect(reply.status()).toBe(200)
  expect(reply.request().postDataJSON()).toEqual(submitted)
  await expect(node(page, title)).toBeFocused()
  await expect(node(page, title)).toHaveAttribute('data-task', String(original?.id))
  const { tasks } = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(tasks.filter(task => task.title === title)).toMatchObject([{ id: original?.id, projectId: 2, parentId: 2 }])
})

test('keeps the inline draft under its parent when the neighboring card moves away', async ({ app, page, context, request }) => {
  await openMind(page, app, '?project=1&branch=2&task=3')
  await select(page, '截图复评与验收')
  await page.keyboard.press('Enter')
  const input = titleInput(page)
  const title = '补充截图说明'
  await input.fill(title)
  const other = await newCoveredPage(context)
  await openMind(other, app, '?project=1&task=3')
  await moveToProject(other, node(other, '截图复评与验收'), 'GoMusic')
  await expect(other).toHaveURL(/project=2/)
  await page.bringToFront()
  await expect(node(page, '截图复评与验收')).toHaveCount(0)
  await expect(input).toHaveValue(title)
  await input.press('Enter')
  const card = node(page, title)
  await expect(card).toBeFocused()
  const { tasks } = await requestJSON<Snapshot>(request, app, '/api/workspace')
  const siblings = tasks.filter(task => task.parentId === 2).sort((a, b) => a.position - b.position)
  expect(siblings.at(-1)).toMatchObject({ projectId: 1, title })
})

test('recovers an inline title checkpoint saved before drafts had different window keys', async ({ app, page }) => {
  await page.addInitScript(() => localStorage.setItem('parallel.topicDraft.mind:p1',
    JSON.stringify({ taskId: 1, version: 1, title: '上次留下的标题' })))
  await openMind(page, app, '?project=1&task=1')
  const input = titleInput(page)
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('上次留下的标题')
  await page.keyboard.press('Escape')
  await expect(input).toHaveCount(0)
  await expect(node(page, '确认翻译交互方案')).toBeFocused()
  expect(await page.evaluate(() => localStorage.getItem('parallel.topicDraft.mind:p1'))).toBeNull()
})

for (const missingRevision of [false, true]) {
  test('replaces the submitted inline editor in one update ' + (missingRevision ? 'after a snapshot refresh' : 'with a local change'), async (
    { app, page, request },
  ) => {
    await openMind(page, app, '?project=1')
    await select(page, '实现浏览器翻译入口')
    const title = '保存后只显示一个子主题'
    await page.keyboard.press('Tab')
    const input = titleInput(page)
    await input.fill(title)
    if (missingRevision) {
      await requestJSON(request, app, '/api/tasks', { projectId: 1, status: 'todo', titles: ['另一窗口新任务'] })
    }
    const transitions = await page.getByTestId('mind-scroll').evaluateHandle((canvas, title) => {
      const states = ['draft']
      const observer = new MutationObserver(() => {
        const draft = Boolean(canvas.querySelector('[data-topic-editor]'))
        const card = Boolean(canvas.querySelector('[data-task][aria-label="' + CSS.escape(title) + '"]'))
        const state = draft ? (card ? 'both' : 'draft') : (card ? 'saved' : 'empty')
        if (state !== states.at(-1)) states.push(state)
      })
      observer.observe(canvas, { childList: true, subtree: true })
      return { finish() { observer.disconnect(); return states } }
    }, title)
    const dispatched = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<void>()
    await page.route(app + '/api/tasks', async route => {
      dispatched.resolve()
      await reply.promise
      await route.continue()
    }, { times: 1 })
    let read = false
    page.on('request', request => {
      if (request.url().startsWith(app + '/api/workspace?knownRevision=')) read = true
    })
    try {
      await input.press('Enter')
      await dispatched.promise
      await expect(input).toBeFocused()
      await expect(input).toHaveAttribute('readonly', '')
      await expect(node(page, title)).toHaveCount(0)
      reply.resolve()
      await expect(node(page, title)).toBeFocused()
      expect(await transitions.evaluate(probe => probe.finish())).toEqual(['draft', 'saved'])
      expect(read).toBe(missingRevision)
    } finally {
      reply.resolve()
      await transitions.dispose()
    }
  })
}

test('retries an inline child creation with the same task after reload and a lost response', async (
  { app, page, request, diagnostics },
) => {
  await openMind(page, app, '?project=1')
  await select(page, '实现浏览器翻译入口')
  await page.keyboard.press('Tab')
  const input = titleInput(page)
  await input.fill('保留原子主题')
  let original: Task | undefined
  await page.route(app + '/api/tasks', async route => {
    const committed = await route.fetch()
    expect(committed.status()).toBe(201)
    original = ((await committed.json()) as Change).tasks?.[0]
    await route.fulfill({ status: 502, json: { error: '提交结果未收到' } })
  }, { times: 1 })
  diagnostics.expected(app + '/api/tasks', 502)
  await input.press('Enter')
  await expect(page.getByRole('alert')).toContainText('提交结果未收到')
  await expect(input).toHaveAttribute('readonly', '')
  expect(original?.parentId).toBe(2)
  await reloadPage(page)
  await expect(input).toHaveValue('保留原子主题')
  await expect(input).toHaveAttribute('readonly', '')
  await input.press('Enter')
  const task = node(page, '保留原子主题')
  await expect(task).toBeFocused()
  await expect(task).toHaveAttribute('data-task', String(original?.id))
  const state = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(state.tasks.filter(t => t.title === original?.title).map(t => t.id)).toEqual([original?.id])
})

test('saves the inline title before a canvas status filter hides the editor', async ({ app, page, request }) => {
  await openMind(page, app, '?project=3')
  await select(page, '定下搬家日期')
  await page.keyboard.press('F2')
  await titleInput(page).fill('确定周六搬家')
  await (await openOptions(page)).getByLabel('按状态筛选').selectOption('review')
  await expect(page.getByRole('heading', { name: '没有匹配的任务' })).toBeVisible()
  expect((await requestJSON<Task>(request, app, '/api/tasks/9')).title).toBe('确定周六搬家')
})

test('folds and expands branches, uses directional focus and restores a deep link', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const parent = await select(page, '实现浏览器翻译入口')
  await page.keyboard.press('Space')
  await expect(parent).toHaveAttribute('aria-expanded', 'false')
  await expect(node(page, '截图复评与验收')).toHaveCount(0)
  await reloadPage(page)
  // A deep link to the parent keeps its fold state until the user expands it.
  await expect(parent).toHaveAttribute('aria-expanded', 'false')
  await parent.focus()
  await page.keyboard.press('ArrowRight')
  await expect(parent).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('ArrowRight')
  await expect(node(page, '截图复评与验收')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(node(page, '整理跨浏览器回归用例')).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(parent).toBeFocused()
})

test('keeps nested branch folds when finding a task and leaving its path', async ({ app, page, request }, info) => {
  const title = '核对分支内的验收结论'
  const { tasks: [task] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: 1, parentId: 3, titles: [title], status: 'todo',
  })
  const savedFolds = () => page.evaluate(() => localStorage.getItem('parallel.outline.folded'))
  await openMind(page, app, '?project=1')
  const nested = await select(page, '截图复评与验收')
  await page.keyboard.press('Space')
  await expect(nested).toHaveAttribute('aria-expanded', 'false')
  const parent = await select(page, '实现浏览器翻译入口')
  await page.keyboard.press('Space')
  await expect(parent).toHaveAttribute('aria-expanded', 'false')
  const saved = await savedFolds()
  expect(saved).toBe('["t3","t2"]')

  await page.getByRole('button', { name: '打开任务搜索' }).click()
  const search = page.getByRole('searchbox', { name: '搜索任务' })
  await search.fill(title)
  await search.press('Enter')
  await expect(node(page, title)).toBeFocused()
  expect(await savedFolds()).toBe(saved)
  await page.getByRole('button', { name: '关闭搜索' }).click()
  await expect(parent).toHaveAttribute('aria-expanded', 'false')

  await openMind(page, app, '?project=1&task=' + task.id)
  await expect(node(page, title)).toHaveAttribute('aria-selected', 'true')
  await expect(nested).toHaveAttribute('aria-expanded', 'true')
  expect(await savedFolds()).toBe(saved)
  await nested.focus()
  await page.keyboard.press('ArrowRight')
  await expect(node(page, title)).toBeFocused()
  await select(page, '确认翻译交互方案')
  await expect(parent).toHaveAttribute('aria-expanded', 'false')
  await expect(nested).toHaveCount(0)
  await artifact(info, 'branch-fold-restored.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
})

test('restores the fold after cancelling a draft underneath a closed branch', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const branch = await select(page, '实现浏览器翻译入口')
  await page.keyboard.press('Space')
  await expect(branch).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Tab')
  await expect(titleInput(page)).toBeFocused()
  await expect(branch).toHaveAttribute('aria-expanded', 'true')
  expect(await page.evaluate(() => localStorage.getItem('parallel.outline.folded'))).toBe('["t2"]')
  await page.keyboard.press('Escape')
  await expect(branch).toBeFocused()
  await expect(branch).toHaveAttribute('aria-expanded', 'false')
})

test('preserves both windows’ fold choices and keeps a focused child visible', async ({ app, page, request, context }) => {
  await requestJSON(request, app, '/api/tasks', { projectId: 1, parentId: 1, titles: ['独立分支的子主题'], status: 'todo' })
  await openMind(page, app, '?project=1')
  const other = await newCoveredPage(context)
  await openMind(other, app, '?project=1')
  const child = await select(page, '截图复评与验收')
  const otherBranch = await select(other, '实现浏览器翻译入口')
  await other.keyboard.press('Space')
  await expect(otherBranch).toHaveAttribute('aria-expanded', 'false')
  await expect(child).toBeFocused()

  const firstBranch = await select(page, '确认翻译交互方案')
  await page.keyboard.press('Space')
  await expect(firstBranch).toHaveAttribute('aria-expanded', 'false')
  await expect(node(page, '实现浏览器翻译入口')).toHaveAttribute('aria-expanded', 'false')
  await expect(node(other, '确认翻译交互方案')).toHaveAttribute('aria-expanded', 'false')
  await reloadPage(other)
  await expect(node(other, '确认翻译交互方案')).toHaveAttribute('aria-expanded', 'false')
  await expect(otherBranch).toHaveAttribute('aria-expanded', 'false')
})

test('focuses one branch and returns to the original map without changing task data', async ({ app, page }) => {
  await openMind(page, app)
  await select(page, '实现浏览器翻译入口')
  await page.keyboard.press('f')
  await expect(page).toHaveURL(/branch=2/)
  await expect(page.getByTestId('mind-node')).toHaveCount(3)
  await expect(node(page, '实现浏览器翻译入口')).toHaveAttribute('aria-level', '1')
  await reloadPage(page)
  await expect(page.getByTestId('mind-node')).toHaveCount(3)
  await page.getByRole('button', { name: '返回全图' }).click()
  await expect(node(page, 'GoMusic')).toBeVisible()
  await expect(page).not.toHaveURL(/branch=/)
})

test('searches within a focused branch and keeps the query when returning to the map', async ({ app, page }, info) => {
  await openMind(page, app, '?project=1&branch=2')
  const searchButton = page.getByRole('button', { name: '打开任务搜索', exact: true })
  const search = page.getByRole('searchbox', { name: '搜索任务' })
  const route = () => new URL(page.url()).searchParams
  await searchButton.click()
  await search.fill('截图复评')
  await search.press('Enter')
  await expect(page.locator('[data-task="3"]')).toBeFocused()
  expect(route().get('branch')).toBe('2')
  await expect(page.locator('.document-scope')).toHaveText('实现浏览器翻译入口')

  await page.setViewportSize({ width: 480, height: 720 })
  await searchButton.click()
  await search.fill('确认翻译交互方案')
  await expect(page.getByRole('heading', { name: '没有匹配的任务' })).toBeVisible()
  await expect(page.locator('[data-task="1"]')).toHaveCount(0)
  expect(route().get('branch')).toBe('2')
  await artifact(info, 'empty-branch-search.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')

  await page.getByRole('button', { name: '返回全图' }).click()
  await expect(page.locator('[data-task="1"]')).toBeVisible()
  expect(route().get('branch')).toBeNull()
  expect(route().get('q')).toBe('确认翻译交互方案')
})

test('keeps the same canvas through empty searches and updates matching cards without layout motion', async ({ app, page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openMind(page, app, '?project=1')
  const view = page.getByTestId('mind-scroll')
  const original = await view.elementHandle()
  const empty = page.getByRole('heading', { name: '没有匹配的任务' })
  await page.getByRole('button', { name: '打开任务搜索', exact: true }).click()
  const search = page.getByRole('searchbox', { name: '搜索任务' })
  await search.fill('找不到这项任务')
  await expect(empty).toBeVisible()
  await expect(view).toBeHidden()
  expect(await original!.evaluate(element => element.isConnected)).toBe(true)
  await expect(search).toBeFocused()

  await search.fill('实现浏览器')
  await expect(page.locator('[data-task="2"]')).toBeVisible()
  expect(await view.evaluate((element, before) => element === before, original)).toBe(true)
  await expect(view).toHaveAttribute('data-moving', 'false')
  await search.fill('#0003')
  const result = page.locator('[data-task="3"]')
  await expect(result).toBeVisible()
  await expect(view).toHaveAttribute('data-moving', 'false')
  await expect(search).toBeFocused()
  await search.press('Enter')
  await expect(result).toBeFocused()
  await original?.dispose()
})

test('applies the latest search when the first outline projection loads', async ({ app, page }) => {
  const script = '**/assets/outlineProjections-*.js'
  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route(script, async route => {
    requested.resolve()
    await release.promise
    await route.continue()
  })
  try {
    await openMind(page, app, '?project=1')
    const view = page.getByTestId('mind-scroll')
    const canvas = (await view.elementHandle())!
    await page.getByRole('button', { name: '打开任务搜索', exact: true }).click()
    const search = page.getByRole('searchbox', { name: '搜索任务' })
    await requested.promise
    await search.fill('确认翻译交互方案')
    await search.fill('截图复评')
    await expect(view).toBeHidden()
    await expect(search).toBeFocused()
    release.resolve()
    const result = view.locator('[data-task="3"]')
    await expect(result).toBeVisible()
    await expect(view.locator('.mind-node[data-task]:not(.context)')).toHaveCount(1)
    expect(await view.evaluate((element, original) => element === original, canvas)).toBe(true)
    await expect(search).toBeFocused()
    await search.press('Enter')
    await expect(result).toBeFocused()
    await canvas.dispose()
  } finally {
    release.resolve()
    await page.unroute(script)
  }
})

test('keeps the same canvas drawing while search matches stay the same', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const view = page.getByTestId('mind-scroll')
  await page.getByRole('button', { name: '打开任务搜索', exact: true }).click()
  const search = page.getByRole('searchbox', { name: '搜索任务' })
  await search.fill('浏览')
  await expect(view.locator('.mind-node[data-task]:not(.context)')).toHaveCount(2)
  const work = await view.evaluate(async element => {
    const input = document.querySelector<HTMLInputElement>('input[aria-label="搜索任务"]')!
    const context = element.querySelector<HTMLCanvasElement>('.mind-ink')!.getContext('2d')!
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    await frame()
    await frame()
    const width = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')!.get!
    const clear = context.clearRect
    let redraws = 0
    let reads = 0
    Object.defineProperty(element, 'clientWidth', { configurable: true, get() {
      reads++
      return width.call(element)
    } })
    context.clearRect = (...args) => { redraws++; clear.apply(context, args) }
    async function type(value: string) {
      reads = redraws = 0
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await Promise.resolve()
      const readsDuringUpdate = reads
      await frame()
      await frame()
      return { readsDuringUpdate, redraws, query: new URL(location.href).searchParams.get('q') }
    }
    try { return { same: await type('浏览器'), changed: await type('回归') } }
    finally { Reflect.deleteProperty(element, 'clientWidth'); context.clearRect = clear }
  })
  expect(work.same).toEqual({ readsDuringUpdate: 0, redraws: 0, query: '浏览器' })
  expect(work.changed.query).toBe('回归')
  expect(work.changed.readsDuringUpdate).toBe(0)
  expect(work.changed.redraws).toBeGreaterThan(0)
  await expect(view.locator('.mind-node[data-task]:not(.context)')).toHaveAttribute('data-task', '4')
  await expect(search).toBeFocused()
})

test('keeps branch filters when switching diagrams and completing the last match', async ({ app, page, request }) => {
  const { tasks } = await requestJSON<Change>(request, app, '/api/tasks', {
    projectId: 1, owner: 'Claude', titles: ['其他分支的验收'], status: 'review',
  })
  const outside = page.locator('[data-task="' + tasks![0].id + '"]')
  await openMind(page, app, '?project=1&branch=2')
  const route = () => new URL(page.url()).searchParams
  const item = page.locator('[data-task="4"]')
  const options = await openOptions(page)
  await options.getByLabel('按状态筛选').selectOption('review')
  await options.getByLabel('按负责人筛选').selectOption('Claude')
  await expect(options.locator('.active-filter span')).toHaveText('1 / 3 项')
  expect(route().get('branch')).toBe('2')
  await expect(outside).toHaveCount(0)

  await page.keyboard.press('Escape')
  await followDependencyLink(page)
  const view = page.getByTestId('mind-scroll')
  await expect(view).toHaveAttribute('data-layout', 'map')
  expect(route().get('branch')).toBe('2')
  expect(route().get('owner')).toBe('Claude')
  await view.focus()
  await page.keyboard.press('ArrowRight')
  await expect(item).toBeFocused()
  await page.keyboard.press('d')
  await expect(page.getByRole('heading', { name: '没有匹配的任务' })).toBeVisible()
  await expect(outside).toHaveCount(0)
  expect(route().get('branch')).toBe('2')
  await page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+z')
  await expect(item).toBeFocused()
})

test('drags a topic into a new branch without opening the inspector', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1')
  const source = node(page, '截图复评与验收')
  const dest = node(page, '确认翻译交互方案')
  await source.dragTo(dest)
  await expect.poll(async () => {
    const data = await requestJSON<Snapshot>(request, app, '/api/workspace')
    return data.tasks.find(t => t.id === 3)?.parentId
  }).toBe(1)
  await expect(page.getByRole('complementary', { name: '任务详情' })).toHaveCount(0)
  await expect(source).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('status').filter({ hasText: '已移动主题' })).toBeVisible()
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '已恢复原位置' })).toBeVisible()
  await expect(source).toBeFocused()
  const restored = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(restored.tasks.find(t => t.id === 3)).toMatchObject({ projectId: 1, parentId: 2, dependsOn: [2] })
  await inspectSelected(page)
})

test('shows a free drag preview and accepts a drop on the branch line between cards', async ({ app, page, request }, info) => {
  const { projects } = await requestJSON<Snapshot>(request, app, '/api/projects', { name: '连线放置', color: 'blue' })
  const projectId = projects[0].id
  const { tasks: [parent, moving] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId, status: 'todo', titles: ['验收分支', '补充记录'],
  })
  const { tasks: [later] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId, status: 'todo', parentId: parent.id, titles: ['后续审核'],
  })
  await openMind(page, app, '?project=' + projectId)
  const view = page.getByTestId('mind-scroll')
  const target = node(page, '后续审核')
  const source = (await node(page, '补充记录').boundingBox())!
  const root = (await node(page, '验收分支').boundingBox())!
  const child = (await target.boundingBox())!
  const area = (await view.boundingBox())!
  const midpoint = { x: child.x - 9, y: child.y + child.height / 2 }
  expect(midpoint.x).toBeGreaterThan(root.x + root.width)
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.mind-node') == null, midpoint)).toBe(true)
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
  await page.mouse.down()
  await page.mouse.move(area.x + 32, area.y + area.height - 80, { steps: 8 })
  await page.mouse.move(area.x + 33, area.y + area.height - 80)
  await expect(view).toHaveAttribute('data-drag-preview', 'free')
  await page.mouse.move(midpoint.x, midpoint.y, { steps: 8 })
  await page.mouse.move(midpoint.x + 1, midpoint.y)
  await expect(view).toHaveAttribute('data-drag-preview', 'target')
  await expect(target).toHaveAttribute('data-drop', 'before')
  await expect.poll(() => view.locator('.mind-ink').evaluate((ink: HTMLCanvasElement, point) => {
    const rect = ink.getBoundingClientRect()
    const scale = ink.width / rect.width
    const sample = document.createElement('canvas')
    sample.width = sample.height = 1
    const context = sample.getContext('2d', { willReadFrequently: true })!
    context.drawImage(ink, Math.floor((point.x - rect.x) * scale), Math.floor((point.y + 2 - rect.y) * scale),
      1, 1, 0, 0, 1, 1)
    return context.getImageData(0, 0, 1, 1).data[3]
  }, { x: midpoint.x + 1, y: midpoint.y })).toBeGreaterThan(160)
  await artifact(info, 'drag-onto-branch-line.png', await page.screenshot({ scale: 'css' }), 'image/png')
  await page.mouse.up()
  await expect(view).not.toHaveAttribute('data-drag-preview')
  await expect.poll(async () => (await requestJSON<Snapshot>(request, app, '/api/workspace')).tasks.find(task => task.id === moving.id)?.parentId)
    .toBe(parent.id)
  await expect(node(page, '补充记录')).toHaveAttribute('data-in-flow', 'true')
  await expect(node(page, '验收分支')).toHaveAttribute('data-in-flow', 'true')
  const saved = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(saved.tasks.find(task => task.id === moving.id)!.position).toBeLessThan(saved.tasks.find(task => task.id === later.id)!.position)
})

async function hoverDropTarget(page: Page, target: Locator) {
  const box = (await target.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y, { steps: 5 })
  await page.mouse.move(x + 1, y)
  await expect(target).toHaveAttribute('data-drop', 'child')
}

test('accepts a card drop while the connector targeting script is still loading', async ({ app, page, request }) => {
  const script = '**/assets/canvasDrop-*.js'
  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route(script, async route => {
    requested.resolve()
    await release.promise
    await route.continue()
  })
  try {
    await openMind(page, app, '?project=1')
    const view = page.getByTestId('mind-scroll')
    const moving = view.locator('[data-task="3"]')
    const target = view.locator('[data-task="1"]')
    const label = target.locator('.mind-label')
    const box = (await target.boundingBox())!
    const transfer = await page.evaluateHandle(() => new DataTransfer())
    const point = { dataTransfer: transfer, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 }
    await moving.dispatchEvent('dragstart', { dataTransfer: transfer })
    await requested.promise
    await label.dispatchEvent('dragover', point)
    await expect(target).toHaveAttribute('data-drop', 'child')
    await label.dispatchEvent('dragleave', { ...point, relatedTarget: await target.locator('.mind-complete').elementHandle() })
    await expect(target).toHaveAttribute('data-drop', 'child')
    await label.dispatchEvent('drop', point)
    await expect(view).not.toHaveAttribute('data-drag-preview')
    await expect.poll(async () => {
      const { tasks } = await requestJSON<Snapshot>(request, app, '/api/workspace')
      return tasks.find(task => task.id === 3)
    }).toMatchObject({ parentId: 1, dependsOn: [2] })
    const loaded = page.waitForEvent('requestfinished', req => /\/canvasDrop-[^/]+\.js$/.test(req.url()))
    release.resolve()
    await loaded
    await view.evaluate(() => new Promise(requestAnimationFrame))
    await expect(view).not.toHaveAttribute('data-drag-preview')
    await transfer.dispose()
  } finally {
    release.resolve()
    await page.unroute(script)
  }
})

test('hits the visible branch line while a folded branch opens during a drag', async ({ app, page, request }, info) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const { projects: [{ id: projectId }] } = await requestJSON<Snapshot>(request, app, '/api/projects', {
    name: '周末清单', color: 'blue',
  })
  const create = (titles: string[], parentId?: number) => requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId, parentId, status: 'todo', titles,
  })
  const { tasks: [source, first, second] } = await create(['手边事项', '出门前', '归家后'])
  await create(['订车票', '检查行李', '下载地图', '查看天气'], first.id)
  const { tasks: [parent] } = await create(['整理照片'], second.id)
  const { tasks: [leaf] } = await create(['备份照片'], parent.id)
  await page.clock.install()
  await openMind(page, app, '?project=' + projectId)
  const view = page.getByTestId('mind-scroll')
  const byTask = (id: number) => view.locator(`[data-task="${id}"]`)
  const branch = await select(page, first.title)
  const moving = byTask(source.id), target = byTask(leaf.id)
  await page.keyboard.press('Space')
  await expect(branch).toHaveAttribute('aria-expanded', 'false')
  await expect(view).toHaveAttribute('data-moving', 'false')
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 500))

  const pointOnLine = async () => {
    const from = (await byTask(parent.id).boundingBox())!
    const to = (await target.boundingBox())!
    return { clientX: (from.x + from.width + to.x) / 2, clientY: to.y + to.height / 2 }
  }
  const before = await pointOnLine()
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
  const loaded = page.waitForEvent('requestfinished', req => /\/canvasDrop-[^/]+\.js$/.test(req.url()))
  await moving.dispatchEvent('dragstart', { dataTransfer })
  await loaded
  const box = (await branch.boundingBox())!
  await branch.dispatchEvent('dragover', { dataTransfer, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 })
  await expect(branch).toHaveAttribute('data-drop', 'child')
  await page.clock.runFor(488)
  await expect(branch).toHaveAttribute('aria-expanded', 'true')
  await expect(view).toHaveAttribute('data-moving', 'true')
  const shown = await pointOnLine()
  const ink = await view.locator('.mind-ink').evaluate((canvas: HTMLCanvasElement, point) => {
    const at = document.elementFromPoint(point.clientX, point.clientY)
    const rect = canvas.getBoundingClientRect()
    const scale = canvas.width / rect.width
    const sample = document.createElement('canvas')
    sample.width = 1
    sample.height = 7
    const ctx = sample.getContext('2d')!
    ctx.drawImage(canvas, (point.clientX - rect.left) * scale, (point.clientY - rect.top - 3) * scale,
      scale, 7 * scale, 0, 0, 1, 7)
    const pixels = ctx.getImageData(0, 0, 1, 7).data
    return { overCard: !!at?.closest('.mind-node'), alpha: Math.max(...pixels.filter((_, index) => index % 4 === 3)) }
  }, shown)
  await artifact(info, 'moving-branch-line.json', JSON.stringify({ before, shown, ink }, null, 2), 'application/json')
  expect(ink.overCard).toBe(false)
  expect(ink.alpha).toBeGreaterThan(50)
  await view.dispatchEvent('dragover', { dataTransfer, ...shown })
  await expect(target).toHaveAttribute('data-drop', 'before', { timeout: 1_000 })
  await page.clock.runFor(16)
  await artifact(info, 'moving-branch-line.png', await view.screenshot(), 'image/png')

  await page.clock.runFor(112)
  await expect(view).toHaveAttribute('data-moving', 'true')
  await expect(view).toHaveAttribute('data-drag-preview', 'free', { timeout: 1_000 })
  const next = await pointOnLine()
  expect(next.clientY - shown.clientY).toBeGreaterThan(18)
  await view.dispatchEvent('dragover', { dataTransfer, ...next })
  await expect(target).toHaveAttribute('data-drop', 'before')
  await view.dispatchEvent('drop', { dataTransfer, ...next })
  await moving.dispatchEvent('dragend', { dataTransfer })
  await page.clock.resume()
  await expect(view).not.toHaveAttribute('data-drag-preview')
  await expect.poll(async () => {
    const { tasks } = await requestJSON<Snapshot>(request, app, '/api/workspace')
    const moved = tasks.find(task => task.id === source.id)!
    const sibling = tasks.find(task => task.id === leaf.id)!
    return moved.parentId === parent.id && moved.position < sibling.position
  }).toBe(true)
})

test('previews nested folded branches during a drag and restores both folds on cancellation', async ({ app, page, request }, info) => {
  const title = '补充复评记录'
  await requestJSON(request, app, '/api/tasks', { projectId: 1, parentId: 3, status: 'todo', titles: [title] })
  await openMind(page, app, '?project=1')
  const child = await select(page, '截图复评与验收')
  await page.keyboard.press('Space')
  await expect(child).toHaveAttribute('aria-expanded', 'false')
  const branch = await select(page, '实现浏览器翻译入口')
  const source = node(page, '确认翻译交互方案')
  await page.keyboard.press('Space')
  await expect(branch).toHaveAttribute('aria-expanded', 'false')
  await expect(child).toHaveCount(0)

  await source.hover()
  await page.mouse.down()
  await hoverDropTarget(page, branch)
  await expect(branch).toHaveAttribute('aria-expanded', 'true')
  await expect(child).toBeVisible()
  await hoverDropTarget(page, child)
  await expect(child).toHaveAttribute('aria-expanded', 'true')
  await expect(node(page, title)).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('parallel.outline.folded'))).toBe('["t3","t2"]')
  await artifact(info, 'folded-drag-preview.png', await page.screenshot({ animations: 'disabled' }), 'image/png')

  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(branch).toHaveAttribute('aria-expanded', 'false')
  await expect(child).toHaveCount(0)
  await expect(source).not.toHaveClass(/being-dragged/)
  expect(await page.evaluate(() => localStorage.getItem('parallel.outline.folded'))).toBe('["t3","t2"]')
  expect((await requestJSON<Snapshot>(request, app, '/api/workspace')).tasks.find(task => task.id === 1)?.parentId).toBe(0)
})

test('keeps a folded branch closed when the pointer moves from its center to the sibling insert edge', async ({ app, page }) => {
  await page.clock.install()
  await openMind(page, app, '?project=1')
  const branch = await select(page, '实现浏览器翻译入口')
  const source = node(page, '确认翻译交互方案')
  await page.keyboard.press('Space')
  await expect(branch).toHaveAttribute('aria-expanded', 'false')
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 100))
  const box = (await branch.boundingBox())!
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
  await source.dispatchEvent('dragstart', { dataTransfer })
  await branch.dispatchEvent('dragover', { dataTransfer, clientY: box.y + box.height / 2 })
  await expect(branch).toHaveAttribute('data-drop', 'child')
  await page.clock.runFor(220)
  await expect(branch).toHaveAttribute('aria-expanded', 'false')
  await branch.dispatchEvent('dragover', { dataTransfer, clientY: box.y + 3 })
  await expect(branch).toHaveAttribute('data-drop', 'before')
  await page.clock.runFor(600)
  await expect(branch).toHaveAttribute('aria-expanded', 'false')
  await source.dispatchEvent('dragend', { dataTransfer })
})

test('keeps a previewed branch open through a pending drop and focuses the moved task', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1')
  const branch = await select(page, '实现浏览器翻译入口')
  const source = node(page, '确认翻译交互方案')
  const destination = node(page, '截图复评与验收')
  await page.keyboard.press('Space')
  await expect(branch).toHaveAttribute('aria-expanded', 'false')

  let allowSave!: () => void
  const gate = new Promise<void>(resolve => { allowSave = resolve })
  const path = app + '/api/tasks/1/placement'
  await page.route(path, async route => {
    await gate
    await route.continue()
  })
  await source.hover()
  await page.mouse.down()
  await hoverDropTarget(page, branch)
  await expect(destination).toBeVisible()
  await hoverDropTarget(page, destination)
  const saving = page.waitForRequest(path)
  try {
    await page.mouse.up()
    await saving
    await expect(branch).toHaveAttribute('aria-expanded', 'true')
    expect(await page.evaluate(() => localStorage.getItem('parallel.outline.folded'))).toBe('["t2"]')
  } finally {
    allowSave()
  }

  await expect(source).toBeFocused()
  await expect(source).toHaveAttribute('aria-level', '4')
  expect((await requestJSON<Snapshot>(request, app, '/api/workspace')).tasks.find(task => task.id === 1)?.parentId).toBe(3)
  expect(await page.evaluate(() => localStorage.getItem('parallel.outline.folded'))).toBe('["t2"]')
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(source).toBeFocused()
  await expect(source).toHaveAttribute('aria-level', '2')
  await expect(branch).toHaveAttribute('aria-expanded', 'false')
})

test('a late drop preserves a different focused branch and its filters', async ({ app, page, request }, info) => {
  const query = '大歌单'
  await openMind(page, app, '?project=2&branch=6&task=6&q=' + encodeURIComponent(query))
  const nav = await openWorkspace(page)
  await nav.getByRole('button', { name: /FluentRead/ }).click()
  const source = node(page, '确认翻译交互方案')
  const destination = await select(page, '实现浏览器翻译入口')
  await page.keyboard.press('Space')
  await expect(destination).toHaveAttribute('aria-expanded', 'false')

  const committed = Promise.withResolvers<Change>()
  const release = Promise.withResolvers<void>()
  const path = app + '/api/tasks/1/placement'
  await page.route(path, async route => {
    const response = await route.fetch()
    committed.resolve(await response.json())
    await release.promise
    await route.fulfill({ response })
  })
  try {
    await source.hover()
    await page.mouse.down()
    await hoverDropTarget(page, destination)
    const child = node(page, '截图复评与验收')
    await expect(child).toBeVisible()
    await hoverDropTarget(page, child)
    await page.mouse.up()
    const change = await committed.promise
    expect(change.tasks?.[0]).toMatchObject({ id: 1, parentId: 3 })

    await page.evaluate(() => history.back())
    await expect(page).toHaveURL(/branch=6/)
    const current = node(page, '大歌单导入回归')
    await expect(current).toBeVisible()
    const search = page.getByRole('searchbox', { name: '搜索任务' })
    await page.keyboard.press('ControlOrMeta+f')
    await expect(search).toBeFocused()
    await expect(search).toHaveValue(query)
    const location = page.url()
    release.resolve()

    await expect(page.getByRole('status').filter({ hasText: '已移动主题' })).toBeVisible()
    const { tasks } = await requestJSON<Snapshot>(request, app, '/api/workspace')
    const moved = tasks.find(task => task.id === 1)
    await artifact(info, 'late-drop-navigation.json', JSON.stringify({
      before: new URL(location).search, after: new URL(page.url()).search, parentAfterDrop: moved?.parentId,
    }, null, 2), 'application/json')
    expect(moved?.parentId).toBe(3)
    await expect(page).toHaveURL(location)
    await expect(search).toBeFocused()
    await expect(search).toHaveValue(query)
    expect(await page.evaluate(() => localStorage.getItem('parallel.outline.folded'))).toBe('["t2"]')
    await nav.getByRole('button', { name: /FluentRead/ }).click()
    await expect(destination).toHaveAttribute('aria-expanded', 'false')
    await expect(source).toHaveCount(0)
  } finally { release.resolve() }
})

test('keeps the newly opened search focused when a drop reply arrives on the same route', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const source = await select(page, '截图复评与验收')
  const committed = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route(app + '/api/tasks/3/placement', async route => {
    const response = await route.fetch()
    committed.resolve()
    await release.promise
    await route.fulfill({ response })
  })
  try {
    await source.dragTo(node(page, '确认翻译交互方案'))
    await committed.promise
    const location = page.url()
    await page.keyboard.press('ControlOrMeta+f')
    const search = page.getByRole('searchbox', { name: '搜索任务' })
    await expect(search).toBeFocused()
    await expect(page).toHaveURL(location)
    release.resolve()
    await expect(page.getByRole('status').filter({ hasText: '已移动主题' })).toBeVisible()
    await expect(source).toHaveAttribute('aria-level', '3')
    await expect(page).toHaveURL(location)
    await expect(search).toBeFocused()
  } finally { release.resolve() }
})

test('reordering a matching card keeps the owner filter and focuses the moved card', async ({ app, page, request }, info) => {
  const { projects: [project] } = await requestJSON<Snapshot>(request, app, '/api/projects', {
    name: '周末出游', color: 'blue',
  })
  const { tasks: [first, second] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: project.id, status: 'todo', owner: '我', titles: ['准备行李', '预订住宿'],
  })
  const { tasks: [other] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: project.id, status: 'todo', owner: '同行朋友', titles: ['租车'],
  })
  await openMind(page, app, '?project=' + project.id + '&owner=' + encodeURIComponent('我'))
  const source = await select(page, first.title)
  const target = node(page, second.title)
  const hidden = node(page, other.title)
  await expect(hidden).toHaveCount(0)
  await source.dragTo(target, { targetPosition: { x: 24, y: (await target.boundingBox())!.height - 4 } })
  await expect(page.getByRole('status').filter({ hasText: '已移动主题' })).toBeVisible()
  const { tasks } = await requestJSON<Snapshot>(request, app, '/api/workspace')
  const positions = tasks.filter(task => task.projectId === project.id).sort((a, b) => a.position - b.position)
  await artifact(info, 'filtered-drop.json', JSON.stringify({ route: new URL(page.url()).search,
    orderedIds: positions.map(task => task.id),
  }, null, 2), 'application/json')
  expect(positions.map(task => task.id)).toEqual([second.id, first.id, other.id])
  await expect.poll(() => new URL(page.url()).searchParams.get('owner')).toBe('我')
  await expect(source).toBeFocused()
  await expect(hidden).toHaveCount(0)
  await artifact(info, 'filtered-after-reorder.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '已恢复原位置' })).toBeVisible()
  await expect(source).toBeFocused()
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '已重做移动' })).toBeVisible()
  await expect(source).toBeFocused()
  expect(new URL(page.url()).searchParams.get('owner')).toBe('我')
  await expect(hidden).toHaveCount(0)
})

test('reorders a branch along a sibling card and after a collapsed group', async ({ app, page, request }, info) => {
  const { projects: [project] } = await requestJSON<Snapshot>(request, app, '/api/projects', {
    name: '出行顺序', color: 'blue',
  })
  const { tasks: [moving, other] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: project.id, status: 'todo', titles: ['准备行李', '预订住宿'],
  })
  const { tasks: [child] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: project.id, parentId: moving.id, status: 'todo', titles: ['检查证件'],
  })
  const { tasks: [earlyDone] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: project.id, status: 'done', titles: ['确认车票'],
  })
  const { tasks: [between] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: project.id, status: 'todo', titles: ['检查返程'],
  })
  const { tasks: [lateDone] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: project.id, status: 'done', titles: ['安排交通'],
  })
  await openMind(page, app, '?project=' + project.id)
  const source = await select(page, moving.title)
  const target = node(page, other.title)
  const order = async () => (await requestJSON<Snapshot>(request, app, '/api/workspace')).tasks
    .filter(task => task.projectId === project.id && !task.parentId)
    .sort((a, b) => a.position - b.position).map(task => task.id)

  await source.dragTo(target, { targetPosition: { x: 24, y: (await target.boundingBox())!.height * .6 } })
  const beforeFoldDrop = [other.id, moving.id, earlyDone.id, between.id, lateDone.id]
  await expect.poll(order).toEqual(beforeFoldDrop)
  await expect(source).toBeFocused()
  await page.getByRole('button', { name: '收起同级 2 项已完成' }).click()
  const stack = page.getByRole('treeitem', { name: '展开 2 项已完成' })
  await expect(stack).toBeFocused()
  await source.dragTo(stack, { targetPosition: { x: 28, y: (await stack.boundingBox())!.height * .7 } })
  await expect.poll(order).toEqual([other.id, earlyDone.id, moving.id, between.id, lateDone.id])
  await expect(source).toBeFocused()
  expect((await source.boundingBox())!.y).toBeLessThan((await node(page, between.title).boundingBox())!.y)
  expect((await requestJSON<Task>(request, app, '/api/tasks/' + child.id)).parentId).toBe(moving.id)
  await expect(stack).toBeVisible()
  await artifact(info, 'folded-sibling-order.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  await page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+z')
  await expect.poll(order).toEqual(beforeFoldDrop)
})

test('closes the preview and preserves saved folds when a concurrent edit rejects the drop', async ({ app, page, request, diagnostics }) => {
  await openMind(page, app, '?project=1')
  const branch = await select(page, '实现浏览器翻译入口')
  const source = page.locator('[data-task="1"]')
  const child = node(page, '截图复评与验收')
  const read = () => requestJSON<Snapshot>(request, app, '/api/workspace')
  const original = (await read()).tasks.find(task => task.id === 1)!
  await page.keyboard.press('Space')
  await expect(branch).toHaveAttribute('aria-expanded', 'false')
  await source.hover()
  await page.mouse.down()
  await hoverDropTarget(page, branch)
  await expect(child).toBeVisible()

  const title = '在另一窗口更新了翻译方案'
  const changed = await request.patch(app + '/api/tasks/1/title', {
    headers: { Origin: app }, data: { title, version: original.version },
  })
  expect(changed.ok()).toBe(true)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(source).toHaveText(new RegExp(title))
  await hoverDropTarget(page, child)
  diagnostics.expected(app + '/api/tasks/1/placement', 409)
  await page.mouse.up()
  await expect(page.getByRole('alert')).toContainText('另一窗口更新')
  await expect(branch).toHaveAttribute('aria-expanded', 'false')
  await expect(child).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('parallel.outline.folded'))).toBe('["t2"]')
  expect((await read()).tasks.find(task => task.id === 1)).toMatchObject({ parentId: 0, title })
})

test('drops an entire branch on another project or beside its tasks and can undo each move', async ({ app, page, request }, info) => {
  await openMind(page, app)
  const source = await select(page, '截图复评与验收')
  const childTitle = '保留这条分支的截图'
  await typeTopic(page, 'Tab', childTitle)
  const project = node(page, 'GoMusic')
  const read = () => requestJSON<Snapshot>(request, app, '/api/workspace')
  const original = await read()
  const childId = original.tasks.find(task => task.title === childTitle)!.id
  const projectId = original.projects.find(item => item.name === 'GoMusic')!.id
  const box = (await project.boundingBox())!
  await source.hover()
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 9 })
  await page.mouse.move(box.x + box.width / 2 + 1, box.y + box.height / 2)
  await expect(project).toHaveAttribute('data-drop', 'child')
  await expect(project).toHaveCSS('background-color', 'rgb(220, 232, 250)')
  await artifact(info, 'app-cross-project-drop.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
  await page.mouse.up()

  const undo = async () => {
    await page.getByRole('button', { name: '撤销', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: '已恢复原位置' })).toBeVisible()
    await expect(source).toBeFocused()
    const saved = await read()
    expect(saved.tasks.find(task => task.id === 3)).toMatchObject({ projectId: 1, parentId: 2, dependsOn: [2] })
    expect(saved.tasks.find(task => task.id === childId)).toMatchObject({ projectId: 1, parentId: 3 })
  }
  await expect.poll(async () => (await read()).tasks.find(task => task.id === 3)?.projectId).toBe(projectId)
  expect((await read()).tasks.find(task => task.id === childId)).toMatchObject({ projectId, parentId: 3 })
  await undo()

  const nextTo = node(page, '梳理歌单导入路径')
  const neighbor = original.tasks.find(task => task.title === '梳理歌单导入路径')!
  for (const edge of ['before', 'after'] as const) {
    const target = (await nextTo.boundingBox())!
    await source.dragTo(nextTo, { targetPosition: { x: target.width / 2, y: edge === 'before' ? 4 : target.height - 4 } })
    await expect.poll(async () => (await read()).tasks.find(task => task.id === 3)?.projectId).toBe(projectId)
    const siblings = (await read()).tasks.filter(task => task.projectId === projectId && task.parentId === neighbor.parentId)
      .sort((a, b) => a.position - b.position).map(task => task.id)
    expect(siblings.indexOf(3)).toBe(siblings.indexOf(neighbor.id) + (edge === 'before' ? -1 : 1))
    await undo()
  }
})

async function dragToLowerProject(app: string, page: Page, request: APIRequestContext, pan: 'edge' | 'direct' = 'edge') {
  await page.setViewportSize({ width: 820, height: 540 })
  await requestJSON(request, app, '/api/tasks', {
    projectId: 1, status: 'todo', titles: Array.from({ length: 22 }, (_, i) => '准备工作 ' + (i + 1)),
  })
  await openMind(page, app)
  const view = page.getByTestId('mind-scroll')
  const source = page.locator('[data-task="3"]')
  const project = node(page, '搬进新家')
  await expect(source).toBeInViewport()
  await expect(project).toHaveCount(0)
  const bounds = (await view.boundingBox())!
  const x = bounds.x + bounds.width * .72
  const y = bounds.y + bounds.height - 7
  await source.hover()
  await page.mouse.down()
  await page.mouse.move(x, y, { steps: 10 })
  await page.mouse.move(x + 1, y)
  if (pan === 'direct') await view.evaluate(el => el.scrollTo(el.scrollLeft, el.scrollHeight))
  await expect(project).toBeInViewport({ ratio: .98 })
  expect(await view.evaluate(el => el.scrollTop)).toBeGreaterThan(bounds.height)
  await expect(source).toHaveClass(/being-dragged/)
  await expect(source).not.toBeInViewport()
  return { source, project }
}

test('cancels a drag beyond the bottom of the viewport without changing the branch', async ({ app, page, request }) => {
  const { source } = await dragToLowerProject(app, page, request)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(source).not.toHaveClass(/being-dragged/)
  await expect(source).not.toBeInViewport()
  await expect(page.locator('[data-drop]')).toHaveCount(0)
  await expect(page.getByTestId('mind-scroll')).not.toHaveAttribute('data-drag-preview')
  const snapshot = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(snapshot.tasks.find(task => task.id === 3)).toMatchObject({ projectId: 1, parentId: 2, dependsOn: [2] })
})

test('pans on a held edge independently of native drag scrolling and stops on leave', async ({ app, page, request }) => {
  await page.setViewportSize({ width: 900, height: 570 })
  await requestJSON(request, app, '/api/tasks', {
    projectId: 1, status: 'todo', titles: Array.from({ length: 30 }, (_, i) => '滚动分支 ' + (i + 1)),
  })
  await openMind(page, app, '?project=1')
  const view = page.getByTestId('mind-scroll')
  const source = page.locator('[data-task="3"]')
  const bounds = (await view.boundingBox())!
  const transfer = await page.evaluateHandle(() => new DataTransfer())
  const point = { clientX: bounds.x + bounds.width * .62, clientY: bounds.y + bounds.height - 10 }
  await source.dispatchEvent('dragstart', { dataTransfer: transfer })
  await view.dispatchEvent('dragover', { dataTransfer: transfer, ...point })
  await expect.poll(() => view.evaluate(el => el.scrollTop)).toBeGreaterThan(bounds.height)
  await expect(source).toHaveClass(/being-dragged/)
  await expect(source).not.toBeInViewport()

  await view.dispatchEvent('dragleave', { relatedTarget: await page.getByRole('button', { name: '工作区选项' }).elementHandle() })
  await expect(view).not.toHaveAttribute('data-drag-preview')
  await expect(page.locator('[data-drop]')).toHaveCount(0)
  const positions = await view.evaluate(async el => {
    const start = el.scrollTop
    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame)
    return [start, el.scrollTop]
  })
  expect(positions[1]).toBe(positions[0])
  await source.dispatchEvent('dragend', { dataTransfer: transfer })
  const snapshot = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(snapshot.tasks.find(task => task.id === 3)).toMatchObject({ projectId: 1, parentId: 2, dependsOn: [2] })
})

for (const [pan, title] of [
  ['edge', 'keeps focus after an animated offscreen drop and after undo'],
  ['direct', 'keeps the dragged card through a viewport jump and restores it after undo'],
] as const) {
  test(title, async ({ app, page, request }, info) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const { source, project } = await dragToLowerProject(app, page, request, pan)
    const read = () => requestJSON<Snapshot>(request, app, '/api/workspace')
    const target = (await project.boundingBox())!
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 5 })
    // A move within the destination delivers dragover after crossing into it.
    await page.mouse.move(target.x + target.width / 2 + 1, target.y + target.height / 2)
    await expect(project).toHaveAttribute('data-drop', 'child')
    await artifact(info, 'offscreen-branch-drop.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
    await page.mouse.up()
    await expect.poll(async () => (await read()).tasks.find(task => task.id === 3)).toMatchObject({ projectId: 3, parentId: 0, dependsOn: [2] })
    await expect(source).toBeFocused()
    await page.getByRole('button', { name: '撤销', exact: true }).click()
    await expect(source).toBeFocused()
    await expect(source).toBeInViewport()
    expect((await read()).tasks.find(task => task.id === 3)).toMatchObject({ projectId: 1, parentId: 2, dependsOn: [2] })
  })
}

test('animates a distant branch arrival while keeping the card in view and keyboard focus', async ({ app, page, request }, info) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 640, height: 700 })
  let parentId = 2
  for (let layer = 1; layer <= 7; layer++) {
    const created = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
      projectId: 1, parentId, status: 'todo', titles: ['深层主题 ' + layer],
    })
    parentId = created.tasks[0].id
  }
  await openMind(page, app, '?project=1')
  const view = page.getByTestId('mind-scroll')
  const source = page.locator('[data-task="1"]')
  const dest = page.locator(`[data-task="${parentId}"]`)
  await expect(source).toBeInViewport()
  await expect(dest).toHaveCount(0)
  const bounds = (await view.boundingBox())!
  const origin = (await source.boundingBox())!
  const x = bounds.x + bounds.width - 7
  const y = origin.y + origin.height / 2
  await source.hover()
  await page.mouse.down()
  await page.mouse.move(x, y, { steps: 9 })
  await page.mouse.move(x, y + 1)
  await expect.poll(() => view.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThan(2)
  expect(await view.evaluate(el => el.scrollLeft)).toBeGreaterThan(bounds.width)
  await expect(dest).toBeInViewport({ ratio: .98 })
  await expect(source).toHaveClass(/being-dragged/)
  await expect(source).not.toBeInViewport()
  const target = (await dest.boundingBox())!
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 6 })
  await page.mouse.move(target.x + target.width / 2 + 1, target.y + target.height / 2)
  await expect(dest).toHaveAttribute('data-drop', 'child')
  const recording = await view.evaluateHandle(el => {
    const frames: { x: number; opacity: number; visible: boolean }[] = []
    const stopAt = performance.now() + 1800
    function record(time: number) {
      const card = document.activeElement
      const moving = el.getAttribute('data-moving') === 'true'
      if (moving && card?.matches('[data-task="1"]')) {
        const box = card.getBoundingClientRect()
        const bounds = el.getBoundingClientRect()
        frames.push({ x: box.x, opacity: Number(getComputedStyle(card.parentElement!).opacity),
          visible: box.left >= bounds.left && box.right <= bounds.right && box.top >= bounds.top && box.bottom <= bounds.bottom })
      }
      if (time < stopAt && (moving || !frames.length)) requestAnimationFrame(record)
    }
    requestAnimationFrame(record)
    return frames
  })
  await page.mouse.up()
  const read = () => requestJSON<Snapshot>(request, app, '/api/workspace')
  await expect.poll(async () => (await read()).tasks.find(task => task.id === 1)?.parentId).toBe(parentId)
  await expect(source).toBeInViewport()
  await expect(source).toBeFocused()
  await expect(view).toHaveAttribute('data-moving', 'false')
  const frames = await recording.jsonValue()
  await recording.dispose()
  await artifact(info, 'drop-arrival-frames.json', JSON.stringify(frames, null, 2), 'application/json')
  expect(frames.length).toBeGreaterThan(3)
  expect(frames.every(frame => frame.visible)).toBe(true)
  expect(frames[0].opacity).toBeLessThan(.95)
  expect(frames.at(-1)!.x).toBeGreaterThan(frames[0].x + 1)
  await artifact(info, 'drop-arrival.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
  await page.keyboard.press('ArrowLeft')
  await expect(dest).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(source).toBeFocused()
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(source).toBeFocused()
  expect((await read()).tasks.find(task => task.id === 1)?.parentId).toBe(0)
})

test('clears the drop indicator on exit and rejects a drag started before a newer edit', async ({ app, page, request, diagnostics }) => {
  await openMind(page, app, '?project=1')
  const source = page.locator('[data-task="3"]')
  const target = page.locator('[data-task="1"]')
  const initial = await requestJSON<Snapshot>(request, app, '/api/workspace')
  const task = initial.tasks.find(t => t.id === 3)!
  const bounds = (await target.boundingBox())!
  const transfer = await page.evaluateHandle(() => new DataTransfer())
  const event = { dataTransfer: transfer, clientX: bounds.x + bounds.width / 2, clientY: bounds.y + bounds.height / 2 }

  await source.dispatchEvent('dragstart', { dataTransfer: transfer })
  await target.dispatchEvent('dragover', event)
  await expect(target).toHaveAttribute('data-drop', 'child')
  await target.dispatchEvent('dragleave', { relatedTarget: await target.locator('.mind-label').elementHandle() })
  await expect(target).toHaveAttribute('data-drop', 'child')
  await target.dispatchEvent('dragleave', { relatedTarget: await page.getByTestId('mind-scroll').elementHandle() })
  await expect(target).not.toHaveAttribute('data-drop', 'child')

  const updated = await request.patch(app + '/api/tasks/3/title', {
    headers: { Origin: app }, data: { title: '另一窗口修改的标题', version: task.version },
  })
  expect(updated.ok()).toBe(true)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(source).toContainText('另一窗口修改的标题')
  await target.dispatchEvent('dragover', event)
  diagnostics.expected(app + '/api/tasks/3/placement', 409)
  await target.dispatchEvent('drop', event)
  await expect(page.getByRole('alert')).toContainText('另一窗口更新')
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toHaveCount(0)
  const latest = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(latest.tasks.find(t => t.id === 3)).toMatchObject({ parentId: task.parentId, title: '另一窗口修改的标题' })
})

test('rechecks a highlighted destination that moved under the source while dragging', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1')
  const source = page.locator('[data-task="2"]')
  const target = page.locator('[data-task="1"]')
  const read = () => requestJSON<Snapshot>(request, app, '/api/workspace')
  const task = (await read()).tasks.find(item => item.id === 1)!
  const transfer = await page.evaluateHandle(() => new DataTransfer())
  await source.dispatchEvent('dragstart', { dataTransfer: transfer })
  const bounds = (await target.boundingBox())!
  await target.dispatchEvent('dragover', { dataTransfer: transfer, clientY: bounds.y + bounds.height / 2 })
  await expect(target).toHaveAttribute('data-drop', 'child')

  const moved = await request.patch(app + '/api/tasks/1/placement', {
    headers: { Origin: app }, data: { projectId: 1, parentId: 3, version: task.version },
  })
  expect(moved.ok()).toBe(true)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(target).toHaveAttribute('aria-level', '4')
  const next = (await target.boundingBox())!
  await target.dispatchEvent('drop', { dataTransfer: transfer, clientY: next.y + next.height / 2 })
  await expect(source).not.toHaveClass(/being-dragged/)
  await expect(page.locator('[data-drop]')).toHaveCount(0)
  expect((await read()).tasks.find(item => item.id === 2)?.parentId).toBe(0)
})

test('keeps inline changes while switching views and reflects the task in the board', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  await select(page, '确认翻译交互方案')
  await page.keyboard.press('Enter')
  await titleInput(page).fill('同步到看板')
  await (await openWorkspace(page)).getByRole('button', { name: '看板', exact: true }).click()
  await expect(page.getByTestId('board-card').filter({ hasText: '同步到看板' })).toBeVisible()
  await (await openWorkspace(page)).getByRole('button', { name: '任务导图', exact: true }).click()
  await expect(node(page, '同步到看板')).toBeVisible()
})

test('opens shortcuts on demand and filters with ancestor context', async ({ app, page }) => {
  await openMind(page, app)
  await page.keyboard.press('?')
  const help = page.getByRole('dialog', { name: '导图快捷键' })
  await expect(help.getByRole('group', { name: '导图方向键' })).toContainText('下一级')
  await expect(help.locator('kbd[aria-label="Shift + Tab"]')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f')
  const search = page.getByRole('searchbox', { name: '搜索任务' })
  await search.fill('截图复评与验收')
  await expect(node(page, '实现浏览器翻译入口')).toHaveClass(/context/)
  await expect(node(page, 'FluentRead').locator('.lane-progress')).toHaveText('1 项')
  await expect(node(page, 'GoMusic')).toHaveCount(0)
  await search.press('Enter')
  await expect(node(page, '截图复评与验收')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(titleInput(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(node(page, 'GoMusic')).toBeVisible()
})

test('preserves the inline draft after another tab edits the same topic', async ({ app, page, context, diagnostics }) => {
  await openMind(page, app, '?project=1')
  await select(page, '确认翻译交互方案')
  await page.keyboard.press('F2')
  await titleInput(page).fill('本窗口草稿')
  const other = await newCoveredPage(context)
  await openMind(other, app, '?project=1')
  await select(other, '确认翻译交互方案')
  await other.keyboard.press('F2')
  await titleInput(other).fill('另一窗口已保存')
  await other.keyboard.press('Enter')
  await expect(node(other, '另一窗口已保存')).toBeFocused()

  diagnostics.expected(app + '/api/tasks/1/title', 409)
  await titleInput(page).press('Enter')
  await expect(page.getByRole('alert')).toContainText('另一窗口更新')
  await expect(titleInput(page)).toHaveValue('本窗口草稿')
  await page.getByRole('button', { name: '保留草稿并读取最新版本' }).click()
  await expect(titleInput(page)).toBeFocused()
  await titleInput(page).press('Enter')
  await expect(node(page, '本窗口草稿')).toBeFocused()
  await expect(node(other, '本窗口草稿')).toBeVisible()
})

test('reopens a renamed title draft with its edit version after another window saves', async ({ app, page, context, request }) => {
  await openMind(page, app, '?project=1')
  await select(page, '确认翻译交互方案')
  await page.keyboard.press('F2')
  const input = titleInput(page)
  await input.fill('待复核的标题')

  const other = await newCoveredPage(context)
  await openMind(other, app, '?project=1')
  await select(other, '确认翻译交互方案')
  await other.keyboard.press('F2')
  await titleInput(other).fill('另一窗口的标题')
  await titleInput(other).press('Enter')
  await expect(node(other, '另一窗口的标题')).toBeFocused()

  await reloadPage(page)
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('待复核的标题')
  await expect(page.getByRole('alert')).toContainText('另一窗口更新')
  await input.press('Enter')
  expect((await requestJSON<Task>(request, app, '/api/tasks/1')).title).toBe('另一窗口的标题')
  await page.getByRole('button', { name: '保留草稿并读取最新版本' }).click()
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('待复核的标题')
  await input.press('Enter')
  await expect(node(page, '待复核的标题')).toBeFocused()
  await expect(node(other, '待复核的标题')).toBeVisible()
})

test('returns focus to the canvas so Tab can reach controls', async ({ app, page }) => {
  await openMind(page, app)
  await page.getByRole('button', { name: '取消固定侧栏' }).click()
  await select(page, '确认翻译交互方案')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('mind-scroll')).toBeFocused()
  for (const name of ['工作区选项', '新建任务', '打开任务搜索', '本周回顾', '今日焦点', '时间轴', '看板', '末端任务', '依赖图', '大纲', '任务导图']) {
    await page.keyboard.press('Shift+Tab')
    await expect(page.getByRole('button', { name, exact: true })).toBeFocused()
  }
  await page.keyboard.press('Shift+Tab')
  const trigger = page.getByRole('button', { name: '打开工作区导航' })
  await expect(trigger).toBeFocused()
  await trigger.press('Enter')
  await expect(page.getByRole('button', { name: '任务导图', exact: true })).toBeFocused()
})

test('opens task actions with the keyboard and restores focus after dismissal', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const topic = await select(page, '实现浏览器翻译入口')
  await page.keyboard.press('Shift+F10')
  const actions = page.getByRole('group', { name: '主题操作' })
  await expect(actions.getByRole('button', { name: '打开任务详情' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(actions).toHaveCount(0)
  await expect(topic).toBeFocused()
  await topic.click({ button: 'right' })
  await expect(actions.getByRole('button', { name: '打开任务详情' })).toBeVisible()
})

test.describe('touch editing', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('adds and organizes topics by touch in portrait', async ({ app, page }, info) => {
    await openMind(page, app)
    await page.getByRole('button', { name: '打开工作区导航' }).tap()
    await page.getByRole('complementary', { name: '工作区导航' }).getByRole('button', { name: /FluentRead/ }).tap()
    await expect(node(page, 'FluentRead')).toHaveAttribute('aria-level', '1')
    await node(page, 'FluentRead').tap()
    await page.getByRole('button', { name: '更多主题操作' }).tap()
    await page.getByRole('button', { name: '添加子任务' }).tap()
    await titleInput(page).fill('移动端输入')
    await page.setViewportSize({ width: 390, height: 490 })
    await expect(titleInput(page)).toBeInViewport({ ratio: .9 })
    await page.getByRole('button', { name: '保存主题' }).tap()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(node(page, '移动端输入')).toHaveAttribute('aria-selected', 'true')
    await page.getByRole('button', { name: '更多主题操作' }).tap()
    await page.getByRole('button', { name: '移动到…' }).tap()
    await page.getByRole('searchbox', { name: '搜索目标' }).fill('实现浏览器翻译入口')
    await page.getByRole('button', { name: '实现浏览器翻译入口', exact: true }).tap()
    await page.getByRole('button', { name: '移动为子主题' }).tap()
    await expect(node(page, '移动端输入')).toHaveAttribute('aria-level', '3')
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    await artifact(info, 'touch-edit.png', await page.screenshot(), 'image/png')
  })
})

test('follows a branch through undo and redo across projects', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1')
  await moveToProject(page, node(page, '实现浏览器翻译入口'), 'GoMusic')
  await expect(page).toHaveURL(/project=2/)
  await expect(node(page, '实现浏览器翻译入口')).toHaveAttribute('aria-selected', 'true')
  await expect(node(page, '截图复评与验收')).toHaveAttribute('aria-level', '3')
  const snapshot = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(snapshot.tasks.find(t => t.id === 2)).toMatchObject({ projectId: 2, parentId: 0, dependsOn: [1] })
  expect(snapshot.tasks.find(t => t.id === 3)).toMatchObject({ projectId: 2, parentId: 2, dependsOn: [2] })
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(page).toHaveURL(/project=1/)
  await expect(node(page, '实现浏览器翻译入口')).toBeFocused()
  const restored = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(restored.tasks.find(t => t.id === 2)).toMatchObject({ projectId: 1, parentId: 0, dependsOn: [1] })
  expect(restored.tasks.find(t => t.id === 3)).toMatchObject({ projectId: 1, parentId: 2, dependsOn: [2] })
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await expect(page).toHaveURL(/project=2/)
  await expect(node(page, '实现浏览器翻译入口')).toBeFocused()
  await expect(node(page, '截图复评与验收')).toHaveAttribute('aria-level', '3')
  const repeated = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(repeated.tasks.find(t => t.id === 2)).toMatchObject({ projectId: 2, parentId: 0, dependsOn: [1] })
  expect(repeated.tasks.find(t => t.id === 3)).toMatchObject({ projectId: 2, parentId: 2, dependsOn: [2] })
  const rootOrder = (data: Snapshot) => data.tasks.filter(t => t.projectId === 2 && !t.parentId)
    .sort((a, b) => a.position - b.position).map(t => t.id)
  expect(rootOrder(repeated)).toEqual(rootOrder(snapshot))
})

test('continues from the nearest sibling after deleting or redoing a selected branch', async ({ app, page, request }, info) => {
  const { projects: [project] } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects', {
    name: '周末聚餐', color: 'blue',
  })
  const { tasks: [parent] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: project.id, status: 'todo', titles: ['安排周六晚餐'],
  })
  const { tasks: [before, branch, after] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: project.id, parentId: parent.id, status: 'todo', titles: ['约时间', '联系餐厅', '确认人数'],
  })
  const { tasks: [child] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: project.id, parentId: branch.id, status: 'todo', titles: ['确认预订政策'],
  })
  const remove = async (card: Locator) => {
    await card.press('Backspace')
    await page.getByRole('dialog', { name: '删除分支' }).getByRole('button', { name: '确认删除' }).click()
    await expect(card).toHaveCount(0)
  }
  await openMind(page, app, '?project=' + project.id)
  const target = await select(page, branch.title)
  const sibling = node(page, after.title)
  await page.getByRole('button', { name: '折叠 联系餐厅', exact: true }).click()
  await expect(target).toHaveAttribute('aria-expanded', 'false')
  await remove(target)
  await expect(sibling).toBeFocused()
  await expect(sibling).toHaveAttribute('aria-selected', 'true')
  const deleted = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(deleted.tasks.filter(task => [branch.id, child.id].includes(task.id))).toEqual([])
  await artifact(info, 'focus-after-delete.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')

  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.keyboard.press(mod + '+z')
  await expect(target).toBeFocused()
  await expect(target).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press(mod + '+Shift+z')
  await expect(target).toHaveCount(0)
  await expect(sibling).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(node(page, before.title)).toBeFocused()

  await page.keyboard.press(mod + '+z')
  await expect(target).toBeFocused()
  await target.press('f')
  await expect(page).toHaveURL(new RegExp('branch=' + branch.id))
  await remove(target)
  await expect(page).not.toHaveURL(/branch=/)
  await expect(sibling).toBeFocused()
})

test('keeps the search after a deletion and restores keyboard focus when it runs out of results', async ({ app, page, request }) => {
  const { tasks: [first, excluded, second] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: 1, parentId: 2, status: 'todo', titles: ['行李 第一项', '联系朋友', '行李 第二项'],
  })
  await openMind(page, app, '?' + new URLSearchParams({ project: '1', task: String(first.id), q: '行李' }))
  const card = (id: number) => page.locator(`[data-task="${id}"]`)
  const remove = async (id: number) => {
    await card(id).press('Backspace')
    await page.getByRole('dialog', { name: '删除任务' }).getByRole('button', { name: '确认删除' }).click()
    await expect(card(id)).toHaveCount(0)
  }
  await card(first.id).click()
  await remove(first.id)
  await expect(card(second.id)).toBeFocused()
  await expect(card(excluded.id)).toHaveCount(0)
  await remove(second.id)
  await expect(page.getByRole('heading', { name: '没有匹配的任务' })).toBeVisible()
  expect(new URL(page.url()).searchParams.get('q')).toBe('行李')
  await expect(page.locator('[data-sidebar-toggle]:visible')).toBeFocused()
})

test('follows the removed branch when a peer deletes the focused descendant', async ({ app, page, context }) => {
  await openMind(page, app, '?project=1&task=3')
  await select(page, '截图复评与验收')
  const peer = await newCoveredPage(context)
  await openMind(peer, app, '?project=1&task=2')
  const branch = await select(peer, '实现浏览器翻译入口')
  await branch.press('Backspace')
  await peer.getByRole('dialog', { name: '删除分支' }).getByRole('button', { name: '确认删除' }).click()
  await expect(branch).toHaveCount(0)
  await expect(node(page, '截图复评与验收')).toHaveCount(0)
  await page.bringToFront()
  await expect(node(page, '确认翻译交互方案')).toBeFocused()
  await expect(page).toHaveURL(/project=1&task=1/)
})

test('deletes a folded branch and restores its descendants and original image in one undo', async (
  { app, page, request, diagnostics }, info,
) => {
  const { tasks } = await requestJSON<Required<Pick<Change, 'tasks'>>>(request, app, '/api/tasks', {
    projectId: 1, parentId: 3, status: 'review', notes: '保留验收图片和原分支。', titles: ['留存验收记录'],
  })
  const leaf = tasks[0]
  await openMind(page, app, '?project=1')
  const parent = await select(page, '实现浏览器翻译入口')
  const original = await parent.screenshot({ animations: 'disabled' })
  const uploaded = await request.post(app + '/api/tasks/' + leaf.id + '/images?name=branch-review.png', {
    data: original, headers: { Origin: app, 'Content-Type': 'application/octet-stream' },
  })
  expect(uploaded.status()).toBe(201)
  const read = () => requestJSON<Snapshot>(request, app, '/api/workspace')
  const ids = [2, 3, 4, leaf.id]
  const branch = (state: Snapshot) => state.tasks.filter(task => ids.includes(task.id))
  const before = await read()
  const withImage = await requestJSON<Task>(request, app, '/api/tasks/' + leaf.id)
  const imageId = withImage.images![0].id
  const imagePath = app + '/api/tasks/' + leaf.id + '/images/' + imageId + '?download=1'

  await page.getByRole('button', { name: '折叠 实现浏览器翻译入口', exact: true }).click()
  await expect(parent).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('[data-task="3"]')).toHaveCount(0)
  const menu = page.getByRole('group', { name: '主题操作' })
  const removeBranch = menu.getByRole('button', { name: '删除分支…', exact: true })
  const confirm = page.getByRole('dialog', { name: '删除分支', exact: true })
  await parent.click({ button: 'right' })
  await removeBranch.click()
  await expect(confirm.getByText(/及其 3 项子任务/)).toBeVisible()
  await confirm.getByRole('button', { name: '取消', exact: true }).click()
  await expect(confirm).toHaveCount(0)
  expect(await read()).toEqual(before)
  await expect(parent).toBeFocused()
  await parent.press('Backspace')
  await expect(confirm.getByText(/及其 3 项子任务/)).toBeVisible()
  await artifact(info, 'delete-folded-branch.png', await page.screenshot({ animations: 'disabled', caret: 'hide' }), 'image/png')

  const endpoint = app + '/api/tasks/2'
  async function loseReply(url: string, method: 'DELETE' | 'POST') {
    let pending = true
    diagnostics.expected(url, 502)
    await page.route(url, async route => {
      if (!pending || route.request().method() !== method) return route.fallback()
      pending = false
      const receipt = await route.fetch()
      expect(receipt.status()).toBe(200)
      await route.fulfill({ status: 502, json: { error: '分支操作回执未收到' } })
    })
  }
  await loseReply(endpoint, 'DELETE')
  await confirm.getByRole('button', { name: '确认删除', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '已删除分支' })).toBeVisible()
  await expect(confirm).toHaveCount(0)
  await expect(parent).toHaveCount(0)
  const deleted = await read()
  expect(deleted.revision).toBe(before.revision + 1)
  expect(deleted.tasks).toEqual(before.tasks.filter(task => !ids.includes(task.id)))
  expect((await request.get(imagePath)).status()).toBe(404)

  await loseReply(endpoint + '/restore', 'POST')
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '已恢复分支' })).toBeVisible()
  await expect(parent).toBeFocused()
  const restored = await read()
  expect(restored.revision).toBe(before.revision + 2)
  for (const task of branch(before)) {
    expect(restored.tasks.find(item => item.id === task.id)).toMatchObject({ ...task, version: task.version + 2 })
  }
  expect(await requestJSON<Task>(request, app, '/api/tasks/' + leaf.id)).toEqual({ ...withImage, version: withImage.version + 2 })
  expect(await (await request.get(imagePath)).body()).toEqual(original)
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await expect(parent).toHaveCount(0)
  const redone = await read()
  expect(redone.revision).toBe(before.revision + 3)
  expect(redone.tasks).toEqual(deleted.tasks)
})

test('recovers lost delete and restore replies with attachments and preserves the preceding edit', async (
  { app, page, context, request, diagnostics }, info,
) => {
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await openMind(page, app, '?project=1')
  const topic = await select(page, '截图复评与验收')
  const original = await topic.screenshot({ animations: 'disabled' })
  const attached = await request.post(app + '/api/tasks/3/images?name=review.png', {
    data: original, headers: { Origin: app, 'Content-Type': 'application/octet-stream' },
  })
  expect(attached.status()).toBe(201)
  const before = await requestJSON<Task>(request, app, '/api/tasks/3')
  const imagePath = '/api/tasks/3/images/' + before.images![0].id + '?download=1'
  const initialOrder = await topic.getAttribute('aria-posinset')
  const other = await newCoveredPage(context)
  await openMind(other, app, '?project=1')
  await page.bringToFront()
  await topic.focus()
  await page.keyboard.press('d')
  await expect(topic).toHaveAttribute('data-state', 'done')
  await page.keyboard.press('Backspace')
  await expect(page.getByRole('dialog', { name: '删除任务' })).toBeVisible()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await expect(topic).toBeFocused()
  const endpoint = app + '/api/tasks/3'
  async function dropReply(url: string, method: string, count = 1) {
    diagnostics.expected(url, 502, count)
    await page.route(url, async (route: Route) => {
      if (count === 0 || route.request().method() !== method) return route.fallback()
      count--
      const committed = await route.fetch()
      expect(committed.status()).toBe(200)
      await route.fulfill({ status: 502, json: { error: '操作回执未收到' } })
    })
  }
  const current = () => requestJSON<Snapshot>(request, app, '/api/workspace')
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('focus')))
  const revision = (await current()).revision
  await dropReply(endpoint, 'DELETE')
  const lostDelete = page.waitForResponse(response => response.url() === endpoint && response.status() === 502)
  await page.keyboard.press('Backspace')
  await page.getByRole('button', { name: '确认删除' }).click()
  await lostDelete
  expect((await request.get(endpoint)).status()).toBe(404)
  expect((await current()).revision).toBe(revision + 1)
  await expect(page.getByRole('dialog', { name: '删除任务' })).toHaveCount(0)
  await expect(topic).toHaveCount(0)
  await expect(node(other, before.title)).toHaveCount(0)
  expect((await request.get(app + imagePath)).status()).toBe(404)
  await expect(page.getByRole('status').filter({ hasText: '已删除任务' })).toBeVisible()
  await artifact(info, 'deleted-topic.png', await page.screenshot({ animations: 'disabled' }), 'image/png')

  await dropReply(endpoint + '/restore', 'POST', 2)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('操作回执未收到')
  expect((await current()).revision).toBe(revision + 2)
  await refresh()
  await expect(topic).toBeVisible()
  await page.keyboard.press(mod + '+z')
  await expect(topic).toBeFocused()
  await expect(topic).toHaveAttribute('aria-posinset', initialOrder!)
  await expect(topic).toHaveAttribute('data-state', 'done')
  await expect(node(other, before.title)).toBeVisible()
  const restored = await requestJSON<Task>(request, app, '/api/tasks/3')
  expect(restored).toMatchObject({ notes: before.notes, parentId: before.parentId, dependsOn: before.dependsOn, images: before.images })
  expect(await (await request.get(app + imagePath)).body()).toEqual(original)
  await inspectSelected(page)
  const choice = page.getByRole('button', { name: '查看图片 review.png' })
  await expect(choice).toBeVisible()
  await artifact(info, 'restored-topic.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
  await page.getByRole('button', { name: '关闭任务详情' }).click()
  await expect(topic).toBeFocused()

  await page.keyboard.press(mod + '+z')
  await expect(topic).toHaveAttribute('data-state', 'blocked')
  await page.keyboard.press(mod + '+Shift+z')
  await expect(topic).toHaveAttribute('data-state', 'done')
  await dropReply(endpoint, 'DELETE', 2)
  await page.keyboard.press(mod + '+Shift+z')
  await expect(page.getByRole('alert')).toContainText('操作回执未收到')
  expect((await current()).revision).toBe(revision + 5)
  await refresh()
  await expect(topic).toHaveCount(0)
  await page.keyboard.press(mod + '+Shift+z')
  await expect(node(other, before.title)).toHaveCount(0)
  expect((await current()).revision).toBe(revision + 5)
  await page.keyboard.press(mod + '+z')
  await expect(topic).toBeFocused()
  await expect(topic).toHaveAttribute('data-state', 'done')
})

test('can retry restoration after another window moves the original parent back', async ({ app, page, request, diagnostics }) => {
  await openMind(page, app, '?project=1')
  const topic = await select(page, '截图复评与验收')
  await page.keyboard.press('Backspace')
  await page.getByRole('button', { name: '确认删除' }).click()
  await expect(topic).toHaveCount(0)

  const before = await requestJSON<Task>(request, app, '/api/tasks/2')
  async function moveParent(projectId: number, version: number) {
    const moved = await request.patch(app + '/api/tasks/2/placement', {
      headers: { Origin: app }, data: { projectId, parentId: 0, version },
    })
    expect(moved.ok()).toBe(true)
  }
  await moveParent(2, before.version)
  diagnostics.expected(app + '/api/tasks/3/restore', 422)
  const undo = page.getByRole('button', { name: '撤销', exact: true })
  await undo.click()
  await expect(page.getByRole('status').filter({ hasText: '上级主题或前置任务已改变' })).toBeVisible()
  await expect(topic).toHaveCount(0)
  await expect(undo).toBeVisible()

  await moveParent(1, before.version + 1)
  await undo.click()
  await expect(topic).toBeFocused()
  expect(await requestJSON<Task>(request, app, '/api/tasks/3')).toMatchObject({ parentId: 2, projectId: 1 })
})

test('replays consecutive completions and a cross-project branch move in order', async ({ app, page, request }, info) => {
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await openMind(page, app, '?project=1')
  const parent = node(page, '实现浏览器翻译入口')
  const child = node(page, '截图复评与验收')
  await child.click()
  await page.keyboard.press('d')
  await expect(child).toHaveAttribute('data-state', 'done')
  await moveToProject(page, parent, 'GoMusic')
  await expect(page).toHaveURL(/project=2/)
  await expect(parent).toBeFocused()
  await page.keyboard.press('d')
  await expect(parent).toHaveAttribute('data-state', 'done')

  await page.keyboard.press(mod + '+z')
  await expect(parent).toHaveAttribute('data-state', 'doing')
  await page.keyboard.press(mod + '+z')
  await expect(page).toHaveURL(/project=1/)
  await expect(parent).toBeFocused()
  await expect(child).toHaveAttribute('data-state', 'done')
  await page.keyboard.press(mod + '+z')
  await expect(child).toHaveAttribute('data-state', 'blocked')
  await expect(child.getByText('受阻', { exact: true })).toBeVisible()
  await expect(child).toBeFocused()
  await expect(page.getByTestId('mind-scroll')).toHaveAttribute('data-moving', 'false')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await artifact(info, 'ordered-undo.png', await page.screenshot({ animations: 'disabled' }), 'image/png')

  await page.keyboard.press(mod + '+Shift+z')
  await expect(child).toHaveAttribute('data-state', 'done')
  await page.keyboard.press(mod + '+Shift+z')
  await expect(page).toHaveURL(/project=2/)
  await expect(parent).toBeFocused()
  await page.keyboard.press(mod + '+Shift+z')
  await expect(parent).toHaveAttribute('data-state', 'done')
  const { tasks } = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(tasks.find(task => task.id === 2)).toMatchObject({ projectId: 2, parentId: 0, dependsOn: [1], status: 'done' })
  expect(tasks.find(task => task.id === 3)).toMatchObject({ projectId: 2, parentId: 2, dependsOn: [2], status: 'done' })
})

test('undoes and redoes a task form edit with its original branch and fields', async ({ app, page, request }, info) => {
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await openMind(page, app, '?project=1')
  const card = page.locator('.mind-node[data-task="3"]')
  const stored = () => requestJSON<Task>(request, app, '/api/tasks/3')
  const original = await stored()
  const start = await requestJSON<Snapshot>(request, app, '/api/workspace')
  const order = (data: Snapshot) => data.tasks.filter(task => task.parentId === original.parentId)
    .sort((a, b) => a.position - b.position).map(task => task.id)
  await card.click()
  await inspectSelected(page)
  const openEditor = () => page.getByRole('button', { name: '编辑任务', exact: true }).click()
  await openEditor()
  const dialog = page.getByRole('dialog', { name: '编辑任务' })
  const modified = {
    title: '跨项目核对截图',
    projectId: 2,
    parentId: 0,
    owner: '复评',
    status: 'review',
    notes: '检查修改后的任务层级和截图。',
    link: 'https://example.com/review',
    dependsOn: [5],
  }
  await dialog.getByLabel('任务标题').fill(modified.title)
  await dialog.getByRole('combobox', { name: '项目', exact: true }).selectOption(String(modified.projectId))
  await dialog.getByLabel('负责人').fill(modified.owner)
  await dialog.getByRole('combobox', { name: '状态', exact: true }).selectOption(modified.status)
  await dialog.getByLabel('备注', { exact: true }).fill(modified.notes)
  await addTaskField(dialog, '来源链接')
  await dialog.getByLabel('来源链接').fill(modified.link)
  await dialog.getByRole('button', { name: '移除前置任务 实现浏览器翻译入口' }).click()
  await dialog.getByLabel('前置任务', { exact: true }).fill('#5')
  await dialog.getByRole('button', { name: /梳理歌单导入路径/ }).click()
  await dialog.getByRole('button', { name: '保存修改' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/project=2/)
  await expect(card).toBeFocused()
  expect(await stored()).toMatchObject(modified)

  await openEditor()
  const beforeEmptySave = await requestJSON<Snapshot>(request, app, '/api/workspace')
  await dialog.getByRole('button', { name: '保存修改' }).click()
  await expect(dialog).toHaveCount(0)
  expect(await requestJSON<Snapshot>(request, app, '/api/workspace')).toEqual(beforeEmptySave)

  await page.keyboard.press(mod + '+z')
  await expect(page).toHaveURL(/project=1/)
  await expect(card).toBeFocused()
  const restored = await stored()
  expect(restored).toMatchObject({
    title: original.title, projectId: original.projectId, parentId: original.parentId,
    owner: original.owner, status: original.status, notes: original.notes, dependsOn: original.dependsOn,
  })
  expect(restored.link).toBe(original.link)
  expect(order(await requestJSON<Snapshot>(request, app, '/api/workspace'))).toEqual(order(start))
  await expect(page.getByRole('complementary', { name: '任务详情' }).getByText(original.notes!, { exact: true })).toBeVisible()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await artifact(info, 'restored-details.png', await page.screenshot({ animations: 'disabled' }), 'image/png')

  await page.keyboard.press(mod + '+Shift+z')
  await expect(page).toHaveURL(/project=2/)
  await expect(card).toBeFocused()
  expect(await stored()).toMatchObject(modified)
})

test('keeps independent history when an external edit invalidates a moved child', async ({ app, page, request }) => {
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await openMind(page, app, '?project=1')
  const independent = page.locator('.mind-node[data-task="4"]')
  const child = page.locator('.mind-node[data-task="3"]')
  for (const card of [independent, child]) {
    await card.click()
    await page.keyboard.press('d')
    await expect(card).toHaveAttribute('data-state', 'done')
  }
  await moveToProject(page, node(page, '实现浏览器翻译入口'), 'GoMusic')
  await expect(page).toHaveURL(/project=2/)
  const stored = await requestJSON<Task>(request, app, '/api/tasks/3')
  const title = '另一窗口写入的子任务标题'
  const edit = await request.patch(app + '/api/tasks/3/title', {
    data: { title, version: stored.version }, headers: { Origin: app },
  })
  expect(edit.ok()).toBe(true)

  await page.keyboard.press(mod + '+z')
  await expect(page).toHaveURL(/project=1/)
  await expect(child).toContainText(title)
  await expect(child).toHaveAttribute('data-state', 'done')
  await page.keyboard.press(mod + '+z')
  await expect(page.getByRole('status').filter({ hasText: '数据已更新，无法撤销' })).toBeVisible()
  await expect(child).toHaveAttribute('data-state', 'done')
  await page.keyboard.press(mod + '+z')
  await expect(independent).toHaveAttribute('data-state', 'review')
  await expect(independent).toBeFocused()
  expect(await requestJSON<Task>(request, app, '/api/tasks/3')).toMatchObject({
    title, status: 'done', projectId: 1, parentId: 2,
  })
})

test('leaves modified browser shortcuts alone and opens a wide editor for a short label', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  await select(page, '确认翻译交互方案')
  await typeTopic(page, 'Enter', '短')
  await page.keyboard.press('Alt+Enter')
  await expect(titleInput(page)).toHaveCount(0)
  await page.keyboard.press('F2')
  await expect(titleInput(page)).toBeFocused()
  const bounds = await titleInput(page).boundingBox()
  expect(bounds?.width).toBeGreaterThan(125)
  await page.keyboard.press('Escape')
  await expect(node(page, '短')).toBeFocused()
})

test('maps keyboard navigation and promotes or lowers the focused card without changing prerequisites', async ({ app, page, request }) => {
  const seed = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects',
    { name: '键盘导图', color: 'blue' })
  const project = seed.projects[0].id
  const added = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
    projectId: project, titles: ['第一个同级', '第二个同级'], status: 'todo',
  })
  const [parentId, childId] = added.tasks.map(task => task.id)
  await openMind(page, app, '?project=' + project)
  const first = node(page, '第一个同级')
  const second = node(page, '第二个同级')
  await first.click()
  await page.keyboard.press('ArrowUp')
  await expect(first).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(second).toBeFocused()
  await page.keyboard.press('Alt+ArrowRight')
  await expect(second).toHaveAttribute('aria-level', '3')
  expect((await second.boundingBox())!.x).toBeGreaterThan((await first.boundingBox())!.x+(await first.boundingBox())!.width)
  await page.keyboard.press('ArrowLeft')
  await expect(first).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(second).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(second).toHaveAttribute('aria-level', '2')
  expect((await second.boundingBox())!.x).toBe((await first.boundingBox())!.x)
  await page.keyboard.press('Alt+ArrowRight')
  await expect(second).toHaveAttribute('aria-level', '3')
  await page.keyboard.press('Alt+ArrowLeft')
  await expect(second).toHaveAttribute('aria-level', '2')
  const stored = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(stored.tasks.find(task => task.id === childId)).toMatchObject({ projectId: project, parentId: 0, dependsOn: [] })
  await first.click()
  await typeTopic(page, 'Tab', '下一层的新任务')
  const sub = node(page, '下一层的新任务')
  await expect(sub).toHaveAttribute('aria-level', '3')
  expect((await sub.boundingBox())!.x).toBeGreaterThan((await first.boundingBox())!.x)
  expect((await requestJSON<Snapshot>(request, app, '/api/workspace')).tasks.find(task => task.title === '下一层的新任务'))
    .toMatchObject({ parentId, dependsOn: [] })
})
