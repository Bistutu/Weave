import { readFileSync } from 'node:fs'
import { expect, inspectSelected, openMind, openOptions, reloadPage, requestJSON, test } from './fixture'
import type { Task } from '../web/src/model'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
const releaseMeta = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string
  macosBuildVersion: string
}
const expectedVersionLabel = `v${releaseMeta.version} build ${releaseMeta.macosBuildVersion}`

test('Agent Cockpit Drawer: quiet sidebar badge, live TTL lease release, keyboard J/K/A/R triage, and acceptance criteria progress', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1')
  const sidebar = page.getByRole('complementary', { name: '工作区导航' })

  // 1. Quiet sidebar badge is hidden when running + pendingReview === 0
  await expect(sidebar.getByTestId('sidebar-agent-badge')).toHaveCount(0)

  // Always openable via Cmd/Ctrl+K even when empty
  await page.keyboard.press(`${mod}+k`)
  const palette = page.getByTestId('command-palette')
  await palette.getByRole('combobox').fill('Agent 指挥台')
  await palette.getByRole('option', { name: '打开 Agent 指挥台' }).click()
  const drawer = page.getByTestId('agent-cockpit-drawer')
  await expect(drawer).toBeVisible()
  await expect(drawer.getByTestId('cockpit-empty')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(drawer).toHaveCount(0)

  // 2. Enable MCP write access for project 1
  const grantRes = await request.put(app + '/api/agent/v1/access', {
    headers: { Origin: app },
    data: { enabled: true, projectIds: [1], allowWrite: true, allowImages: false, remember: false },
  })
  expect(grantRes.ok()).toBe(true)
  const grant = await grantRes.json() as { token: string }
  const agentHeaders = { Authorization: `Bearer ${grant.token}`, Origin: app }

  // Create two tasks + a downstream task blocked by task A
  const { tasks: [taskA, taskB] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: 1, parentId: 0, status: 'todo', dependsOn: [],
    acceptanceCriteria: [
      { text: 'Unit tests pass', done: true },
      { text: 'Dark mode verified', done: false },
    ],
    titles: ['Cockpit 验收任务 A', 'Cockpit 验收任务 B'],
  })
  const { tasks: [downstream] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: 1, parentId: 0, status: 'todo', dependsOn: [taskA.id],
    titles: ['Cockpit 下游解锁任务'],
  })

  // Claim taskA (active running lease)
  const claimA = await request.post(`${app}/api/agent/v1/tasks/${taskA.id}/claim`, {
    headers: agentHeaders,
    data: { agentName: 'codex-worker', branch: 'feat/cockpit-a', ttlSeconds: 300, version: taskA.version },
  })
  expect(claimA.ok()).toBe(true)

  // Quiet sidebar badge now appears with count 1
  await expect(sidebar.getByTestId('sidebar-agent-badge')).toBeVisible()
  await expect(sidebar.getByTestId('sidebar-agent-badge')).toContainText('1')

  // Open Cockpit via sidebar badge -> see running lease with TTL -> release lease
  await sidebar.getByTestId('sidebar-agent-badge').click()
  await expect(drawer).toBeVisible()
  const runningItem = drawer.getByTestId('cockpit-running-item')
  await expect(runningItem).toHaveCount(1)
  await expect(runningItem).toContainText('Cockpit 验收任务 A')
  await expect(runningItem.getByTestId('cockpit-lease-ttl')).toHaveText(/\d{2}:\d{2}/)

  await runningItem.getByTestId('release-lease-btn').click()
  await expect(drawer.getByTestId('cockpit-running-item')).toHaveCount(0)
  await expect(drawer.getByTestId('cockpit-empty')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sidebar.getByTestId('sidebar-agent-badge')).toHaveCount(0)

  // 3. Submit both taskA and taskB for review
  const latestA = await requestJSON<Task>(request, app, `/api/tasks/${taskA.id}`)
  const submitA = await request.post(`${app}/api/agent/v1/tasks/${taskA.id}/submit-review`, {
    headers: agentHeaders,
    data: {
      version: latestA.version,
      branch: 'feat/cockpit-a',
      commitSha: '1234567890abcdef',
      diffSummary: 'Implemented cockpit drawer',
      testSummary: 'All 12 specs green',
    },
  })
  expect(submitA.ok()).toBe(true)

  const latestB = await requestJSON<Task>(request, app, `/api/tasks/${taskB.id}`)
  const submitB = await request.post(`${app}/api/agent/v1/tasks/${taskB.id}/submit-review`, {
    headers: agentHeaders,
    data: {
      version: latestB.version,
      branch: 'feat/cockpit-b',
      commitSha: 'fedcba0987654321',
      diffSummary: 'Added timeline polish',
      testSummary: '8/8 passed',
    },
  })
  expect(submitB.ok()).toBe(true)

  // Badge shows 2 pending reviews
  await expect(sidebar.getByTestId('sidebar-agent-badge')).toContainText('2')
  await sidebar.getByTestId('sidebar-agent-badge').click()
  await expect(drawer).toBeVisible()
  const reviewItems = drawer.getByTestId('cockpit-review-item')
  await expect(reviewItems).toHaveCount(2)
  await expect(drawer).toContainText('Implemented cockpit drawer')
  await expect(drawer).toContainText('All 12 specs green')
  await expect(drawer.getByTestId('cockpit-ac-progress').first()).toContainText('1/2')

  // Keyboard navigation J/K switches active item
  await expect(reviewItems.nth(0)).toHaveAttribute('data-active', 'true')
  await page.keyboard.press('j')
  await expect(reviewItems.nth(1)).toHaveAttribute('data-active', 'true')
  await page.keyboard.press('k')
  await expect(reviewItems.nth(0)).toHaveAttribute('data-active', 'true')

  // Focus taskA (check which index it is) and press 'A' to approve & unblock downstream
  const firstText = await reviewItems.nth(0).textContent()
  if (!firstText?.includes('Cockpit 验收任务 A')) {
    await page.keyboard.press('j')
  }
  await page.keyboard.press('a')
  await expect(reviewItems).toHaveCount(1)

  // Verify taskA is done and downstream is now unblocked (todo)
  await expect(page.locator(`[data-task="${taskA.id}"]`)).toHaveAttribute('data-state', 'done')
  await expect(page.locator(`[data-task="${downstream.id}"]`)).toHaveAttribute('data-state', 'todo')

  // Remaining item is taskB: press 'R' to arm reject note, type note, press Enter to submit reject
  await page.keyboard.press('r')
  const noteInput = drawer.getByTestId('cockpit-review-note')
  await expect(noteInput).toBeFocused()
  await noteInput.fill('请补充边界用例')
  await noteInput.press('Enter')
  await expect(drawer.getByTestId('cockpit-review-item')).toHaveCount(0)
  await expect(drawer.getByTestId('cockpit-empty')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator(`[data-task="${taskB.id}"]`)).toHaveAttribute('data-state', 'doing')
})

test('Timeline View: 14d/30d span, today hairline, overdue strip, and quick -1d/+1d/today/date rescheduling', async ({ app, page, request }) => {
  const today = new Date()
  const iso = (deltaDays: number) => {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + deltaDays))
    return d.toISOString().slice(0, 10)
  }

  const { tasks: [overdueTask] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: 1, parentId: 0, status: 'doing', dueAt: iso(-3), dependsOn: [],
    titles: ['时间轴逾期任务'],
  })
  const { tasks: [plannedTask] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: 1, parentId: 0, status: 'todo', deferUntil: iso(1), dueAt: iso(4), dependsOn: [],
    titles: ['时间轴排期任务'],
  })

  await openMind(page, app, '?project=1')
  const sidebar = page.getByRole('complementary', { name: '工作区导航' })
  await sidebar.getByRole('button', { name: '时间轴', exact: true }).click()

  const timeline = page.getByTestId('timeline-view')
  await expect(timeline).toBeVisible()
  await expect(timeline.getByTestId('timeline-today-hairline')).toBeVisible()

  // Toggle 30-day and back to 14-day span
  await timeline.getByRole('button', { name: '30 天' }).click()
  await expect(timeline.getByRole('button', { name: '30 天' })).toHaveAttribute('aria-pressed', 'true')
  await timeline.getByRole('button', { name: '14 天' }).click()
  await expect(timeline.getByRole('button', { name: '14 天' })).toHaveAttribute('aria-pressed', 'true')

  // Overdue strip shows overdueTask -> click "移至今日" moves it to today and clears overdue strip
  const overdueStrip = timeline.getByTestId('timeline-overdue')
  await expect(overdueStrip).toContainText('时间轴逾期任务')
  await overdueStrip.locator(`[data-task="${overdueTask.id}"]`).getByTestId('timeline-move-today').click()
  await expect(timeline.getByTestId('timeline-overdue')).toHaveCount(0)

  // Quick +1d / -1d / date picker on plannedTask persists across reload
  const row = timeline.locator(`[data-task="${plannedTask.id}"][data-testid="timeline-row"]`)
  await expect(row).toBeVisible()
  const dateInput = row.getByTestId('timeline-date-input')
  await expect(dateInput).toHaveValue(iso(4))
  await row.getByTestId('timeline-shift-next').click()
  await expect(dateInput).toHaveValue(iso(5))
  await row.getByTestId('timeline-shift-prev').click()
  await expect(dateInput).toHaveValue(iso(4))

  await dateInput.fill(iso(6))
  await expect(dateInput).toHaveValue(iso(6))

  await reloadPage(page)
  const reloadedRow = page.getByTestId('timeline-view').locator(`[data-task="${plannedTask.id}"][data-testid="timeline-row"]`)
  await expect(reloadedRow.getByTestId('timeline-date-input')).toHaveValue(iso(6))
})

test('Focus Timer Pill (Shift+F), Acceptance Criteria, Clickable Backlinks, Weekly Analytics Sparkline, Antigravity CLI, and System Version', async ({ app, page, request }) => {
  // Create a fresh todo task to verify Shift+F focus logging & todo -> doing transition
  const { tasks: [focusTarget] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: 1, parentId: 0, status: 'todo', tags: ['v1-focus'], dependsOn: [],
    titles: ['专注与验收测试任务'],
  })

  await openMind(page, app, `?project=1&task=${focusTarget.id}`)
  const targetCard = page.locator(`[data-task="${focusTarget.id}"]`)
  await expect(targetCard).toHaveAttribute('data-state', 'todo')

  // 1. Trigger Focus Timer Pill via Shift+F
  await page.keyboard.press('Shift+F')
  const pill = page.getByTestId('focus-timer-pill')
  await expect(pill).toBeVisible()
  await expect(pill.getByTestId('focus-timer-clock')).toContainText('25:00')
  await pill.getByRole('button', { name: '50:00' }).click()
  await expect(pill.getByTestId('focus-timer-clock')).toContainText('50:00')
  await pill.getByRole('button', { name: '正计时' }).click()
  await pill.getByTestId('focus-pause-btn').click()
  await expect(pill.getByTestId('focus-pause-btn')).toHaveText('继续')
  await pill.getByTestId('focus-pause-btn').click()
  await pill.getByTestId('focus-log-btn').click()
  await expect(pill).toHaveCount(0)

  // Task transitioned todo -> doing and TaskInspector displays focus duration
  await expect(targetCard).toHaveAttribute('data-state', 'doing')
  await inspectSelected(page)
  const inspector = page.getByRole('complementary', { name: '任务详情' })
  await expect(inspector.getByTestId('inspector-focus-btn')).toContainText(/秒|分钟/)

  // 2. Acceptance Criteria interactive editor (add / toggle / delete) + persistence
  const acSection = inspector.getByTestId('acceptance-criteria')
  await acSection.getByLabel('添加验收标准').fill('通过单元测试')
  await acSection.getByRole('button', { name: '添加' }).click()
  await acSection.getByLabel('添加验收标准').fill('核对暗色主题')
  await acSection.getByRole('button', { name: '添加' }).click()
  await expect(acSection).toContainText('0/2')
  await acSection.getByRole('checkbox').first().check()
  await expect(acSection).toContainText('1/2')
  await acSection.getByRole('button', { name: '移除验收项' }).nth(1).click()
  await expect(acSection).toContainText('1/1')

  // 3. Clickable #id & weave://task/id references in notes + Backlinks section
  // Initially no backlinks on focusTarget
  await expect(inspector.getByTestId('task-backlinks')).toHaveCount(0)

  await inspector.getByRole('button', { name: '添加备注' }).click()
  await inspector.getByLabel('快速编辑备注').fill('参考 #2 与 weave://task/3 完成联调')
  await inspector.getByRole('button', { name: '保存备注' }).click()

  // Click inline #2 reference -> jumps straight to Task 2
  const ref2 = inspector.locator('[data-task-ref="2"]')
  await expect(ref2).toHaveText('#2')
  await ref2.click()
  await expect(inspector.getByRole('heading', { level: 2, name: '实现浏览器翻译入口' })).toBeVisible()

  // Task 2 now displays quiet Backlinks section pointing back to focusTarget!
  const backlinks = inspector.getByTestId('task-backlinks')
  await expect(backlinks).toBeVisible()
  await expect(backlinks).toContainText('专注与验收测试任务')
  await backlinks.locator(`[data-backlink-task="${focusTarget.id}"]`).click()
  await expect(inspector.getByRole('heading', { level: 2, name: '专注与验收测试任务' })).toBeVisible()
  await inspector.getByRole('button', { name: '关闭任务详情' }).click()

  // 4. Weekly Review tab -> 14-day velocity sparkline + avg cycle + total focus + top tags
  const sidebar = page.getByRole('complementary', { name: '工作区导航' })
  await sidebar.getByRole('button', { name: '今日焦点', exact: true }).click()
  await page.getByRole('tab', { name: '本周回顾' }).click()
  const analytics = page.getByTestId('weekly-analytics')
  await expect(analytics).toBeVisible()
  await expect(analytics.locator('svg.analytics-sparkline path.analytics-line')).toBeVisible()
  await expect(analytics.getByTestId('analytics-total-focus')).not.toHaveText('—')
  await expect(analytics.getByTestId('analytics-top-tags')).toContainText('#v1-focus')

  // 5. Settings -> General: Version info + strictly manual opt-in Check for Updates (zero outbound requests)
  const externalRequests: string[] = []
  page.on('request', req => {
    const url = req.url()
    if (!url.startsWith(app) && !url.startsWith('data:') && !url.startsWith('blob:')) {
      externalRequests.push(url)
    }
  })

  await sidebar.getByRole('button', { name: '设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '设置' })
  const versionText = settings.getByTestId('system-version-text')
  await expect(versionText).toContainText(expectedVersionLabel)
  await expect(versionText).toContainText('FTS5')
  await expect(versionText).toContainText('Schema v14')
  await expect(settings.getByTestId('manual-update-panel')).toHaveCount(0)
  await settings.getByTestId('check-updates-btn').click()
  const updatePanel = settings.getByTestId('manual-update-panel')
  await expect(updatePanel).toBeVisible()
  await expect(updatePanel.getByRole('link', { name: '打开 GitHub Releases' })).toHaveAttribute('href', 'https://github.com/Bistutu/Weave/releases')
  expect(externalRequests).toEqual([])

  // 6. Settings -> Agent: Antigravity tab (?client=antigravity) + 1-command CLI snippet
  await settings.getByRole('tab', { name: 'Agent' }).click()
  const agentPane = settings.getByRole('tabpanel', { name: 'Agent' })
  await agentPane.getByRole('group', { name: '授权项目' }).getByRole('checkbox').first().check()
  await agentPane.getByRole('switch', { name: '启用 MCP' }).click()
  const clientBox = agentPane.getByTestId('agent-client-configs')
  await expect(clientBox).toBeVisible()
  await clientBox.getByRole('tab', { name: 'Antigravity' }).click()
  await expect(clientBox.getByTestId('agent-cli-install')).toContainText('weave mcp install --client antigravity')
  await expect(clientBox.getByTestId('agent-client-snippet')).toContainText('mcpServers')

  // 7. English i18n parity check across new UI surfaces
  await settings.getByRole('tab', { name: '通用', exact: true }).click()
  await settings.getByLabel('界面语言').selectOption('en')
  const enSettings = page.getByRole('dialog', { name: 'Settings' })
  await expect(enSettings.getByTestId('check-updates-btn')).toHaveText('Check for Updates')
  await enSettings.getByRole('button', { name: 'Close' }).click()

  await expect(page.getByTestId('weekly-analytics')).toContainText('7-Day Velocity')
  await page.getByRole('complementary', { name: 'Workspace navigation' }).getByRole('button', { name: 'Timeline', exact: true }).click()
  await expect(page.getByTestId('timeline-view')).toContainText('14 Days')
  const timelineCjk = await page.getByTestId('timeline-view').evaluate(el => {
    const texts: string[] = []
    for (const node of el.querySelectorAll('header, .timeline-head-cell, .timeline-day-cell, .timeline-empty')) {
      const txt = node.textContent ?? ''
      if (/[\u4e00-\u9fff]/.test(txt)) texts.push(txt)
    }
    return texts
  })
  expect(timelineCjk).toEqual([])
})
