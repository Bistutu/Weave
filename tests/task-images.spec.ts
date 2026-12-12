import { readFile } from 'node:fs/promises'
import type { Locator, Page, TestInfo } from '@playwright/test'
import type { Task } from '../web/src/model'
import { artifact, expect, gotoPage, inspectSelected, newCoveredPage, openMap, requestJSON, test } from './fixture'

const picture = (name: string, buffer: Buffer) => ({ name, buffer, mimeType: 'image/png' })
const tile = (page: Page, name: string) => page.getByRole('button', { name: '查看图片 ' + name, exact: true })
const preview = (page: Page) => page.locator('.image-preview[open]')

async function openDetail(page: Page, app: string) {
  await openMap(page, app, '?task=3')
  await inspectSelected(page)
  const detail = page.getByRole('complementary', { name: '任务详情' })
  await expect(detail.getByRole('button', { name: '添加图片', exact: true })).toBeVisible()
  return detail
}

async function captureReview(dialog: Locator, info: TestInfo, name: string) {
  const options = { animations: 'disabled', scale: 'css', caret: 'hide' } as const
  await artifact(info, name, await dialog.screenshot(options), 'image/png')
  if (!process.env.PARALLEL_CAPTURE_ONLY) await expect(dialog).toHaveScreenshot(name, { ...options, maxDiffPixelRatio: .001 })
}

test('undoes a whole picture batch without losing the preceding completion', async ({ app, page, context, request }, info) => {
  await openMap(page, app)
  const completed = page.locator('.mind-node[data-task="2"]')
  const target = page.locator('.mind-node[data-task="3"]')
  const key = process.platform === 'darwin' ? 'Meta' : 'Control'
  const read = async () => (await requestJSON<Task>(request, app, '/api/tasks/3')).images ?? []
  await completed.click()
  await page.keyboard.press('d')
  await expect(completed).toHaveAttribute('data-state', 'done')
  await target.click()
  await inspectSelected(page)
  const infoPanel = page.getByRole('complementary', { name: '任务详情' })
  const other = await newCoveredPage(context)
  const otherPanel = await openDetail(other, app)
  const fullReads: number[] = []
  for (const tab of [page, other]) {
    tab.on('response', response => {
      if (new URL(response.url()).pathname === '/api/workspace' && response.status() !== 204) fullReads.push(response.status())
    })
  }
  let otherImageReads = 0
  other.on('request', request => {
    if (new URL(request.url()).pathname === '/api/tasks/3' && request.method() === 'GET') otherImageReads++
  })
  const bytes = await target.screenshot({ animations: 'disabled' })
  const files = ['渲染前.png', '验收截图.png'].map(name => picture(name, bytes))
  await infoPanel.getByLabel('选择任务图片').setInputFiles(files)
  await expect(tile(page, files[1].name)).toBeVisible()
  await expect(tile(other, files[1].name)).toBeVisible()
  expect(otherImageReads).toBe(1)
  const images = await read()
  expect(images).toHaveLength(2)

  await page.keyboard.press(key + '+z')
  await expect(infoPanel.getByRole('button', { name: /^查看图片/ })).toHaveCount(0)
  await expect(otherPanel.getByRole('button', { name: /^查看图片/ })).toHaveCount(0)
  await expect(completed).toHaveAttribute('data-state', 'done')
  await expect(target).toHaveAttribute('aria-selected', 'true')
  expect(await read()).toEqual([])
  await page.keyboard.press(key + '+z')
  await expect(completed).toHaveAttribute('data-state', 'doing')
  await page.keyboard.press(key + '+Shift+z')
  await expect(completed).toHaveAttribute('data-state', 'done')
  await page.keyboard.press(key + '+Shift+z')
  await expect.poll(read).toEqual(images)
  await expect(tile(other, files[1].name)).toBeVisible()
  expect(fullReads).toEqual([])
  for (const item of images) {
    const download = await request.get(app + '/api/tasks/3/images/' + item.id)
    expect(await download.body()).toEqual(bytes)
  }
  await target.click()
  await expect(tile(page, files[1].name)).toBeVisible()
  await artifact(info, 'picture-batch-redone.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
})

function draggedFile(page: Page, name: string, bytes: Buffer, type = 'image/png') {
  return page.evaluateHandle(({ name, bytes, type }) => {
    const data = new DataTransfer()
    data.items.add(new File([new Uint8Array(bytes)], name, { type }))
    return data
  }, { name, bytes: Array.from(bytes), type })
}

test('edits and attaches evidence to a related task without leaving the selected board card', async ({ app, page, request }) => {
  await gotoPage(page, app + '/?view=board&project=1&task=1')
  const anchor = page.locator('.board-card[data-task="1"]')
  const detail = page.getByRole('complementary', { name: '任务详情' })
  const route = page.url()
  await detail.getByRole('button', { name: '实现浏览器翻译入口', exact: true }).click()
  await detail.getByRole('button', { name: '编辑任务', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '编辑任务' })
  const name = editor.getByLabel('任务标题')
  await expect(name).toHaveValue('实现浏览器翻译入口')
  await name.fill('完善浏览器翻译入口')
  await editor.getByRole('button', { name: '保存修改', exact: true }).click()
  await expect(detail.getByRole('heading', { name: '完善浏览器翻译入口' })).toBeVisible()
  await expect(anchor).toHaveAttribute('aria-pressed', 'true')
  expect(page.url()).toBe(route)

  const bytes = await anchor.screenshot()
  const file = await draggedFile(page, '关联任务证据.png', bytes)
  try {
    await detail.dispatchEvent('drop', { dataTransfer: file })
    await tile(page, '关联任务证据.png').click()
    await expect(preview(page)).toBeVisible()
    await expect(detail).toHaveAttribute('data-attachment-task', '2')
    const [original, related] = await Promise.all([
      requestJSON<Task>(request, app, '/api/tasks/1'),
      requestJSON<Task>(request, app, '/api/tasks/2'),
    ])
    expect(original.images ?? []).toEqual([])
    expect(related.images).toEqual([{ id: expect.any(Number), name: '关联任务证据.png' }])
    await page.keyboard.press((process.platform === 'darwin' ? 'Meta' : 'Control') + '+z')
    await expect(preview(page)).toHaveCount(0)
    await expect(tile(page, '关联任务证据.png')).toHaveCount(0)
    await expect(detail.getByRole('button', { name: '返回上一项任务' })).toBeVisible()
    expect(page.url()).toBe(route)
  } finally {
    await file.dispose()
  }
})

test('drops a screenshot directly on a diagram card and keeps the original on that task', async ({ app, page, request }, info) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openMap(page, app, '?task=2')
  const map = page.getByTestId('mind-scroll')
  await expect(map).toHaveAttribute('data-moving', 'false')
  const card = map.locator('[data-task="3"]')
  const original = await card.screenshot({ animations: 'disabled' })
  const file = await draggedFile(page, '画布复评.png', original)
  const before = await requestJSON<Task>(request, app, '/api/tasks/3')

  const hover = await card.evaluate(async (element, dataTransfer) => {
    const color = () => getComputedStyle(element).backgroundColor
    const before = element.getBoundingClientRect().toJSON()
    const frames = [color()]
    element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }))
    for (let frame = 0; frame < 18; frame++) {
      await new Promise(resolve => requestAnimationFrame(resolve))
      frames.push(color())
    }
    return { frames, before, after: element.getBoundingClientRect().toJSON() }
  }, file)
  expect(new Set(hover.frames).size).toBeGreaterThan(2)
  expect(hover.after).toEqual(hover.before)
  await expect(card).toHaveAttribute('data-image-drop', '')
  await expect(page.getByRole('complementary', { name: '任务详情' })).toHaveCount(0)
  await artifact(info, 'image-drop-target.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
  await card.dispatchEvent('dragleave', { dataTransfer: file })
  await expect(card).not.toHaveAttribute('data-image-drop')
  expect(await requestJSON<Task>(request, app, '/api/tasks/3')).toEqual(before)

  await card.dispatchEvent('dragover', { dataTransfer: file })
  await card.dispatchEvent('drop', { dataTransfer: file })
  await expect(card).not.toHaveAttribute('data-image-drop')
  await expect(card).toHaveAttribute('aria-selected', 'true')
  const detail = page.getByRole('complementary', { name: '任务详情' })
  await expect(detail.getByRole('heading', { name: before.title, exact: true })).toBeVisible()
  await expect(tile(page, '画布复评.png')).toBeVisible()
  const after = await requestJSON<Task>(request, app, '/api/tasks/3')
  expect(after).toEqual({ ...before, imageCount: 1, coverImageId: expect.any(Number), images: [{ id: expect.any(Number), name: '画布复评.png' }] })
  expect((await requestJSON<Task>(request, app, '/api/tasks/2')).images ?? []).toEqual([])
  const attachment = await request.get(app + '/api/tasks/3/images/' + after.images![0].id)
  expect(await attachment.body()).toEqual(original)
  await artifact(info, 'image-drop-result.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
})

test('keeps a board upload attached to its drop target while another task opens', async ({ app, page, request }) => {
  await gotoPage(page, app + '/?view=board')
  const first = page.locator('.board-card[data-task="3"]')
  const other = page.locator('.board-card[data-task="2"]')
  const detail = page.getByRole('complementary', { name: '任务详情' })
  const bytes = await first.screenshot({ animations: 'disabled' })
  const firstFile = await draggedFile(page, '看板截图.png', bytes)
  const otherFile = await draggedFile(page, '另一任务.png', bytes)
  const upload = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const saved = page.waitForResponse(reply => reply.url().startsWith(app + '/api/tasks/3/images?') && reply.status() === 201)
  await page.route(url => url.pathname === '/api/tasks/3/images', async route => {
    upload.resolve()
    await release.promise
    await route.continue()
  }, { times: 1 })
  try {
    await first.dispatchEvent('dragover', { dataTransfer: firstFile })
    await expect(first).toHaveAttribute('data-image-drop', '')
    await first.dispatchEvent('drop', { dataTransfer: firstFile })
    await upload.promise
    await expect(detail.getByRole('button', { name: '正在添加…' })).toBeDisabled()
    await other.click()
    await expect(detail.getByRole('heading', { name: '实现浏览器翻译入口', exact: true })).toBeVisible()
    await expect(detail.getByRole('button', { name: '添加图片', exact: true })).toBeEnabled()
  } finally {
    release.resolve()
  }
  await saved

  await detail.dispatchEvent('dragover', { dataTransfer: otherFile })
  await expect(detail).toHaveAttribute('data-image-drop', '')
  await detail.dispatchEvent('drop', { dataTransfer: otherFile })
  await expect(detail).not.toHaveAttribute('data-image-drop')
  await expect(tile(page, '另一任务.png')).toBeVisible()
  await expect(tile(page, '看板截图.png')).toHaveCount(0)
  const read = async (task: number) => (await requestJSON<Task>(request, app, '/api/tasks/' + task)).images?.map(image => image.name)
  expect(await read(3)).toEqual(['看板截图.png'])
  expect(await read(2)).toEqual(['另一任务.png'])
  await first.click()
  await expect(tile(page, '看板截图.png')).toBeVisible()
})

test('ignores file drops on the empty canvas and reports an unsupported file on a card', async ({ app, page, request, diagnostics }) => {
  await openMap(page, app)
  const map = page.getByTestId('mind-scroll')
  const file = await draggedFile(page, '说明.txt', Buffer.from('这不是图片'), 'text/plain')
  const blocked = await map.evaluate((element, dataTransfer) => {
    const event = new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true })
    element.dispatchEvent(event)
    return event.defaultPrevented
  }, file)
  expect(blocked).toBe(true)
  await expect(page.getByRole('complementary', { name: '任务详情' })).toHaveCount(0)
  await expect(page.locator('[data-image-drop]')).toHaveCount(0)

  diagnostics.expected(app + '/api/tasks/3/images?name=%E8%AF%B4%E6%98%8E.txt', 422)
  const before = await requestJSON<Task>(request, app, '/api/tasks/3')
  await map.locator('[data-task="3"]').dispatchEvent('drop', { dataTransfer: file })
  await expect(page.getByRole('status').filter({ hasText: '无法读取图片' })).toBeVisible()
  expect(await requestJSON<Task>(request, app, '/api/tasks/3')).toEqual(before)
  await expect(page.getByRole('button', { name: '添加图片', exact: true })).toBeEnabled()
})

test('flips through task screenshots in one stable preview and downloads the current original', async ({ app, page }, info) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const detail = await openDetail(page, app)
  const map = page.getByTestId('mind-scroll')
  await expect(detail).toHaveCSS('transform', 'none')
  await expect(detail).toHaveCSS('opacity', '1')
  await expect(map).toHaveAttribute('data-moving', 'false')
  const cards = map.locator('[data-task="1"], [data-task="2"], [data-task="3"], [data-task="4"]')
  await expect(cards).toHaveCount(4)
  const landscape = await cards.evaluateAll(elements => {
    const boxes = elements.map(element => element.getBoundingClientRect())
    const x = Math.floor(Math.min(...boxes.map(box => box.left)) - 20)
    const y = Math.floor(Math.min(...boxes.map(box => box.top)) - 48)
    return {
      x, y,
      width: Math.ceil(Math.max(...boxes.map(box => box.right)) + 20 - x),
      height: Math.ceil(Math.max(...boxes.map(box => box.bottom)) + 20 - y),
    }
  })
  const inspector = (await detail.boundingBox())!
  const portrait = { ...inspector, height: Math.round(inspector.width * 1.25) }
  const files = [
    picture('导图复评.png', await page.screenshot({ clip: landscape, animations: 'disabled' })),
    picture('详情复评.png', await page.screenshot({ clip: portrait, animations: 'disabled' })),
  ]
  await detail.getByLabel('选择任务图片').setInputFiles(files)
  for (const file of files) await expect(tile(page, file.name)).toBeVisible()
  const requests: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (request.method() === 'GET' && /\/api\/tasks\/3\/images\/\d+$/.test(url.pathname) &&
        !url.searchParams.has('preview') && !url.searchParams.has('download')) {
      requests.push(url.pathname)
    }
  })

  const dialog = preview(page)
  const nav = dialog.getByRole('group', { name: '浏览图片' })
  const position = nav.getByRole('status')
  await tile(page, files[0].name).click()
  await expect(dialog).toHaveAccessibleName(files[0].name)
  await expect(position).toContainText('1 / 2')
  await expect(dialog).toHaveCSS('opacity', '1')
  await expect(dialog.getByRole('img')).toHaveAttribute('data-loaded', 'true')
  const initialBounds = await dialog.boundingBox()
  expect(requests).toHaveLength(1)
  await page.mouse.move(1, 1)
  await captureReview(dialog, info, 'desktop-image-review.png')

  const transition = page.evaluate(name => new Promise<number[]>(resolve => {
    const selector = '.image-original[data-loaded="true"][alt="' + CSS.escape(name) + '"]'
    const frames: number[] = []
    const start = performance.now()
    function sample(time: number) {
      const image = document.querySelector(selector)
      if (image) frames.push(Number(getComputedStyle(image).opacity))
      if (frames.at(-1) === 1 || time - start > 1600) resolve(frames)
      else requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  }), files[1].name)
  await page.keyboard.press('ArrowRight')
  await expect(dialog).toHaveAccessibleName(files[1].name)
  await expect(position).toContainText('2 / 2')
  await expect(dialog.getByRole('img')).toHaveAttribute('data-loaded', 'true')
  const frames = await transition
  expect(frames.some(opacity => opacity > 0 && opacity < 1)).toBe(true)
  expect(frames.at(-1)).toBe(1)
  await artifact(info, 'image-transition.json', JSON.stringify(frames), 'application/json')
  expect(await dialog.boundingBox()).toEqual(initialBounds)
  expect(new Set(requests).size).toBe(2)

  const saved = page.waitForEvent('download')
  await dialog.getByRole('link', { name: '下载原图' }).click()
  const download = await saved
  expect(download.suggestedFilename()).toBe(files[1].name)
  expect(await readFile((await download.path())!)).toEqual(files[1].buffer)

  await nav.getByRole('button', { name: '上一张' }).click()
  await expect(dialog).toHaveAccessibleName(files[0].name)
  await nav.getByRole('button', { name: '下一张' }).click()
  await expect(dialog).toHaveAccessibleName(files[1].name)
  await expect(nav.getByRole('button', { name: '下一张' })).toBeFocused()

  await page.setViewportSize({ width: 375, height: 740 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(dialog.getByRole('img')).toHaveAttribute('data-loaded', 'true')
  await expect(dialog.getByRole('img')).toBeInViewport({ ratio: .98 })
  await expect(dialog.getByRole('img')).toHaveCSS('animation-name', 'none')
  await expect(nav.getByRole('button', { name: '下一张' })).toBeInViewport()
  await expect(dialog.getByRole('link', { name: '下载原图' })).toBeInViewport()
  await page.mouse.move(1, 1)
  await captureReview(dialog, info, 'narrow-image-review.png')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(tile(page, files[1].name)).toBeFocused()
})

test('stays at the closest task image after local and concurrent removal', async ({ app, page, context, request, diagnostics }) => {
  const detail = await openDetail(page, app)
  const image = await detail.screenshot({ animations: 'disabled' })
  const names = ['检查前.png', '首次修改.png', '复核结果.png']
  await detail.getByLabel('选择任务图片').setInputFiles(names.map(name => picture(name, image)))
  for (const name of names) await expect(tile(page, name)).toBeVisible()
  const read = async () => (await requestJSON<Task>(request, app, '/api/tasks/3')).images ?? []
  const images = await read()
  const other = await newCoveredPage(context)
  await openDetail(other, app)
  await tile(page, names[1]).click()
  const dialog = preview(page)
  const remove = dialog.getByRole('button', { name: '移除图片…' })
  const confirm = dialog.getByRole('button', { name: '确认移除' })
  await remove.click()
  await dialog.getByRole('button', { name: '取消移除' }).click()
  await expect(dialog).toHaveAccessibleName(names[1])
  await expect(remove).toBeFocused()
  expect(await read()).toEqual(images)

  await remove.click()
  const url = app + '/api/tasks/3/images/' + images[1].id
  diagnostics.expected(url, 503)
  await page.route(url, route => route.fulfill({
    status: 503, json: { error: '暂时无法移除图片' },
  }), { times: 1 })
  await confirm.click()
  await expect(dialog.getByRole('alert')).toContainText('暂时无法移除图片')
  await expect(dialog).toHaveAccessibleName(names[1])
  expect(await read()).toEqual(images)
  await confirm.click()
  await expect(dialog).toHaveAccessibleName(names[2])
  await expect(dialog.getByRole('group', { name: '浏览图片' }).getByRole('status')).toContainText('2 / 2')

  for (const name of [names[2], names[0]]) {
    await tile(other, name).click()
    await preview(other).getByRole('button', { name: '移除图片…' }).click()
    await preview(other).getByRole('button', { name: '确认移除' }).click()
    if (name === names[2]) {
      await expect(dialog).toHaveAccessibleName(names[0])
      await expect(dialog.getByRole('group', { name: '浏览图片' })).toHaveCount(0)
      await expect(preview(other)).toHaveAccessibleName(names[0])
      await other.keyboard.press('Escape')
    }
  }
  await expect(dialog).toHaveCount(0)
  await expect(detail.getByRole('button', { name: '添加图片' })).toBeFocused()
  expect(await read()).toEqual([])
})

test('restores a removed original with the gallery open after losing the removal reply', async ({ app, page, request, diagnostics }) => {
  const detail = await openDetail(page, app)
  const bytes = await detail.screenshot({ animations: 'disabled' })
  const names = ['原始复评.png', '后续截图.png']
  await detail.getByLabel('选择任务图片').setInputFiles(names.map(name => picture(name, bytes)))
  await expect(tile(page, names[1])).toBeVisible()
  const read = async () => (await requestJSON<Task>(request, app, '/api/tasks/3')).images ?? []
  const original = await read()
  const path = app + '/api/tasks/3/images/' + original[0].id
  diagnostics.expected(path, 502)
  await page.route(path, async route => {
    const committed = await route.fetch()
    expect(committed.ok()).toBe(true)
    await route.fulfill({ status: 502, json: { error: '移除回执未收到' } })
  }, { times: 1 })
  await tile(page, names[0]).click()
  const dialog = preview(page)
  await dialog.getByRole('button', { name: '移除图片…' }).click()
  await dialog.getByRole('button', { name: '确认移除' }).click()
  await expect(dialog).toHaveAccessibleName(names[1])
  expect(await read()).toEqual([original[1]])
  const key = process.platform === 'darwin' ? 'Meta' : 'Control'
  await page.keyboard.press(key + '+z')
  await expect(dialog.getByRole('group', { name: '浏览图片' })).toBeVisible()
  await expect(dialog).toHaveAccessibleName(names[1])
  expect(await read()).toEqual(original)
  expect(await (await request.get(path)).body()).toEqual(bytes)
  await page.keyboard.press(key + '+Shift+z')
  await expect(dialog.getByRole('group', { name: '浏览图片' })).toHaveCount(0)
  expect(await read()).toEqual([original[1]])
})

test('retries an unavailable original in the current task image preview', async ({ app, page, request, diagnostics }) => {
  const detail = await openDetail(page, app)
  const file = picture('验收截图.png', await detail.screenshot({ animations: 'disabled' }))
  await detail.getByLabel('选择任务图片').setInputFiles(file)
  await expect(tile(page, file.name)).toBeVisible()
  const read = () => requestJSON<Task>(request, app, '/api/tasks/3')
  const before = await read()
  const imagePath = '/api/tasks/3/images/' + before.images![0].id
  diagnostics.expected(app + imagePath, 503)
  await page.route(target => target.pathname === imagePath && !target.searchParams.has('preview'),
    route => route.fulfill({ status: 503, body: '' }), { times: 1 })
  await tile(page, file.name).click()
  const dialog = preview(page)
  await expect(dialog.getByRole('alert')).toContainText('无法打开图片')
  await expect(dialog).toHaveAccessibleName(file.name)
  await expect(dialog.getByRole('group', { name: '浏览图片' })).toHaveCount(0)
  await dialog.getByRole('button', { name: '重试' }).click()
  await expect(dialog.getByRole('img', { name: file.name })).toHaveAttribute('data-loaded', 'true')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: '关闭' })).toBeFocused()
  expect(await read()).toEqual(before)
})
