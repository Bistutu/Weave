import type { Snapshot } from '../web/src/model'
import { artifact, gotoPage, newCoveredPage, addTaskField, closeCoveredPage, expect, openMind, reloadPage, requestJSON, test } from './fixture'

test('keeps card font size across restart and reflows long titles in the diagram and board', async ({ app, page, request }, info) => {
  const { tasks: [task, next] } = await requestJSON<Snapshot>(request, app, '/api/tasks', {
    projectId: 1, status: 'todo', titles: ['核对周末出行的车票', '确认集合时间'],
  })
  await openMind(page, app, '?project=1')
  const card = page.locator(`.mind-node[data-task="${task.id}"]`)
  const title = card.locator('.mind-label')
  const nextCard = page.locator(`.mind-node[data-task="${next.id}"]`)
  await expect(title).toHaveCSS('font-size', '14px')
  const initial = (await card.boundingBox())!.height

  await page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+,')
  const settings = page.getByRole('dialog', { name: '设置' })
  await settings.getByRole('tab', { name: '画布', exact: true }).click()
  await settings.getByLabel('卡片字号').selectOption('18')
  await expect(settings.locator('.settings-preview strong').first()).toHaveCSS('font-size', '16px')
  await settings.getByRole('button', { name: '完成', exact: true }).click()
  await expect(title).toHaveCSS('font-size', '18px')
  const enlarged = (await card.boundingBox())!
  expect(enlarged.height).toBeGreaterThan(initial)
  expect((await nextCard.boundingBox())!.y).toBeGreaterThan(enlarged.y + enlarged.height)
  expect((await title.boundingBox())!.height).toBeGreaterThan(22)
  await artifact(info, 'canvas-card-text.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')

  await reloadPage(page)
  await expect(title).toHaveCSS('font-size', '18px')
  await gotoPage(page, app + '/?view=board&project=1')
  const boardTitle = page.locator(`[data-task="${task.id}"] .board-title`)
  await expect(boardTitle).toHaveCSS('font-size', '18px')
})

test('cancels a panel while its script is loading and restores canvas focus', async ({ app, page }) => {
  await openMind(page, app, '?project=1')
  const card = page.locator('[data-task="2"]')
  await card.click()
  await expect(card).toBeFocused()
  const settings = process.platform === 'darwin' ? 'Meta+,' : 'Control+,'

  for (const [panel, shortcut, chunk] of [
    ['设置', settings, 'WorkspaceSettingsDialog'],
    ['导图快捷键', '?', 'ShortcutGuideDialog'],
  ]) {
    const asset = '**/assets/' + chunk + '-*.js'
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    await page.route(asset, async route => {
      await gate
      await route.continue()
    }, { times: 1 })
    const requested = page.waitForRequest(asset)
    const response = page.waitForResponse(asset)
    const dialog = page.getByRole('dialog', { name: panel, exact: true })
    try {
      await page.keyboard.press(shortcut)
      await requested
      await expect(dialog).toHaveCount(0)
      await page.keyboard.press('d')
      await page.keyboard.press('Escape')
      await expect(card).toBeFocused()
      await expect(card).toHaveAttribute('data-state', 'doing')
    } finally {
      release()
    }
    await (await response).finished()
    await expect(dialog).toHaveCount(0)
    await page.keyboard.press(shortcut)
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(card).toBeFocused()
  }
})

test('animates the compact task editor and restores focus with each motion preference', async ({ app, page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openMind(page, app, '?project=1')
  await page.evaluate(() => {
    document.addEventListener('animationstart', event => {
      const dialog = event.target
      if (event.animationName !== 'dialog-appear' || !(dialog instanceof HTMLDialogElement)) return
      const frames: number[] = []
      function sample() {
        if (!(dialog instanceof HTMLDialogElement) || !dialog.open) return
        const opacity = Number(getComputedStyle(dialog).opacity)
        frames.push(opacity)
        if (opacity < 1) requestAnimationFrame(sample)
        else dialog.dataset.intermediateFrames = String(frames.filter(value => value > 0 && value < 1).length)
      }
      requestAnimationFrame(sample)
    })
    document.addEventListener('transitionstart', event => {
      const field = event.target
      if (event.propertyName !== 'opacity' || !(field instanceof HTMLElement) || field.dataset.detail !== 'notes') return
      let intermediate = 0
      function sample() {
        if (!(field instanceof HTMLElement) || !field.isConnected) return
        const opacity = Number(getComputedStyle(field).opacity)
        if (opacity > 0 && opacity < 1) intermediate++
        if (opacity < 1) requestAnimationFrame(sample)
        else field.dataset.intermediateFrames = String(intermediate)
      }
      requestAnimationFrame(sample)
    })
  })
  const add = page.getByRole('button', { name: '新建任务', exact: true })
  const editor = page.getByRole('dialog', { name: '新建任务' })
  const title = editor.getByLabel('任务标题（每行一项）')
  await add.click()
  await expect(title).toBeFocused()
  await expect(editor).toHaveCSS('animation-duration', '0.26s')
  await expect.poll(async () => Number(await editor.getAttribute('data-intermediate-frames'))).toBeGreaterThan(1)
  const top = (await editor.boundingBox())!.y
  const more = editor.getByRole('button', { name: '添加内容', exact: true })
  await more.press('Enter')
  await expect(editor.getByRole('button', { name: '等级与表情', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  await expect(more).toBeFocused()
  await addTaskField(editor, '备注')
  await expect(editor.getByLabel('备注', { exact: true })).toBeFocused()
  const noteField = editor.locator('[data-detail="notes"]')
  await expect.poll(async () => Number(await noteField.getAttribute('data-intermediate-frames'))).toBeGreaterThan(1)
  expect((await editor.boundingBox())!.y).toBeCloseTo(top, 1)
  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)
  await expect(add).toBeFocused()

  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
  const settings = page.getByRole('dialog', { name: '设置' })
  await settings.getByRole('tab', { name: '动效' }).click()
  await settings.getByLabel('动效风格').selectOption('quiet')
  await settings.getByRole('button', { name: '完成', exact: true }).click()
  await add.click()
  await expect(editor).toHaveCSS('animation-duration', '0.15s')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(editor).toHaveCSS('animation-name', 'none')
  await expect(title).toBeFocused()
  await addTaskField(editor, '备注')
  await expect(noteField).toHaveCSS('opacity', '1')
  expect(await noteField.evaluate(field => field.getAnimations().length)).toBe(0)
  await page.keyboard.press('Escape')
  await expect(add).toBeFocused()
})

test('uses a keyboard-navigable settings sidebar and applies visual options to the open canvas', async ({ app, page, context }) => {
  await openMind(page, app)
  const settings = await newCoveredPage(context)
  try {
    await gotoPage(settings, app + '/?window=settings')
    const tabs = settings.getByRole('tablist', { name: '设置分类' })
    const general = tabs.getByRole('tab', { name: '通用' })
    const canvas = tabs.getByRole('tab', { name: '画布' })
    const shortcuts = tabs.getByRole('tab', { name: '快捷键' })
    await expect(general).toHaveAttribute('aria-selected', 'true')
    await general.focus()
    await general.press('ArrowDown')
    await expect(canvas).toBeFocused()
    const pane = settings.getByRole('tabpanel', { name: '画布' })
    await expect(pane).toBeVisible()
    const rail = (await tabs.boundingBox())!
    expect((await pane.boundingBox())!.x).toBeGreaterThan(rail.x+rail.width)
    await pane.getByLabel('显示层级标题').uncheck()
    await expect(page.locator('.flow-column')).toHaveCount(0)
    await canvas.focus()
    await canvas.press('End')
    await expect(shortcuts).toBeFocused()
    const catalog = settings.getByRole('tabpanel', { name: '快捷键' })
    await expect(catalog.getByRole('group', { name: '导图方向键' })).toContainText('上一级')
    await shortcuts.press('Home')
    await expect(general).toBeFocused()
    await settings.getByRole('button', { name: '恢复默认设置' }).click()
    await expect(page.locator('.flow-column')).not.toHaveCount(0)
  } finally { await closeCoveredPage(settings) }
})

test('loads backup settings on demand and keeps a late panel hidden after switching tabs', async ({ app, page }) => {
  const asset = '**/assets/WorkspaceBackupSettings-*.js'
  const release = Promise.withResolvers<void>()
  let loads = 0
  await page.route(asset, async route => {
    loads++
    await release.promise
    await route.continue()
  })

  const general = page.getByRole('tab', { name: '通用', exact: true })
  const data = page.getByRole('tab', { name: '数据', exact: true })
  const panel = page.locator('#settings-pane-data')
  try {
    await gotoPage(page, app + '/?window=settings')
    await expect(general).toHaveAttribute('aria-selected', 'true')
    expect(loads).toBe(0)

    const request = page.waitForRequest(asset)
    await data.click()
    await request
    await general.click()
  } finally {
    release.resolve()
  }

  await expect(panel).toBeAttached()
  await expect(panel).toBeHidden()
  await expect(panel).toHaveAttribute('inert', '')
  await expect(general).toBeFocused()
  await data.click()
  await expect(panel.getByRole('button', { name: '保存备份…', exact: true })).toBeVisible()
  expect(loads).toBe(1)
})

test('plays real branch and completion frames and respects the system motion override', async ({ app, page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await gotoPage(page, app + '/?window=settings')
  await page.getByRole('tab', { name: '动效' }).click()
  const style = page.getByLabel('动效风格')
  await expect(style).toHaveValue('expressive')
  const play = page.getByRole('button', { name: '播放动效预览' })
  const measurement = await play.evaluateHandle(button => ({
    samples: new Promise<number[]>(resolve => {
      button.addEventListener('click', () => {
        const frames: number[] = []
        const cutoff = performance.now() + 1050
        function sample() {
          const child = document.querySelector('.settings-preview[data-play] .preview-child')
          if (child) frames.push(Number(getComputedStyle(child).opacity))
          if (performance.now() < cutoff) requestAnimationFrame(sample)
          else resolve(frames)
        }
        requestAnimationFrame(sample)
      }, { once: true })
    }),
  }))
  await play.click()
  const preview = page.locator('.settings-preview[data-play]')
  const child = preview.locator('.preview-child')
  await expect(child).toHaveCSS('animation-name', 'preview-child-in')
  const opacity = await measurement.evaluate(result => result.samples)
  await measurement.dispose()
  expect(opacity.filter(value => value > .05 && value < .95).length).toBeGreaterThan(2)
  expect(opacity.at(-1)).toBe(1)
  await expect(preview.locator('.preview-done')).toHaveCSS('opacity', '1')
  await style.selectOption('quiet')
  await page.getByRole('button', { name: '播放动效预览' }).click()
  await expect(child).toHaveCSS('animation-duration', '0.41s')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.locator('.settings-layout')).toHaveAttribute('data-motion', 'reduced')
  await expect(style).toHaveValue('quiet')
  await page.getByRole('button', { name: '查看示例结果' }).click()
  await expect(child).toHaveCSS('animation-duration', '0s')
  await expect(preview.locator('.preview-done')).toHaveCSS('opacity', '1')
})

test('uses shorter on-canvas transitions in quiet mode while preserving branch actions', async ({ app, page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openMind(page, app, '?project=1')
  const settings = page.getByRole('dialog', { name: '设置' })
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
  await settings.getByRole('tab', { name: '动效' }).click()
  await settings.getByLabel('动效风格').selectOption('quiet')
  await settings.getByRole('button', { name: '完成', exact: true }).click()
  await expect(page.locator('.app-shell')).toHaveAttribute('data-motion', 'quiet')
  const parent = page.locator('[data-task="2"]')
  await parent.click()
  await expect(page.getByTestId('mind-scroll')).toHaveAttribute('data-pulsing', 'false')
  await page.keyboard.press('Space')
  await expect(parent).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByTestId('mind-scroll')).toHaveAttribute('data-moving', 'false')
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('[data-task="3"]')).toBeVisible()
})

test('switches light, dark, and system themes plus locale across windows and repaints canvas', async ({ app, page, context }, info) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await openMind(page, app, '?project=1&task=1')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect(page.locator('.mind-shell')).toHaveCSS('background-color', 'rgb(255, 255, 255)')

  const settings = page.getByRole('dialog', { name: '设置' })
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
  await settings.getByLabel('外观主题').selectOption('dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('.mind-shell')).toHaveCSS('background-color', 'rgb(17, 20, 25)')
  await expect(page.locator('.sidebar')).toHaveCSS('background-color', 'rgb(22, 26, 34)')
  await settings.getByRole('tab', { name: '画布' }).click()
  await artifact(info, 'dark-settings-dialog.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
  await settings.getByRole('button', { name: '完成', exact: true }).click()

  await page.locator('[data-task="1"]').click()
  await page.locator('[data-task="1"]').click({ button: 'right' })
  await page.getByRole('button', { name: '打开任务详情' }).click()
  await expect(page.getByRole('complementary', { name: '任务详情' })).toBeVisible()
  await artifact(info, 'dark-mind-inspector.png', await page.screenshot({ animations: 'disabled' }), 'image/png')

  await gotoPage(page, app + '/?view=board')
  await expect(page.getByRole('region', { name: '任务看板' })).toBeVisible()
  await artifact(info, 'dark-board.png', await page.screenshot({ animations: 'disabled' }), 'image/png')

  const standalone = await context.newPage()
  try {
    await standalone.setViewportSize({ width: 704, height: 484 })
    await gotoPage(standalone, app + '/settings.html')
    await expect(standalone.locator('html')).toHaveAttribute('data-theme', 'dark')
    await standalone.getByLabel('界面语言').selectOption('en')
    await expect(standalone.locator('html')).toHaveAttribute('lang', 'en')
    await expect(standalone.getByRole('heading', { level: 2, name: 'General' })).toBeVisible()
    await expect(standalone.getByLabel('Appearance')).toHaveValue('dark')
    await artifact(info, 'dark-settings-en.png', await standalone.screenshot({ animations: 'disabled' }), 'image/png')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')

    await standalone.getByRole('tab', { name: 'Canvas' }).click()
    await expect(standalone.getByRole('heading', { level: 2, name: 'Canvas' })).toBeVisible()
    await expect(standalone.getByLabel('Canvas background')).toBeVisible()
    await standalone.getByRole('tab', { name: 'Shortcuts' }).click()
    await expect(standalone.locator('.shortcut-map')).toHaveCSS('display', 'grid')
    await standalone.getByRole('tab', { name: 'General' }).click()

    await standalone.getByRole('button', { name: 'Restore defaults' }).click()
    await expect(standalone.locator('html')).toHaveAttribute('lang', 'zh-CN')
    await expect(standalone.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  } finally {
    await standalone.close()
  }

  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
})
