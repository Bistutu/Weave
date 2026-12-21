import { expect, gotoPage, inspectSelected, openMap, openMind, openOptions, openWorkspace, openZoomControls, reloadPage, test } from './fixture'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

test('command palette opens on Cmd/Ctrl+K, fuzzy searches, tracks LRU recents, and creates local snapshot', async ({ app, page }) => {
  await openMind(page, app)
  await page.keyboard.press(`${mod}+k`)
  const palette = page.getByTestId('command-palette')
  await expect(palette).toBeVisible()
  const input = palette.getByRole('combobox')
  await expect(input).toBeFocused()

  // Fuzzy jump to Today Focus
  await input.fill('今日焦点')
  await page.keyboard.press('Enter')
  await expect(palette).toHaveCount(0)
  await expect(page.getByTestId('daily-focus-view')).toBeVisible()

  // Reopen palette -> recent section shows 今日焦点
  await page.keyboard.press(`${mod}+k`)
  await expect(palette).toBeVisible()
  await expect(palette.getByRole('group', { name: '最近使用' })).toContainText('今日焦点')

  // Create local snapshot from palette
  await palette.getByRole('combobox').fill('安全快照')
  await page.keyboard.press('Enter')
  await expect(page.locator('.toast-body')).toContainText('已创建本地快照')

  // Escape closes palette cleanly
  await page.keyboard.press(`${mod}+k`)
  await expect(palette).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(palette).toHaveCount(0)
})

test('Today Focus, Weekly Review, and custom Saved Views CRUD work end-to-end', async ({ app, page }) => {
  await openMind(page, app)
  const nav = await openWorkspace(page)
  await nav.getByRole('button', { name: '今日焦点' }).click()
  const daily = page.getByTestId('daily-focus-view')
  await expect(daily).toBeVisible()
  await expect(daily.getByText('就绪任务')).toBeVisible()

  // Switch to Weekly Review
  await daily.getByRole('tab', { name: '本周回顾' }).click()
  await expect(daily.getByLabel('回顾周期')).toBeVisible()

  // Create a custom Saved View with DSL query
  await daily.getByRole('button', { name: '新建筛选视图' }).click()
  await daily.getByLabel('视图名称').fill('可执行队列')
  await daily.getByLabel('筛选表达式').fill('ready:true')
  await daily.getByRole('button', { name: '保存视图' }).click()
  await expect(daily.getByRole('button', { name: '可执行队列', exact: true })).toBeVisible()
  await expect(daily.locator('code')).toContainText('ready:true')

  // Delete Saved View
  await daily.getByRole('button', { name: '删除视图 可执行队列' }).click()
  await expect(daily.getByRole('button', { name: '可执行队列', exact: true })).toHaveCount(0)
})

test('Flextree compact alignment centers parent and anchors smoothly on fold/unfold', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const topParentY = (await page.locator('[data-task="2"]').boundingBox())!.y
  const topChildY = (await page.locator('[data-task="3"]').boundingBox())!.y
  expect(topParentY).toBe(topChildY)

  // Switch to compact Flextree alignment in Canvas Settings
  await (await openOptions(page)).getByRole('button', { name: /^设置/ }).click()
  const settings = page.getByRole('dialog', { name: '设置' })
  await settings.getByRole('tab', { name: '画布' }).click()
  await settings.getByLabel('导图对齐').selectOption('compact')
  await settings.getByRole('button', { name: '关闭', exact: true }).click()

  // In compact Flextree mode, parent task 2 centers vertically on children 3 & 4 (lower than child 3 top)
  await expect.poll(async () => (await page.locator('[data-task="2"]').boundingBox())!.y).toBeGreaterThan(
    (await page.locator('[data-task="3"]').boundingBox())!.y,
  )

  // Fold and unfold task 2 without crashing or losing anchor
  const foldBtn = page.getByRole('button', { name: /^折叠 实现浏览器翻译入口/ })
  await foldBtn.click()
  await expect(page.getByRole('button', { name: /^展开 实现浏览器翻译入口/ })).toBeVisible()
  await page.getByRole('button', { name: /^展开 实现浏览器翻译入口/ }).click()
  await expect(foldBtn).toBeVisible()
})

test('Hybrid LOD (<0.55) unmounts DOM cards at 25%, paints canvas, and click zooms cleanly to >=75%', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const zoomControls = await openZoomControls(page)
  await zoomControls.getByRole('button', { name: '选择缩放比例' }).click()
  await page.getByRole('button', { name: '25%', exact: true }).click()

  const scroll = page.getByTestId('mind-scroll')
  await expect(scroll).toHaveAttribute('data-lod', 'true')
  await expect(page.getByTestId('mind-node')).toHaveCount(0)
  await expect(page.getByLabel('导图缩放比例')).toHaveText('25%')

  // Canvas has rendered non-empty pixels
  const hasPixels = await page.locator('canvas.mind-ink').evaluate((el: HTMLCanvasElement) => {
    const ctx = el.getContext('2d')
    if (!ctx || !el.width || !el.height) return false
    const data = ctx.getImageData(0, 0, el.width, el.height).data
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) return true
    return false
  })
  expect(hasPixels).toBe(true)

  // Click an LOD card by computing its screen coordinates from the canvas box
  const canvasBox = (await page.locator('canvas.mind-ink').boundingBox())!
  await page.mouse.click(canvasBox.x + 25, canvasBox.y + 42)
  await expect.poll(async () => Number((await page.getByLabel('导图缩放比例').textContent())?.replace('%', ''))).toBeGreaterThanOrEqual(75)
  await expect(scroll).not.toHaveAttribute('data-lod', 'true')
  await expect(page.getByTestId('mind-node').first()).toBeVisible()
})

test('TaskInspector supports Markdown checklist toggling, schedule/recurrence, tags, and multiple links', async ({ app, page }) => {
  await openMind(page, app, '?project=1&task=2')
  await inspectSelected(page)
  const inspector = page.getByRole('complementary', { name: '任务详情' })

  // Set due date & recurrence
  await inspector.getByLabel('截止日期').fill('2026-12-28')
  await inspector.getByLabel('重复周期').selectOption('weekly')

  // Add a tag
  const tagInput = inspector.getByLabel('添加标签')
  await tagInput.fill('frontend')
  await tagInput.press('Enter')
  await expect(inspector.getByText('#frontend')).toBeVisible()

  // Edit notes with Markdown checklist
  await inspector.locator('.task-notes').click()
  const textarea = inspector.getByLabel('快速编辑备注')
  await textarea.fill('## Checklist\n- [ ] Write Playwright test\n- [x] Build bundle')
  await inspector.getByRole('button', { name: '保存备注' }).click()

  // Toggle interactive checkbox directly in Markdown preview and verify persistence across reload
  const checkbox = inspector.locator('.md-checkbox input[type="checkbox"]').first()
  await expect(checkbox).not.toBeChecked()
  await checkbox.click()
  await expect(checkbox).toBeChecked()

  // Add a reference link
  await inspector.getByRole('button', { name: '添加链接' }).click()
  await inspector.getByLabel('链接地址').fill('https://weave.example.com/spec')
  await inspector.getByLabel('链接名称').fill('Design Spec')
  await inspector.locator('.inspector-link-form').getByRole('button', { name: '添加' }).click()
  await expect(inspector.getByRole('link', { name: 'Design Spec' })).toBeVisible()

  // Reload and confirm all v10 metadata & toggled checkbox persisted
  await reloadPage(page)
  await inspectSelected(page)
  await expect(inspector.getByLabel('截止日期')).toHaveValue('2026-12-28')
  await expect(inspector.getByLabel('重复周期')).toHaveValue('weekly')
  await expect(inspector.getByText('#frontend')).toBeVisible()
  await expect(inspector.locator('.md-checkbox input[type="checkbox"]').first()).toBeChecked()
  await expect(inspector.getByRole('link', { name: 'Design Spec' })).toBeVisible()
})

test('TaskBoard hides empty columns and supports within-column drag reordering', async ({ app, page }) => {
  await gotoPage(page, app + '/?view=board&project=1')
  const hideBtn = page.getByRole('button', { name: /隐藏空列/ })
  await expect(hideBtn).toBeVisible()
  const beforeCols = await page.locator('.board-column').count()
  await hideBtn.click()
  await expect(page.getByRole('button', { name: /显示空列/ })).toBeVisible()
  const afterCols = await page.locator('.board-column').count()
  expect(afterCols).toBeLessThan(beforeCols)

  // Add a second todo task to test within-column reorder
  await gotoPage(page, app + '/?view=board')
  const todoCol = page.locator('.board-column[data-column="todo"]')
  const todoCards = todoCol.locator('.board-card')
  const count = await todoCards.count()
  expect(count).toBeGreaterThanOrEqual(2)
  const firstId = await todoCards.nth(0).getAttribute('data-task')
  const secondId = await todoCards.nth(1).getAttribute('data-task')
  const secondBox = (await todoCards.nth(1).boundingBox())!
  await todoCards.nth(0).dragTo(todoCards.nth(1), { targetPosition: { x: secondBox.width / 2, y: secondBox.height - 4 } })
  await expect.poll(async () => await todoCards.nth(0).getAttribute('data-task')).toBe(secondId)
  await expect.poll(async () => await todoCards.nth(1).getAttribute('data-task')).toBe(firstId)
})

test('Project archive/unarchive and Settings local safe snapshot history work cleanly', async ({ app, page }) => {
  await openMind(page, app)
  const nav = await openWorkspace(page)
  const secondProjectRow = nav.locator('.project-row').nth(1)
  const projectName = (await secondProjectRow.locator('.project-item span').nth(1).textContent())!.trim()
  await secondProjectRow.locator('.project-item').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '归档项目' }).click()

  // Archived disclosure appears with project inside
  const archivedToggle = nav.getByRole('button', { name: /已归档项目/ })
  await expect(archivedToggle).toBeVisible()
  await archivedToggle.click()
  await expect(nav.locator('.archived-projects-list')).toContainText(projectName)

  // Unarchive project back
  await nav.locator('.archived-projects-list .project-item').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '取消归档' }).click()
  await expect(archivedToggle).toHaveCount(0)

  // Local safe snapshot in Settings -> Data
  await (await openOptions(page)).getByRole('button', { name: /^设置/ }).click()
  const settings = page.getByRole('dialog', { name: '设置' })
  await settings.getByRole('tab', { name: '数据' }).click()
  await settings.getByRole('button', { name: '创建本地快照' }).click()
  await expect(settings.locator('.settings-snapshots')).toContainText('.parallel')
})

test('legacy view=map falls back cleanly to Task Map while preserving task dependency blockers', async ({ app, page }) => {
  await gotoPage(page, app + '/?view=map&project=1')
  const diagram = page.getByTestId('mind-scroll')
  await expect(diagram).toHaveAttribute('data-ready', 'true')
  await expect(diagram).toHaveAttribute('data-layout', 'mind')
  const blocked = page.locator('[data-task="3"]')
  await expect(blocked).toHaveAttribute('data-state', 'blocked')
  await blocked.click()
  await page.keyboard.press('i')
  const inspector = page.getByRole('complementary', { name: '任务详情' })
  await expect(inspector).toContainText('前置任务')
  await expect(inspector).toContainText('实现浏览器翻译入口')
})
