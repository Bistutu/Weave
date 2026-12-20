import type { Task } from '../web/src/model'
import { expect, gotoPage, inspectSelected, openMind, openWorkspace, requestJSON, test } from './fixture'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

test('TopicMenu supports Arrow/Home/End keyboard navigation and ProjectMenu supports Shift+F10, Tab dismiss, and reorder focus', async ({ app, page }) => {
  await openMind(page, app)

  // Fix 1a: TopicMenu main action menu ArrowDown/ArrowUp/Home/End navigation
  const card = page.locator('[data-task="2"]')
  await card.focus()
  await page.keyboard.press('Shift+F10')
  const topicMenu = page.getByRole('menu', { name: '主题操作' })
  await expect(topicMenu).toBeVisible()
  const items = topicMenu.locator('[role="menuitem"]:not(:disabled)')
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

test('UX overhaul: I toggles Inspector with inline title edit, filter chips clear in 1 click, waiting filter works, and Sidebar hosts streamlined views + Settings', async ({ app, page }) => {
  await openMind(page, app)
  const sidebar = await openWorkspace(page)
  await expect(sidebar.locator('.view-switch').getByRole('button')).toHaveText(['任务导图', '大纲', '看板', '时间轴', '今日焦点'])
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

test('UX polish regressions: streamlined sidebar, single blocked chip, aligned context menu + flyout submenu, crisp outline pills, and grouped settings', async ({ app, page }) => {
  await openMind(page, app)
  const sidebar = await openWorkspace(page)

  // 1. Sidebar has exactly the 5 streamlined views (no 依赖图 / 末端任务) and gear Settings button with tooltip.
  const viewButtons = sidebar.locator('.view-switch').getByRole('button')
  await expect(viewButtons).toHaveText(['任务导图', '大纲', '看板', '时间轴', '今日焦点'])
  await expect(sidebar.getByRole('button', { name: /依赖图|末端任务/ })).toHaveCount(0)
  const settingsBtn = sidebar.locator('.sidebar-footer').getByRole('button', { name: '设置' })
  await expect(settingsBtn).toHaveAttribute('title', /设置/)
  await expect(settingsBtn.locator('svg use')).toHaveAttribute('href', /#settings$/)

  // 2. Clicking 受阻任务 shows ONLY one 受阻任务 filter chip in the top bar (no duplicate .document-scope text).
  await sidebar.getByRole('button', { name: /^受阻任务/ }).click()
  const topContext = page.locator('.workspace-context')
  await expect(topContext.locator('.filter-chip', { hasText: '受阻任务' })).toHaveCount(1)
  await expect(topContext.locator('.document-scope')).toHaveCount(0)
  await topContext.locator('.filter-chip', { hasText: '受阻任务' }).click()
  await expect(topContext.locator('.filter-chip')).toHaveCount(0)

  // 3. Right-clicking a task card opens TopicMenu near cursor; every menuitem has an SVG icon; 更改状态 opens cascading submenu with ArrowRight/ArrowLeft.
  const card = page.locator('[data-task="2"]')
  const box = (await card.boundingBox())!
  const clickX = Math.round(box.x + 24)
  const clickY = Math.round(box.y + 18)
  await page.mouse.click(clickX, clickY, { button: 'right' })
  const topicMenu = page.getByRole('menu', { name: '主题操作' })
  await expect(topicMenu).toBeVisible()
  const menuBox = (await topicMenu.boundingBox())!
  expect(Math.abs(menuBox.x - clickX)).toBeLessThan(120)
  expect(Math.abs(menuBox.y - clickY)).toBeLessThan(120)

  const iconAudit = await topicMenu.locator('[role="menuitem"]').evaluateAll(els =>
    els.map(el => ({ text: el.textContent?.trim() ?? '', hasSvg: Boolean(el.querySelector('.ui-menu-icon svg')) })),
  )
  expect(iconAudit.length).toBeGreaterThan(8)
  expect(iconAudit.every(item => item.hasSvg)).toBe(true)
  expect(iconAudit.some(item => item.text.includes('移动到…'))).toBe(true)
  expect(iconAudit.some(item => item.text.includes('删除'))).toBe(true)

  const statusTrigger = topicMenu.getByRole('menuitem', { name: /更改状态/ })
  await statusTrigger.focus()
  await page.keyboard.press('ArrowRight')
  const statusSubmenu = page.getByRole('menu', { name: '任务状态' })
  await expect(statusSubmenu).toBeVisible()
  await expect(statusSubmenu.getByRole('menuitemradio').first()).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await expect(statusSubmenu).toHaveCount(0)
  await expect(statusTrigger).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(topicMenu).toHaveCount(0)

  // 4. Outline view completed items render .outline-state-pill with crisp visible border and readable contrast.
  await sidebar.getByRole('button', { name: '大纲', exact: true }).click()
  const outlineView = page.getByTestId('outline-view')
  await expect(outlineView).toBeVisible()
  const donePill = outlineView.locator('.outline-state-pill[data-state="done"]').first()
  await expect(donePill).toBeVisible()
  const pillStyle = await donePill.evaluate(el => {
    const cs = getComputedStyle(el)
    return { borderWidth: cs.borderTopWidth, borderColor: cs.borderTopColor, fontWeight: Number(cs.fontWeight) }
  })
  expect(pillStyle.borderWidth).toBe('1px')
  expect(pillStyle.borderColor).not.toBe('rgba(0, 0, 0, 0)')
  expect(pillStyle.fontWeight).toBeGreaterThanOrEqual(600)

  // 5. Settings dialog renders grouped rail, omits 依赖图 from startup view, and requires 2-step reset confirmation.
  await settingsBtn.click()
  const settings = page.getByRole('dialog', { name: '设置' })
  await expect(settings).toBeVisible()
  for (const group of ['偏好设置', '数据与同步', '集成与帮助']) {
    await expect(settings.getByText(group, { exact: true })).toBeVisible()
  }
  const startupOptions = await settings.getByLabel('下次启动打开').locator('option').allTextContents()
  expect(startupOptions).not.toContain('依赖图')
  await settings.getByLabel('固定侧栏').uncheck()
  await settings.getByRole('button', { name: '恢复默认设置' }).click()
  await expect(settings.getByRole('button', { name: '确认恢复' })).toBeVisible()
  // Clicking reset once must NOT wipe preferences until confirmed
  await expect(settings.getByLabel('固定侧栏')).not.toBeChecked()
  await settings.getByRole('button', { name: '确认恢复' }).click()
  await expect(settings.getByLabel('固定侧栏')).toBeChecked()
  await settings.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(settings).toHaveCount(0)
})

test('Wave 2 holistic UX: global shortcuts, one-click close/toggle, single-key switch, backdrop dismiss, clear-all filters, and non-overlapping inspector chrome', async ({ app, page }) => {
  await openMind(page, app)

  // 1. Cmd/Ctrl+, toggles Settings open AND closed; sticky × close stays visible & works after scrolling Sync tab.
  await page.keyboard.press(mod + '+,')
  const settings = page.getByRole('dialog', { name: '设置' })
  await expect(settings).toBeVisible()
  await page.keyboard.press(mod + '+,')
  await expect(settings).toHaveCount(0)

  await page.keyboard.press(mod + '+,')
  await expect(settings).toBeVisible()
  await settings.getByRole('tab', { name: '同步' }).click()
  const settingsScroll = settings.locator('.settings-pane-body')
  await settingsScroll.evaluate(el => { el.scrollTop = el.scrollHeight })
  const closeSettingsBtn = settings.getByRole('button', { name: '关闭', exact: true })
  await expect(closeSettingsBtn).toBeInViewport()
  await closeSettingsBtn.click()
  await expect(settings).toHaveCount(0)

  // 2. Alt+1..5 switches all 5 views cleanly, and ? opens & toggles ShortcutGuideDialog globally from Outline & Board.
  await page.keyboard.press('Alt+Digit2')
  await expect(page.getByTestId('outline-view')).toBeVisible()
  await page.keyboard.press('?')
  const shortcutDialog = page.getByRole('dialog', { name: '导图快捷键' })
  await expect(shortcutDialog).toBeVisible()
  await page.keyboard.press('?')
  await expect(shortcutDialog).toHaveCount(0)

  await page.keyboard.press('Alt+Digit3')
  await expect(page.getByRole('region', { name: '任务看板' })).toBeVisible()
  // Board card click opens Inspector while top-right .workspace-tools remains clickable (not hidden under Inspector).
  await page.locator('.board-card').first().click()
  const inspector = page.getByRole('complementary', { name: '任务详情' })
  await expect(inspector).toBeVisible()
  const toolsBox = (await page.locator('.workspace-tools').boundingBox())!
  const inspectorBox = (await inspector.boundingBox())!
  expect(toolsBox.x + toolsBox.width).toBeLessThanOrEqual(inspectorBox.x + 2)
  await page.keyboard.press('Escape')
  await expect(inspector).toHaveCount(0)

  // ? also opens & closes ShortcutGuideDialog from Board view.
  await page.keyboard.press('?')
  await expect(shortcutDialog).toBeVisible()
  // EditorDialog backdrop click closes clean dialogs.
  await page.mouse.click(12, 12)
  await expect(shortcutDialog).toHaveCount(0)

  await page.keyboard.press('Alt+Digit4')
  await expect(page.getByTestId('timeline-view')).toBeVisible()
  await page.keyboard.press('Alt+Digit5')
  await expect(page.getByTestId('daily-focus-view')).toBeVisible()
  // Search button is hidden on daily views (matching options button).
  await expect(page.getByRole('button', { name: '打开任务搜索' })).toHaveCount(0)
  await page.keyboard.press('Alt+Digit1')
  await expect(page.getByTestId('mind-scroll')).toBeVisible()

  // 3. Cmd/Ctrl+\ toggles the sidebar cleanly.
  const sidebar = page.getByRole('complementary', { name: '工作区导航' })
  await expect(sidebar).toBeVisible()
  await page.keyboard.press(mod + '+\\')
  await expect(sidebar).toHaveCount(0)
  await page.keyboard.press(mod + '+\\')
  await expect(sidebar).toBeVisible()

  // 4. Settings -> 快捷键 one-click 单键快捷键 toggle disables bare D/I/M while keeping Esc & modifier shortcuts working.
  await page.keyboard.press(mod + '+,')
  await expect(settings).toBeVisible()
  await settings.getByRole('tab', { name: '快捷键' }).click()
  const singleKeySwitch = settings.getByRole('switch', { name: /单键快捷键/ })
  await expect(singleKeySwitch).toBeChecked()
  await singleKeySwitch.uncheck()
  await expect(singleKeySwitch).not.toBeChecked()
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)

  const card = page.locator('[data-task="2"]')
  await card.click()
  const stateBefore = await card.getAttribute('data-state')
  await page.keyboard.press('d')
  await expect(card).toHaveAttribute('data-state', stateBefore!)
  await page.keyboard.press('i')
  await expect(inspector).toHaveCount(0)
  await page.keyboard.press('m')
  await expect(page.getByRole('region', { name: '小地图', exact: true })).toHaveCount(0)

  // Re-enable single-key shortcuts cleanly via Cmd/Ctrl+, (modifier shortcut still works!).
  await page.keyboard.press(mod + '+,')
  await expect(settings).toBeVisible()
  await settings.getByRole('tab', { name: '快捷键' }).click()
  await settings.getByRole('switch', { name: /单键快捷键/ }).check()
  await page.keyboard.press(mod + '+,')
  await expect(settings).toHaveCount(0)

  await card.click()
  await page.keyboard.press('i')
  await expect(inspector).toBeVisible()

  // 5. Pressing Esc inside TaskInspector inline input cancels/blurs input without closing Inspector.
  const criterionInput = inspector.getByLabel('添加验收标准')
  await criterionInput.fill('临时条目')
  await criterionInput.press('Escape')
  await expect(criterionInput).toHaveValue('')
  await expect(inspector).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(inspector).toHaveCount(0)

  // 6. CommandPalette has clickable clear-query × and close × buttons.
  await page.keyboard.press(mod + '+k')
  const palette = page.getByTestId('command-palette')
  await expect(palette).toBeVisible()
  const paletteInput = palette.getByRole('combobox')
  await paletteInput.fill('看板')
  await palette.getByRole('button', { name: '清空搜索', exact: true }).click()
  await expect(paletteInput).toHaveValue('')
  await palette.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(palette).toHaveCount(0)

  // 7. Top bar shows one-click 清除全部 when 2+ filters are active.
  await page.getByRole('button', { name: '工作区选项', exact: true }).click()
  const options = page.getByRole('region', { name: '工作区选项' })
  await options.getByLabel('按状态筛选').selectOption('ready')
  await options.getByLabel('按重要等级筛选').selectOption('any')
  await page.keyboard.press('Escape')
  const clearAll = page.locator('.workspace-context').getByRole('button', { name: '清除全部' })
  await expect(clearAll).toBeVisible()
  await clearAll.click()
  await expect(page.locator('.workspace-context .filter-chip')).toHaveCount(0)
})
