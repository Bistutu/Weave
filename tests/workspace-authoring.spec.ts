import type { Locator, Page } from '@playwright/test'
import { artifact, changeCardStatus, expect, gotoPage, openMind, openTopicActions, openWorkspace, reloadPage, requestJSON, test } from './fixture'
import type { Change, Snapshot } from '../web/src/model'

const weekendPlan = '- 周末出游\n  - 预订车票'
const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

async function pasteText(destination: Locator, text: string) {
  return destination.evaluate((card, content) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', content)
    return card.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  }, text)
}

function enablesPasteCommand(destination: Locator) {
  return destination.evaluate(target => !target.dispatchEvent(new Event('beforepaste', { bubbles: true, cancelable: true })))
}

async function createProject(page: Page, name: string) {
  await (await openWorkspace(page)).getByRole('button', { name: '新建项目', exact: true }).click()
  await page.getByLabel('项目名称').fill(name)
  await page.getByRole('button', { name: '创建项目', exact: true }).click()
}

test.describe('first launch example', () => {
  test.use({ demo: false, preview: true, example: true })

  test('opens directly on an editable example with working dependencies', async ({ app, page, request }, info) => {
    await gotoPage(page, app + '/?desktop=1')
    const diagram = page.getByTestId('mind-scroll')
    await expect(diagram).toHaveAttribute('data-ready', 'true')
    await expect(diagram).toHaveAttribute('data-layout', 'mind')
    await expect(diagram.getByText('周末去看海', { exact: true })).toBeVisible()
    const read = () => requestJSON<Snapshot>(request, app, '/api/workspace')
    const sample = await read()
    expect(sample.projects.map(project => project.name)).toEqual(['周末去看海'])
    expect(sample.tasks).toHaveLength(9)
    const route = sample.tasks.find(task => task.title === '比较两班动车')!
    const lodging = sample.tasks.find(task => task.title === '预订一晚住宿')!
    const card = (id: number) => diagram.locator('[data-task="' + id + '"]')
    await expect(card(lodging.id)).toHaveAttribute('data-state', 'blocked')
    await artifact(info, 'first-launch-example.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')

    await card(route.id).click()
    await page.keyboard.press('d')
    await expect(card(route.id)).toHaveAttribute('data-state', 'done')
    await expect(card(lodging.id)).toHaveAttribute('data-state', 'todo')
    await reloadPage(page)
    await expect(card(route.id)).toHaveAttribute('data-state', 'done')
    expect((await read()).projects).toEqual(sample.projects)
  })
})

test('reviews a branch’s terminal tasks and reads dependencies beside the hierarchy', async ({ app, page }, info) => {
  await openMind(page, app, '?project=1&task=2')
  const diagram = page.getByTestId('mind-scroll')
  const navigation = (await openWorkspace(page)).locator('.view-switch')
  await expect(navigation.getByRole('button')).toHaveText(['任务导图', '看板'])
  const route = () => Object.fromEntries(new URL(page.url()).searchParams)
  const initial = route()
  await openTopicActions(page)
  await page.getByRole('button', { name: '查看依赖关系', exact: true }).click()
  const relationships = page.getByRole('complementary', { name: '任务依赖关系' })
  await expect(relationships.getByRole('heading', { name: '实现浏览器翻译入口' })).toBeVisible()
  await expect(relationships.getByRole('heading', { name: '前置任务' })).toBeVisible()
  await expect(relationships.getByRole('heading', { name: '后续任务' })).toBeVisible()
  await expect(relationships).toHaveCSS('opacity', '1')
  await expect(diagram).toHaveAttribute('data-layout', 'mind')
  expect(route()).toEqual(initial)
  await artifact(info, 'focused-dependencies.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  await relationships.getByRole('button', { name: '确认翻译交互方案' }).click()
  await expect(relationships.getByRole('heading', { name: '确认翻译交互方案' })).toBeVisible()
  await relationships.getByRole('button', { name: '返回上一项任务' }).click()
  await relationships.getByRole('button', { name: '关闭任务详情' }).click()
  await expect(diagram.locator('[data-task="2"]')).toBeFocused()

  await openTopicActions(page)
  await page.getByRole('button', { name: '查看分支末端任务', exact: true }).click()
  await expect(diagram).toHaveAttribute('data-layout', 'leaves')
  await expect(diagram.locator('[data-task="1"]')).toHaveCount(0)
  const first = diagram.locator('[data-task="3"]')
  const second = diagram.locator('[data-task="4"]')
  await expect(first).toBeVisible()
  await expect(second).toHaveAttribute('aria-level', (await first.getAttribute('aria-level'))!)
  await expect(second.locator('.terminal-origin')).toHaveText('实现浏览器翻译入口')
  await page.getByRole('button', { name: '返回导图', exact: true }).click()
  await expect(diagram).toHaveAttribute('data-layout', 'mind')
  await expect(diagram.locator('[data-task="2"]')).toHaveAttribute('aria-selected', 'true')
  expect(route()).toEqual(initial)
})

test('opens legacy task links in the hierarchy and locates a cross-project prerequisite', async ({ app, page, request }, info) => {
  const { tasks: [prerequisite] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: 2, parentId: 6, status: 'doing', titles: ['确认音频规格'],
  })
  const { tasks: [blocked] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: 1, parentId: 2, status: 'todo', dependsOn: [1, prerequisite.id], titles: ['发布无障碍示例'],
  })
  await gotoPage(page, app + '/?project=1&branch=2&task=' + blocked.id)
  const diagram = page.getByTestId('mind-scroll')
  await expect(diagram).toHaveAttribute('data-layout', 'mind')
  await expect(diagram.locator(`[data-task="${blocked.id}"]`)).toHaveAttribute('aria-selected', 'true')
  const scope = () => {
    const fields = new URL(page.url()).searchParams
    return [fields.get('project'), fields.get('branch'), fields.get('task')]
  }
  const original = scope()
  await openTopicActions(page)
  await page.getByRole('button', { name: '查看依赖关系', exact: true }).click()
  const relationships = page.getByRole('complementary', { name: '任务依赖关系' })
  const rows = relationships.locator('.relation-item')
  await expect(rows.first()).toContainText('确认音频规格')
  await expect(rows.first().locator('.relation-project')).toHaveText('GoMusic › 大歌单导入回归')
  await expect(rows.first().locator('.relation-status')).toHaveText('进行中')
  await expect(rows.last().locator('.relation-status')).toHaveText('已完成')
  await expect(relationships.getByText('1 项前置任务未完成')).toBeVisible()
  expect(scope()).toEqual(original)
  await artifact(info, 'cross-project-prerequisites.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')

  await rows.first().click()
  await expect(relationships.getByRole('heading', { name: '确认音频规格' })).toBeFocused()
  await relationships.getByRole('button', { name: '定位任务', exact: true }).click()
  await expect(relationships).toHaveCount(0)
  await expect(diagram.locator(`[data-task="${prerequisite.id}"]`)).toBeFocused()
  await expect(page).toHaveURL(/view=mind&project=2&task=/)
})

test('returns from a leaf review to the original branch and filters after changing review scope', async ({ app, page }, info) => {
  await openMind(page, app, '?project=1&branch=2&filter=review&task=4')
  const route = () => Object.fromEntries(new URL(page.url()).searchParams)
  const original = route()
  const diagram = page.getByTestId('mind-scroll')
  await page.keyboard.press(mod + '+=')
  await expect(page.getByLabel('导图缩放比例')).toHaveText('115%')
  await diagram.focus()
  await page.keyboard.press('l')
  await expect(diagram).toHaveAttribute('data-layout', 'leaves')
  await expect(diagram.locator('.terminal-origin')).toHaveText('实现浏览器翻译入口')
  await (await openWorkspace(page)).getByRole('button', { name: /GoMusic/ }).click()
  await expect(diagram.locator('[data-task="6"]')).toBeVisible()
  await expect(diagram.locator('[data-task="4"]')).toHaveCount(0)
  await diagram.locator('[data-task="6"]').dblclick()
  const detail = page.getByRole('complementary', { name: '任务详情' })
  await expect(detail.getByRole('button', { name: '在导图中定位', exact: true })).toBeVisible()
  await detail.getByRole('button', { name: '关闭任务详情' }).click()
  await artifact(info, 'review-switched-project.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  await page.getByRole('button', { name: '返回导图', exact: true }).click()
  await expect(diagram).toHaveAttribute('data-layout', 'mind')
  expect(route()).toEqual(original)
  await expect(diagram.locator('.mind-plane')).toHaveCSS('transform', 'matrix(1.15, 0, 0, 1.15, 0, 0)')
  await expect(diagram.locator('[data-task="4"]')).toHaveAttribute('aria-selected', 'true')
})

test('keeps the board scope separate and locates a card in its original project', async ({ app, page }, info) => {
  await openMind(page, app, '?project=1&branch=2&task=3')
  const navigation = await openWorkspace(page)
  const boardButton = navigation.getByRole('button', { name: '看板', exact: true })
  const diagramButton = navigation.getByRole('button', { name: '任务导图', exact: true })
  const diagram = page.getByTestId('mind-scroll')
  await boardButton.click()
  const board = page.getByRole('region', { name: '任务看板' })
  await expect(board).toBeVisible()
  await expect(page.getByRole('complementary', { name: '任务详情' })).toHaveCount(0)
  await navigation.getByRole('button', { name: /GoMusic/ }).click()
  const card = board.getByTestId('board-card').filter({ hasText: '大歌单导入回归' })
  await card.click()
  await expect(page.getByRole('complementary', { name: '任务详情' })).toBeVisible()
  await reloadPage(page)
  await expect(card).toHaveAttribute('aria-pressed', 'true')
  await diagramButton.click()
  await expect(diagram.locator('[data-task="3"]')).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL(/branch=2.*project=1/)
  await boardButton.click()
  const detail = page.getByRole('complementary', { name: '任务详情' })
  await expect(detail.getByRole('heading', { name: '大歌单导入回归' })).toBeVisible()
  await expect(detail).toHaveCSS('opacity', '1')
  await artifact(info, 'board-locate-in-diagram.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  await detail.getByRole('button', { name: '在导图中定位' }).click()
  await expect(diagram).toHaveAttribute('data-layout', 'mind')
  await expect(diagram.locator('[data-task="6"]')).toBeFocused()
  expect(new URL(page.url()).searchParams.get('project')).toBe('2')
  expect(new URL(page.url()).searchParams.has('branch')).toBe(false)
})

test.describe('first plan', () => {
  test.use({ demo: false })

  test('hands a new project to the canvas for its first plan or task', async ({ app, page, request }, info) => {
    await gotoPage(page, app + '/?view=mind')
    await expect(page.getByRole('heading', { name: '还没有任务', exact: true })).toBeVisible()
    await createProject(page, '家庭出游')

    const diagram = page.getByTestId('mind-scroll')
    const starter = diagram.getByRole('button', { name: '添加首个任务', exact: true })
    const read = () => requestJSON<Snapshot>(request, app, '/api/workspace')
    await expect(page).toHaveURL(/view=mind&project=/)
    const empty = await read()
    await artifact(info, 'first-project-canvas.png', await page.screenshot({ scale: 'css' }), 'image/png')
    await expect(diagram).toBeFocused()
    await expect(starter).toBeVisible()
    await expect(diagram.getByText('0 / 0 完成', { exact: true })).toHaveCount(0)
    expect(empty.projects).toMatchObject([{ name: '家庭出游' }])
    expect(empty.tasks).toEqual([])
    expect(await enablesPasteCommand(diagram)).toBe(true)
    expect(await pasteText(page.locator(':focus'), weekendPlan)).toBe(false)

    const pasted = diagram.getByRole('treeitem', { name: '周末出游', exact: true })
    await expect(pasted).toBeFocused()
    await expect(starter).toHaveCount(0)
    const projectId = empty.projects[0].id
    const { projects, tasks: [outing, ticket] } = await read()
    expect(projects).toEqual(empty.projects)
    expect(outing).toMatchObject({ projectId, parentId: 0, title: '周末出游' })
    expect(ticket).toMatchObject({ projectId, parentId: outing.id, title: '预订车票' })

    await page.keyboard.press(mod + '+z')
    await expect(diagram).toBeFocused()
    await expect(starter).toBeVisible()
    const title = diagram.getByLabel('主题标题', { exact: true })
    await page.keyboard.press('Enter')
    await expect(title).toBeFocused()
    await title.press('Escape')
    await expect(starter).toBeVisible()
    await starter.click()
    await expect(title).toBeFocused()
    await title.fill('确认周末路线')
    await title.press('Enter')
    await expect(diagram.getByRole('treeitem', { name: '确认周末路线', exact: true })).toBeFocused()
    await expect(starter).toHaveCount(0)
    expect(await read()).toMatchObject({ projects, tasks: [{ projectId, parentId: 0, title: '确认周末路线' }] })
  })

  test('focuses the first-task action on a new project board and restores it after undo', async ({ app, page, request }) => {
    await gotoPage(page, app + '/?view=board')
    await expect(page.getByRole('heading', { name: '还没有任务', exact: true })).toBeVisible()
    await createProject(page, '搬家')
    await expect(page).toHaveURL(/view=board&project=/)
    const begin = page.locator('.empty-view').getByRole('button', { name: '新建任务', exact: true })
    await expect(begin).toBeFocused()
    await begin.press('Enter')
    const editor = page.getByRole('dialog', { name: '新建任务', exact: true })
    await expect(editor.getByRole('combobox', { name: '项目', exact: true }).locator('option:checked')).toHaveText('搬家')
    const input = editor.getByLabel('任务标题（每行一项）')
    await expect(input).toBeFocused()
    await input.press('Escape')
    await expect(begin).toBeFocused()
    await begin.press('Enter')
    await input.fill('预约搬家公司')
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const boardScript = /\/assets\/TaskBoard-[^/]+\.js$/
    await page.route(boardScript, async route => { await gate; await route.continue() }, { times: 1 })
    const loadingBoard = page.waitForRequest(boardScript)
    try {
      await input.press(mod + '+Enter')
      await loadingBoard
      await expect(editor).toHaveCount(0)
    } finally { release() }
    const task = page.locator('.board-card').filter({ hasText: '预约搬家公司' })
    await expect(task).toBeFocused()
    await page.keyboard.press(mod + '+z')
    await expect(begin).toBeFocused()
    const workspace = await requestJSON<Snapshot>(request, app, '/api/workspace')
    expect(workspace.projects).toMatchObject([{ name: '搬家' }])
    expect(workspace.tasks).toEqual([])
  })

  test('keeps search focus if the user moves on while a new project refreshes', async ({ app, page, request }) => {
    await gotoPage(page, app + '/?view=mind')
    await expect(page.getByRole('heading', { name: '还没有任务', exact: true })).toBeVisible()
    // The project save jumps a revision the page has not seen yet.
    await requestJSON<Snapshot>(request, app, '/api/projects', { name: '另一个窗口的项目', color: 'blue' })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const workspace = (url: URL) => url.pathname === '/api/workspace'
    await page.route(workspace, async route => { await gate; await route.continue() }, { times: 1 })
    const refreshing = page.waitForRequest(req => workspace(new URL(req.url())))
    const search = page.getByRole('searchbox', { name: '搜索任务', exact: true })
    try {
      await createProject(page, '待整理计划')
      await refreshing
      await page.getByRole('button', { name: '打开任务搜索', exact: true }).click()
      await expect(search).toBeFocused()
    } finally { release() }
    await expect(page.getByRole('status').filter({ hasText: '项目已创建' })).toBeVisible()
    await expect(page.getByRole('button', { name: '待整理计划 0', exact: true })).toBeVisible()
    await expect(page).not.toHaveURL(/project=/)
    await expect(search).toBeFocused()
  })

  test('pastes an indented checklist into the empty workspace and redoes it as one plan', async ({ app, page, request }, info) => {
    await gotoPage(page, app + '/?view=mind')
    await expect(page.getByRole('heading', { name: '还没有任务', exact: true })).toBeVisible()
    const workspace = () => requestJSON<Snapshot>(request, app, '/api/workspace')
    const checklist = '- [ ] 周末出游\n  - [x] 预订车票\n  - [ ] 收拾行李\n    - [ ] 带充电线'
    await page.locator('.empty-view').getByRole('button', { name: '新建任务' }).click()
    const form = page.getByRole('dialog', { name: '新建任务' })
    const title = form.getByLabel('任务标题（每行一项）')
    await expect(title).toBeFocused()
    expect(await enablesPasteCommand(title)).toBe(false)
    expect(await pasteText(title, checklist), 'ordinary paste stays in the text field').toBe(true)
    await page.keyboard.press('Escape')
    await expect(form).toHaveCount(0)
    expect(await workspace()).toMatchObject({ revision: 0, projects: [], tasks: [] })

    const body = page.locator('body')
    expect(await enablesPasteCommand(body)).toBe(true)
    expect(await pasteText(body, checklist)).toBe(false)
    const root = page.getByRole('treeitem', { name: '周末出游', exact: true })
    await expect(root).toBeFocused()
    await expect(page.getByRole('treeitem', { name: '预订车票', exact: true })).toHaveAttribute('data-state', 'done')
    const saved = await workspace()
    expect(saved.revision).toBe(1)
    expect(saved.projects).toMatchObject([{ name: '收集箱' }])
    const projectId = saved.projects[0].id
    const [trip, ticket, luggage, cable] = saved.tasks
    expect(saved.tasks).toMatchObject([
      { projectId, parentId: 0, title: '周末出游' },
      { projectId, parentId: trip.id, title: '预订车票', status: 'done' },
      { projectId, parentId: trip.id, title: '收拾行李' },
      { projectId, parentId: luggage.id, title: '带充电线' },
    ])
    await artifact(info, 'first-paste-canvas.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
    await page.getByRole('button', { name: '撤销', exact: true }).click()
    await expect(root).toHaveCount(0)
    expect(await workspace()).toMatchObject({ revision: 2, projects: saved.projects, tasks: [] })
    await page.getByRole('button', { name: '重做', exact: true }).click()
    await expect(root).toBeFocused()
    const restored = await workspace()
    expect(restored.revision).toBe(3)
    expect(restored.tasks.map(({ id, parentId, status }) => ({ id, parentId, status }))).toEqual(
      [trip, ticket, luggage, cable].map(({ id, parentId, status }) => ({ id, parentId, status })),
    )
  })

  test('recovers a first paste from the overview after reload without creating a second inbox', async ({ app, page, request, diagnostics }, info) => {
    await gotoPage(page, app + '/?view=map')
    await expect(page.getByRole('heading', { name: '还没有任务', exact: true })).toBeVisible()
    const plan = JSON.stringify({ format: 'weave-plan', version: 1, items: [
      { key: 'move', title: '搬家准备', notes: '核对搬运日期' },
      { key: 'pack', title: '封装行李', parent: 'move' },
      { key: 'check', title: '确认交接', parent: 'move', dependsOnKeys: ['pack'] },
    ] })
    const url = app + '/api/plans'
    const attempts: { requestId: string; inbox: boolean; projectId: number; replayed: boolean }[] = []
    diagnostics.expected(url, 502, 2)
    await page.route(url, async route => {
      const { requestId, inbox, projectId } = route.request().postDataJSON()
      const response = await route.fetch()
      expect(response.ok()).toBe(true)
      const result = await response.json() as Change
      attempts.push({ requestId, inbox, projectId, replayed: !!result.replayed })
      if (attempts.length <= 2) await route.fulfill({ status: 502, json: { error: '无法确认粘贴结果' } })
      else await route.fulfill({ response })
    })
    expect(await pasteText(page.locator('body'), plan)).toBe(false)
    await expect(page.getByRole('alert')).toContainText('再次粘贴相同内容')
    const saved = await requestJSON<Snapshot>(request, app, '/api/workspace')
    expect(saved.projects).toMatchObject([{ name: '收集箱' }])
    const [move, pack] = saved.tasks
    expect(saved.tasks).toMatchObject([
      { title: '搬家准备', parentId: 0 },
      { title: '封装行李', parentId: move.id },
      { title: '确认交接', parentId: move.id, dependsOn: [pack.id] },
    ])

    await reloadPage(page)
    const diagram = page.getByTestId('mind-scroll')
    await expect(diagram).toHaveAttribute('data-ready', 'true')
    await diagram.focus()
    expect(await enablesPasteCommand(diagram)).toBe(true)
    expect(await pasteText(diagram, plan)).toBe(false)
    await expect(page.getByRole('treeitem', { name: '搬家准备', exact: true })).toBeFocused()
    await expect(page.getByRole('status').filter({ hasText: '已核对上次粘贴' })).toBeVisible()
    const recovered = await requestJSON<Snapshot>(request, app, '/api/workspace')
    expect(recovered).toEqual(saved)
    const { requestId } = attempts[0]
    expect(attempts).toEqual([false, true, true].map(replayed => ({ requestId, inbox: true, projectId: 0, replayed })))
    await artifact(info, 'first-paste-receipts.json', JSON.stringify({
      attempts, project: saved.projects[0].id, tasks: recovered.tasks.map(task => task.id),
    }, null, 2), 'application/json')
  })
})

test('only the parent is written when a whole branch completes and reopening restores each child', async ({ app, page, request }) => {
  const { tasks: [parent] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: 1, status: 'doing', titles: ['交付验收'],
  })
  const { tasks: [child] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: 1, parentId: parent.id, status: 'review', titles: ['走查设计'],
  })
  const { tasks: [leaf] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: 1, parentId: child.id, status: 'waiting', titles: ['等待确认'],
  })
  await openMind(page, app, '?project=1')
  const card = (id: number) => page.locator(`.mind-node[data-task="${id}"]`)
  await changeCardStatus(page, card(parent.id), '已完成')
  for (const id of [parent.id, child.id, leaf.id]) await expect(card(id)).toHaveAttribute('data-state', 'done')
  expect((await requestJSON<Snapshot>(request, app, '/api/workspace')).tasks
    .filter(task => task.id === child.id || task.id === leaf.id)).toEqual([child, leaf])
  const nav = await openWorkspace(page)
  await nav.getByRole('button', { name: '看板', exact: true }).click()
  const completed = page.getByRole('region', { name: '已完成', exact: true })
  const boardChild = completed.locator(`[data-task="${child.id}"]`)
  await expect(boardChild).toBeVisible()
  await expect(boardChild).toHaveAttribute('draggable', 'false')
  await nav.getByRole('button', { name: '任务导图', exact: true }).click()
  await changeCardStatus(page, card(parent.id), '待开始')
  await expect(card(child.id)).toHaveAttribute('data-state', 'review')
  await expect(card(leaf.id)).toHaveAttribute('data-state', 'waiting')
})

test('parks a completed subtree beside its parent in branch focus and reveals it with one action', async ({ app, page, request }, info) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const { tasks: [parent] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: 1, status: 'todo', titles: ['单分支调度'],
  })
  const { tasks: [child, unfinished] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: 1, parentId: parent.id, status: 'todo', titles: ['提交样例', '验证服务'],
  })
  const { tasks: [leaf] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: 1, parentId: child.id, status: 'doing', titles: ['整理界面'],
  })
  await openMind(page, app, '?branch=' + parent.id)
  await page.evaluate(() => {
    const view = document.querySelector('.mind-scroll')!
    const observer = new MutationObserver(() => {
      if (view.querySelector('.completion-sparks')) view.setAttribute('data-tested-burst', 'true')
    })
    observer.observe(view, { subtree: true, childList: true })
  })
  const view = page.getByTestId('mind-scroll')
  await changeCardStatus(page, view.locator(`[data-task="${child.id}"]`), '已完成')
  const group = view.getByRole('treeitem', { name: '展开 2 项已完成' })
  await expect(group).toBeFocused()
  await expect(view).toHaveAttribute('data-tested-burst', 'true')
  await expect(view.locator(`[data-task="${unfinished.id}"]`)).toBeVisible()
  await expect(view.locator(`[data-task="${child.id}"]`)).toHaveCount(0)
  await expect(view).toHaveAttribute('data-moving', 'false')
  await expect(view.locator('.mind-ghost')).toHaveCount(0)
  await expect(view.locator('.completion-sparks')).toHaveCount(0)
  await expect(view.locator('.completed-collect')).toHaveCount(0)
  await expect(view.getByText('子主题 2', { exact: true })).toHaveCount(0)
  await artifact(info, 'parked-completions.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
  await group.click()
  await expect(view.locator(`[data-task="${child.id}"]`)).toBeFocused()
  await expect(view.locator(`[data-task="${leaf.id}"]`)).toHaveAttribute('data-state', 'done')
  const collect = view.locator('.completed-collect')
  await expect(collect).toHaveCount(1)
  await expect(collect).toHaveAccessibleName('收起同级 2 项已完成')
  await collect.click()
  await expect(group).toBeFocused()
})

test('copies selectable branch formats and pastes a plan in one undoable write', async ({ app, page, request }, info) => {
  await page.addInitScript(() => {
    let copied = ''
    Object.defineProperty(navigator, 'clipboard', { value: {
      async write(items: ClipboardItem[]) { copied = await (await items[0].getType('text/plain')).text() },
      async readText() { return copied },
    } })
  })
  await openMind(page, app, '?project=1')
  const card = page.locator('.mind-node[data-task="2"]')
  const destination = page.locator('.mind-node[data-task="1"]')
  await destination.click()
  await expect(destination).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: '折叠 实现浏览器翻译入口', exact: true }).click()
  await expect(card).toHaveAttribute('aria-expanded', 'false')
  await expect(card).toBeFocused()
  await card.press('ControlOrMeta+c')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('  - [ ] 截图复评与验收')
  await expect(card).toHaveAttribute('aria-selected', 'true')
  await expect(destination).toHaveAttribute('aria-selected', 'false')
  await artifact(info, 'folded-copy-selection.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  await destination.click()
  await page.getByRole('button', { name: '展开 实现浏览器翻译入口', exact: true }).click()
  await expect(card).toHaveAttribute('aria-expanded', 'true')
  await expect(card).toBeFocused()
  await expect(card).toHaveAttribute('aria-selected', 'true')
  await card.click({ button: 'right' })
  await page.getByRole('button', { name: '复制 Weave JSON' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('"format": "weave-plan"')
  const before = await requestJSON<Snapshot>(request, app, '/api/workspace')
  await destination.click()
  await destination.evaluate(async card => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', await navigator.clipboard.readText())
    card.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  })
  await expect(page.getByRole('status').filter({ hasText: '已粘贴 3 项任务' })).toBeVisible()
  const after = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(after.revision).toBe(before.revision + 1)
  const pasted = after.tasks.filter(task => !before.tasks.some(earlier => earlier.id === task.id))
  expect(pasted).toHaveLength(3)
  const root = pasted.find(task => task.parentId === 1)!
  expect(root.title).toBe('实现浏览器翻译入口')
  expect(pasted.filter(task => task.parentId === root.id)).toHaveLength(2)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect.poll(async () => (await requestJSON<Snapshot>(request, app, '/api/workspace')).tasks.length)
    .toBe(before.tasks.length)
  await page.getByRole('button', { name: '重做', exact: true }).click()
  const ids = new Set(pasted.map(task => task.id))
  await expect.poll(async () => {
    const { tasks } = await requestJSON<Snapshot>(request, app, '/api/workspace')
    return tasks.filter(task => ids.has(task.id)).map(({ id, parentId, title, status, dependsOn }) => (
      { id, parentId, title, status, dependsOn }
    ))
  }).toEqual(pasted.map(({ id, parentId, title, status, dependsOn }) => ({ id, parentId, title, status, dependsOn })))
})

test('recovers a pasted branch after both replies are lost and the page reloads', async ({ app, page, request, diagnostics }, info) => {
  const attempts: { requestId: string; replayed: boolean; ids: number[] }[] = []
  diagnostics.expected(app + '/api/plans', 502, 2)
  await page.route('**/api/plans', async route => {
    const { requestId } = route.request().postDataJSON()
    const response = await route.fetch()
    const change: Change = await response.json()
    attempts.push({ requestId, replayed: !!change.replayed, ids: change.tasks?.map(task => task.id) ?? [] })
    if (attempts.length <= 2) await route.fulfill({ status: 502, json: { error: '无法确认粘贴结果' } })
    else await route.fulfill({ response })
  })
  await openMind(page, app, '?project=1&task=2')
  const destination = page.locator('.mind-node[data-task="2"]')
  const readPlan = async () => (await requestJSON<Snapshot>(request, app, '/api/workspace')).tasks
    .filter(task => task.title === '周末出游' || task.title === '预订车票')

  await destination.click()
  expect(await enablesPasteCommand(destination)).toBe(true)
  await pasteText(destination, weekendPlan)
  const failure = page.getByRole('alert')
  await expect(failure).toContainText('再次粘贴相同内容')
  const checkpoint = await page.evaluate(() => Object.entries(sessionStorage).find(([key]) => key.startsWith('weave.clipboard-paste.v1.')))
  expect(checkpoint).toEqual([expect.stringMatching(/^weave\.clipboard-paste\.v1\.[a-f0-9]{64}$/), attempts[0].requestId])
  const original = await readPlan()
  expect(original).toHaveLength(2)
  expect(original.find(task => task.title === '周末出游')?.parentId).toBe(2)

  await reloadPage(page)
  await destination.click()
  await pasteText(destination, weekendPlan)
  const toast = page.locator('.toast-body').filter({ hasText: '粘贴' })
  await expect(toast).toBeVisible()
  const recovered = await readPlan()
  await artifact(info, 'paste-receipts.json', JSON.stringify({
    attempts, original: original.map(task => task.id), recovered: recovered.map(task => task.id),
  }, null, 2), 'application/json')
  expect(recovered).toEqual(original)
  expect(attempts).toEqual([
    { ...attempts[0], replayed: false, ids: original.map(task => task.id) },
    { ...attempts[0], replayed: true, ids: original.map(task => task.id) },
    { ...attempts[0], replayed: true, ids: original.map(task => task.id) },
  ])
  await expect(toast).toContainText('已核对上次粘贴')
  expect(await page.evaluate(key => sessionStorage.getItem(key), checkpoint![0])).toBeNull()
  const undo = toast.getByRole('button', { name: '撤销', exact: true })
  await expect(undo).toBeVisible()
  await artifact(info, 'recovered-paste.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
  await undo.click()
  await expect.poll(readPlan).toEqual([])

  await destination.click()
  await pasteText(destination, weekendPlan)
  await expect(toast).toContainText('已粘贴 2 项任务')
  expect(attempts[3].requestId).not.toBe(attempts[0].requestId)
  expect(attempts[3].replayed).toBe(false)
  expect(await readPlan()).toHaveLength(2)
})

test('recovering a paste edited elsewhere offers no undo for the edited branch', async ({ app, page, request, diagnostics }) => {
  let replies = 0
  diagnostics.expected(app + '/api/plans', 502, 2)
  await page.route('**/api/plans', async route => {
    const response = await route.fetch()
    if (++replies <= 2) await route.fulfill({ status: 502, json: { error: '无法确认粘贴结果' } })
    else await route.fulfill({ response })
  })
  await openMind(page, app, '?project=1&task=2')
  const destination = page.locator('.mind-node[data-task="2"]')
  await destination.click()
  await pasteText(destination, weekendPlan)
  await expect(page.getByRole('alert')).toContainText('再次粘贴相同内容')

  const { tasks } = await requestJSON<Snapshot>(request, app, '/api/workspace')
  const created = tasks.find(task => task.title === '周末出游')!
  const rename = await request.patch(app + '/api/tasks/' + created.id + '/title', {
    headers: { Origin: app }, data: { title: '周末去海边', version: created.version },
  })
  expect(rename.ok()).toBe(true)

  await pasteText(destination, weekendPlan)
  const toast = page.locator('.toast-body').filter({ hasText: '已核对上次粘贴' })
  await expect(toast).toBeVisible()
  await expect(toast.getByRole('button', { name: '撤销', exact: true })).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.locator(`.mind-node[data-task="${created.id}"]`)).toContainText('周末去海边')
  const restored = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(restored.tasks.filter(task => task.title.startsWith('周末'))).toEqual([
    { ...created, version: created.version + 1, title: '周末去海边' },
  ])
})

test('a late paste reply leaves the current project and card focused', async ({ app, page, request }, info) => {
  const received = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route('**/api/plans', async route => {
    const response = await route.fetch()
    received.resolve()
    await release.promise
    await route.fulfill({ response })
  })
  await openMind(page, app, '?project=1&task=2')
  const destination = page.locator('.mind-node[data-task="2"]')
  await destination.click()
  try {
    await pasteText(destination, weekendPlan)
    await received.promise
    const nav = await openWorkspace(page)
    await nav.getByRole('button', { name: /GoMusic/ }).click()
    const current = page.locator('.mind-node[data-task="5"]')
    await current.click()
    await expect(current).toBeFocused()
    const location = page.url()
    release.resolve()
    await expect(page.getByRole('status').filter({ hasText: '已粘贴 2 项任务' })).toBeVisible()
    const { tasks } = await requestJSON<Snapshot>(request, app, '/api/workspace')
    const branch = tasks.find(task => task.title === '周末出游')
    await artifact(info, 'paste-navigation.json', JSON.stringify({ location, after: page.url(), branch }, null, 2), 'application/json')
    expect(branch).toMatchObject({ projectId: 1, parentId: 2 })
    await expect(page).toHaveURL(location)
    await expect(current).toBeFocused()
  } finally {
    release.resolve()
  }
})
