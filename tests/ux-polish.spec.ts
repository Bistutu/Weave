import type { Task } from '../web/src/model'
import { expect, gotoPage, inspectSelected, openMind, openWorkspace, requestJSON, test } from './fixture'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

test('TopicMenu supports Arrow/Home/End keyboard navigation and ProjectMenu supports Shift+F10, Tab dismiss, and reorder focus', async ({ app, page }) => {
  await openMind(page, app)

  // Fix 1a: TopicMenu main action menu ArrowDown/ArrowUp/Home/End navigation
  const card = page.locator('[data-task="2"]')
  await card.focus()
  await page.keyboard.press('Shift+F10')
  const topicMenu = page.getByRole('group', { name: '主题操作' })
  await expect(topicMenu).toBeVisible()
  const items = topicMenu.locator('button:not(:disabled)')
  const count = await items.count()
  expect(count).toBeGreaterThan(4)
  await expect(items.first()).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(items.nth(1)).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(items.nth(2)).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(items.nth(1)).toBeFocused()
  await page.keyboard.press('End')
  await expect(items.last()).toBeFocused()
  await page.keyboard.press('Home')
  await expect(items.first()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(topicMenu).toHaveCount(0)
  await expect(card).toBeFocused()

  // Fix 1b: ProjectMenu Shift+F10 anchor, Tab dismiss, and reorder focus retention
  const sidebar = await openWorkspace(page)
  const projects = sidebar.locator('.project-item')
  expect(await projects.count()).toBeGreaterThan(1)
  const firstProject = projects.first()
  const firstName = (await firstProject.locator('span').nth(1).textContent())?.trim() ?? ''
  const rowBox = (await firstProject.boundingBox())!
  await firstProject.focus()
  await page.keyboard.press('Shift+F10')

  const projectMenu = page.getByRole('menu', { name: `项目操作 ${firstName}` })
  await expect(projectMenu).toBeVisible()
  const menuBox = (await projectMenu.boundingBox())!
  // Anchored near the focused project row instead of falling back to top-left (8, 8).
  expect(menuBox.y).toBeGreaterThan(rowBox.y)
  expect(menuBox.x).toBeGreaterThan(40)

  // Tab dismisses the floating menu and restores focus to the project row.
  await page.keyboard.press('Tab')
  await expect(projectMenu).toHaveCount(0)
  await expect(firstProject).toBeFocused()

  // Reopen via Shift+F10, move project down, verify order updates AND focus remains on the moved project row.
  await page.keyboard.press('Shift+F10')
  await expect(projectMenu).toBeVisible()
  await projectMenu.getByRole('menuitem', { name: /下移/ }).click()
  await expect(projectMenu).toHaveCount(0)
  const movedRow = projects.nth(1)
  await expect(movedRow).toContainText(firstName)
  await expect(movedRow).toBeFocused()
})

test('CapsLock D toggles completion reliably while Shift+D is ignored', async ({ app, page }) => {
  await openMind(page, app)
  const card = page.locator('[data-task="2"]')
  await card.click()
  const initialState = await card.getAttribute('data-state')
  expect(initialState).not.toBe('done')

  // Simulate CapsLock ON: key === 'D' with shiftKey === false
  await card.evaluate(el => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'D', shiftKey: false, bubbles: true, cancelable: true }))
  })
  await expect(card).toHaveAttribute('data-state', 'done')

  // Shift+D must NOT toggle completion
  await card.evaluate(el => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'D', shiftKey: true, bubbles: true, cancelable: true }))
  })
  await expect(card).toHaveAttribute('data-state', 'done')

  // Rapid CapsLock D toggles back cleanly without losing focus
  await card.evaluate(el => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'D', shiftKey: false, bubbles: true, cancelable: true }))
  })
  await expect(card).not.toHaveAttribute('data-state', 'done')
  await expect(card).toBeFocused()
})

test('auto-reveals off-screen search matches on deep branches without stealing search input focus', async ({ app, page, request }) => {
  // Build a 7-level deep chain under project 1 so the deepest leaf sits far right off-screen.
  let parentId = 0
  let leafId = 0
  const uniqueLeafTitle = '深层自动定位叶子任务XYZ'
  for (let depth = 1; depth <= 7; depth++) {
    const res = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
      projectId: 1,
      parentId,
      titles: [depth === 7 ? uniqueLeafTitle : `深层节点第${depth}级宽度标题`],
      status: 'todo',
    })
    parentId = res.tasks[0].id
    leafId = parentId
  }

  await page.setViewportSize({ width: 900, height: 640 })
  await gotoPage(page, app + '/?view=mind&project=1')
  const canvas = page.getByTestId('mind-scroll')
  await expect(canvas).toBeVisible()

  await page.keyboard.press(mod + '+f')
  const searchInput = page.getByLabel('搜索任务')
  await expect(searchInput).toBeFocused()
  await searchInput.fill(uniqueLeafTitle)

  // Without pressing Enter, the off-screen leaf card scrolls into the viewport while search retains focus.
  const leafCard = page.locator(`[data-task="${leafId}"]:not(.context)`)
  await expect(leafCard).toBeInViewport({ timeout: 5000 })
  await expect(searchInput).toBeFocused()
})

test('BoardColumn does not highlight source column as drop target when dragging over same status', async ({ app, page }) => {
  await gotoPage(page, app + '/?view=board')
  const todoCol = page.locator('.board-column[data-column="todo"]')
  const doingCol = page.locator('.board-column[data-column="doing"]')
  const todoCard = todoCol.locator('.board-card').first()
  await expect(todoCard).toBeVisible()

  await page.evaluate(() => {
    const card = document.querySelector<HTMLElement>('.board-column[data-column="todo"] .board-card')!
    const todo = document.querySelector<HTMLElement>('.board-column[data-column="todo"]')!
    const dt = new DataTransfer()
    card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
    todo.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
  })
  await expect(todoCol).not.toHaveClass(/drop-target/)

  await page.evaluate(() => {
    const doing = document.querySelector<HTMLElement>('.board-column[data-column="doing"]')!
    const dt = new DataTransfer()
    doing.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }))
  })
  await expect(doingCol).toHaveClass(/drop-target/)

  await page.evaluate(() => {
    const card = document.querySelector<HTMLElement>('.board-column[data-column="todo"] .board-card')!
    card.dispatchEvent(new DragEvent('dragend', { bubbles: true }))
  })
  await expect(doingCol).not.toHaveClass(/drop-target/)
})

test('TaskInspector contains Escape inside marker picker, guards notes IME, and restores focus after notes edit', async ({ app, page }) => {
  await openMind(page, app)
  const card = page.locator('[data-task="2"]')
  await card.click()
  await inspectSelected(page)
  const inspector = page.getByRole('complementary', { name: '任务详情' })

  // Fix 7a: Escape inside marker picker closes only the picker and returns focus to the add-marker button.
  const addMarkerBtn = inspector.getByRole('button', { name: '添加表情标记' })
  await addMarkerBtn.click()
  const picker = inspector.getByRole('group', { name: '选择表情标记' })
  await expect(picker).toBeVisible()
  const firstEmoji = picker.locator('.inspector-emoji-btn').first()
  await firstEmoji.focus()
  await page.keyboard.press('Escape')
  await expect(picker).toHaveCount(0)
  await expect(inspector).toBeVisible()
  await expect(addMarkerBtn).toBeFocused()

  // Also pressing Escape while focus is on the toggle button closes picker without closing inspector.
  await addMarkerBtn.click()
  await expect(picker).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(picker).toHaveCount(0)
  await expect(inspector).toBeVisible()
  await expect(addMarkerBtn).toBeFocused()

  // Fix 7b & 7c: Inline notes IME guard and focus restoration on cancel.
  const notesBtn = inspector.locator('.inspector-add-note, .task-notes').first()
  await expect(notesBtn).toBeVisible()
  await notesBtn.click()
  const noteInput = inspector.getByLabel('快速编辑备注')
  await expect(noteInput).toBeFocused()
  await noteInput.fill('临时草稿内容')

  // IME composing Ctrl+Enter must NOT commit or close the notes editor.
  await noteInput.evaluate(el => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true, cancelable: true }))
  })
  await expect(noteInput).toBeVisible()

  // Pressing Escape cancels editing, keeps inspector open, and restores focus inside inspector (not body).
  await page.keyboard.press('Escape')
  await expect(noteInput).toHaveCount(0)
  await expect(inspector).toBeVisible()
  const focusInsideInspector = await inspector.evaluate(el => el.contains(document.activeElement))
  expect(focusInsideInspector).toBe(true)
})

test('UX overhaul: I toggles Inspector with inline title edit, filter chips clear in 1 click, waiting filter works, and Sidebar hosts Leaves + Settings', async ({ app, page }) => {
  await openMind(page, app)
  const sidebar = await openWorkspace(page)
  await expect(sidebar.locator('.view-switch').getByRole('button', { name: '末端任务' })).toBeVisible()
  await expect(sidebar.locator('.sidebar-footer').getByRole('button', { name: '设置' })).toBeVisible()

  // Persistent bottom-right zoom & minimap HUD
  const hud = page.getByRole('group', { name: '画布缩放' })
  await expect(hud).toBeVisible()
  await expect(hud.getByRole('button', { name: '小地图' })).toBeVisible()

  // Pressing I opens Inspector and clicking heading edits title inline
  const card = page.locator('[data-task="2"]')
  await card.click()
  await page.keyboard.press('i')
  const inspector = page.getByRole('complementary', { name: '任务详情' })
  await expect(inspector).toBeVisible()
  const titleHeading = inspector.locator('.inspector-bar h2')
  const originalTitle = (await titleHeading.textContent())?.trim() ?? ''
  await titleHeading.click()
  const titleInput = inspector.locator('.inspector-title-input')
  await expect(titleInput).toBeFocused()
  await titleInput.fill(originalTitle + '（已优化）')
  await titleInput.press('Enter')
  await expect(inspector.locator('.inspector-bar h2')).toHaveText(originalTitle + '（已优化）')

  // Header overflow menu exposes Version history and Delete task
  await inspector.getByRole('button', { name: '更多任务操作' }).click()
  await expect(inspector.getByRole('menuitem', { name: '版本历史' })).toBeVisible()
  await expect(inspector.getByRole('menuitem', { name: '删除任务…' })).toBeVisible()
  await page.keyboard.press('Escape')

  // Pressing Escape closes Inspector and returns focus to card
  await page.keyboard.press('Escape')
  await expect(inspector).toHaveCount(0)

  // Waiting status filter & 1-click active filter chip clear
  await page.getByRole('button', { name: '工作区选项', exact: true }).click()
  const options = page.getByRole('region', { name: '工作区选项' })
  await options.getByLabel('按状态筛选').selectOption('waiting')
  await page.keyboard.press('Escape')
  const chip = page.locator('.filter-chip', { hasText: '等待中' })
  await expect(chip).toBeVisible()
  await chip.click()
  await expect(chip).toHaveCount(0)
})
