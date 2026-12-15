import { expect, openMind, openOptions, requestJSON, test } from './fixture'

test.use({ demo: false })

test('priority levels and Feishu-style emoji markers across map, inspector, board, editor, filter and undo', async ({ app, page, request }) => {
  const { projects: [project] } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects', {
    name: '发布计划', color: 'blue',
  })
  const { tasks: [t1, t2] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
    projectId: project.id, parentId: 0, status: 'todo', titles: ['核心性能压测', '整理发版说明'],
  })

  await openMind(page, app, `?project=${project.id}`)

  const card1 = page.locator(`[data-task="${t1.id}"]`)
  const card2 = page.locator(`[data-task="${t2.id}"]`)

  // 1. Quick keyboard priority shortcut (1 -> 紧急, 2 -> 高, 0 -> clear, undo/redo)
  await card1.click()
  await card1.press('1')
  await expect(card1.locator('.mind-priority')).toHaveText('紧急')
  await expect(card1.locator('.mind-priority')).toHaveAttribute('data-priority', 'urgent')

  const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
  await card1.press(`${mod}+z`)
  await expect(card1.locator('.mind-priority')).toHaveCount(0)
  await card1.press(`${mod}+Shift+z`)
  await expect(card1.locator('.mind-priority')).toHaveText('紧急')

  // 2. Open Feishu-style Mark Popover with 'E' shortcut, toggle quick emojis + expanded catalog + custom emoji
  await card1.press('e')
  const popover = page.getByRole('dialog', { name: '重要等级与表情标记' })
  await expect(popover).toBeVisible()
  await popover.getByRole('button', { name: '🔥' }).click()
  await expect(card1.locator('.marker-chip', { hasText: '🔥' })).toBeVisible()
  await popover.getByRole('button', { name: '👍' }).click()
  await expect(card1.locator('.marker-chip', { hasText: '👍' })).toBeVisible()

  await popover.getByRole('button', { name: '更多表情' }).click()
  await popover.getByLabel('自定义表情').fill('🚀')
  await popover.getByRole('button', { name: '添加' }).click()
  await expect(card1.locator('.marker-chip', { hasText: '🚀' })).toBeVisible()

  // Close popover with Escape
  await page.keyboard.press('Escape')
  await expect(popover).toHaveCount(0)

  // 3. Click emoji chip directly on card safely opens mark popover to toggle off without accidental deletion
  await card1.locator('.marker-chip', { hasText: '👍' }).click()
  await expect(popover).toBeVisible()
  await expect(card1.locator('.marker-chip', { hasText: '👍' })).toBeVisible()
  await popover.getByRole('button', { name: '👍' }).click()
  await expect(card1.locator('.marker-chip', { hasText: '👍' })).toHaveCount(0)
  await expect(card1.locator('.marker-chip', { hasText: '🔥' })).toBeVisible()
  await page.keyboard.press('Escape')

  // 4. Reload persists both priority and markers
  await page.reload()
  await expect(page.locator(`[data-task="${t1.id}"] .mind-priority`)).toHaveText('紧急')
  await expect(page.locator(`[data-task="${t1.id}"] .marker-chip`)).toHaveText(['🔥', '🚀'])

  // 5. TaskInspector priority & emoji picker
  const card2After = page.locator(`[data-task="${t2.id}"]`)
  await card2After.click()
  await page.getByRole('button', { name: '查看详情与备注' }).click()
  const inspector = page.getByRole('complementary', { name: '任务详情' })
  await expect(inspector).toBeVisible()
  await inspector.getByLabel('重要等级').selectOption('high')
  await expect(card2After.locator('.mind-priority')).toHaveText('高')
  await inspector.getByRole('button', { name: '添加表情标记' }).click()
  await inspector.locator('.inspector-quick-emojis button', { hasText: '💡' }).click()
  await expect(card2After.locator('.marker-chip', { hasText: '💡' })).toBeVisible()

  // 6. Filter by priority in WorkspaceOptions
  const options = await openOptions(page)
  await options.getByLabel('按重要等级筛选').selectOption('urgent')
  await expect(page.locator(`[data-task="${t1.id}"]`)).toBeVisible()
  await expect(page.locator(`[data-task="${t2.id}"]`)).toHaveCount(0)
  await options.getByRole('button', { name: '重置筛选' }).click()
  await expect(page.locator(`[data-task="${t2.id}"]`)).toBeVisible()

  // 7. Search by emoji marker
  await page.getByRole('button', { name: '打开任务搜索' }).click()
  await page.getByRole('searchbox', { name: '搜索任务' }).fill('🚀')
  await expect(page.locator(`[data-task="${t1.id}"]`)).toBeVisible()
  await expect(page.locator(`[data-task="${t2.id}"]`)).toHaveCount(0)
  await page.getByRole('button', { name: '关闭搜索' }).click()

  // 8. Board view displays both priority badges and emoji markers
  await page.getByRole('button', { name: '看板', exact: true }).click()
  const boardCard1 = page.locator(`.board-card[data-task="${t1.id}"]`)
  await expect(boardCard1.locator('.board-priority')).toHaveText('紧急')
  await expect(boardCard1.locator('.board-marker')).toHaveText(['🔥', '🚀'])

  // 9. TaskEditor creates a task with priority and emoji marker
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建任务' })
  await dialog.getByLabel('任务标题（每行一项）').fill('复盘上线数据')
  await dialog.getByRole('button', { name: '等级与表情' }).click()
  await dialog.getByLabel('重要等级').selectOption('medium')
  await dialog.locator('.editor-marker-btn', { hasText: '🎯' }).click()
  await dialog.getByRole('button', { name: /创建任务/ }).click()
  await expect(dialog).toHaveCount(0)

  const newCard = page.locator('.board-card', { hasText: '复盘上线数据' })
  await expect(newCard.locator('.board-priority')).toHaveText('中')
  await expect(newCard.locator('.board-marker')).toHaveText(['🎯'])
})
