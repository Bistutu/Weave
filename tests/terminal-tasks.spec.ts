import { randomUUID } from 'node:crypto'
import type { APIRequestContext } from '@playwright/test'
import type { Change, Snapshot, Task } from '../web/src/model'
import { gotoPage, openOptions, artifact, capture, expect, inspectSelected, openMind, openWorkspace, requestJSON, test } from './fixture'

const viewport = (page: Parameters<typeof openMind>[0]) => page.getByTestId('mind-scroll')
const task = (page: Parameters<typeof openMind>[0], id: number) => page.locator('[data-task="' + id + '"]')
const zoomIn = (process.platform === 'darwin' ? 'Meta' : 'Control') + '+='

async function completeFromAgent(request: APIRequestContext, app: string, task: Task) {
  const consent = await request.put(app + '/api/agent/v1/access', {
    headers: { Origin: app }, data: { enabled: true, projectId: task.projectId, allowWrite: true },
  })
  expect(consent.ok()).toBe(true)
  const { token } = await consent.json() as { token: string }
  const response = await request.patch(app + '/api/agent/v1/tasks/' + task.id, {
    headers: { Origin: app, Authorization: 'Bearer ' + token },
    data: { requestId: randomUUID(), version: task.version, status: 'done' },
  })
  expect(response.ok(), await response.text()).toBe(true)
}

test('keeps the latest project when the first terminal view script is still loading', async ({ app, page }) => {
  await openMind(page, app, '?project=1&task=2')
  const view = page.getByTestId('mind-scroll')
  await task(page, 2).click()
  const asset = '**/assets/terminalTopics-*.js'
  const release = Promise.withResolvers<void>()
  await page.route(asset, async route => {
    await release.promise
    await route.continue()
  }, { times: 1 })
  const loading = page.waitForRequest(asset)
  const loaded = page.waitForResponse(asset)
  try {
    await page.keyboard.press('l')
    await loading
    await expect(view).toHaveAttribute('data-layout', 'mind')
    const nav = await openWorkspace(page)
    await nav.getByRole('button', { name: /GoMusic/ }).click()
    const next = task(page, 5)
    await next.click()
    await expect(next).toBeFocused()
    const location = page.url()
    release.resolve()
    await page.evaluate(url => import(url).then(() => undefined), (await loaded).url())
    await expect(view).toHaveAttribute('data-layout', 'mind')
    await expect(page).toHaveURL(location)
    await expect(next).toBeFocused()
    await page.keyboard.press('l')
    await expect(view).toHaveAttribute('data-layout', 'leaves')
    await expect(page).toHaveURL(/view=leaves&project=2/)
  } finally { release.resolve() }
})

test('marks real terminal tasks and keeps parents distinct when branches are folded or filtered', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const parent = task(page, 2)
  const child = task(page, 3)
  await expect(child.locator('.terminal-mark')).toBeVisible()
  await expect(parent).not.toHaveAttribute('data-terminal', 'true')
  await parent.click()
  await page.keyboard.press('Space')
  await expect(parent).toHaveAttribute('aria-expanded', 'false')
  await expect(parent.locator('.terminal-mark')).toHaveCount(0)
  await page.getByRole('group', { name: '工作区工具' }).getByRole('button', { name: '打开任务搜索' }).click()
  await page.getByRole('searchbox', { name: '搜索任务' }).fill('实现浏览器')
  await expect(parent).toBeVisible()
  await expect(parent.locator('.terminal-mark')).toHaveCount(0)
})

test('updates the terminal mark as children are added and removed', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const leaf = task(page, 3)
  await expect(leaf.locator('.terminal-mark')).toBeVisible()
  await leaf.click()
  await page.keyboard.press('Tab')
  const draft = page.getByRole('textbox', { name: '主题标题' })
  await expect(draft).toBeFocused()
  await draft.fill('复评下一步')
  await draft.press('Enter')
  const child = page.getByRole('treeitem', { name: '复评下一步' })
  await expect(child.locator('.terminal-mark')).toBeVisible()
  await expect(leaf).not.toHaveAttribute('data-terminal', 'true')
  await child.focus()
  await page.keyboard.press('Backspace')
  await page.getByRole('button', { name: '确认删除', exact: true }).click()
  await expect(child).toHaveCount(0)
  await expect(leaf.locator('.terminal-mark')).toBeVisible()
})

test('shows leaves from different depths together and keeps the original graph and camera', async ({ app, page, request }, info) => {
  const { tasks } = await requestJSON<Change>(request, app, '/api/tasks', {
    projectId: 1, parentId: 3, titles: ['验收终点'], status: 'todo',
  })
  const end = tasks![0].id
  const read = () => requestJSON<Snapshot>(request, app, '/api/workspace')
  const before = await read()
  await openMind(page, app, '?project=1')
  await expect(task(page, 3).locator('.terminal-mark')).toHaveCount(0)
  await expect(task(page, end).locator('.terminal-mark')).toBeVisible()
  await page.keyboard.press(zoomIn)
  await expect(page.getByLabel('导图缩放比例')).toHaveText('115%')
  await (await openWorkspace(page)).getByRole('button', { name: '末端任务', exact: true }).click()
  await expect(viewport(page)).toHaveAttribute('data-layout', 'leaves')
  await expect(task(page, 2)).toHaveCount(0)
  await expect(task(page, 3)).toHaveCount(0)
  const standalone = task(page, 1)
  const nested = task(page, end)
  await expect(nested).toHaveAttribute('aria-level', (await standalone.getAttribute('aria-level'))!)
  const origin = nested.locator('.terminal-origin')
  await expect(origin).toHaveText('截图复评与验收')
  await expect(origin).toHaveAttribute('title', '实现浏览器翻译入口 › 截图复评与验收')
  await expect(nested).toHaveAttribute('draggable', 'false')
  await expect(viewport(page)).toHaveAttribute('data-moving', 'false')
  expect(Math.abs((await standalone.boundingBox())!.y - (await nested.boundingBox())!.y)).toBeLessThan(2)
  await artifact(info, 'terminal-review.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  await page.getByRole('button', { name: '返回导图' }).click()
  await expect(viewport(page)).toHaveAttribute('data-layout', 'mind')
  await expect(task(page, 2)).toBeVisible()
  await expect(viewport(page).locator('.mind-plane')).toHaveCSS('transform', 'matrix(1.15, 0, 0, 1.15, 0, 0)')
  expect(await read()).toEqual(before)
})

test('keeps the focused branch in the terminal review and opens its original map location', async ({ app, page }) => {
  await openMind(page, app, '?project=1&branch=2&task=2')
  await viewport(page).focus()
  await page.keyboard.press('l')
  await expect(viewport(page)).toHaveAttribute('data-layout', 'leaves')
  await expect(page.locator('.document-scope')).toContainText('实现浏览器翻译入口 · 末端任务')
  await expect(task(page, 1)).toHaveCount(0)
  await expect(task(page, 3)).toBeVisible()
  await task(page, 3).click()
  await page.keyboard.press('ArrowRight')
  await expect(task(page, 4)).toBeFocused()
  await page.keyboard.press('?')
  const guide = page.getByRole('dialog', { name: '导图快捷键' })
  await expect(guide.getByRole('group', { name: '导图方向键' })).toContainText('右侧卡片')
  await expect(guide.getByText('打开任务详情', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(task(page, 4)).toBeFocused()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('button', { name: '在导图中定位', exact: true }).click()
  await expect(viewport(page)).toHaveAttribute('data-layout', 'mind')
  await expect(task(page, 4)).toBeFocused()
  expect(new URL(page.url()).searchParams.get('branch')).toBe('2')
})

test('finds only terminal tasks in the current review while showing task details', async ({ app, page }) => {
  await openMind(page, app, '?project=1&branch=2')
  await viewport(page).focus()
  await page.keyboard.press('l')
  await expect(viewport(page)).toHaveAttribute('data-layout', 'leaves')
  await page.getByRole('group', { name: '工作区工具' }).getByRole('button', { name: '打开任务搜索' }).click()
  const search = page.getByRole('searchbox', { name: '搜索任务' })
  await search.fill('实现浏览器')
  await expect(page.getByText('没有匹配的末端任务')).toBeVisible()
  await search.fill('截图复评')
  await search.press('Enter')
  await expect(task(page, 3)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: '任务详情' })).toContainText('截图复评与验收')
  expect(new URL(page.url()).searchParams.get('branch')).toBe('2')
})

test('returns from a related task before its detail loads and keeps the terminal review', async ({ app, page }) => {
  await page.setViewportSize({ width: 430, height: 720 })
  await gotoPage(page, app + '/?view=leaves&project=1&branch=2&task=3')
  await expect(viewport(page)).toHaveAttribute('data-ready', 'true')
  await inspectSelected(page)
  const detail = page.getByRole('complementary', { name: '任务详情' })
  const upstream = detail.getByRole('button', { name: '实现浏览器翻译入口', exact: true })
  const edit = detail.getByRole('button', { name: '编辑任务', exact: true })
  await expect(edit).toBeEnabled()
  const route = page.url()
  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const delivered = Promise.withResolvers<void>()
  await page.route(app + '/api/tasks/2', async intercepted => {
    const response = await intercepted.fetch()
    requested.resolve()
    await release.promise
    await intercepted.fulfill({ response })
    delivered.resolve()
  }, { times: 1 })

  try {
    await upstream.click()
    await expect(viewport(page)).toHaveAttribute('data-layout', 'leaves')
    await requested.promise
    await expect(detail.getByRole('heading', { name: '实现浏览器翻译入口' })).toBeFocused()
    await expect(edit).toBeDisabled()
    await detail.getByRole('button', { name: '返回上一项任务' }).click()
    await expect(upstream).toBeFocused()
    await expect(edit).toBeEnabled()
    release.resolve()
    await delivered.promise
    expect(page.url()).toBe(route)
    await edit.click()
    const editor = page.getByRole('dialog', { name: '编辑任务' })
    await expect(editor.getByLabel('任务标题')).toHaveValue('截图复评与验收')
    await editor.getByRole('button', { name: '取消', exact: true }).click()
    await page.keyboard.press('Escape')
    await expect(detail).toHaveCount(0)
    await expect(task(page, 3)).toBeFocused()
  } finally {
    release.resolve()
  }
})

test('continues in outline order after completing a filtered terminal task', async ({ app, page, request }, info) => {
  const fields = { projectId: 1, parentId: 2, status: 'todo', owner: '复核人' }
  const { tasks: pair } = await requestJSON<Change>(request, app, '/api/tasks', {
    ...fields, titles: ['验收清单第一项', '验收清单第三项'],
  })
  const [first, third] = pair!
  const { tasks: inserted } = await requestJSON<Change>(request, app, '/api/tasks', {
    ...fields, titles: ['验收清单第二项'], beforeId: third.id,
  })
  const second = inserted![0]
  const filters = { view: 'leaves', project: '1', branch: '2', filter: 'ready', owner: fields.owner, q: '验收清单' }
  await gotoPage(page, app + '/?' + new URLSearchParams(filters))
  await expect(viewport(page)).toHaveAttribute('data-ready', 'true')
  const card = (id: number) => task(page, id)
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await card(first.id).click()
  await page.keyboard.press('d')
  await expect(card(first.id)).toHaveCount(0)
  await expect(card(second.id)).toBeFocused()
  await page.keyboard.press(mod + '+z')
  await expect(card(first.id)).toBeFocused()
  await page.keyboard.press(mod + '+Shift+z')
  await expect(card(first.id)).toHaveCount(0)
  await expect(card(second.id)).toBeFocused()
  for (const [key, value] of Object.entries(filters)) {
    expect(new URL(page.url()).searchParams.get(key)).toBe(value)
  }
  await expect(page.locator('.lane-progress')).toHaveText('2 项')
  await artifact(info, 'filtered-leaves-after-redo.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  await card(third.id).click()
  await page.keyboard.press('d')
  await expect(card(second.id)).toBeFocused()
})

test('uses terminal tasks as the scope of the filter counts and owner choices', async ({ app, page }) => {
  await gotoPage(page, app + '/?view=leaves&project=1')
  const summary = page.locator('.lane-progress')
  await expect(summary).toHaveText('1 / 3 完成')
  const options = await openOptions(page)
  const count = options.locator('.active-filter span')
  await expect(options.getByLabel('按负责人筛选').locator('option[value="Codex"]')).toHaveCount(0)
  await options.getByLabel('按状态筛选').selectOption('review')
  await expect(summary).toHaveText('1 项')
  await expect(count).toHaveText('1 / 3 项')
  await options.getByLabel('按状态筛选').selectOption('doing')
  await expect(page.getByText('没有匹配的末端任务')).toBeVisible()
  await expect(count).toHaveText('0 / 3 项')
})

for (const view of ['mind', 'leaves']) {
  test('keeps the ready filter when redo completes the last result in ' + view, async ({ app, page }) => {
    await gotoPage(page, app + '/?view=' + view + '&project=3&filter=ready')
    await expect(viewport(page)).toHaveAttribute('data-ready', 'true')
    const card = task(page, 12)
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    const empty = page.getByText(view === 'mind' ? '没有匹配的任务' : '没有匹配的末端任务', { exact: true })
    const control = view === 'mind' ? page.locator('[data-sidebar-toggle]:visible') : viewport(page)
    await card.click()
    await page.keyboard.press('d')
    await expect(empty).toBeVisible()
    await expect(control).toBeFocused()
    await page.keyboard.press(mod + '+z')
    await expect(card).toBeFocused()
    await page.keyboard.press(mod + '+Shift+z')
    await expect(empty).toBeVisible()
    await expect(control).toBeFocused()
    expect(new URL(page.url()).searchParams.get('filter')).toBe('ready')
  })
}

test('does not take search focus when a filtered completion finishes', async ({ app, page, request }) => {
  const { tasks } = await requestJSON<Change>(request, app, '/api/tasks', {
    projectId: 1, parentId: 2, titles: ['当前任务', '后续任务'], status: 'todo',
  })
  const [first, second] = tasks!
  await gotoPage(page, app + '/?view=leaves&project=1&branch=2&filter=ready')
  await expect(viewport(page)).toHaveAttribute('data-ready', 'true')
  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route(app + '/api/tasks/' + first.id + '/status', async route => {
    requested.resolve()
    await release.promise
    await route.continue()
  }, { times: 1 })
  const search = page.getByRole('searchbox', { name: '搜索任务' })
  try {
    await task(page, first.id).click()
    await page.keyboard.press('d')
    await requested.promise
    await page.getByRole('button', { name: '打开任务搜索', exact: true }).click()
    await expect(search).toBeFocused()
  } finally {
    release.resolve()
  }
  await expect(task(page, first.id)).toHaveCount(0)
  await expect(task(page, second.id)).toBeInViewport()
  await expect(search).toBeFocused()
})

for (const view of ['leaves', 'board'] as const) {
  test('advances the focused result after an Agent completion in ' + view, async ({ app, page, request }, info) => {
    const { tasks } = await requestJSON<Change>(request, app, '/api/tasks', {
      projectId: 1, parentId: 2, status: 'todo', owner: '复核人', titles: ['交接清单第一项', '交接清单第二项'],
    })
    const [first, next] = tasks!
    const filters = { view, project: '1', filter: 'ready', owner: '复核人', q: '交接清单' }
    const feed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/agent/v1/revisions' && response.ok())
    await gotoPage(page, app + '/?' + new URLSearchParams(filters))
    await feed
    const card = (id: number) => page.getByTestId(view === 'board' ? 'board-card' : 'mind-node').and(task(page, id))
    const selectAttribute = view === 'board' ? 'aria-pressed' : 'aria-selected'
    await card(first.id).click()
    await expect(card(first.id)).toBeFocused()
    await expect(card(first.id)).toHaveAttribute(selectAttribute, 'true')
    await completeFromAgent(request, app, first)
    await expect(card(first.id)).toHaveCount(0)
    await expect(card(next.id)).toBeFocused()
    await expect(card(next.id)).toHaveAttribute(selectAttribute, 'true')
    for (const [key, value] of Object.entries(filters)) {
      expect(new URL(page.url()).searchParams.get(key)).toBe(value)
    }
    await artifact(info, 'focus-after-agent-completion.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')

    const search = page.getByRole('searchbox', { name: '搜索任务' })
    await search.focus()
    await completeFromAgent(request, app, next)
    await expect(card(next.id)).toHaveCount(0)
    await expect(search).toBeFocused()
    await expect(search).toHaveValue(filters.q)
  })
}

test('preserves search focus when the Agent handoff loads late', async ({ app, page, request }) => {
  const { tasks } = await requestJSON<Change>(request, app, '/api/tasks', {
    projectId: 1, parentId: 2, status: 'todo', titles: ['装箱清单第一项', '装箱清单第二项'],
  })
  const [first, next] = tasks!
  const feed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/agent/v1/revisions' && response.ok())
  await gotoPage(page, app + '/?' + new URLSearchParams({ view: 'leaves', project: '1', filter: 'ready', q: '装箱清单' }))
  await feed
  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const navigation = /\/assets\/taskResultNavigation-[^/]+\.js$/
  await page.route(navigation, async route => {
    requested.resolve()
    await release.promise
    await route.continue()
  }, { times: 1 })
  const loaded = page.waitForResponse(response => navigation.test(response.url()) && response.ok())
  const search = page.getByRole('searchbox', { name: '搜索任务' })
  try {
    await task(page, first.id).click()
    await completeFromAgent(request, app, first)
    await requested.promise
    await expect(task(page, first.id)).toHaveCount(0)
    await search.focus()
    await expect(search).toBeFocused()
  } finally { release.resolve() }
  expect(await (await loaded).finished()).toBeNull()
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await expect(search).toBeFocused()
  await expect(task(page, next.id)).toBeVisible()
  await expect(search).toHaveValue('装箱清单')
})

test('returns to the filtered dependency diagram at the same camera position', async ({ app, page }) => {
  await page.setViewportSize({ width: 420, height: 720 })
  await gotoPage(page, app + '/?view=map&project=1&owner=' + encodeURIComponent('我'))
  const canvas = viewport(page)
  await expect(canvas).toHaveAttribute('data-ready', 'true')
  await page.keyboard.press(zoomIn)
  await expect(page.getByLabel('导图缩放比例')).toHaveText('115%')
  await canvas.evaluate(element => { element.scrollLeft = element.scrollWidth })
  const position = () => canvas.evaluate(element => ({
    left: element.scrollLeft, top: element.scrollTop,
    scale: new DOMMatrixReadOnly(getComputedStyle(element.querySelector('.mind-plane')!).transform).a,
  }))
  const before = await position()
  expect(before.left).toBeGreaterThan(0)
  await (await openWorkspace(page)).getByRole('button', { name: '末端任务', exact: true }).click()
  await expect(canvas).toHaveAttribute('data-layout', 'leaves')
  await expect.poll(async () => (await position()).scale).toBe(1)
  await page.keyboard.press('Escape')
  await expect(canvas).toHaveAttribute('data-layout', 'map')
  await expect.poll(position).toEqual(before)
  expect(new URL(page.url()).searchParams.get('owner')).toBe('我')
})

test('animates the review and respects the system reduction in motion', async ({ app, page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openMind(page, app)
  const canvas = viewport(page)
  await canvas.focus()
  await page.keyboard.press('l')
  await expect(canvas).toHaveAttribute('data-layout', 'leaves')
  await expect(canvas).toHaveAttribute('data-moving', 'true')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(canvas).toHaveAttribute('data-moving', 'false')
  await expect(task(page, 3).locator('.terminal-origin')).toBeInViewport()
})

test('terminal-review-visual', async ({ app, page }, info) => {
  await openMind(page, app)
  await viewport(page).focus()
  await page.keyboard.press('l')
  await expect(viewport(page)).toHaveAttribute('data-layout', 'leaves')
  await expect(task(page, 3)).toContainText('实现浏览器翻译入口')
  await capture(page, info, 'desktop-terminal-review.png')
  await page.setViewportSize({ width: 402, height: 740 })
  await expect(task(page, 3)).toBeInViewport()
  await expect(viewport(page)).toHaveAttribute('data-moving', 'false')
  await capture(page, info, 'narrow-terminal-review.png')
})
