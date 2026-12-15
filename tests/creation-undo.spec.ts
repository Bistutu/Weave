import type { Change, Snapshot, Task } from '../web/src/model'
import { addTaskField, artifact, expect, openMind, requestJSON, test } from './fixture'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

test('undoes an inline child before the earlier rename and redoes both', async ({ app, page, request }, info) => {
  await openMind(page, app, '?project=1&task=2')
  const parent = page.locator('[data-task="2"]')
  await parent.click()
  await page.keyboard.press('F2')
  const input = page.getByLabel('主题标题', { exact: true })
  await input.fill('实现新版翻译入口')
  await input.press('Enter')
  await expect(parent).toHaveAttribute('aria-label', '实现新版翻译入口')
  await expect(parent).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(input).toBeFocused()
  await input.fill('核对上线后的入口')
  await input.press('Enter')
  const child = page.getByRole('treeitem', { name: '核对上线后的入口' })
  await expect(child).toBeFocused()
  const id = Number(await child.getAttribute('data-task'))
  const saved = await requestJSON<Task>(request, app, '/api/tasks/' + id)

  await page.keyboard.press(mod + '+z')
  await expect(child).toHaveCount(0)
  await expect(parent).toBeFocused()
  await expect(parent).toHaveAttribute('aria-label', '实现新版翻译入口')
  await artifact(info, 'inline-creation-undone.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
  await page.keyboard.press(mod + '+z')
  await expect(parent).toHaveAttribute('aria-label', '实现浏览器翻译入口')

  await page.keyboard.press(mod + '+Shift+z')
  await expect(parent).toHaveAttribute('aria-label', '实现新版翻译入口')
  await page.keyboard.press(mod + '+Shift+z')
  await expect(child).toBeFocused()
  expect(await requestJSON<Task>(request, app, '/api/tasks/' + id)).toMatchObject({
    id, title: saved.title, parentId: 2, projectId: 1, version: saved.version + 2,
  })
})

test('undoes a form batch in one step and restores its IDs, ordering, and details', async ({ app, page, request }, info) => {
  await openMind(page, app, '?project=1&branch=2&task=2')
  await page.keyboard.press(mod + '+n')
  const form = page.getByRole('dialog', { name: '新建任务' })
  const titles = ['验收折叠的分支', '检查交接备注']
  await form.getByLabel('任务标题（每行一项）').fill(titles.join('\n'))
  await addTaskField(form, '备注')
  await form.getByLabel('备注', { exact: true }).fill('复核实际保存在原分支下的两张卡片')
  const created = page.waitForResponse(response => response.url() === app + '/api/tasks' && response.status() === 201)
  await form.getByRole('button', { name: '批量创建', exact: true }).click()
  const tasks = (((await (await created).json()) as Change).tasks ?? [])
  expect(tasks).toHaveLength(2)
  await expect(page.getByRole('treeitem', { name: titles[0] })).toBeFocused()
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeVisible()
  const oldNeighbors = (await requestJSON<Snapshot>(request, app, '/api/workspace')).tasks
    .filter(task => task.parentId === 2 && !tasks.some(created => created.id === task.id))
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  for (const title of titles) await expect(page.getByRole('treeitem', { name: title })).toHaveCount(0)
  expect((await requestJSON<Snapshot>(request, app, '/api/workspace')).tasks
    .filter(task => task.parentId === 2)).toEqual(oldNeighbors)
  await page.getByRole('button', { name: '重做', exact: true }).click()
  await expect(page.getByRole('treeitem', { name: titles[0] })).toBeFocused()
  const restored = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(restored.tasks.filter(task => task.parentId === 2).sort((a, b) => a.position - b.position)
    .map(task => task.id)).toEqual([...oldNeighbors.map(task => task.id), ...tasks.map(task => task.id)])
  for (const original of tasks) {
    const task = await requestJSON<Task>(request, app, '/api/tasks/' + original.id)
    expect(task).toMatchObject({ id: original.id, parentId: 2, title: original.title, notes: original.notes })
  }
  await artifact(info, 'batch-redone.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
})

test('recovers committed undo and redo after both responses are lost', async ({ app, page, request, diagnostics }) => {
  await openMind(page, app, '?project=1&task=2')
  const parent = page.locator('[data-task="2"]')
  await parent.click()
  await page.keyboard.press('Tab')
  const input = page.getByLabel('主题标题', { exact: true })
  await input.fill('验收重试回执')
  const pendingCreation = page.waitForResponse(response => response.url() === app + '/api/tasks' && response.status() === 201)
  await input.press('Enter')
  const response = await pendingCreation
  const { requestId } = response.request().postDataJSON()
  const endpoint = app + '/api/task-creations/' + requestId
  const child = page.getByRole('treeitem', { name: '验收重试回执' })
  await expect(child).toBeFocused()
  const id = Number(await child.getAttribute('data-task'))
  const { revision } = await requestJSON<Snapshot>(request, app, '/api/workspace')

  async function dropResponse(url: string) {
    diagnostics.expected(url, 502)
    await page.route(url, async route => {
      const committed = await route.fetch()
      expect(committed.ok()).toBe(true)
      await route.fulfill({ status: 502, json: { error: '操作回执未收到' } })
    }, { times: 1 })
  }
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('focus')))

  await dropResponse(endpoint)
  await page.keyboard.press(mod + '+z')
  await expect(page.getByRole('alert')).toContainText('操作回执未收到')
  await refresh()
  await expect(child).toHaveCount(0)
  await page.keyboard.press(mod + '+z')
  await expect(page.getByRole('status').filter({ hasText: '已撤销新建' })).toBeVisible()
  await expect(parent).toBeFocused()

  await dropResponse(endpoint + '/restore')
  await page.keyboard.press(mod + '+Shift+z')
  await expect(page.getByRole('alert')).toContainText('操作回执未收到')
  await refresh()
  await expect(child).toBeVisible()
  await page.keyboard.press(mod + '+Shift+z')
  await expect(page.getByRole('status').filter({ hasText: '已恢复新建' })).toBeVisible()
  await expect(child).toBeFocused()
  const workspace = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(workspace.revision).toBe(revision + 2)
  expect(workspace.tasks.filter(task => task.title === '验收重试回执')).toMatchObject([{ id, version: 3, parentId: 2 }])
})
