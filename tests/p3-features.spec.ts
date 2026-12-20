import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, gotoPage, inspectSelected, openMind, openOptions, reloadPage, test } from './fixture'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

test('Local-First Sync settings supports LocalDir AES-256-GCM E2EE sync round-trip, metrics, clear config, and Git JSONL export/import', async ({ app, page }) => {
  const syncDir = mkdtempSync(join(tmpdir(), 'weave-p3-sync-'))
  const jsonlDir = mkdtempSync(join(tmpdir(), 'weave-p3-jsonl-'))
  try {
    await openMind(page, app)
    await (await openOptions(page)).getByRole('button', { name: /^设置/ }).click()
    const settings = page.getByRole('dialog', { name: '设置' })
    await settings.getByRole('tab', { name: '同步' }).click()
    const pane = settings.getByRole('tabpanel', { name: '同步' })

    // Verify private local credential safety note
    await expect(pane).toContainText('私密配置')
    await expect(pane).toContainText('绝不写入工作区数据或备份文件')

    // Verify all 3 providers exist in selector
    const providerSelect = pane.getByLabel('同步方式')
    await expect(providerSelect.locator('option')).toHaveCount(3)

    // Configure Local Folder + E2E encryption
    await providerSelect.selectOption('local')
    await pane.getByLabel('本地同步目录').fill(syncDir)
    await pane.getByRole('switch', { name: '端到端加密' }).check()
    await pane.getByLabel('加密口令').fill('weave-e2ee-test-passphrase-2026')
    await pane.getByRole('button', { name: '保存同步配置' }).click()
    await expect(pane).toContainText('同步配置已安全保存到本机')

    // Passphrase input is cleared after save and shows saved placeholder
    await expect(pane.getByLabel('加密口令')).toHaveValue('')

    // Sync Now pushes encrypted ops + updates metrics
    await pane.getByRole('button', { name: '立即同步' }).click()
    await expect(pane).toContainText('同步完成')
    await expect(pane.getByTestId('sync-metric-last')).not.toHaveText('—')
    await expect(pane.getByTestId('sync-metric-pending')).toHaveText('0')
    await expect(pane.getByTestId('sync-metric-conflicts')).toHaveText('0')
    await expect(pane.getByTestId('sync-metric-cycles')).toHaveText('0')
    await expect(pane.getByTestId('sync-metric-blobs')).toContainText('↑')

    // Verify disk artifacts are encrypted (not plaintext task titles)
    const manifestBytes = readFileSync(join(syncDir, 'manifest.json'))
    expect(manifestBytes.toString('utf8')).not.toContain('实现浏览器翻译入口')
    const opsFiles = readdirSync(join(syncDir, 'ops'))
    expect(opsFiles.length).toBeGreaterThan(0)

    // Git-Friendly JSONL export to directory & re-import round-trip (inside collapsible disclosure)
    const jsonlSection = pane.getByTestId('sync-jsonl-section')
    await jsonlSection.locator('summary').click()
    await jsonlSection.getByLabel('JSONL 目录路径（可选）').fill(jsonlDir)
    await jsonlSection.getByRole('button', { name: '导出 JSONL' }).click()
    await expect(jsonlSection).toContainText('已导出 JSONL 到目录')
    const tasksJsonl = readFileSync(join(jsonlDir, 'tasks.jsonl'), 'utf8')
    expect(tasksJsonl).toContain('实现浏览器翻译入口')
    expect(readFileSync(join(jsonlDir, 'projects.jsonl'), 'utf8').trim().length).toBeGreaterThan(0)

    await jsonlSection.getByRole('button', { name: '导入 JSONL' }).click()
    await expect(jsonlSection).toContainText('已导入 JSONL')

    // Clear sync configuration
    await pane.getByRole('button', { name: '清除配置' }).click()
    await expect(pane).toContainText('已清除本地同步配置')
    await expect(pane.getByRole('button', { name: '立即同步' })).toBeDisabled()
  } finally {
    rmSync(syncDir, { recursive: true, force: true })
    rmSync(jsonlDir, { recursive: true, force: true })
  }
})

test('Async multi-layout modes switch cleanly between right, two-sided, and org-chart via Canvas Settings and Command Palette', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const scroll = page.getByTestId('mind-scroll')
  await expect(scroll).toHaveAttribute('data-mind-layout', 'right')

  // Switch to Two-Sided Mind Map via Settings -> Canvas
  await page.keyboard.press(mod + '+,')
  const settings = page.getByRole('dialog', { name: '设置' })
  await settings.getByRole('tab', { name: '画布' }).click()
  await settings.getByLabel('导图结构').selectOption('two-sided')
  await settings.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(scroll).toHaveAttribute('data-mind-layout', 'two-sided')

  // Verify cards appear on both left and right sides
  const leftCards = page.locator('.mind-mark[data-side="left"]')
  const rightCards = page.locator('.mind-mark[data-side="right"]')
  await expect.poll(async () => await leftCards.count()).toBeGreaterThan(0)
  await expect.poll(async () => await rightCards.count()).toBeGreaterThan(0)
  const leftBox = (await leftCards.first().boundingBox())!
  const rightBox = (await rightCards.first().boundingBox())!
  expect(leftBox.x).toBeLessThan(rightBox.x)

  // Persists across reload
  await reloadPage(page)
  await expect(page.getByTestId('mind-scroll')).toHaveAttribute('data-mind-layout', 'two-sided')

  // Switch to Org Chart via Command Palette
  await page.keyboard.press(mod + '+k')
  const palette = page.getByTestId('command-palette')
  await expect(palette).toBeVisible()
  await palette.getByRole('combobox').fill('组织架构图')
  await palette.getByRole('option', { name: /组织架构图/ }).click()
  await expect(page.getByTestId('mind-scroll')).toHaveAttribute('data-mind-layout', 'org-chart')

  // Verify vertical parent-above-child layout in org-chart (task 2 is parent of task 3 in demo)
  const parentBox = (await page.locator('[data-task="2"]').boundingBox())!
  const childBox = (await page.locator('[data-task="3"]').boundingBox())!
  expect(childBox.y).toBeGreaterThan(parentBox.y + parentBox.height - 2)

  // Switch back to default right layout via Command Palette
  await page.keyboard.press(mod + '+k')
  await palette.getByRole('combobox').fill('逻辑图')
  await palette.getByRole('option', { name: /逻辑图（向右）/ }).click()
  await expect(page.getByTestId('mind-scroll')).toHaveAttribute('data-mind-layout', 'right')
})

test('Static read-only HTML roadmap share export works from Interop Dialog, ProjectMenu, and Command Palette and renders interactively offline', async ({ app, page, context }) => {
  await openMind(page, app, '?project=1')

  // Open Interop dialog via Command Palette -> Export HTML roadmap
  await page.keyboard.press(mod + '+k')
  const palette = page.getByTestId('command-palette')
  await palette.getByRole('combobox').fill('导出 Markdown')
  await palette.getByRole('option', { name: /导出 Markdown/ }).click()
  const interop = page.getByTestId('interop-dialog')
  await expect(interop).toBeVisible()

  const downloadPromise = page.waitForEvent('download')
  await interop.getByTestId('export-roadmap-html-btn').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/-roadmap\.html$/)
  const htmlPath = await download.path()
  expect(htmlPath).toBeTruthy()
  const html = readFileSync(htmlPath!, 'utf8')
  expect(html).toContain('<!DOCTYPE html>')
  expect(html).toContain('<svg xmlns="http://www.w3.org/2000/svg"')
  expect(html).toContain('实现浏览器翻译入口')
  expect(html).not.toMatch(/https?:\/\/(cdn|unpkg|cdnjs|fonts\.googleapis)/i)
  await expect(interop).toContainText('已导出只读 HTML 路线图网页')
  await interop.getByRole('button', { name: '关闭' }).click()

  // Render the exported offline HTML page in an isolated page and verify interactive theme toggle & status filter
  const preview = await context.newPage()
  await preview.setContent(html)
  await expect(preview.locator('svg')).toBeVisible()
  await expect(preview.locator('.branch-card').first()).toBeVisible()
  const initialTheme = await preview.locator('html').getAttribute('data-theme')
  await preview.locator('#theme-toggle').click()
  await expect(preview.locator('html')).toHaveAttribute('data-theme', initialTheme === 'dark' ? 'light' : 'dark')
  await preview.getByRole('button', { name: '已完成' }).click()
  await expect(preview.locator('.task-row:not([hidden])').first()).toHaveAttribute('data-state', 'done')
  await preview.close()

  // Also verify ProjectMenu exposes roadmap HTML export
  const sidebar = page.getByRole('complementary', { name: '工作区导航' })
  await sidebar.locator('.project-row-more').first().click()
  const projectMenu = page.getByRole('menu')
  const menuDownload = page.waitForEvent('download')
  await projectMenu.getByRole('menuitem', { name: '导出只读路线图 (.html)' }).click()
  expect((await menuDownload).suggestedFilename()).toMatch(/-roadmap\.html$/)
})

test('Quick Capture dialog, weave:// deep link bridge, startup deep link params, and Copy weave:// Link work end-to-end', async ({ app, page }) => {
  await openMind(page, app, '?project=1')

  // 1. Trigger Quick Capture via Shift+Mod+N and create a task via POST /api/v1/capture
  await page.keyboard.press(`${mod}+Shift+N`)
  const dialog = page.getByTestId('quick-capture-dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('任务标题').fill('P3 快速速记验证任务')
  await dialog.getByLabel('备注（可选）').fill('由快捷键快速收集')
  await dialog.getByLabel('重要等级').selectOption('high')
  await dialog.getByLabel('任务标签').fill('p3, capture')
  await dialog.getByRole('button', { name: '速记任务' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.mind-node', { hasText: 'P3 快速速记验证任务' })).toBeVisible()

  // 2. Test Copy weave:// Link in TaskInspector & TopicMenu
  await page.evaluate(() => {
    (window as unknown as { __copied?: string[] }).__copied = []
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          (window as unknown as { __copied: string[] }).__copied.push(text)
        },
      },
    })
  })
  await page.locator('[data-task="2"]').click()
  await inspectSelected(page)
  const inspector = page.getByRole('complementary', { name: '任务详情' })
  await inspector.getByRole('button', { name: '更多任务操作' }).click()
  await inspector.getByTestId('copy-deeplink-btn').click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied.at(-1))).toBe('weave://task/2')
  await inspector.getByRole('button', { name: '关闭任务详情' }).click()

  // TopicMenu Copy weave:// Link
  await page.locator('[data-task="2"]').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '复制 weave:// 链接' }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __copied: string[] }).__copied.length)).toBe(2)

  // 3. Test live weave:deeplink CustomEvent for project, task (switching project), and capture
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('weave:deeplink', { detail: { kind: 'project', id: 2, url: 'weave://project/2' } }))
  })
  await expect(page).toHaveURL(/project=2/)

  // Jump to task 2 (in project 1) from project 2
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('weave:deeplink', { detail: { kind: 'task', id: 2, url: 'weave://task/2' } }))
  })
  await expect(page).toHaveURL(/project=1/)
  await expect(page.locator('[data-task="2"]')).toHaveAttribute('aria-selected', 'true')

  // Open prefilled QuickCapture via weave:deeplink
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('weave:deeplink', {
      detail: { kind: 'capture', title: '深链预填任务', priority: 'urgent', tags: 'deeplink' },
    }))
  })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel('任务标题')).toHaveValue('深链预填任务')
  await expect(dialog.getByLabel('重要等级')).toHaveValue('urgent')
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toHaveCount(0)

  // Native menu command quickCapture opens QuickCaptureDialog
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('parallel:command', { detail: 'quickCapture' }))
  })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  // 4. Test startup deep link URL params (?deeplink=task&taskId=10)
  await gotoPage(page, app + '/?deeplink=task&taskId=10')
  await expect(page.locator('[data-task="10"]')).toHaveAttribute('aria-selected', 'true')
  await expect(page).not.toHaveURL(/deeplink=/)
})

test('P3 Sync settings and Quick Capture render cleanly in English with zero untranslated CJK', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  await page.keyboard.press(mod + '+,')
  const settings = page.getByRole('dialog', { name: '设置' })
  await settings.getByLabel('界面语言').selectOption('en')
  const enSettings = page.getByRole('dialog', { name: 'Settings' })
  await enSettings.getByRole('tab', { name: 'Sync' }).click()
  const pane = enSettings.getByRole('tabpanel', { name: 'Sync' })
  await expect(pane.getByRole('button', { name: 'Save sync config' })).toBeVisible()
  const syncCjk = await pane.evaluate(el => (el.textContent ?? '').match(/[\u4e00-\u9fff]/g) ?? [])
  expect(syncCjk).toEqual([])
  await enSettings.getByRole('button', { name: 'Close' }).click()

  await page.keyboard.press(`${mod}+Shift+N`)
  const dialog = page.getByTestId('quick-capture-dialog')
  await expect(dialog.getByRole('button', { name: 'Capture task' })).toBeVisible()
  const captureCjk = await dialog.evaluate(el => {
    const texts: string[] = []
    for (const node of el.querySelectorAll('h2,button,label > span,p,option[value="0"],option[value=""],option[value="urgent"],option[value="high"],option[value="medium"],option[value="low"]')) {
      const t = node.textContent ?? ''
      if (/[\u4e00-\u9fff]/.test(t)) texts.push(t)
    }
    return texts
  })
  expect(captureCjk).toEqual([])
})

