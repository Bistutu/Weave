import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import type { Change, Snapshot, Task } from '../web/src/model'
import { artifact, goBackPage, gotoPage, reloadPage, newCoveredPage, addTaskField, openOptions, expect, inspectSelected, mapCards, openMap, openMind, openTopicActions, openWorkspace, requestJSON, test } from './fixture'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

function watchProjectPublication(page: Page) {
  return page.evaluateHandle(() => {
    let revision = 0
    const channel = new BroadcastChannel('parallel-workspace')
    channel.onmessage = ({ data }) => {
      if (data?.changes?.some((change: { projects?: unknown[] }) => change.projects?.length)) revision = data.revision
    }
    return { revision: () => revision, close: () => channel.close() }
  })
}

async function projectEditor(page: Page, id: number) {
  await page.locator(`[data-mind-key="p${id}"]`).click()
  await openTopicActions(page)
  await page.getByRole('menuitem', { name: '编辑当前项目' }).click()
  const editor = page.getByRole('dialog', { name: '编辑项目' })
  await expect(editor.getByLabel('项目名称')).toBeFocused()
  return editor
}

test.describe('empty workspace', () => {
  test.use({ demo: false })

  test('captures the first task from the empty workspace and undoes and redoes it', async ({ app, page, request }, info) => {
    await gotoPage(page, app + '/?view=mind')
    const toolbar = page.getByRole('group', { name: '工作区工具' })
    await expect(toolbar.getByRole('button', { name: '新建任务', exact: true })).toBeEnabled()
    await page.keyboard.press(mod + '+n')
    const form = page.getByRole('dialog', { name: '新建任务' })
    const title = form.getByLabel('任务标题（每行一项）')
    await expect(title).toBeFocused()
    await expect(form.getByLabel('项目').locator('option:checked')).toHaveText('收集箱')
    await expect(title).toHaveAttribute('placeholder', '例如 买电池')
    await expect(form.getByRole('button', { name: '创建任务' })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(form).toHaveCount(0)
    const cancelled = await requestJSON<Snapshot>(request, app, '/api/workspace')
    expect(cancelled).toMatchObject({ revision: 0, projects: [], tasks: [] })

    await page.locator('.empty-view').getByRole('button', { name: '新建任务', exact: true }).click()
    await expect(title).toBeFocused()
    await artifact(info, 'first-task-form.png', await page.screenshot({ animations: 'disabled', caret: 'hide' }), 'image/png')
    await title.fill('买电池')
    await title.press(mod + '+Enter')
    const card = page.getByRole('treeitem', { name: '买电池', exact: true })
    await expect(card).toBeFocused()
    const saved = await requestJSON<Snapshot>(request, app, '/api/workspace')
    expect(saved.revision).toBe(1)
    expect(saved.projects).toMatchObject([{ name: '收集箱' }])
    expect(saved.tasks).toMatchObject([{ projectId: saved.projects[0].id, parentId: 0, title: '买电池', status: 'todo' }])
    await artifact(info, 'first-task-canvas.png', await page.screenshot({ animations: 'disabled' }), 'image/png')

    await page.getByRole('button', { name: '撤销', exact: true }).click()
    await expect(card).toHaveCount(0)
    const undone = await requestJSON<Snapshot>(request, app, '/api/workspace')
    expect(undone).toMatchObject({ revision: 2, projects: saved.projects, tasks: [] })
    await page.getByRole('button', { name: '重做', exact: true }).click()
    await expect(card).toBeFocused()
    const restored = await requestJSON<Snapshot>(request, app, '/api/workspace')
    expect(restored).toMatchObject({ revision: 3, projects: saved.projects,
      tasks: [{ ...saved.tasks[0], version: saved.tasks[0].version + 2 }] })
  })

  test('recovers a collection capture if the first response is lost', async ({ app, page, request, diagnostics }) => {
    const change = await requestJSON<Required<Pick<Change, 'projects'>>>(request, app, '/api/projects', {
      name: '周末出游', color: 'green',
    })
    await openMind(page, app, '?project=' + change.projects[0].id)
    const toolbar = page.getByRole('group', { name: '工作区工具' })
    await toolbar.getByRole('button', { name: '新建任务', exact: true }).click()
    const form = page.getByRole('dialog', { name: '新建任务' })
    const destination = form.getByLabel('项目')
    await expect(destination).toHaveValue(String(change.projects[0].id))
    const title = form.getByLabel('任务标题（每行一项）')
    await expect(title).not.toHaveAttribute('placeholder')
    await destination.selectOption({ label: '收集箱' })
    await expect(title).toHaveAttribute('placeholder', '例如 买电池')
    await title.fill('换门锁电池')
    const url = app + '/api/tasks'
    diagnostics.expected(url, 502)
    let original: Change | undefined
    let sent: unknown
    await page.route(url, async route => {
      sent = route.request().postDataJSON()
      const receipt = await route.fetch()
      expect(receipt.status()).toBe(201)
      original = await receipt.json() as Change
      await route.fulfill({ status: 502, json: { error: '提交结果未收到' } })
    }, { times: 1 })
    await form.getByRole('button', { name: '创建任务' }).click()
    await expect(form.getByRole('alert')).toHaveText('提交结果未收到')
    expect(original?.projects).toMatchObject([{ name: '收集箱' }])
    expect(sent).toMatchObject({ projectId: 0, parentId: 0, inbox: true })

    await reloadPage(page)
    await toolbar.getByRole('button', { name: '新建任务', exact: true }).click()
    await expect(title).toHaveValue('换门锁电池')
    await expect(title).toBeDisabled()
    await expect(destination.locator('option').filter({ hasText: '收集箱' })).toHaveCount(1)
    await expect(destination.locator('option:checked')).toHaveText('收集箱')
    const receipt = page.waitForResponse(response => response.url() === url && response.request().method() === 'POST')
    await form.getByRole('button', { name: '核对并重试', exact: true }).click()
    const replay = await receipt
    expect(replay.status()).toBe(200)
    expect(replay.request().postDataJSON()).toEqual(sent)
    const card = page.getByRole('treeitem', { name: '换门锁电池', exact: true })
    await expect(card).toBeFocused()
    const saved = await requestJSON<Snapshot>(request, app, '/api/workspace')
    expect(saved.projects).toEqual([change.projects[0], original!.projects![0]])
    expect(saved.tasks).toEqual(original!.tasks)
    expect(saved.revision).toBe(original!.revision)
  })

  test('captures a loose task from the overview and moves it into a plan', async ({ app, page, request }, info) => {
    const { projects: [work] } = await requestJSON<Required<Pick<Change, 'projects'>>>(request, app, '/api/projects', {
      name: '发布计划', color: 'violet',
    })
    const { projects: [move] } = await requestJSON<Required<Pick<Change, 'projects'>>>(request, app, '/api/projects', {
      name: '搬家计划', color: 'amber',
    })
    const { tasks: [parent] } = await requestJSON<Required<Pick<Change, 'tasks'>>>(request, app, '/api/tasks', {
      projectId: move.id, status: 'todo', titles: ['钥匙交接'],
    })
    await openMind(page, app)
    const form = page.getByRole('dialog', { name: '新建任务' })
    const location = form.getByLabel('项目')
    const title = '配一把备用钥匙'
    const notes = '留一把给家人。'
    await page.keyboard.press(mod + '+n')
    await expect(location.locator('option:checked')).toHaveText('收集箱')
    await page.keyboard.press('Escape')
    await expect(form).toHaveCount(0)

    const plan = page.locator('[data-mind-key="p' + move.id + '"]')
    await plan.click()
    await expect(plan).toBeFocused()
    await page.keyboard.press(mod + '+n')
    await expect(location.locator('option:checked')).toHaveText(move.name)
    await page.keyboard.press('Escape')
    await expect(form).toHaveCount(0)

    const canvas = page.getByTestId('mind-scroll')
    const bounds = (await canvas.boundingBox())!
    await canvas.click({ position: { x: 12, y: bounds.height - 24 } })
    await expect(canvas).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(location.locator('option:checked')).toHaveText('收集箱')
    await form.getByLabel('任务标题（每行一项）').fill(title)
    await addTaskField(form, '备注')
    await form.getByLabel('备注', { exact: true }).fill(notes)
    await form.getByRole('button', { name: '创建任务', exact: true }).click()
    const card = page.getByRole('treeitem', { name: title, exact: true })
    await expect(card).toBeFocused()
    await expect(card).toHaveAttribute('aria-level', '3')
    const id = await card.getAttribute('data-task')
    const read = () => requestJSON<Task>(request, app, '/api/tasks/' + id)
    const captured = await read()
    const workspace = await requestJSON<Snapshot>(request, app, '/api/workspace')
    const inbox = workspace.projects.find(project => project.name === '收集箱')!
    expect(workspace.tasks.some(task => task.projectId === work.id)).toBe(false)
    expect(captured).toMatchObject({ projectId: inbox.id, parentId: 0, title, notes })

    await card.dragTo(page.locator('[data-task="' + parent.id + '"]'))
    await expect(card).toHaveAttribute('aria-level', '4')
    await expect(card).toBeFocused()
    expect(await read()).toMatchObject({ projectId: move.id, parentId: parent.id, title, notes })
    await page.getByRole('button', { name: '撤销', exact: true }).click()
    await expect(card).toHaveAttribute('aria-level', '3')
    await expect(card).toBeFocused()
    expect(await read()).toMatchObject({ projectId: inbox.id, parentId: 0, position: captured.position, title, notes })
    await page.getByRole('button', { name: '重做', exact: true }).click()
    await expect(card).toHaveAttribute('aria-level', '4')
    await expect(card).toBeFocused()
    await reloadPage(page)
    await expect(card).toHaveAttribute('aria-level', '4')
    await expect(card).toHaveAttribute('aria-selected', 'true')
    expect(await read()).toMatchObject({ projectId: move.id, parentId: parent.id, title, notes })
    await inspectSelected(page)
    await expect(page.getByRole('complementary', { name: '任务详情' }).getByText(notes, { exact: true })).toBeVisible()
    await artifact(info, 'inbox-to-moving-plan.png', await page.screenshot({ animations: 'disabled', caret: 'hide' }), 'image/png')
  })

  test('creates a personal project, captures a batch, edits notes and exports persisted data', async ({ app, page }, info) => {
    await gotoPage(page, app + '/?view=map')
    await expect(page.getByRole('heading', { name: '还没有任务', exact: true })).toBeVisible()
    await (await openWorkspace(page)).getByRole('button', { name: '新建项目', exact: true }).click()
    const name = page.getByLabel('项目名称')
    await expect(name).toBeFocused()
    await expect(name).toHaveAttribute('placeholder', '例如 周末出游、发布计划')
    if (process.env.PARALLEL_EVIDENCE) {
      const editor = page.getByRole('dialog', { name: '新建项目' })
      await artifact(info, 'create-project.png', await editor.screenshot({ animations: 'disabled', caret: 'hide' }), 'image/png')
    }
    await name.fill('周末出游')
    await page.getByRole('button', { name: '蓝色', exact: true }).click()
    await page.getByRole('button', { name: '创建项目', exact: true }).click()
    await expect(page.getByRole('treeitem', { name: /周末出游/ })).toBeVisible()

    await page.getByRole('group', { name: '工作区工具' }).getByRole('button', { name: '新建任务' }).click()
    await page.getByLabel('任务标题（每行一项）').fill('确认路线\n\n   订好住宿 \n收拾行李')
    await page.getByLabel('负责人', { exact: true }).fill('我')
    await page.getByRole('button', { name: '批量创建', exact: true }).click()
    await expect(mapCards(page)).toHaveCount(3)
    await inspectSelected(page)
    await expect(page.getByRole('heading', { name: '确认路线' })).toBeVisible()
    await page.getByRole('button', { name: '编辑任务', exact: true }).click()
    const editor = page.getByRole('dialog', { name: '编辑任务' })
    await addTaskField(editor, '备注')
    await page.getByLabel('备注', { exact: true }).fill('周六走湖边步道，周日留半天看展。')
    await addTaskField(editor, '来源链接')
    await page.getByLabel('来源链接').fill('https://example.com/trail')
    await page.getByRole('button', { name: '保存修改' }).click()
    await expect(page.getByRole('link', { name: 'example.com/trail' })).toHaveAttribute('href', 'https://example.com/trail')

    await reloadPage(page)
    await expect(mapCards(page)).toHaveCount(3)
    await inspectSelected(page)
    await expect(page.getByRole('complementary').getByText('周六走湖边步道，周日留半天看展。')).toBeVisible()
    await page.keyboard.press(mod + '+,')
    const settingsDialog = page.getByRole('dialog', { name: '设置' })
    await settingsDialog.getByRole('tab', { name: '数据' }).click()
    const download = page.waitForEvent('download')
    await settingsDialog.getByRole('link', { name: '导出数据' }).click()
    const path = await (await download).path()
    expect(path).not.toBeNull()
    const data = JSON.parse(await readFile(path!, 'utf8'))
    expect(data).toMatchObject({
      format: 2,
      projects: [{ name: '周末出游', color: 'blue' }],
      tasks: [
        { title: '确认路线', notes: '周六走湖边步道，周日留半天看展。', owner: '我' },
        { title: '订好住宿' }, { title: '收拾行李' },
      ],
    })
  })

  test('renames an empty project and confirms deletion', async ({ page, app }) => {
    await gotoPage(page, app + '/?view=mind')
    await expect(page.getByRole('heading', { name: '还没有任务', exact: true })).toBeVisible()
    await (await openWorkspace(page)).getByRole('button', { name: '新建项目', exact: true }).click()
    await page.getByLabel('项目名称').fill('收集箱')
    await page.getByRole('button', { name: '创建项目' }).click()
    await page.locator('[data-mind-key="p1"]').click()
    await openTopicActions(page)
    await page.getByRole('menuitem', { name: '编辑当前项目' }).click()
    await page.getByLabel('项目名称').fill('已整理的收集箱')
    await page.getByRole('button', { name: '保存项目' }).click()
    await expect(page.getByRole('treeitem', { name: /已整理的收集箱/ })).toBeVisible()
    await page.locator('[data-mind-key="p1"]').click()
    await openTopicActions(page)
    await page.getByRole('menuitem', { name: '编辑当前项目' }).click()
    await page.getByRole('button', { name: '删除项目', exact: true }).click()
    await expect(page.getByRole('button', { name: '移到回收站' })).toBeEnabled()
    await page.getByRole('button', { name: '返回编辑' }).click()
    await expect(page.getByLabel('项目名称')).toHaveValue('已整理的收集箱')
    await page.getByRole('button', { name: '删除项目', exact: true }).click()
    await page.getByRole('button', { name: '移到回收站' }).click()
    await expect(page.getByRole('heading', { name: '还没有任务', exact: true })).toBeVisible()
  })

  for (const when of ['before save', 'during conflict recovery'] as const) {
    test('keeps the draft visible after another window removes the project ' + when, async ({ app, page, request, diagnostics }) => {
      const { projects: [project] } = await requestJSON<Required<Pick<Change, 'projects'>>>(request, app, '/api/projects', {
        name: '临时项目', color: 'green',
      })
      await openMap(page, app, '?project=' + project.id)
      const editor = await projectEditor(page, project.id)
      const name = editor.getByLabel('项目名称')
      await name.fill('准备交接')
      const url = app + '/api/projects/' + project.id
      const save = editor.getByRole('button', { name: '保存项目', exact: true })
      let version = project.version
      if (when === 'during conflict recovery') {
        const changed = await request.put(url, { headers: { Origin: app }, data: { version, color: project.color, name: '另一窗口的项目' } })
        expect(changed.ok()).toBe(true)
        version++
        diagnostics.expected(url, 409)
        await save.click()
        await expect(editor.getByRole('alert')).toContainText('另一窗口更新')
      }
      expect((await request.delete(url, { headers: { Origin: app }, data: { version } })).ok()).toBe(true)
      if (when === 'before save') {
        diagnostics.expected(url, 404)
        await save.click()
      } else await editor.getByRole('button', { name: '保留我的修改', exact: true }).click()
      await expect(editor.getByRole('alert')).toHaveText('该项目已删除。')
      await expect(name).toHaveValue('准备交接')
      await expect(name).toHaveAttribute('readonly', '')
      await expect(save).toHaveCount(0)
      await editor.locator('footer').getByRole('button', { name: '关闭', exact: true }).click()
      await expect(page.getByRole('heading', { name: '还没有任务', exact: true })).toBeVisible()
      expect((await requestJSON<Snapshot>(request, app, '/api/workspace')).projects).toEqual([])
    })
  }

  test('refreshes the project when deletion meets a newly added task', async ({ app, page, request, diagnostics }) => {
    const { projects: [project] } = await requestJSON<Required<Pick<Change, 'projects'>>>(request, app, '/api/projects', {
      name: '临时项目', color: 'green',
    })
    await openMap(page, app, '?project=' + project.id)
    const editor = await projectEditor(page, project.id)
    await editor.getByLabel('项目名称').fill('现有任务')
    const remove = editor.getByRole('button', { name: '删除项目', exact: true })
    await remove.click()
    const confirm = page.getByRole('dialog', { name: '删除项目' })
    await expect(confirm.getByText('「临时项目」将移到回收站', { exact: false })).toBeVisible()
    await requestJSON(request, app, '/api/tasks', { projectId: project.id, titles: ['保留这张卡片'], status: 'todo' })
    diagnostics.expected(app + '/api/projects/' + project.id + '/trash', 409)
    await confirm.getByRole('button', { name: '移到回收站' }).click()
    await expect(editor.getByRole('alert')).toContainText('核对后再删除')
    await expect(remove).toBeDisabled()
    await expect(editor.getByLabel('项目名称')).toHaveValue('现有任务')
    await editor.getByRole('button', { name: '取消', exact: true }).click()
    await expect(mapCards(page).filter({ hasText: '保留这张卡片' })).toBeVisible()
  })
})

test('reorders projects and restores a populated project from the recycle bin', async ({ app, page, request }, info) => {
  const created = await requestJSON<Snapshot>(request, app, '/api/projects', { name: '出游清单', color: 'blue' })
  const project = created.projects[0]
  const { tasks: [root] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: project.id, status: 'doing', titles: ['住宿与路程'],
  })
  const { tasks: [child] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: project.id, parentId: root.id, dependsOn: [root.id], status: 'todo', titles: ['核对车次'],
  })
  await openMind(page, app)
  const navigation = await openWorkspace(page)
  const items = navigation.locator('.project-item')
  const names = () => items.locator('span[title]').evaluateAll(elements => elements.map(el => el.textContent))
  const entry = items.filter({ hasText: project.name })
  await entry.dragTo(items.first(), { targetPosition: { x: 56, y: 5 } })
  await expect.poll(names).toEqual(['出游清单', 'FluentRead', 'GoMusic', '搬进新家'])
  await entry.press('Alt+ArrowDown')
  await expect.poll(names).toEqual(['FluentRead', '出游清单', 'GoMusic', '搬进新家'])
  await reloadPage(page)
  await expect.poll(names).toEqual(['FluentRead', '出游清单', 'GoMusic', '搬进新家'])
  await entry.click()
  const editProject = page.getByRole('button', { name: '编辑项目 出游清单', exact: true })
  await expect(editProject).toBeVisible()
  await artifact(info, 'reordered-projects.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')

  await page.locator(`[data-task="${root.id}"]`).press('d')
  await expect(page.getByRole('status').filter({ hasText: '已标记完成' })).toBeVisible()
  await editProject.click()
  const edit = page.getByRole('dialog', { name: '编辑项目' })
  await edit.getByRole('button', { name: '删除项目', exact: true }).click()
  const confirm = page.getByRole('dialog', { name: '删除项目' })
  await expect(confirm.getByText('「出游清单」及其 2 项任务将移到回收站', { exact: false })).toBeVisible()
  await expect(confirm.getByRole('button', { name: '确认删除', exact: true })).toBeDisabled()
  await confirm.getByLabel('输入「删除」以确认').fill('删除')
  await confirm.getByRole('button', { name: '确认删除', exact: true }).click()
  await expect(entry).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: '项目已移到回收站' })).toBeVisible()
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeVisible()
  // Pressing Cmd/Ctrl+Z even while focused on another sidebar project restores the deleted project immediately.
  await items.filter({ hasText: 'FluentRead' }).click()
  await page.keyboard.press(mod + '+z')
  await expect(page.getByRole('status').filter({ hasText: '已恢复项目' })).toBeVisible()
  await expect.poll(names).toEqual(['FluentRead', '出游清单', 'GoMusic', '搬进新家'])
  await expect(page.locator(`[data-task="${child.id}"]`)).toBeVisible()
  // Redo moves the project back to the recycle bin so recovery from Settings Trash can also be verified.
  await page.keyboard.press(mod + '+Shift+z')
  await expect(entry).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: '项目已移到回收站' })).toBeVisible()
  await page.keyboard.press(mod + '+,')
  const settings = page.getByRole('dialog', { name: '设置' })
  await settings.getByRole('tab', { name: '回收站', exact: true }).click()
  const trash = settings.getByRole('tabpanel', { name: '回收站' })
  await expect(trash.getByText('2 项任务', { exact: false })).toBeVisible()
  await trash.getByRole('button', { name: '恢复 出游清单', exact: true }).click()
  await expect(trash.getByRole('status')).toHaveText('项目已恢复')
  await settings.getByRole('button', { name: '关闭', exact: true }).click()
  await expect.poll(names).toEqual(['FluentRead', '出游清单', 'GoMusic', '搬进新家'])
  await expect(page.locator(`[data-task="${child.id}"]`)).toBeVisible()
  expect(await requestJSON<Task>(request, app, '/api/tasks/' + child.id)).toMatchObject({
    id: child.id, parentId: root.id, dependsOn: [root.id],
  })
  const entryBox = (await entry.boundingBox())!
  await entry.click({ button: 'right' })
  const menu = page.getByRole('menu', { name: '项目操作 出游清单' })
  await expect(menu).toBeVisible()
  const menuBox = (await menu.boundingBox())!
  expect(Math.abs(menuBox.x - (entryBox.x + entryBox.width / 2))).toBeLessThan(32)
  expect(Math.abs(menuBox.y - (entryBox.y + entryBox.height / 2))).toBeLessThan(32)
  await expect(edit).toHaveCount(0)
  await menu.getByRole('menuitem', { name: '编辑项目' }).click()
  await expect(edit.getByLabel('项目名称')).toHaveValue('出游清单')
})

test('applies rapid project moves in order and keeps the keyboard on the moved project', async ({ app, page, request }, info) => {
  const { projects: [project] } = await requestJSON<Snapshot>(request, app, '/api/projects', { name: '出游清单', color: 'blue' })
  await openMind(page, app, '?project=' + project.id)
  const navigation = await openWorkspace(page)
  const items = navigation.locator('.project-item')
  const entry = items.filter({ hasText: project.name })
  const names = () => items.locator('span[title]').evaluateAll(elements => elements.map(el => el.textContent))
  const focusedProject = () => page.evaluate(() => document.activeElement
    ?.closest('.project-item')?.querySelector('span[title]')?.textContent ?? null)
  const orders: { before: number[]; order: number[] }[] = []
  const url = app + '/api/projects/order'
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(url, async route => {
    orders.push(route.request().postDataJSON())
    if (orders.length === 1) await held
    await route.continue()
  })
  const firstMove = page.waitForRequest(url)
  await entry.focus()
  try {
    await page.keyboard.press('Alt+ArrowUp')
    await firstMove
    await page.keyboard.press('Alt+ArrowUp')
    await expect(entry).toBeFocused()
    await expect.poll(names).toEqual(['FluentRead', 'GoMusic', '搬进新家', '出游清单'])
  } finally { release() }

  let focusAfterQueuedMoves: string | null = null
  try {
    await expect.poll(names).toEqual(['FluentRead', '出游清单', 'GoMusic', '搬进新家'])
    await expect(entry).toBeFocused()
    focusAfterQueuedMoves = await focusedProject()
    await artifact(info, 'project-order-focus.png', await navigation.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
    expect(orders).toHaveLength(2)
    expect(orders[1].before).toEqual(orders[0].order)
    await page.keyboard.press('Alt+ArrowUp')
    await expect.poll(names).toEqual(['出游清单', 'FluentRead', 'GoMusic', '搬进新家'])
    await expect(entry).toBeFocused()
    await reloadPage(page)
    await expect.poll(names).toEqual(['出游清单', 'FluentRead', 'GoMusic', '搬进新家'])
  } finally {
    await artifact(info, 'project-order-sequence.json', JSON.stringify({
      orders, list: await names(), focusAfterQueuedMoves, focused: await focusedProject(),
    }, null, 2), 'application/json')
  }
})

test('preserves search focus and clears queued project moves after another window changes the order', async ({ app, page, request, diagnostics }) => {
  const { projects: [project] } = await requestJSON<Snapshot>(request, app, '/api/projects', { name: '出游清单', color: 'blue' })
  const { projects } = await requestJSON<Snapshot>(request, app, '/api/workspace')
  const before = projects.map(item => item.id)
  const external = [before[1], before[0], before[2], project.id]
  await openMind(page, app, '?project=' + project.id)
  const navigation = await openWorkspace(page)
  const items = navigation.locator('.project-item')
  const entry = items.filter({ hasText: project.name })
  const names = () => items.locator('span[title]').evaluateAll(elements => elements.map(el => el.textContent))
  const url = app + '/api/projects/order'
  const orders: { before: number[]; order: number[] }[] = []
  const { promise: held, resolve: release } = Promise.withResolvers<void>()
  diagnostics.expected(url, 409)
  await page.route(url, async route => {
    orders.push(route.request().postDataJSON())
    if (orders.length === 1) await held
    await route.continue()
  })
  const firstMove = page.waitForRequest(url)
  const search = page.getByRole('searchbox', { name: '搜索任务' })
  await entry.focus()
  try {
    await page.keyboard.press('Alt+ArrowUp')
    await firstMove
    await page.keyboard.press('Alt+ArrowUp')
    await page.keyboard.press(mod + '+f')
    await expect(search).toBeFocused()
    const peer = await request.patch(url, { headers: { Origin: app }, data: { before, order: external } })
    expect(peer.ok()).toBe(true)
  } finally { release() }

  await expect(page.getByRole('status').filter({ hasText: '项目顺序已更新，请重新排序。' })).toBeVisible()
  await expect.poll(names).toEqual(['GoMusic', 'FluentRead', '搬进新家', '出游清单'])
  await expect(search).toBeFocused()
  expect(orders).toHaveLength(1)
  await page.keyboard.press('Escape')
  await entry.focus()
  await page.keyboard.press('Alt+ArrowUp')
  await expect.poll(names).toEqual(['GoMusic', 'FluentRead', '出游清单', '搬进新家'])
  await expect(entry).toBeFocused()
  expect(orders).toHaveLength(2)
  expect(orders[1].before).toEqual(external)
})

test('offers one project edit entry in each workspace view', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const action = page.getByRole('main').getByRole('button', { name: /^编辑项目(?: |$)/ })
  await expect(action).toHaveCount(1)
  await expect(action).toHaveAccessibleName('编辑项目 FluentRead')
  const navigation = await openWorkspace(page)
  await navigation.getByRole('button', { name: '看板', exact: true }).click()
  await navigation.locator('.project-item').filter({ hasText: 'FluentRead' }).click()
  await expect(page.getByRole('heading', { name: 'FluentRead', exact: true })).toBeVisible()
  expect(await action.count()).toBe(1)
  await action.click()
  const editor = page.getByRole('dialog', { name: '编辑项目' })
  await expect(editor.getByLabel('项目名称')).toHaveValue('FluentRead')
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await expect(action).toBeFocused()
})

test('keeps task undo through project sorting and redo through a project rename', async ({ app, page, request }, info) => {
  await openMind(page, app, '?project=1&task=2')
  const card = page.locator('[data-task="2"]')
  const navigation = await openWorkspace(page)
  const projects = navigation.locator('.project-item')
  const fluentRead = projects.filter({ hasText: 'FluentRead' })
  const otherProject = projects.filter({ hasText: 'GoMusic' })
  const names = () => projects.locator('span[title]').evaluateAll(elements => elements.map(el => el.textContent))
  const taskStatus = async () => (await requestJSON<Task>(request, app, '/api/tasks/2')).status

  await card.press('d')
  await expect(page.getByRole('status').filter({ hasText: '已标记完成' })).toBeVisible()
  expect(await taskStatus()).toBe('done')
  const broadcast = await watchProjectPublication(page)
  const updated = page.waitForResponse(app + '/api/projects/order')
  try {
    await fluentRead.press('Alt+ArrowDown')
    const { revision } = await (await updated).json() as Change
    await expect.poll(() => broadcast.evaluate(probe => probe.revision())).toBe(revision)
    await expect.poll(names).toEqual(['GoMusic', 'FluentRead', '搬进新家'])
    await page.keyboard.press(mod + '+z')
    await expect(card).toHaveAttribute('data-state', 'doing')

    await otherProject.press('F2')
    const editor = page.getByRole('dialog', { name: '编辑项目' })
    await editor.getByLabel('项目名称').fill('GoMusic 整理')
    await editor.getByRole('button', { name: '绿色', exact: true }).click()
    await editor.getByRole('button', { name: '保存项目', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: '项目已更新' })).toBeVisible()
    await expect.poll(names).toEqual(['GoMusic 整理', 'FluentRead', '搬进新家'])
    await expect(projects.filter({ hasText: 'GoMusic 整理' })).toHaveAttribute('aria-current', 'page')
    await fluentRead.click()
    await expect(card).toHaveAttribute('data-state', 'doing')
    await page.keyboard.press(mod + '+Shift+z')
    await expect(card).toHaveAttribute('data-state', 'done')
    expect(await taskStatus()).toBe('done')
    expect(await names()).toEqual(['GoMusic 整理', 'FluentRead', '搬进新家'])

    await navigation.getByRole('button', { name: '新建项目', exact: true }).click()
    const newProject = page.getByRole('dialog', { name: '新建项目' })
    await newProject.getByLabel('项目名称').fill('旅行资料')
    await newProject.getByRole('button', { name: '创建项目', exact: true }).click()
    const created = projects.filter({ hasText: '旅行资料' })
    await expect(created).toHaveAttribute('aria-current', 'page')
    await page.keyboard.press(mod + '+z')
    await expect.poll(taskStatus).toBe('doing')
    await expect(created).toHaveAttribute('aria-current', 'page')
    expect(await names()).toEqual(['GoMusic 整理', 'FluentRead', '搬进新家', '旅行资料'])
  } finally {
    await broadcast.evaluate(probe => probe.close())
    await broadcast.dispose()
    await artifact(info, 'project-task-history.json', JSON.stringify({
      projectOrder: await names(), taskStatus: await taskStatus(),
    }, null, 2), 'application/json')
  }
})

test('records the first task undo when a later project order arrives before its reply', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1&task=2')
  const card = page.locator('[data-task="2"]')
  const navigation = await openWorkspace(page)
  const projects = navigation.locator('.project-item')
  const broadcast = await watchProjectPublication(page)
  const stored = Promise.withResolvers<Change>()
  const release = Promise.withResolvers<void>()
  await page.route(app + '/api/tasks/2/status', async route => {
    const response = await route.fetch()
    stored.resolve(await response.json() as Change)
    await release.promise
    await route.fulfill({ response })
  }, { times: 1 })
  try {
    await card.press('d')
    const first = await stored.promise
    expect(first.tasks?.[0].status).toBe('done')
    const updated = page.waitForResponse(app + '/api/projects/order')
    await projects.filter({ hasText: 'FluentRead' }).press('Alt+ArrowDown')
    const later = await (await updated).json() as Change
    expect(later.revision).toBeGreaterThan(first.revision)
    await expect.poll(() => broadcast.evaluate(probe => probe.revision())).toBe(later.revision)
  } finally {
    release.resolve()
    await broadcast.evaluate(probe => probe.close())
    await broadcast.dispose()
  }
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeVisible()
  await page.keyboard.press(mod + '+z')
  await expect(card).toHaveAttribute('data-state', 'doing')
  const workspace = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(workspace.tasks.find(task => task.id === 2)?.status).toBe('doing')
  expect(workspace.projects.map(project => project.name)).toEqual(['GoMusic', 'FluentRead', '搬进新家'])
})

test('preserves only the edited project fields while adopting a concurrent color change', async ({ app, page, context, request, diagnostics }, info) => {
  await openMap(page, app, '?project=1')
  const editor = await projectEditor(page, 1)
  const name = editor.getByLabel('项目名称')
  const save = editor.getByRole('button', { name: '保存项目', exact: true })
  await name.fill('翻译项目')

  const other = await newCoveredPage(context)
  await openMap(other, app, '?project=1')
  const otherEditor = await projectEditor(other, 1)
  await otherEditor.getByRole('button', { name: '琥珀色', exact: true }).click()
  await otherEditor.getByRole('button', { name: '保存项目', exact: true }).click()
  await expect(otherEditor).toHaveCount(0)
  diagnostics.expected(app + '/api/projects/1', 409)
  await save.click()
  await expect(editor.getByRole('alert')).toContainText('另一窗口更新')
  const keep = editor.getByRole('button', { name: '保留我的修改', exact: true })
  await expect(keep).toBeFocused()
  await expect(name).toHaveValue('翻译项目')
  await artifact(info, 'project-edit-conflict.png', await editor.screenshot({ animations: 'disabled' }), 'image/png')

  diagnostics.expected(app + '/api/workspace', 502)
  await page.route(app + '/api/workspace', route => route.fulfill({
    status: 502, json: { error: '读取项目暂时失败' },
  }), { times: 1 })
  await keep.click()
  await expect(editor.getByRole('alert')).toContainText('读取项目暂时失败')
  await expect(name).toHaveValue('翻译项目')
  await expect(keep).toBeFocused()
  await expect(save).toBeDisabled()
  await keep.click()
  await expect(name).toBeFocused()
  await expect(name).toHaveValue('翻译项目')
  await expect(editor.getByRole('button', { name: '琥珀色', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect((await requestJSON<Snapshot>(request, app, '/api/workspace')).projects.find(project => project.id === 1))
    .toMatchObject({ name: 'FluentRead', color: 'amber' })
  await name.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter')
  await expect(editor).toHaveCount(0)
  await expect(other.locator('[data-mind-key="p1"]')).toContainText('翻译项目')
  expect((await requestJSON<Snapshot>(request, app, '/api/workspace')).projects.find(project => project.id === 1))
    .toMatchObject({ name: '翻译项目', color: 'amber' })
})

test('can adopt the latest project name and color after a same-field edit conflict', async ({ app, page, request, diagnostics }) => {
  await openMap(page, app, '?project=1')
  const editor = await projectEditor(page, 1)
  await editor.getByLabel('项目名称').fill('本窗口的临时名称')
  await editor.getByRole('button', { name: '蓝色', exact: true }).click()
  const url = app + '/api/projects/1'
  const reply = await request.put(url, { headers: { Origin: app }, data: { version: 1, name: '另一窗口的项目', color: 'green' } })
  expect(reply.ok()).toBe(true)
  diagnostics.expected(url, 409)
  const save = editor.getByRole('button', { name: '保存项目', exact: true })
  await save.click()
  await editor.getByRole('button', { name: '保留我的修改', exact: true }).click()
  await expect(save).toBeEnabled()
  await expect(editor.getByLabel('项目名称')).toHaveValue('本窗口的临时名称')
  await expect(editor.getByRole('button', { name: '蓝色', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const changed = await request.put(url, { headers: { Origin: app }, data: { version: 2, name: '最新的项目名称', color: 'amber' } })
  expect(changed.ok()).toBe(true)
  diagnostics.expected(url, 409)
  await save.click()
  await editor.getByRole('button', { name: '使用最新版本', exact: true }).click()
  await expect(editor.getByLabel('项目名称')).toHaveValue('最新的项目名称')
  await expect(editor.getByRole('button', { name: '琥珀色', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await expect(page.locator('[data-mind-key="p1"]')).toContainText('最新的项目名称')
  expect((await requestJSON<Snapshot>(request, app, '/api/workspace')).projects.find(project => project.id === 1))
    .toMatchObject({ version: 3, name: '最新的项目名称', color: 'amber' })
})

test('checks a cross-project dependency in place and locates it on request', async ({ page, app }, info) => {
  await openMap(page, app, '?project=2')
  await page.getByRole('group', { name: '工作区工具' }).getByRole('button', { name: '新建任务', exact: true }).click()
  await page.getByLabel('任务标题（每行一项）').fill('发布记录包含截图')
  await addTaskField(page.getByRole('dialog', { name: '新建任务' }), '前置任务')
  await page.getByLabel('前置任务', { exact: true }).fill('#02')
  await page.getByRole('button', { name: /实现浏览器翻译入口.*FluentRead/ }).click()
  await page.getByRole('button', { name: '创建任务', exact: true }).click()

  await inspectSelected(page)
  const details = page.getByRole('complementary', { name: '任务详情' })
  const status = details.getByLabel('更新状态')
  const anchor = mapCards(page).filter({ hasText: '发布记录包含截图' })
  const upstream = details.getByRole('button', { name: /实现浏览器翻译入口/ })
  const back = details.getByRole('button', { name: '返回上一项任务' })
  const locate = details.getByRole('button', { name: '定位任务' })
  await expect(details.getByText('1 项前置任务未完成')).toBeVisible()
  await expect(status).toHaveValue('blocked')
  await expect(anchor).toHaveAttribute('data-state', 'blocked')
  await expect(back).toHaveCount(0)
  await expect(locate).toHaveCount(0)

  const route = page.url()
  const camera = () => page.getByTestId('mind-scroll').evaluate(el => ({
    left: el.scrollLeft, top: el.scrollTop, width: el.clientWidth,
  }))
  const position = await camera()
  await upstream.press('Enter')
  await expect(details.getByRole('heading', { name: '实现浏览器翻译入口' })).toBeFocused()
  expect(page.url()).toBe(route)
  expect(await camera()).toEqual(position)
  await expect(anchor).toHaveAttribute('aria-selected', 'true')
  await expect(details.getByText('FluentRead', { exact: true })).toBeVisible()
  await status.selectOption('done')
  await expect(status).toHaveValue('done')
  if (process.env.PARALLEL_EVIDENCE) {
    await artifact(info, 'cross-project-inspector.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
  }
  await back.press('Enter')
  await expect(upstream).toBeFocused()
  await expect(status).toHaveValue('todo')
  await expect(anchor).toHaveAttribute('data-state', 'todo')
  await expect(details.getByText('1 项前置任务未完成')).toHaveCount(0)
  expect(page.url()).toBe(route)
  expect(await camera()).toEqual(position)

  await upstream.click()
  await locate.click()
  await expect(page.locator('.document-scope')).toHaveText('FluentRead')
  await expect(mapCards(page).filter({ hasText: '实现浏览器翻译入口' })).toBeFocused()
  await expect(back).toHaveCount(0)
})

test('uses the status board by drag and keyboard, with one model across both views', async ({ page, app, request }) => {
  const title = '打包厨房用品'
  const { tasks: [task] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: 3, titles: [title], status: 'todo',
  })
  const inheritedTitle = '记下搬家日期'
  await requestJSON(request, app, '/api/tasks', {
    projectId: 3, parentId: 9, titles: [inheritedTitle], status: 'todo',
  })
  await gotoPage(page, app + '/?view=board')
  const inherited = page.getByTestId('board-card').filter({ hasText: inheritedTitle })
  await expect(inherited).toHaveAttribute('data-state', 'done')
  await expect(inherited).toHaveAttribute('draggable', 'false')
  const card = page.getByTestId('board-card').filter({ hasText: title })
  await expect(card).toHaveAttribute('draggable', 'true')
  await card.dragTo(page.locator('[data-column="doing"] .board-col-header'))
  const moving = page.locator('[data-column="doing"]').getByTestId('board-card').filter({ hasText: title })
  await expect(moving).toBeVisible()
  expect((await requestJSON<Snapshot>(request, app, '/api/workspace')).tasks.find(item => item.id === task.id)?.status).toBe('doing')
  await moving.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  const status = page.getByLabel('更新状态')
  await status.focus()
  await expect(status).toBeFocused()
  await status.selectOption('done')
  await expect(status).toHaveValue('done')
  await page.getByRole('button', { name: '在导图中定位', exact: true }).click()
  await expect(mapCards(page).filter({ hasText: title })).toHaveAttribute('data-state', 'done')
  await goBackPage(page)
  await expect(page.getByRole('region', { name: '任务看板' })).toBeVisible()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
})

test('navigates the full board with arrow keys while keeping the focused card during scrolling', async ({ page, app, request }, info) => {
  const { projects: [project] } = await requestJSON<Snapshot>(request, app, '/api/projects', { name: '搬家', color: 'blue' })
  const { tasks } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: project.id, titles: Array.from({ length: 36 }, (_, index) => '打包纸箱 ' + (index + 1)), status: 'todo',
  })
  const { tasks: [done] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: project.id, titles: ['确认搬运日期'], status: 'done',
  })
  const board = page.getByRole('region', { name: '任务看板' })
  const todo = board.locator('[data-column="todo"] .board-col-scroll')
  const card = (id: number) => board.locator(`.board-card[data-task="${id}"]`)
  const [first, second] = tasks
  const last = tasks.at(-1)!
  await page.setViewportSize({ width: 1200, height: 640 })
  await gotoPage(page, app + `/?view=board&project=${project.id}`)
  await expect(card(first.id)).toBeVisible()
  await expect(card(last.id)).toHaveCount(0)
  await card(first.id).focus()
  await page.keyboard.press('ArrowDown')
  await expect(card(second.id)).toBeFocused()
  await page.keyboard.press('End')
  await expect(card(last.id)).toBeFocused()
  await expect(card(last.id)).toBeInViewport()
  await expect(card(first.id)).toHaveCount(0)

  await todo.evaluate(element => { element.scrollTop = 0 })
  await expect(card(first.id)).toBeInViewport()
  await expect(card(last.id)).toBeFocused()
  await expect(card(last.id)).not.toBeInViewport()
  expect(await todo.getByTestId('board-card').count()).toBeLessThan(16)
  await page.keyboard.press('ArrowUp')
  await expect(card(tasks.at(-2)!.id)).toBeFocused()
  await expect(card(tasks.at(-2)!.id)).toBeInViewport()

  await page.keyboard.press('ArrowRight')
  await expect(card(done.id)).toBeFocused()
  await expect(board.getByRole('button', { pressed: true })).toHaveCount(0)
  await page.keyboard.press('ArrowLeft')
  await expect(todo.locator('.board-card:focus')).toHaveCount(1)
  await page.keyboard.press('Home')
  await expect(card(first.id)).toBeFocused()

  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  const details = page.getByRole('complementary', { name: '任务详情' })
  await expect(details.getByRole('heading', { name: last.title, exact: true })).toBeVisible()
  const closeDetails = details.getByRole('button', { name: '关闭任务详情' })
  await closeDetails.focus()
  await todo.evaluate(element => { element.scrollTop = 0 })
  await expect(card(first.id)).toBeInViewport()
  await expect(card(last.id)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(card(last.id)).toBeFocused()
  await expect(card(last.id)).toBeInViewport()
  if (process.env.PARALLEL_EVIDENCE) {
    await artifact(info, 'board-keyboard.png', await board.screenshot({ animations: 'disabled' }), 'image/png')
  }
})

test('keeps the active board drag source mounted until dropping in another column', async ({ page, app, request }) => {
  const { projects: [project] } = await requestJSON<Snapshot>(request, app, '/api/projects', { name: '搬家', color: 'blue' })
  const { tasks } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: project.id, titles: Array.from({ length: 36 }, (_, index) => '清点物品 ' + (index + 1)), status: 'todo',
  })
  await gotoPage(page, app + `/?view=board&project=${project.id}`)
  const todo = page.locator('[data-column="todo"]')
  const doing = page.locator('[data-column="doing"]')
  const card = (id: number) => `.board-card[data-task="${id}"]`
  const source = todo.locator(card(tasks[0].id))
  await expect(source).toBeVisible()
  const start = (await source.boundingBox())!
  const destination = (await doing.locator('header').boundingBox())!
  try {
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2 + 18, { steps: 4 })
    await expect(todo).not.toHaveClass(/drop-target/)
    await page.mouse.move(destination.x + destination.width / 2, destination.y + destination.height / 2, { steps: 4 })
    await expect(doing).toHaveClass(/drop-target/)
    await todo.locator('.board-col-scroll').evaluate(element => { element.scrollTop = element.scrollHeight })
    await expect(todo.locator(card(tasks.at(-1)!.id))).toBeInViewport()
    await expect(source).toHaveCount(1)
    await expect(source).not.toBeInViewport()
  } finally {
    await page.mouse.up()
  }
  await expect(doing.locator(card(tasks[0].id))).toBeVisible()
  await expect(source).toHaveCount(0)
  expect((await requestJSON<Snapshot>(request, app, '/api/workspace')).tasks.find(task => task.id === tasks[0].id)?.status).toBe('doing')
})

test('replays a sequence of board status changes until a new save replaces redo', async ({ page, app, request }) => {
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  const { tasks: [task] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: 3, titles: ['核对搬家账单'], status: 'todo',
  })
  await gotoPage(page, app + '/?view=board')
  const selector = `.board-card[data-task="${task.id}"]`
  const card = page.locator(selector)
  const inColumn = (status: string) => page.locator(`[data-column="${status}"] ${selector}`)
  for (const status of ['doing', 'review']) {
    await card.dragTo(page.locator('[data-column="' + status + '"] .board-col-header'))
    await expect(inColumn(status)).toBeVisible()
  }
  for (const status of ['doing', 'todo']) {
    await page.keyboard.press(mod + '+z')
    await expect(inColumn(status)).toHaveAttribute('aria-pressed', 'true')
  }
  await page.keyboard.press(mod + '+Shift+z')
  await expect(inColumn('doing')).toHaveAttribute('aria-pressed', 'true')
  await card.dragTo(page.locator('[data-column="waiting"] .board-col-header'))
  await expect(inColumn('waiting')).toBeVisible()
  expect(await page.evaluate(() => window.dispatchEvent(
    new CustomEvent('parallel:command', { detail: 'redo', cancelable: true }),
  ))).toBe(true)
  await expect(inColumn('waiting')).toBeVisible()
})

test('keeps working through filtered board cards after completing one in details', async ({ page, app, request }) => {
  const { tasks } = await requestJSON<Change>(request, app, '/api/tasks', {
    projectId: 1, titles: ['待办验收甲', '待办验收乙'], status: 'todo',
  })
  const [first, next] = tasks!
  const card = (id: number) => page.getByTestId('board-card').and(page.locator('[data-task="' + id + '"]'))
  const filter = () => new URL(page.url()).searchParams.get('filter')
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await gotoPage(page, app + '/?view=board&project=1&filter=ready')
  await card(first.id).click()
  const inspector = page.getByRole('complementary', { name: '任务详情' })
  await inspector.getByLabel('更新状态').selectOption('done')
  await expect(card(first.id)).toHaveCount(0)
  await expect(card(next.id)).toBeFocused()
  await expect(inspector.getByRole('heading', { name: next.title })).toBeVisible()
  expect(filter()).toBe('ready')
  await page.keyboard.press(mod + '+z')
  await expect(card(first.id)).toBeFocused()
  await page.keyboard.press(mod + '+Shift+z')
  await expect(card(next.id)).toBeFocused()
  expect(filter()).toBe('ready')
})

test('filters, searches and pans without clearing map selection', async ({ page, app }) => {
  await openMap(page, app, '?task=3')
  const map = page.getByTestId('mind-scroll')
  const scale = page.getByLabel('导图缩放比例')
  for (let i = 0; i < 3; i++) await page.keyboard.press(mod + '+=')
  await expect(scale).toHaveText('145%')
  const bounds = (await map.boundingBox())!
  await map.evaluate(el => el.scrollTo(0, 0))
  await page.mouse.move(bounds.x + 6, bounds.y + bounds.height - 30)
  await page.mouse.down()
  await page.mouse.move(bounds.x + 6, bounds.y + bounds.height - 260, { steps: 8 })
  await page.mouse.up()
  await expect.poll(() => map.evaluate(el => el.scrollTop)).toBeGreaterThan(80)
  expect(new URL(page.url()).searchParams.get('task')).toBe('3')
  await page.keyboard.press(mod + '+0')
  await expect.poll(() => map.evaluate(el => el.scrollTop)).toBe(0)
  await expect(scale).not.toHaveText('145%')
  await page.keyboard.press(mod + '+1')
  await expect(scale).toHaveText('100%')

  const drawer = await openOptions(page)
  await drawer.getByLabel('按负责人筛选').selectOption('Codex')
  await expect(mapCards(page)).toHaveCount(2)
  await page.keyboard.press(mod + '+f')
  const search = page.getByRole('searchbox', { name: '搜索任务' })
  await expect(search).toBeFocused()
  await search.fill('大歌单')
  await expect(mapCards(page)).toHaveCount(1)
  await search.press('Enter')
  await expect(mapCards(page).filter({ hasText: '大歌单导入回归' })).toHaveAttribute('aria-selected', 'true')
  await reloadPage(page)
  await expect(search).toHaveValue('大歌单')
  await expect(mapCards(page).filter({ hasText: '大歌单导入回归' })).toHaveAttribute('aria-selected', 'true')
  await (await openOptions(page)).getByRole('button', { name: '重置筛选', exact: true }).click()
  await expect(mapCards(page)).toHaveCount(12)
})

test('detects a stale edit across tabs and preserves the draft while surfacing the conflict', async ({ app, page, context, diagnostics }) => {
  await openMap(page, app, '?task=2')
  await inspectSelected(page)
  await page.getByRole('button', { name: '编辑任务' }).click()
  const title = page.getByLabel('任务标题', { exact: true })
  await title.fill('我的待保存草稿')
  const other = await newCoveredPage(context)
  await openMap(other, app, '?task=2')
  await inspectSelected(other)
  await other.getByLabel('更新状态').selectOption('done')
  await expect(other.getByLabel('更新状态')).toHaveValue('done')
  diagnostics.expected(app + '/api/tasks/2', 409)
  await page.getByRole('button', { name: '保存修改' }).click()
  await expect(page.getByRole('alert')).toContainText('已在另一窗口更新')
  await expect(title).toHaveValue('我的待保存草稿')
  await page.getByRole('dialog', { name: '编辑任务' }).getByRole('button', { name: '放弃我的修改', exact: true }).click()
  await expect(page.getByRole('dialog').getByRole('combobox', { name: '状态', exact: true })).toHaveValue('done')
  await expect(title).toHaveValue('实现浏览器翻译入口')
  await title.fill('新的提交版本')
  await page.getByRole('button', { name: '保存修改' }).click()
  await expect(other.getByRole('heading', { name: '新的提交版本' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '新的提交版本' })).toBeVisible()
})

test('undoes a confirmed deletion from task details', async ({ page, app }) => {
  await openMap(page, app, '?task=12')
  await inspectSelected(page)
  await page.getByRole('button', { name: '编辑任务' }).click()
  await page.getByRole('button', { name: '删除任务' }).click()
  await page.getByRole('button', { name: '保留任务' }).click()
  await expect(page.getByLabel('任务标题', { exact: true })).toHaveValue('核对钥匙交接时间')
  await page.getByRole('button', { name: '删除任务' }).click()
  await page.getByRole('button', { name: '确认删除' }).click()
  await expect(page.getByRole('complementary', { name: '任务详情' })).toHaveCount(0)
  await expect(mapCards(page)).toHaveCount(11)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(mapCards(page)).toHaveCount(12)
  await expect(page.locator('[data-task="12"]')).toBeFocused()
})

test.describe('touch viewport', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  test('uses drawer navigation, task details and both views in portrait and landscape', async ({ page, app }) => {
    await openMap(page, app)
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    await page.getByRole('button', { name: '打开工作区导航' }).tap()
    await page.getByRole('complementary', { name: '工作区导航' }).getByRole('button', { name: /GoMusic/ }).tap()
    await expect(page.getByRole('button', { name: '打开工作区导航' })).toHaveAttribute('aria-expanded', 'false')
    await mapCards(page).filter({ hasText: '梳理歌单导入路径' }).tap()
    await page.getByRole('button', { name: '更多主题操作' }).tap()
    await page.getByRole('menuitem', { name: '打开任务详情' }).tap()
    await expect(page.getByRole('complementary', { name: '任务详情' }).getByText('整理来源、目标平台和导入失败场景。')).toBeVisible()
    await page.getByRole('button', { name: '关闭任务详情' }).tap()
    await (await openWorkspace(page)).getByRole('button', { name: '看板', exact: true }).tap()
    await expect(page.getByRole('region', { name: '任务看板' })).toBeVisible()
    await page.setViewportSize({ width: 844, height: 390 })
    const docked = page.getByRole('complementary', { name: '工作区导航' })
    await expect(docked.getByRole('button', { name: '取消固定侧栏' })).toBeVisible()
    await docked.getByRole('button', { name: '任务导图', exact: true }).tap()
    await expect(page.getByTestId('mind-scroll')).toHaveAttribute('data-ready', 'true')
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBe(390)
    const zoom = page.getByRole('group', { name: '画布缩放' })
    const picker = zoom.getByRole('button', { name: '选择缩放比例' })
    await picker.tap()
    const preset = zoom.getByRole('button', { name: '75%', exact: true })
    await expect(preset).toBeInViewport({ ratio: 1 })
    await preset.tap()
    await expect(zoom.getByLabel('导图缩放比例')).toHaveText('75%')
    await picker.tap()
    await zoom.getByRole('button', { name: '适应画布' }).tap()
    await expect(zoom).toBeVisible()
  })
})

test('rejects a dependency cycle in the editor and saves after the dependency is removed', async ({ page, app, diagnostics }) => {
  await openMap(page, app, '?task=1')
  await inspectSelected(page)
  await page.getByRole('button', { name: '编辑任务' }).click()
  await addTaskField(page.getByRole('dialog', { name: '编辑任务' }), '前置任务')
  await page.getByLabel('前置任务', { exact: true }).fill('#03')
  await page.getByRole('button', { name: /截图复评与验收.*FluentRead/ }).click()
  diagnostics.expected(app + '/api/tasks/1', 422)
  await page.getByRole('button', { name: '保存修改' }).click()
  await expect(page.getByRole('alert')).toHaveText('这项依赖会形成循环，请选择其他前置任务。')
  await page.getByRole('button', { name: '移除前置任务 截图复评与验收' }).click()
  await page.getByLabel('备注', { exact: true }).fill('已完成范围核对。')
  await page.getByRole('button', { name: '保存修改' }).click()
  await expect(page.getByRole('complementary').getByText('已完成范围核对。')).toBeVisible()
})

test('recovers from an unavailable workspace without asking to reload the page', async ({ page, app, diagnostics }) => {
  const url = app + '/api/workspace'
  let unavailable = true
  await page.route(url, route => {
    if (!unavailable) return route.continue()
    diagnostics.expected(url, 503)
    return route.fulfill({ status: 503, json: { error: '工作区暂时不可用。' } })
  })
  await gotoPage(page, app + '/?view=map')
  await expect(page.getByRole('heading', { name: '加载失败' })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('工作区暂时不可用。')
  unavailable = false
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(mapCards(page)).toHaveCount(12)
  await expect(page.getByRole('alert')).toHaveCount(0)
})
