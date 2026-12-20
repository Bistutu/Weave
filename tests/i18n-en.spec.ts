import type { Page } from '@playwright/test'
import type { Snapshot, Task } from '../web/src/model'
import { expect, gotoPage, openMind, reloadPage, requestJSON, test } from './fixture'

test.use({ demo: false })

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

async function assertNoUntranslatedCJK(page: Page, context: string) {
  const leaks = await page.evaluate(() => {
    const cjk = /[\u4e00-\u9fff]/
    const found: string[] = []
    const walk = (root: ParentNode) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let node: Node | null
      while ((node = walker.nextNode())) {
        const parent = node.parentElement
        if (!parent || parent.closest('script,style,[hidden]') || parent.getAttribute('value') === 'zh-CN') continue
        const style = getComputedStyle(parent)
        if (style.display === 'none' || style.visibility === 'hidden') continue
        const text = node.textContent?.trim() ?? ''
        if (text && cjk.test(text)) found.push(`text(${parent.tagName.toLowerCase()}): ${text}`)
      }
      for (const el of root.querySelectorAll('*')) {
        if (el.closest('[hidden]') || el.getAttribute('value') === 'zh-CN') continue
        const style = getComputedStyle(el)
        if (style.display === 'none' || style.visibility === 'hidden') continue
        for (const attr of ['aria-label', 'title', 'placeholder', 'aria-description']) {
          const val = el.getAttribute(attr)
          if (val && cjk.test(val)) found.push(`${attr}(${el.tagName.toLowerCase()}): ${val}`)
        }
      }
    }
    walk(document.body)
    return found
  })
  expect(leaks, `Untranslated CJK found in ${context}`).toEqual([])
}

test('full English i18n translates every view, dialog, menu, and settings tab live without startup bloat', async ({ app, page, request }) => {
  const { projects: [launch] } = await requestJSON<Pick<Snapshot, 'projects'>>(request, app, '/api/projects', {
    name: 'Launch Plan', color: 'blue',
  })
  await requestJSON<Pick<Snapshot, 'projects'>>(request, app, '/api/projects', {
    name: 'Backlog', color: 'green',
  })
  const { tasks: [parentTask] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: launch.id, status: 'doing', priority: 'high', owner: 'Alex', titles: ['Ship v1.0'],
  })
  const { tasks: [childTask] } = await requestJSON<{ tasks: Task[] }>(request, app, '/api/tasks', {
    projectId: launch.id, parentId: parentTask.id, status: 'todo', dependsOn: [parentTask.id], titles: ['Write release notes'],
  })

  // 1. Default locale is zh-CN and localeEn chunk is NOT loaded on startup.
  await openMind(page, app)
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  const startupScripts = await page.evaluate(() =>
    performance.getEntriesByType('resource').map(e => new URL(e.name).pathname).filter(p => p.endsWith('.js')))
  expect(startupScripts.some(p => /\/localeEn-/.test(p))).toBe(false)

  // 2. Open Settings and switch to English live without reload.
  await page.keyboard.press(mod + '+,')
  const settingsDialog = page.getByRole('dialog', { name: '设置' })
  await expect(settingsDialog).toBeVisible()
  await settingsDialog.getByLabel('界面语言').selectOption('en')

  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  const enSettings = page.getByRole('dialog', { name: 'Settings' })
  await expect(enSettings).toBeVisible()
  await expect(enSettings.getByRole('button', { name: 'Close', exact: true })).toBeVisible()
  await assertNoUntranslatedCJK(page, 'Settings -> General')

  // Visit every Settings tab in English and verify zero CJK leaks.
  for (const tabName of ['Canvas', 'Motion', 'Data', 'Sync', 'Trash', 'Agent', 'Shortcuts']) {
    await enSettings.getByRole('tab', { name: tabName }).click()
    await expect(enSettings.getByRole('tabpanel', { name: tabName })).toBeVisible()
    await assertNoUntranslatedCJK(page, `Settings -> ${tabName}`)
  }
  await enSettings.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(enSettings).toHaveCount(0)

  // 3. Reload and verify English persists across reloads.
  await reloadPage(page)
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.getByRole('tree', { name: 'Task map topics' })).toBeVisible()
  await assertNoUntranslatedCJK(page, 'Mind map after reload')

  // 4. Sidebar, ProjectMenu, ProjectEditor, and ProjectDeleteStep.
  const sidebar = page.getByRole('complementary', { name: 'Workspace navigation' })
  if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Open workspace navigation' }).click()
  await expect(sidebar).toBeVisible()
  await expect(sidebar.getByRole('button', { name: 'Task Map', exact: true })).toBeVisible()
  await expect(sidebar.getByRole('button', { name: 'Board', exact: true })).toBeVisible()
  await assertNoUntranslatedCJK(page, 'Sidebar')

  const projectRow = sidebar.locator('.project-item', { hasText: 'Launch Plan' })
  await projectRow.focus()
  await page.keyboard.press('Shift+F10')
  const projectMenu = page.getByRole('menu', { name: 'Project actions Launch Plan' })
  await expect(projectMenu).toBeVisible()
  await assertNoUntranslatedCJK(page, 'ProjectMenu')
  await projectMenu.getByRole('menuitem', { name: /Edit project/ }).click()

  const projectEditor = page.getByRole('dialog', { name: 'Edit project' })
  await expect(projectEditor).toBeVisible()
  await assertNoUntranslatedCJK(page, 'ProjectEditor')
  await projectEditor.getByRole('button', { name: 'Delete project' }).click()
  const deleteProjectDialog = page.getByRole('dialog', { name: 'Delete project' })
  await expect(deleteProjectDialog).toBeVisible()
  await assertNoUntranslatedCJK(page, 'ProjectDeleteStep')
  await deleteProjectDialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(deleteProjectDialog).toHaveCount(0)

  // 5. TopicMenu, MoveTopicDialog, TaskMarkPopover, InlineTopicForm, WorkspaceOptions, ShortcutGuideDialog, CommandPalette.
  const card = page.locator(`[data-task="${parentTask.id}"]`)
  await card.focus()
  await page.keyboard.press('Shift+F10')
  const topicMenu = page.getByRole('menu', { name: 'Topic actions' })
  await expect(topicMenu).toBeVisible()
  await assertNoUntranslatedCJK(page, 'TopicMenu')
  await topicMenu.getByRole('menuitem', { name: 'Move to…' }).click()
  const moveDialog = page.getByRole('dialog', { name: 'Move topic' })
  await expect(moveDialog).toBeVisible()
  await assertNoUntranslatedCJK(page, 'MoveTopicDialog')
  await moveDialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(moveDialog).toHaveCount(0)

  await card.focus()
  await page.keyboard.press('e')
  const markPopover = page.getByRole('dialog', { name: 'Priority & emoji markers' })
  await expect(markPopover).toBeVisible()
  await markPopover.getByRole('button', { name: 'More emojis' }).click()
  await assertNoUntranslatedCJK(page, 'TaskMarkPopover expanded')
  await page.keyboard.press('Escape')
  await expect(markPopover).toHaveCount(0)

  await card.focus()
  await page.keyboard.press('F2')
  await expect(page.getByRole('textbox', { name: 'Topic title' })).toBeVisible()
  await assertNoUntranslatedCJK(page, 'InlineTopicForm')
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Workspace options' }).click()
  const options = page.getByRole('region', { name: 'Workspace options' })
  await expect(options).toBeVisible()
  await assertNoUntranslatedCJK(page, 'WorkspaceOptions')
  await options.getByRole('button', { name: 'Keyboard shortcuts' }).click()
  const guide = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await expect(guide).toBeVisible()
  await assertNoUntranslatedCJK(page, 'ShortcutGuideDialog')
  await guide.getByRole('button', { name: 'Close' }).click()
  await expect(guide).toHaveCount(0)

  await page.keyboard.press(mod + '+k')
  const palette = page.getByTestId('command-palette')
  await expect(palette).toBeVisible()
  await assertNoUntranslatedCJK(page, 'CommandPalette')
  await palette.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(palette).toHaveCount(0)

  // 6. TaskEditor (with details & dependencies) and TaskInspector (with version history).
  await page.getByRole('button', { name: 'New task', exact: true }).click()
  const taskEditor = page.getByRole('dialog', { name: 'New task' })
  await expect(taskEditor).toBeVisible()
  await taskEditor.getByRole('button', { name: 'Notes', exact: true }).click()
  await assertNoUntranslatedCJK(page, 'TaskEditor')
  await taskEditor.getByRole('button', { name: 'Cancel' }).click()
  await expect(taskEditor).toHaveCount(0)

  await gotoPage(page, `${app}/?view=mind&task=${childTask.id}`)
  await page.locator(`[data-task="${childTask.id}"]`).getByRole('button', { name: 'View details & notes' }).click()
  const inspector = page.getByRole('complementary', { name: 'Task details' })
  await expect(inspector).toBeVisible()
  await assertNoUntranslatedCJK(page, 'TaskInspector')
  await inspector.getByRole('button', { name: 'More task actions' }).click()
  await inspector.getByRole('menuitem', { name: 'Version history' }).click()
  const versionDialog = page.getByRole('dialog', { name: 'Version history' })
  await expect(versionDialog).toBeVisible()
  await assertNoUntranslatedCJK(page, 'TaskVersionDialog')
  await versionDialog.getByRole('button', { name: 'Done' }).click()
  await expect(versionDialog).toHaveCount(0)

  // 7. Outline, Today, Weekly Review, Timeline, and Board views.
  await gotoPage(page, `${app}/?view=outline`)
  await expect(page.getByTestId('outline-view')).toBeVisible()
  await assertNoUntranslatedCJK(page, 'Outline view')

  await gotoPage(page, `${app}/?view=today`)
  await expect(page.getByTestId('daily-focus-view')).toBeVisible()
  await assertNoUntranslatedCJK(page, 'Today view')

  await page.getByRole('tab', { name: 'Weekly Review' }).click()
  await expect(page.getByTestId('weekly-analytics')).toBeVisible()
  await assertNoUntranslatedCJK(page, 'Weekly Review view')

  await gotoPage(page, `${app}/?view=timeline`)
  await expect(page.getByTestId('timeline-view')).toBeVisible()
  await assertNoUntranslatedCJK(page, 'Timeline view')

  await gotoPage(page, `${app}/?view=board`)
  await expect(page.getByRole('region', { name: 'Task board' })).toBeVisible()
  await assertNoUntranslatedCJK(page, 'Board view')

  // 8. Standalone Settings window title & aria-label in English.
  await gotoPage(page, `${app}/?window=settings`)
  await expect(page).toHaveTitle('Weave · Settings')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  const standalone = page.getByRole('main', { name: 'Weave Settings', exact: true })
  await expect(standalone).toBeVisible()
  await assertNoUntranslatedCJK(page, 'Standalone Settings window')

  // 9. Switch back to Chinese live and verify clean restoration.
  await standalone.getByLabel('Language').selectOption('zh-CN')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect(page).toHaveTitle('Weave · 设置')
  await expect(page.getByRole('main', { name: 'Weave 设置', exact: true })).toBeVisible()
})
