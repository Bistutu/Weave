import { expect, gotoPage, inspectSelected, openMind, openOptions, openWorkspace, requestJSON, test } from './fixture'
import type { Snapshot, Task } from '../web/src/model'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

test('HITL Agent Review Cockpit shows running dot, run details, reject with note, and approve unblocking downstream', async ({ app, page, request }) => {
  // Enable MCP v2 access via API for project 1
  const grantRes = await request.put(app + '/api/agent/v1/access', {
    headers: { Origin: app },
    data: { enabled: true, projectIds: [1], allowWrite: true, allowImages: false, remember: false },
  })
  expect(grantRes.ok()).toBe(true)
  const grant = await grantRes.json() as { enabled: boolean; token: string }
  expect(grant.enabled).toBe(true)
  const agentHeaders = { Authorization: `Bearer ${grant.token}`, Origin: app }

  // Create a sibling downstream task blocked by task 2 so we verify real unblock on approve
  const { tasks: [downstream] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: 1, parentId: 0, status: 'todo', dependsOn: [2], titles: ['下游依赖发布任务'],
  })

  // Task 2 is doing (prerequisite of downstream); claim task 2 as an agent
  const claimRes = await request.post(app + '/api/agent/v1/tasks/2/claim', {
    headers: agentHeaders,
    data: { agentName: 'claude-code', branch: 'feat/translate-entry', ttlSeconds: 600, version: 1 },
  })
  expect(claimRes.ok()).toBe(true)
  const claimed = await claimRes.json() as { task: Task; run: { id: number } }

  // MindMap shows calm agent running dot on task 2
  await openMind(page, app, '?project=1&task=2')
  const card2 = page.locator('[data-task="2"]')
  await expect(card2.getByTestId('agent-run-dot')).toContainText('claude-code')

  // Board also shows agent running dot on task 2
  await gotoPage(page, app + '/?view=board&project=1')
  const boardCard2 = page.getByTestId('board-card').and(page.locator('[data-task="2"]'))
  await expect(boardCard2.getByTestId('agent-run-dot')).toContainText('claude-code')

  // Agent submits task 2 for HITL review with commit, diffSummary, testSummary, artifactLinks
  const submitRes = await request.post(app + '/api/agent/v1/tasks/2/submit-review', {
    headers: agentHeaders,
    data: {
      runId: claimed.run.id,
      version: claimed.task.version,
      branch: 'feat/translate-entry',
      commitSha: 'a1b2c3d4e5f60708',
      diffSummary: 'Wired local translation entry and fallback banner',
      testSummary: '14/14 unit & E2E tests passed',
      artifactLinks: [{ url: 'https://example.com/pr/42', label: 'PR #42' }],
    },
  })
  expect(submitRes.ok()).toBe(true)

  // Open task 2 inspector in MindMap -> HITL Review section shows run details + Reject/Approve controls
  await openMind(page, app, '?project=1&task=2')
  await inspectSelected(page)
  const hitl = page.getByTestId('hitl-review')
  await expect(hitl).toBeVisible()
  await expect(hitl).toContainText('claude-code')
  await expect(hitl).toContainText('feat/translate-entry')
  await expect(hitl).toContainText('a1b2c3d4')
  await expect(hitl).toContainText('Wired local translation entry')
  await expect(hitl).toContainText('14/14 unit & E2E tests passed')
  await expect(hitl.getByRole('link', { name: 'PR #42' })).toBeVisible()

  // Reject with note -> moves back to doing & records reviewNote
  await hitl.getByLabel('验收批注').fill('请补充暗色主题对比度检查')
  await hitl.getByRole('button', { name: '打回修改' }).click()
  await expect(card2).toHaveAttribute('data-state', 'doing')
  await expect(hitl).toContainText('请补充暗色主题对比度检查')

  // Agent re-submits for review -> Approve -> task 2 becomes done & downstream task 3 unblocks!
  const refreshed2 = await requestJSON<Task>(request, app, '/api/tasks/2')
  const resubmit = await request.post(app + '/api/agent/v1/tasks/2/submit-review', {
    headers: agentHeaders,
    data: {
      version: refreshed2.version,
      branch: 'feat/translate-entry',
      commitSha: '9988776655443322',
      diffSummary: 'Verified dark theme contrast tokens',
      testSummary: '15/15 tests passed',
    },
  })
  expect(resubmit.ok()).toBe(true)
  await expect(card2).toHaveAttribute('data-state', 'review')
  await expect(hitl.getByRole('button', { name: '通过验收' })).toBeVisible()
  await expect(page.locator(`[data-task="${downstream.id}"]`)).toHaveAttribute('data-state', 'blocked')
  await hitl.getByRole('button', { name: '通过验收' }).click()
  await expect(card2).toHaveAttribute('data-state', 'done')
  await expect(page.locator(`[data-task="${downstream.id}"]`)).toHaveAttribute('data-state', 'todo')
})

test('MCP v2 Settings UI supports multi-project allowlist, allowImages, remember 0600, rotate, client-config tabs, and revoke', async ({ app, page }) => {
  await openMind(page, app)
  await (await openOptions(page)).getByRole('button', { name: /^设置/ }).click()
  const settings = page.getByRole('dialog', { name: '设置' })
  await settings.getByRole('tab', { name: 'Agent' }).click()
  const pane = settings.getByRole('tabpanel', { name: 'Agent' })

  // Verify local private credential safety note
  await expect(pane).toContainText('私密凭证')
  await expect(pane).toContainText('绝不写入工作区数据或备份文件')

  // Select multiple projects via unified project chip group + write + images + remember
  const allowlist = pane.getByRole('group', { name: '授权项目' })
  await allowlist.getByRole('checkbox').nth(0).check()
  await allowlist.getByRole('checkbox').nth(1).check()
  await pane.getByRole('switch', { name: '允许创建和修改' }).check()
  await pane.getByRole('switch', { name: '允许读取与附加图片' }).check()
  await pane.getByRole('switch', { name: '记住本机 MCP 授权' }).check()
  await pane.getByRole('switch', { name: '启用 MCP' }).click()
  await expect(pane.getByRole('switch', { name: '启用 MCP' })).toBeChecked()

  // Client config tabs (Claude Code / Cursor / Codex) fetch /api/agent/v1/client-config
  const clientBox = pane.getByTestId('agent-client-configs')
  await expect(clientBox).toBeVisible()
  await expect(clientBox.getByTestId('agent-client-snippet')).toContainText('mcpServers')
  await expect(clientBox.getByTestId('agent-client-snippet')).toContainText('-allow-images')
  const initialSnippet = await clientBox.getByTestId('agent-client-snippet').textContent()

  await clientBox.getByRole('tab', { name: 'Cursor' }).click()
  await expect(clientBox).toContainText('.cursor/mcp.json')
  await clientBox.getByRole('tab', { name: 'Codex' }).click()
  await expect(clientBox).toContainText('config.toml')
  await expect(clientBox.getByTestId('agent-client-snippet')).toContainText('[mcp_servers.')

  // Rotate token updates client config snippet with fresh token
  await clientBox.getByRole('tab', { name: 'Claude Code' }).click()
  await pane.getByRole('button', { name: '轮换令牌' }).click()
  await expect(pane).toContainText('已轮换访问令牌')
  await expect.poll(() => clientBox.getByTestId('agent-client-snippet').textContent()).not.toBe(initialSnippet)

  // Revoke disables MCP immediately
  await pane.getByRole('button', { name: '撤销授权' }).click()
  await expect(pane.getByRole('switch', { name: '启用 MCP' })).not.toBeChecked()
  await expect(clientBox).toHaveCount(0)
})

test('Calm Outline View supports expand/collapse, status toggle, inline child creation, shared undo, and inspector jump', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const nav = await openWorkspace(page)
  await nav.getByRole('button', { name: '大纲', exact: true }).click()

  const outline = page.getByTestId('outline-view')
  await expect(outline).toBeVisible()
  const parentRow = outline.locator('[data-task="2"]')
  await expect(parentRow).toBeVisible()

  // Collapse & expand children of task 2
  await parentRow.getByRole('button', { name: /^折叠 实现浏览器翻译入口/ }).click()
  await expect(outline.locator('[data-task="3"]')).toHaveCount(0)
  await parentRow.getByRole('button', { name: /^展开 实现浏览器翻译入口/ }).click()
  await expect(outline.locator('[data-task="3"]')).toBeVisible()

  // Inline create child via Tab and verify shared undo stack (Cmd/Ctrl+Z)
  await parentRow.click()
  await parentRow.focus()
  await page.keyboard.press('Tab')
  const input = outline.getByRole('textbox', { name: '新任务标题' })
  await expect(input).toBeFocused()
  await input.fill('大纲新建子任务')
  await input.press('Enter')
  const createdRow = outline.locator('.outline-row', { hasText: '大纲新建子任务' })
  await expect(createdRow).toBeVisible()

  // Toggle completion with D
  await createdRow.focus()
  await page.keyboard.press('d')
  await expect(createdRow).toHaveAttribute('data-state', 'done')

  // Undo status toggle via shared workspace undo stack
  await page.keyboard.press(`${mod}+z`)
  await expect(createdRow).toHaveAttribute('data-state', 'todo')

  // Jump to inspector via I
  await createdRow.focus()
  await page.keyboard.press('i')
  await expect(page.getByRole('complementary', { name: '任务详情' })).toBeVisible()
})

test('Branch Clone (Cmd/Ctrl+D) and Shift+drag Marquee Multi-Select work on MindMap', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const target = page.locator('[data-task="2"]')
  await target.click()
  await target.focus()

  // Clone branch via Cmd/Ctrl+D
  await page.keyboard.press(`${mod}+d`)
  await expect(page.getByTestId('mind-node').filter({ hasText: '实现浏览器翻译入口（副本）' })).toBeVisible()

  // Shift+drag marquee box on empty canvas (below floating header) selects multiple cards
  const scroll = page.getByTestId('mind-scroll')
  const box = (await scroll.boundingBox())!
  await page.keyboard.down('Shift')
  await page.mouse.move(box.x + 16, box.y + box.height - 24)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 24, box.y + 84, { steps: 6 })
  await expect(page.getByTestId('mind-marquee')).toBeVisible()
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await expect(page.getByTestId('mind-marquee')).toHaveCount(0)
  const selectedCount = await page.locator('[data-testid="mind-node"][aria-selected="true"]').count()
  expect(selectedCount).toBeGreaterThanOrEqual(2)
})

test('Open-Format Import/Export Dialog exports Markdown/XMind/SVG/PNG and imports Markdown cleanly', async ({ app, page, request }) => {
  await openMind(page, app, '?project=1')
  // Open via Command Palette
  await page.keyboard.press(`${mod}+k`)
  const palette = page.getByTestId('command-palette')
  await palette.getByRole('combobox').fill('导出 Markdown')
  await page.keyboard.press('Enter')

  const dialog = page.getByTestId('interop-dialog')
  await expect(dialog).toBeVisible()

  // Verify Markdown & XMind export URLs return real 200 payloads
  const mdHref = await dialog.getByRole('link', { name: /Markdown/ }).getAttribute('href')
  const xmindHref = await dialog.getByRole('link', { name: /XMind/ }).getAttribute('href')
  expect(mdHref).toContain('/api/v1/export/markdown?projectId=1')
  expect(xmindHref).toContain('/api/v1/export/xmind?projectId=1')
  const mdResp = await request.get(app + mdHref!)
  expect(mdResp.ok()).toBe(true)
  expect(await mdResp.text()).toContain('实现浏览器翻译入口')
  const xmindResp = await request.get(app + xmindHref!)
  expect(xmindResp.ok()).toBe(true)
  expect((await xmindResp.body()).byteLength).toBeGreaterThan(100)

  // Client-side SVG & HiDPI PNG export trigger downloads without CSP errors
  const svgDownload = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '导出 SVG 矢量图' }).click()
  expect((await svgDownload).suggestedFilename()).toMatch(/\.svg$/)
  await expect(dialog).toContainText('已导出 SVG 矢量图')

  const pngDownload = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '导出高清 PNG 图片' }).click()
  expect((await pngDownload).suggestedFilename()).toMatch(/\.png$/)
  await expect(dialog).toContainText('已导出高清 PNG 图片')

  // Switch to Import tab and import Markdown text into a new project
  await dialog.getByRole('tab', { name: '导入' }).click()
  await dialog.getByLabel('新项目名称（可选）').fill('导入验证项目')
  await dialog.getByLabel('导入文本内容').fill('# 导入验证项目\n- [ ] 规划任务 A\n  - [ ] 子任务 A1\n- [x] 已完成任务 B\n')
  await dialog.getByRole('button', { name: '开始导入' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByTestId('mind-node').filter({ hasText: '规划任务 A' })).toBeVisible()
  await expect(page.getByTestId('mind-node').filter({ hasText: '子任务 A1' })).toBeVisible()
})

test('ProjectEditor creates a populated project from built-in project templates', async ({ app, page, request }) => {
  await openMind(page, app)
  const nav = await openWorkspace(page)
  await nav.getByRole('button', { name: '新建项目', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建项目' })
  await expect(dialog).toBeVisible()

  await dialog.getByRole('button', { name: /AI Agent 功能规格/ }).click()
  await expect(dialog.getByLabel('项目名称')).toHaveValue('AI Agent 功能规格')
  await dialog.getByRole('button', { name: '创建项目' }).click()
  await expect(dialog).toHaveCount(0)

  await expect(page.getByTestId('mind-node').filter({ hasText: '需求范围与验收标准' })).toBeVisible()
  await expect(page.getByTestId('mind-node').filter({ hasText: 'HITL 人工验收与合入' })).toBeVisible()
  const snap = await requestJSON<Snapshot>(request, app, '/api/workspace')
  const created = snap.projects.find(p => p.name === 'AI Agent 功能规格')
  expect(created).toBeTruthy()
  expect(snap.tasks.filter(t => t.projectId === created!.id).length).toBeGreaterThanOrEqual(8)
})
