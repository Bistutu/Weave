import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Locator, Page } from '@playwright/test'
import type { Snapshot, Task } from '../web/src/model'
import {
  closeCoveredPage,
  expect,
  gotoPage,
  newCoveredPage,
  openMind,
  openOptions,
  openWorkspace,
  openZoomControls,
  reloadPage,
  requestJSON,
  test,
} from './fixture'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

function shanghaiIsoOffset(deltaDays: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const year = Number(parts.find(part => part.type === 'year')!.value)
  const month = Number(parts.find(part => part.type === 'month')!.value)
  const day = Number(parts.find(part => part.type === 'day')!.value)
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays))
  return shifted.toISOString().slice(0, 10)
}

async function openInteropViaPalette(page: Page) {
  await page.keyboard.press(`${mod}+k`)
  const palette = page.getByTestId('command-palette')
  await expect(palette).toBeVisible()
  const input = palette.getByRole('combobox')
  await input.fill('导出 Markdown')
  await input.press('Enter')
  const dialog = page.getByTestId('interop-dialog')
  await expect(dialog).toBeVisible()
  return dialog
}

async function dispatchImeEscape(target: Locator) {
  await target.evaluate(el => {
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'zhongwen' }))
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }))
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true, cancelable: true }))
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中文' }))
  })
}

test('innermost-out Escape closes Inspector before search, and Search Enter focuses matches in mind, outline, and timeline', async ({ app, page, request }) => {
  const { tasks: [scheduled] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: 1,
    parentId: 0,
    status: 'todo',
    dueAt: shanghaiIsoOffset(2),
    dependsOn: [],
    titles: ['时间轴搜索聚焦目标T1'],
  })

  // 1. MindMap: Search -> Enter focuses card -> I opens Inspector -> Esc #1 closes Inspector preserving search -> Esc #2 closes search
  await openMind(page, app, '?project=1')
  await page.keyboard.press(`${mod}+f`)
  const searchInput = page.getByLabel('搜索任务')
  await expect(searchInput).toBeFocused()
  await searchInput.fill('翻译入口')
  await expect(page.locator('.search-count')).toHaveText('1')
  await searchInput.press('Enter')

  const mindCard2 = page.locator('.mind-node[data-task="2"]')
  await expect(mindCard2).toBeFocused()
  await page.keyboard.press('i')
  const inspector = page.getByRole('complementary', { name: '任务详情' })
  await expect(inspector).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(inspector).toHaveCount(0)
  await expect(searchInput).toBeVisible()
  await expect(searchInput).toHaveValue('翻译入口')
  await expect(mindCard2).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(searchInput).toHaveCount(0)
  await expect(page).not.toHaveURL(/[?&]q=/)

  // 2. OutlineView: Search Enter confirms & focuses matched row, and innermost-out Escape closes Inspector first then search
  await gotoPage(page, app + '/?view=outline&project=1')
  const outline = page.getByTestId('outline-view')
  await expect(outline).toBeVisible()
  await page.keyboard.press(`${mod}+f`)
  await expect(searchInput).toBeFocused()
  await searchInput.fill('翻译入口')
  await expect(page.locator('.search-count')).toHaveText('1')
  await searchInput.press('Enter')

  const outlineRow2 = outline.locator('.outline-row[data-task="2"]')
  await expect(outlineRow2).toBeFocused()
  await page.keyboard.press('i')
  await expect(inspector).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(inspector).toHaveCount(0)
  await expect(searchInput).toBeVisible()
  await expect(searchInput).toHaveValue('翻译入口')
  await expect(outlineRow2).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(searchInput).toHaveCount(0)
  await expect(outline.locator('.outline-row[data-task="1"]')).toBeVisible()

  // 3. TimelineView: Search Enter confirms & focuses matched row, and innermost-out Escape closes Inspector first then search
  await gotoPage(page, app + '/?view=timeline&project=1')
  const timeline = page.getByTestId('timeline-view')
  await expect(timeline).toBeVisible()
  await page.keyboard.press(`${mod}+f`)
  await expect(searchInput).toBeFocused()
  await searchInput.fill('时间轴搜索聚焦目标T1')
  await expect(page.locator('.search-count')).toHaveText('1')
  await searchInput.press('Enter')

  const timelineCell = timeline.locator(`.timeline-row[data-task="${scheduled.id}"] .timeline-task-cell`)
  await expect(timelineCell).toBeFocused()
  await expect(inspector).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(inspector).toHaveCount(0)
  await expect(searchInput).toBeVisible()
  await expect(searchInput).toHaveValue('时间轴搜索聚焦目标T1')
  await expect(timelineCell).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(searchInput).toHaveCount(0)
})

test('restrained TaskInspector chip bar, keyboard-activatable title/notes, and green non-strikethrough Outline done titles', async ({ app, page, request }) => {
  const { tasks: [emptyTask] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: 1,
    parentId: 0,
    status: 'todo',
    dependsOn: [],
    titles: ['极简详情抽屉验证任务'],
  })

  await openMind(page, app, `?project=1&task=${emptyTask.id}`)
  const card = page.locator(`.mind-node[data-task="${emptyTask.id}"]`)
  await card.click()
  await page.keyboard.press('i')

  const inspector = page.getByRole('complementary', { name: '任务详情' })
  await expect(inspector).toBeVisible()

  // Empty task shows quiet empty states and collapses defer field into the unified + Add chip bar
  await expect(inspector.locator('.inspector-schedule')).toHaveClass(/\bis-empty\b/)
  await expect(inspector.locator('.inspector-tags')).toHaveClass(/\bempty\b/)
  await expect(inspector.locator('.inspector-criteria')).toHaveClass(/\bempty\b/)
  await expect(inspector.getByLabel('延后至')).toHaveCount(0)

  const quickAdds = inspector.locator('.inspector-quick-adds')
  await expect(quickAdds.getByRole('button', { name: '添加备注', exact: true })).toBeVisible()
  await expect(quickAdds.getByRole('button', { name: '添加链接', exact: true })).toBeVisible()
  const addDeferChip = quickAdds.getByRole('button', { name: '延后至', exact: true })
  await expect(addDeferChip).toBeVisible()

  // Clicking + 延后至 reveals and focuses the defer date input
  await addDeferChip.click()
  const deferInput = inspector.getByLabel('延后至')
  await expect(deferInput).toBeVisible()
  await expect(deferInput).toBeFocused()
  await expect(addDeferChip).toHaveCount(0)

  // Inline title heading is keyboard-activatable via Enter and Space
  const titleHeading = inspector.locator('.inspector-bar h2')
  await expect(titleHeading).toHaveAttribute('tabindex', '0')
  await titleHeading.focus()
  await page.keyboard.press('Enter')
  const titleInput = inspector.locator('.inspector-title-input')
  await expect(titleInput).toBeFocused()
  await titleInput.fill('键盘激活编辑标题')
  await titleInput.press('Enter')
  await expect(inspector.locator('.inspector-bar h2')).toHaveText('键盘激活编辑标题')
  await expect(inspector.locator('.inspector-bar h2')).toBeFocused()

  await page.keyboard.press('Space')
  await expect(titleInput).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(titleInput).toHaveCount(0)
  await expect(inspector.locator('.inspector-bar h2')).toBeFocused()

  // Inline notes container is keyboard-activatable via Space and Enter
  await quickAdds.getByRole('button', { name: '添加备注', exact: true }).click()
  const noteTextarea = inspector.getByLabel('快速编辑备注')
  await expect(noteTextarea).toBeFocused()
  await noteTextarea.fill('首版备注说明')
  await inspector.getByRole('button', { name: '保存备注', exact: true }).click()

  const notesView = inspector.locator('.task-notes')
  await expect(notesView).toBeVisible()
  await expect(notesView).toHaveAttribute('tabindex', '0')
  await notesView.focus()
  await page.keyboard.press('Space')
  await expect(noteTextarea).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(noteTextarea).toHaveCount(0)
  await expect(notesView).toBeFocused()

  await page.keyboard.press('Enter')
  await expect(noteTextarea).toBeFocused()
  await noteTextarea.fill('键盘回车更新备注')
  await inspector.getByRole('button', { name: '保存备注', exact: true }).click()
  await expect(notesView).toContainText('键盘回车更新备注')

  // OutlineView completed task title uses calm green token with zero line-through decoration
  await gotoPage(page, app + '/?view=outline&project=1')
  const outline = page.getByTestId('outline-view')
  const doneTitle = outline.locator('.outline-row[data-task="1"] .outline-title')
  await expect(doneTitle).toBeVisible()
  await expect(doneTitle).toHaveClass(/\bdone\b/)
  await expect(doneTitle).toHaveCSS('text-decoration-line', 'none')
  await expect(doneTitle).toHaveCSS('color', 'rgb(56, 84, 69)')
})

test('roving tablist navigation in DailyFocusView, WorkspaceInteropDialog, and WorkspaceAgentSettings plus keyboard rows', async ({ app, page, request }) => {
  // Pre-enable MCP so WorkspaceAgentSettings immediately displays its client config tablist
  const grantRes = await request.put(app + '/api/agent/v1/access', {
    headers: { Origin: app },
    data: { enabled: true, projectIds: [1], allowWrite: false, allowImages: false, remember: false },
  })
  expect(grantRes.ok()).toBe(true)

  const { tasks: [scheduled] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: 1,
    parentId: 0,
    status: 'todo',
    dueAt: shanghaiIsoOffset(2),
    dependsOn: [],
    titles: ['键盘排期激活任务R3'],
  })

  // 1. DailyFocusView tablist roving keyboard navigation + keyboard-activatable task row
  await gotoPage(page, app + '/?view=today')
  const daily = page.getByTestId('daily-focus-view')
  await expect(daily).toBeVisible()
  const dailyTabs = daily.getByRole('tablist', { name: '每日执行视图' })
  const todayTab = dailyTabs.getByRole('tab', { name: '今日焦点' })
  const reviewTab = dailyTabs.getByRole('tab', { name: '本周回顾' })

  await todayTab.focus()
  await expect(todayTab).toHaveAttribute('aria-selected', 'true')
  await expect(todayTab).toHaveAttribute('tabindex', '0')
  await expect(reviewTab).toHaveAttribute('tabindex', '-1')

  await page.keyboard.press('ArrowRight')
  await expect(reviewTab).toBeFocused()
  await expect(reviewTab).toHaveAttribute('aria-selected', 'true')

  await page.keyboard.press('ArrowLeft')
  await expect(todayTab).toBeFocused()
  await expect(todayTab).toHaveAttribute('aria-selected', 'true')

  await page.keyboard.press('End')
  await expect(reviewTab).toBeFocused()
  await expect(reviewTab).toHaveAttribute('aria-selected', 'true')

  await page.keyboard.press('Home')
  await expect(todayTab).toBeFocused()
  await expect(todayTab).toHaveAttribute('aria-selected', 'true')

  const dailyRow = daily.locator('.daily-row[data-task="2"]').first()
  await expect(dailyRow).toBeVisible()
  await expect(dailyRow).toHaveAttribute('tabindex', '0')
  await dailyRow.focus()
  await page.keyboard.press('Enter')
  const inspector = page.getByRole('complementary', { name: '任务详情' })
  await expect(inspector).toBeVisible()
  await expect(inspector.locator('.inspector-bar h2')).toHaveText('实现浏览器翻译入口')
  await page.keyboard.press('Escape')
  await expect(inspector).toHaveCount(0)

  // 2. TimelineView keyboard-focusable and Enter-activatable row
  await gotoPage(page, app + '/?view=timeline&project=1')
  const timeline = page.getByTestId('timeline-view')
  const timelineCell = timeline.locator(`.timeline-row[data-task="${scheduled.id}"] .timeline-task-cell`)
  await expect(timelineCell).toBeVisible()
  await expect(timelineCell).toHaveAttribute('tabindex', '0')
  await timelineCell.focus()
  await page.keyboard.press('Enter')
  await expect(inspector).toBeVisible()
  await expect(inspector.locator('.inspector-bar h2')).toHaveText('键盘排期激活任务R3')
  await page.keyboard.press('Escape')
  await expect(inspector).toHaveCount(0)

  // 3. WorkspaceInteropDialog tablist roving keyboard navigation
  const interop = await openInteropViaPalette(page)
  const interopTabs = interop.getByRole('tablist', { name: '操作类型' })
  const exportTab = interopTabs.getByRole('tab', { name: '导出', exact: true })
  const importTab = interopTabs.getByRole('tab', { name: '导入', exact: true })
  await exportTab.focus()
  await expect(exportTab).toHaveAttribute('aria-selected', 'true')

  await page.keyboard.press('ArrowRight')
  await expect(importTab).toBeFocused()
  await expect(importTab).toHaveAttribute('aria-selected', 'true')
  await expect(interop.locator('#interop-panel-import')).toBeVisible()

  await page.keyboard.press('ArrowLeft')
  await expect(exportTab).toBeFocused()
  await expect(exportTab).toHaveAttribute('aria-selected', 'true')
  await expect(interop.locator('#interop-panel-export')).toBeVisible()

  await page.keyboard.press('End')
  await expect(importTab).toBeFocused()
  await page.keyboard.press('Home')
  await expect(exportTab).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(interop).toHaveCount(0)

  // 4. WorkspaceAgentSettings client config tablist roving keyboard navigation
  await page.keyboard.press(`${mod}+,`)
  const settings = page.getByRole('dialog', { name: '设置' })
  await settings.getByRole('tab', { name: 'Agent', exact: true }).click()
  const agentPane = settings.getByRole('tabpanel', { name: 'Agent' })
  const clientTabs = agentPane.getByRole('tablist', { name: '客户端配置' })
  await expect(clientTabs).toBeVisible()

  const claudeTab = clientTabs.getByRole('tab', { name: 'Claude Desktop', exact: true })
  const claudeCodeTab = clientTabs.getByRole('tab', { name: 'Claude Code', exact: true })
  const antigravityTab = clientTabs.getByRole('tab', { name: 'Antigravity', exact: true })
  const jsonTab = clientTabs.getByRole('tab', { name: '通用 JSON', exact: true })

  await claudeTab.focus()
  await expect(claudeTab).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowRight')
  await expect(claudeCodeTab).toBeFocused()
  await expect(claudeCodeTab).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('End')
  await expect(jsonTab).toBeFocused()
  await expect(jsonTab).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowLeft')
  await expect(antigravityTab).toBeFocused()
  await expect(antigravityTab).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Home')
  await expect(claudeTab).toBeFocused()
  await expect(claudeTab).toHaveAttribute('aria-selected', 'true')
})

test('CommandPalette traps Tab focus, keeps tabindex="-1" on options, and flushes debounced query on immediate Enter', async ({ app, page, request }) => {
  const { tasks: [target] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: 1,
    parentId: 0,
    status: 'todo',
    dependsOn: [],
    titles: ['命令面板瞬时回车任务K8'],
  })

  await openMind(page, app, '?project=1')
  await page.keyboard.press(`${mod}+k`)
  const palette = page.getByTestId('command-palette')
  await expect(palette).toBeVisible()
  const input = palette.getByRole('combobox')
  await expect(input).toBeFocused()

  // All listbox options use tabindex="-1" so roving focus stays on combobox
  const options = palette.locator('[role="option"]')
  await expect.poll(async () => await options.count()).toBeGreaterThan(0)
  const allOptionsNegativeTab = await options.evaluateAll(nodes =>
    nodes.every(node => node.getAttribute('tabindex') === '-1'),
  )
  expect(allOptionsNegativeTab).toBe(true)

  // Tab and Shift+Tab wrap strictly inside CommandPalette without escaping
  const closeBtn = palette.locator('.cmdp-close')
  await page.keyboard.press('Shift+Tab')
  await expect(closeBtn).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(input).toBeFocused()

  await input.fill('x')
  const clearBtn = palette.locator('.cmdp-clear')
  await expect(clearBtn).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(clearBtn).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(closeBtn).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(input).toBeFocused()
  expect(await palette.evaluate(el => el.contains(document.activeElement))).toBe(true)

  // Immediate Enter right after fill flushes the 70ms debounce and jumps straight to the matched task
  await input.fill('命令面板瞬时回车任务K8')
  await input.press('Enter')
  await expect(palette).toHaveCount(0)
  await expect(page.locator(`.mind-node[data-task="${target.id}"]`)).toHaveAttribute('aria-selected', 'true')
})

test('documentElement.dataset.motion tracks motion preferences and teleported TopicMenu/TaskMarkPopover honor reduced motion', async ({ app, page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openMind(page, app, '?project=1')
  const html = page.locator('html')
  await expect(html).toHaveAttribute('data-motion', 'expressive')

  // Switch expressive -> quiet -> reduced in Settings -> Motion
  await page.keyboard.press(`${mod}+,`)
  const settings = page.getByRole('dialog', { name: '设置' })
  await settings.getByRole('tab', { name: '动效', exact: true }).click()
  const motionSelect = settings.getByLabel('动效风格')

  await motionSelect.selectOption('quiet')
  await expect(html).toHaveAttribute('data-motion', 'quiet')

  await motionSelect.selectOption('reduced')
  await expect(html).toHaveAttribute('data-motion', 'reduced')
  await settings.getByRole('button', { name: '关闭', exact: true }).click()

  // Teleported TopicMenu lives under document.body and honors [data-motion="reduced"] from <html>
  const card2 = page.locator('.mind-node[data-task="2"]')
  await card2.click()
  await page.keyboard.press('Shift+F10')
  const topicMenu = page.getByRole('menu', { name: '主题操作' })
  await expect(topicMenu).toBeVisible()
  expect(await topicMenu.evaluate(el => el.parentElement === document.body)).toBe(true)
  await expect(topicMenu).toHaveCSS('transition-duration', '0s')
  await expect(topicMenu).toHaveCSS('animation-name', 'none')
  await expect(topicMenu.locator('.ui-menu-item').first()).toHaveCSS('transition-duration', '0s')
  await page.keyboard.press('Escape')
  await expect(topicMenu).toHaveCount(0)

  // Teleported TaskMarkPopover lives under document.body and honors [data-motion="reduced"] from <html>
  await page.keyboard.press('e')
  const markPopover = page.getByRole('dialog', { name: '重要等级与表情标记' })
  await expect(markPopover).toBeVisible()
  expect(await markPopover.evaluate(el => el.parentElement === document.body)).toBe(true)
  await expect(markPopover).toHaveCSS('transition-duration', '0s')
  await expect(markPopover).toHaveCSS('animation-name', 'none')
  await expect(markPopover.locator('.mark-emoji-btn').first()).toHaveCSS('transition-duration', '0s')
  await page.keyboard.press('Escape')
  await expect(markPopover).toHaveCount(0)

  // System prefers-reduced-motion overrides expressive immediately and survives pre-paint reload
  await page.keyboard.press(`${mod}+,`)
  await settings.getByRole('tab', { name: '动效', exact: true }).click()
  await motionSelect.selectOption('expressive')
  await expect(html).toHaveAttribute('data-motion', 'expressive')
  await settings.getByRole('button', { name: '关闭', exact: true }).click()

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(html).toHaveAttribute('data-motion', 'reduced')
  await reloadPage(page)
  await expect(html).toHaveAttribute('data-motion', 'reduced')
})

test('FocusTimerPill ticks live, centers cleanly without overlapping docked sidebar or Inspector, and closes cleanly', async ({ app, page }) => {
  await page.setViewportSize({ width: 1024, height: 720 })
  await openMind(page, app, '?project=1&task=2')

  const sidebar = page.getByRole('complementary', { name: '工作区导航' })
  await expect(sidebar).toBeVisible()
  const main = page.locator('main.main-workspace')

  await page.keyboard.press('Shift+F')
  const pill = page.getByTestId('focus-timer-pill')
  await expect(pill).toBeVisible()

  // Centered within main workspace and strictly clear of docked sidebar
  const sidebarBox = (await sidebar.boundingBox())!
  const mainBox = (await main.boundingBox())!
  const pillBox = (await pill.boundingBox())!
  expect(pillBox.x).toBeGreaterThanOrEqual(sidebarBox.x + sidebarBox.width)
  const pillCenter = pillBox.x + pillBox.width / 2
  const mainCenter = mainBox.x + mainBox.width / 2
  expect(Math.abs(pillCenter - mainCenter)).toBeLessThan(8)

  // Opening TaskInspector shifts the pill to stay clear of both docked sidebar and Inspector
  await page.locator('.mind-node[data-task="2"]').click()
  await page.keyboard.press('i')
  const inspector = page.getByRole('complementary', { name: '任务详情' })
  await expect(inspector).toBeVisible()
  await expect(pill).toHaveClass(/\binspecting\b/)
  await expect.poll(async () => {
    const [sb, ins, p] = await Promise.all([sidebar.boundingBox(), inspector.boundingBox(), pill.boundingBox()])
    return Boolean(sb && ins && p && p.x >= sb.x + sb.width && p.x + p.width <= ins.x + 1)
  }).toBe(true)

  // Wall-clock stopwatch advances live without arbitrary sleeps, and close button dismisses cleanly
  await pill.getByRole('button', { name: '正计时', exact: true }).click()
  const clock = pill.getByTestId('focus-timer-clock')
  await expect(clock).toHaveText('00:00')
  await expect(clock).not.toHaveText('00:00')

  await pill.getByRole('button', { name: '取消专注', exact: true }).click()
  await expect(pill).toHaveCount(0)
})

test('MindMap Escape closes TopicMenu without clearing selection, Two-Sided & Org-Chart navigate directionally, and LOD auto-zooms on Enter', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const scroll = page.getByTestId('mind-scroll')
  const card2 = page.locator('.mind-node[data-task="2"]')
  const card3 = page.locator('.mind-node[data-task="3"]')
  const card4 = page.locator('.mind-node[data-task="4"]')

  // 1. Escape closes TopicMenu without double-firing or clearing node selection
  await card2.click()
  await expect(card2).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Shift+F10')
  const topicMenu = page.getByRole('menu', { name: '主题操作' })
  await expect(topicMenu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(topicMenu).toHaveCount(0)
  await expect(card2).toHaveAttribute('aria-selected', 'true')
  await expect(card2).toBeFocused()

  // Also verify MindMap keydown menuOpen() guard when focus is on card while TopicMenu is open
  await card2.click({ button: 'right' })
  await expect(topicMenu).toBeVisible()
  await card2.focus()
  await page.keyboard.press('Escape')
  await expect(topicMenu).toHaveCount(0)
  await expect(card2).toHaveAttribute('aria-selected', 'true')

  // 2. Two-Sided layout renders left/right sides and navigates directionally with arrow keys
  await page.keyboard.press(`${mod}+k`)
  const palette = page.getByTestId('command-palette')
  await palette.getByRole('combobox').fill('双向导图')
  await palette.getByRole('option', { name: /双向导图/ }).click()
  await expect(scroll).toHaveAttribute('data-mind-layout', 'two-sided')
  await expect.poll(async () => await page.locator('.mind-mark[data-side="left"]').count()).toBeGreaterThan(0)
  await expect.poll(async () => await page.locator('.mind-mark[data-side="right"]').count()).toBeGreaterThan(0)

  // Task 2 sits on left side in project 1: ArrowLeft goes outward to child 3, ArrowDown to sibling 4, ArrowRight back to parent 2
  await card2.click()
  await expect(page.locator('.mind-mark[data-side="left"] .mind-node[data-task="2"]')).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await expect(card3).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowDown')
  await expect(card4).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowRight')
  await expect(card2).toHaveAttribute('aria-selected', 'true')

  // Focused branch centers Task 2 with children split right (Task 3) & left (Task 4)
  await page.keyboard.press('f')
  await expect(page.locator('.mind-mark[data-side="center"] .mind-node[data-task="2"]')).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(card3).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowLeft')
  await expect(card2).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowLeft')
  await expect(card4).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowRight')
  await expect(card2).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Escape')
  await expect(page).not.toHaveURL(/[?&]branch=/)

  // 3. Org-Chart layout renders downward hierarchy and navigates with ArrowDown/ArrowRight/ArrowLeft/ArrowUp
  await page.keyboard.press(`${mod}+k`)
  await palette.getByRole('combobox').fill('组织架构图')
  await palette.getByRole('option', { name: /组织架构图/ }).click()
  await expect(scroll).toHaveAttribute('data-mind-layout', 'org-chart')
  await expect(page.locator('.mind-mark[data-side="down"] .mind-node[data-task="2"]')).toBeVisible()

  const parentBox = (await card2.boundingBox())!
  const child3Box = (await card3.boundingBox())!
  const child4Box = (await card4.boundingBox())!
  expect(child3Box.y).toBeGreaterThan(parentBox.y + parentBox.height - 2)
  expect(child4Box.x).toBeGreaterThan(child3Box.x)

  await card2.click()
  await page.keyboard.press('ArrowDown')
  await expect(card3).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowRight')
  await expect(card4).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowLeft')
  await expect(card3).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowUp')
  await expect(card2).toHaveAttribute('aria-selected', 'true')

  // Return to default right layout before LOD inline-edit verification
  await page.keyboard.press(`${mod}+k`)
  await palette.getByRole('combobox').fill('逻辑图')
  await palette.getByRole('option', { name: /逻辑图（向右）/ }).click()
  await expect(scroll).toHaveAttribute('data-mind-layout', 'right')

  // 4. Zoomed-out LOD (< 0.55) auto-zooms to >= 80% when pressing Enter to inline-edit a topic
  await card2.click()
  const zoomControls = await openZoomControls(page)
  await zoomControls.getByRole('button', { name: '选择缩放比例', exact: true }).click()
  await page.getByRole('button', { name: '25%', exact: true }).click()
  await expect(scroll).toHaveAttribute('data-lod', 'true')
  await expect(page.getByTestId('mind-node')).toHaveCount(0)
  await expect(page.getByLabel('导图缩放比例')).toHaveText('25%')

  await scroll.focus()
  await expect(scroll).toBeFocused()
  await page.keyboard.press('Enter')

  await expect.poll(async () => Number((await page.getByLabel('导图缩放比例').textContent())?.replace('%', ''))).toBeGreaterThanOrEqual(80)
  await expect(scroll).not.toHaveAttribute('data-lod', 'true')
  const topicEditor = page.locator('[data-topic-editor]')
  await expect(topicEditor).toBeVisible()
  await expect(topicEditor).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(topicEditor).toHaveCount(0)
})

test('CJK IME composition Escape guards protect search input and open dialogs mid-composition', async ({ app, page }) => {
  await openMind(page, app, '?project=1')

  // 1. Search input: compositionstart -> Escape -> compositionend keeps search open and query intact
  await page.keyboard.press(`${mod}+f`)
  const searchInput = page.getByLabel('搜索任务')
  await expect(searchInput).toBeFocused()
  await searchInput.fill('翻译入口')
  await expect(page.locator('.search-count')).toHaveText('1')

  await searchInput.evaluate(el => {
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: 'fanyi' }))
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: false, bubbles: true, cancelable: true }))
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }))
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '翻译入口' }))
  })
  await expect(searchInput).toBeVisible()
  await expect(searchInput).toHaveValue('翻译入口')

  // Plain Escape after composition ends closes search normally
  await page.keyboard.press('Escape')
  await expect(searchInput).toHaveCount(0)

  // 2. CommandPalette stays open when Escape fires during IME composition
  await page.keyboard.press(`${mod}+k`)
  const palette = page.getByTestId('command-palette')
  const paletteInput = palette.getByRole('combobox')
  await expect(paletteInput).toBeFocused()
  await paletteInput.fill('测试')
  await dispatchImeEscape(paletteInput)
  await expect(palette).toBeVisible()
  await expect(paletteInput).toHaveValue('测试')
  await page.keyboard.press('Escape')
  await expect(palette).toHaveCount(0)

  // 3. QuickCaptureDialog stays open when Escape fires during IME composition
  await page.keyboard.press(`${mod}+Shift+N`)
  const capture = page.getByTestId('quick-capture-dialog')
  const captureTitle = capture.getByLabel('任务标题')
  await expect(captureTitle).toBeFocused()
  await captureTitle.fill('中文速记草稿')
  await dispatchImeEscape(captureTitle)
  await expect(capture).toBeVisible()
  await expect(captureTitle).toHaveValue('中文速记草稿')
  await page.keyboard.press('Escape')
  await expect(capture).toHaveCount(0)

  // 4. WorkspaceInteropDialog stays open when Escape fires during IME composition
  const interop = await openInteropViaPalette(page)
  await interop.getByRole('tab', { name: '导入', exact: true }).click()
  const interopName = interop.getByLabel('新项目名称（可选）')
  await interopName.fill('中文导入项目')
  await dispatchImeEscape(interopName)
  await expect(interop).toBeVisible()
  await expect(interopName).toHaveValue('中文导入项目')
  await page.keyboard.press('Escape')
  await expect(interop).toHaveCount(0)
})

test('recurring task rollover spawns next occurrence on completion and persists after reload', async ({ app, page, request }) => {
  const title = '每周例会循环验收R7'
  const { tasks: [recurring] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: 1,
    parentId: 0,
    status: 'todo',
    tags: ['recurring-e2e'],
    dependsOn: [],
    titles: [title],
  })

  await openMind(page, app, `?project=1&task=${recurring.id}`)
  const originalCard = page.locator(`.mind-node[data-task="${recurring.id}"]`)
  await originalCard.click()
  await page.keyboard.press('i')

  const inspector = page.getByRole('complementary', { name: '任务详情' })
  await expect(inspector).toBeVisible()

  await inspector.getByLabel('截止日期').fill('2026-12-25')
  await expect.poll(async () => (await requestJSON<Task>(request, app, `/api/tasks/${recurring.id}`)).dueAt?.slice(0, 10)).toBe('2026-12-25')
  await inspector.getByLabel('重复周期').selectOption('weekly')
  await expect.poll(async () => (await requestJSON<Task>(request, app, `/api/tasks/${recurring.id}`)).recurrenceRule).toBe('weekly')

  // Mark recurring task done -> backend spawns the next weekly sibling immediately
  await inspector.getByLabel('更新状态').selectOption('done')
  await expect(originalCard).toHaveAttribute('data-state', 'done')

  await expect.poll(async () => {
    const snap = await requestJSON<Snapshot>(request, app, '/api/workspace')
    return snap.tasks.filter(t => t.title === title).length
  }).toBe(2)

  const snapAfter = await requestJSON<Snapshot>(request, app, '/api/workspace')
  const spawned = snapAfter.tasks.find(t => t.title === title && t.id !== recurring.id)!
  expect(spawned).toBeTruthy()
  expect(spawned.status).toBe('todo')
  expect(spawned.recurrenceRule).toBe('weekly')
  expect(spawned.dueAt?.slice(0, 10)).toBe('2027-01-01')
  expect(spawned.tags).toEqual(['recurring-e2e'])

  // Spawned occurrence renders live in UI and persists with shifted dueAt & recurrenceRule after reload
  const spawnedCard = page.locator(`.mind-node[data-task="${spawned.id}"]`)
  await expect(spawnedCard).toBeVisible()
  await expect(spawnedCard).toHaveAttribute('data-state', 'todo')

  await reloadPage(page)
  const reloadedSpawned = page.locator(`.mind-node[data-task="${spawned.id}"]`)
  await expect(reloadedSpawned).toBeVisible()
  await expect(reloadedSpawned).toHaveAttribute('data-state', 'todo')
  await reloadedSpawned.click()
  await page.keyboard.press('i')
  await expect(inspector.getByLabel('截止日期')).toHaveValue('2027-01-01')
  await expect(inspector.getByLabel('重复周期')).toHaveValue('weekly')
  await expect(inspector.getByText('#recurring-e2e')).toBeVisible()
})

test('WorkspaceInteropDialog exports and re-imports OPML and Mermaid (mindmap & flowchart) cleanly', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1')
  const dialog = await openInteropViaPalette(page)

  // 1. Export OPML and verify XML structure
  const opmlHref = await dialog.getByRole('link', { name: /OPML/ }).getAttribute('href')
  expect(opmlHref).toContain('/api/v1/export/opml?projectId=1')
  const opmlResp = await request.get(app + opmlHref!)
  expect(opmlResp.ok()).toBe(true)
  const opmlXml = await opmlResp.text()
  expect(opmlXml).toContain('<opml')
  expect(opmlXml).toContain('实现浏览器翻译入口')
  expect(opmlXml).toContain('截图复评与验收')

  // 2. Export Mermaid mindmap and flowchart
  const mermaidType = dialog.getByLabel('Mermaid 图表类型')
  const mermaidLink = dialog.getByRole('link', { name: /下载 \.mmd/ })
  await expect(mermaidType).toHaveValue('mindmap')
  const mindmapHref = await mermaidLink.getAttribute('href')
  expect(mindmapHref).toContain('/api/v1/export/mermaid?projectId=1&format=mindmap')
  const mindmapResp = await request.get(app + mindmapHref!)
  expect(mindmapResp.ok()).toBe(true)
  const mindmapText = await mindmapResp.text()
  expect(mindmapText).toContain('mindmap')
  expect(mindmapText).toContain('实现浏览器翻译入口')

  await mermaidType.selectOption('flowchart')
  const flowHref = await mermaidLink.getAttribute('href')
  expect(flowHref).toContain('/api/v1/export/mermaid?projectId=1&format=flowchart')
  const flowResp = await request.get(app + flowHref!)
  expect(flowResp.ok()).toBe(true)
  const flowText = await flowResp.text()
  expect(flowText).toContain('flowchart')
  expect(flowText).toContain('实现浏览器翻译入口')

  // 3. Re-import OPML into a new project via UI
  await dialog.getByRole('tab', { name: '导入', exact: true }).click()
  await dialog.getByLabel('导入格式').selectOption('opml')
  await dialog.getByLabel('新项目名称（可选）').fill('OPML 闭环项目')
  await dialog.getByLabel('导入文本内容').fill(opmlXml)
  await dialog.getByRole('button', { name: '开始导入', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByTestId('mind-node').filter({ hasText: '实现浏览器翻译入口' })).toBeVisible()
  await expect(page.getByTestId('mind-node').filter({ hasText: '截图复评与验收' })).toBeVisible()

  // 4. Re-import Mermaid flowchart into a new project via UI
  const dialog2 = await openInteropViaPalette(page)
  await dialog2.getByRole('tab', { name: '导入', exact: true }).click()
  await dialog2.getByLabel('导入格式').selectOption('mermaid')
  await dialog2.getByLabel('新项目名称（可选）').fill('Mermaid 闭环项目')
  await dialog2.getByLabel('导入文本内容').fill(flowText)
  await dialog2.getByRole('button', { name: '开始导入', exact: true }).click()
  await expect(dialog2).toHaveCount(0)
  await expect(page.getByTestId('mind-node').filter({ hasText: '实现浏览器翻译入口' })).toBeVisible()

  const snap = await requestJSON<Snapshot>(request, app, '/api/workspace')
  const opmlProject = snap.projects.find(p => p.name === 'OPML 闭环项目')
  const mermaidProject = snap.projects.find(p => p.name === 'Mermaid 闭环项目')
  expect(opmlProject).toBeTruthy()
  expect(mermaidProject).toBeTruthy()
  expect(snap.tasks.filter(t => t.projectId === opmlProject!.id).length).toBeGreaterThanOrEqual(4)
  expect(snap.tasks.filter(t => t.projectId === mermaidProject!.id).length).toBeGreaterThanOrEqual(4)
})

test('full .parallel backup export, destructive delete + empty trash, and restore round-trip reappear live in UI', async ({ app, page, request }) => {
  const title = '灾难恢复验证核心任务B9'
  const { tasks: [target] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: 1,
    parentId: 0,
    status: 'todo',
    notes: '备份恢复校验关键备注',
    tags: ['backup-e2e'],
    dependsOn: [],
    titles: [title],
  })

  await openMind(page, app, '?project=1')
  const targetCard = page.locator(`.mind-node[data-task="${target.id}"]`)
  await expect(targetCard).toBeVisible()

  // 1. Export .parallel SQLite backup via Settings -> Data
  await (await openOptions(page)).getByRole('button', { name: /^设置/ }).click()
  const settings = page.getByRole('dialog', { name: '设置' })
  await settings.getByRole('tab', { name: '数据', exact: true }).click()
  const dataPane = settings.locator('#settings-pane-data')
  const saved = page.waitForEvent('download')
  await dataPane.getByRole('button', { name: '保存备份…', exact: true }).click()
  const download = await saved
  expect(download.suggestedFilename()).toMatch(/^weave-.*\.parallel$/)
  const backupBytes = await readFile((await download.path())!)
  expect(backupBytes.subarray(0, 15).toString()).toBe('SQLite format 3')
  await settings.getByRole('button', { name: '关闭', exact: true }).click()

  // 2. Delete task via UI and permanently empty Trash via Settings -> Trash
  await targetCard.click()
  await page.keyboard.press('Delete')
  const deleteDialog = page.getByRole('dialog', { name: '删除任务' })
  await expect(deleteDialog).toBeVisible()
  await deleteDialog.getByRole('button', { name: '确认删除', exact: true }).click()
  await expect(targetCard).toHaveCount(0)

  await page.keyboard.press(`${mod}+,`)
  await settings.getByRole('tab', { name: '回收站', exact: true }).click()
  const trashPane = settings.getByRole('tabpanel', { name: '回收站' })
  await expect(trashPane).toContainText(title)
  await trashPane.getByRole('button', { name: '清空回收站', exact: true }).click()
  await trashPane.getByRole('button', { name: '确认清空', exact: true }).click()
  await expect(trashPane).toContainText('回收站为空')

  const afterPurge = await requestJSON<Snapshot>(request, app, '/api/workspace')
  expect(afterPurge.tasks.some(t => t.title === title)).toBe(false)

  // 3. Restore .parallel backup via Settings -> Data and verify restored task reappears live
  await settings.getByRole('tab', { name: '数据', exact: true }).click()
  await dataPane.getByLabel('备份文件').setInputFiles({
    name: download.suggestedFilename(),
    mimeType: 'application/octet-stream',
    buffer: backupBytes,
  })
  await dataPane.getByRole('button', { name: '导入副本', exact: true }).click()
  await expect(dataPane.getByRole('status')).toContainText('已导入')
  await settings.getByRole('button', { name: '关闭', exact: true }).click()

  const sidebar = await openWorkspace(page)
  const restoredProjectBtn = sidebar.getByRole('button', { name: /FluentRead（副本）/ })
  await expect(restoredProjectBtn).toBeVisible()
  await restoredProjectBtn.click()

  const restoredCard = page.getByTestId('mind-node').filter({ hasText: title })
  await expect(restoredCard).toBeVisible()
  await restoredCard.click()
  await page.keyboard.press('i')
  const inspector = page.getByRole('complementary', { name: '任务详情' })
  await expect(inspector).toContainText('备份恢复校验关键备注')
  await expect(inspector.getByText('#backup-e2e')).toBeVisible()
})

test('multi-window live SSE updates sync UI edits and direct HTTP API mutations without manual reload', async ({ app, page, context, request }) => {
  const sse1 = page.waitForResponse(res => res.url().includes('/api/agent/v1/revisions') && res.status() === 200)
  await openMind(page, app, '?project=1')
  await sse1

  const page2 = await newCoveredPage(context)
  try {
    const sse2 = page2.waitForResponse(res => res.url().includes('/api/agent/v1/revisions') && res.status() === 200)
    await openMind(page2, app, '?project=1')
    await sse2

    // 1. UI inline edit in page1 propagates live to page2
    const card2Page1 = page.locator('.mind-node[data-task="2"]')
    await card2Page1.click()
    await page.keyboard.press('F2')
    const inlineEditor = page.locator('[data-topic-editor]')
    await expect(inlineEditor).toBeFocused()
    await inlineEditor.fill('跨窗口实时同步标题W2')
    await inlineEditor.press('Enter')
    await expect(card2Page1).toContainText('跨窗口实时同步标题W2')
    await expect(page2.locator('.mind-node[data-task="2"]')).toContainText('跨窗口实时同步标题W2')

    // 2. Agent HTTP API writes (/api/agent/v1/*) propagate via real SSE (/api/agent/v1/revisions) to BOTH pages without BroadcastChannel
    const grantRes = await request.put(`${app}/api/agent/v1/access`, {
      headers: { Origin: app },
      data: { enabled: true, projectIds: [1], allowWrite: true, allowImages: false, remember: false },
    })
    expect(grantRes.ok()).toBe(true)
    const { token } = await grantRes.json() as { token: string }
    const agentHeaders = { Authorization: `Bearer ${token}`, Origin: app }

    const createRes = await request.post(`${app}/api/agent/v1/plans`, {
      headers: agentHeaders,
      data: {
        projectId: 1,
        requestId: randomUUID(),
        items: [{ key: 'sse1', title: '纯 SSE 实时广播任务W9', status: 'todo' }],
      },
    })
    expect(createRes.status()).toBe(201)
    const { tasks: [apiTask] } = await createRes.json() as { tasks: Task[] }
    await expect(page.locator(`.mind-node[data-task="${apiTask.id}"]`)).toContainText('纯 SSE 实时广播任务W9')
    await expect(page2.locator(`.mind-node[data-task="${apiTask.id}"]`)).toContainText('纯 SSE 实时广播任务W9')

    const statusResp = await request.patch(`${app}/api/agent/v1/tasks/${apiTask.id}`, {
      headers: agentHeaders,
      data: { status: 'doing', version: apiTask.version, requestId: randomUUID() },
    })
    expect(statusResp.ok()).toBe(true)
    await expect(page.locator(`.mind-node[data-task="${apiTask.id}"]`)).toHaveAttribute('data-state', 'doing')
    await expect(page2.locator(`.mind-node[data-task="${apiTask.id}"]`)).toHaveAttribute('data-state', 'doing')
  } finally {
    await closeCoveredPage(page2)
  }
})
