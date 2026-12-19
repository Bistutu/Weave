import { expect, openMind, requestJSON, test } from './fixture'

test('任务导图: zero hover/edit jitter, adjustable height, multi-sibling collapse, adaptive drag & root promote', async ({ app, page, request }) => {
  const { projects: [project] } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects', {
    name: '交互验证', color: 'blue',
  })

  const { tasks: [root1] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
    projectId: project.id, parentId: 0, status: 'todo', titles: ['主分支一', '主分支二'],
  })
  const { tasks: [sub1, sub2, sub3] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
    projectId: project.id, parentId: root1.id, status: 'todo', titles: ['子项一', '子项二', '子项三'],
  })

  await openMind(page, app, `project=${project.id}`)
  const viewport = page.getByTestId('mind-scroll')

  // 1. Renamed to 任务导图
  await expect(page.getByRole('button', { name: '任务导图', exact: true })).toBeVisible()
  await expect(viewport).toHaveAttribute('aria-label', /任务导图/)

  // 2. Comfortable default card height & zero hover jitter across card + resize/fold controls
  const card1 = page.locator(`[data-mind-key="t${sub1.id}"]`)
  const mark1 = card1.locator('..')
  const beforeHover = await card1.boundingBox()
  expect(beforeHover).not.toBeNull()
  expect(beforeHover!.height).toBeGreaterThanOrEqual(60)

  await page.mouse.move(beforeHover!.x + beforeHover!.width / 2, beforeHover!.y + beforeHover!.height / 2)
  await page.waitForTimeout(80)
  const midHover = await card1.boundingBox()
  await page.mouse.move(beforeHover!.x + beforeHover!.width - 2, beforeHover!.y + beforeHover!.height / 2)
  await page.waitForTimeout(80)
  const edgeHover = await card1.boundingBox()
  expect(Math.abs(midHover!.x - beforeHover!.x)).toBeLessThan(0.5)
  expect(Math.abs(midHover!.y - beforeHover!.y)).toBeLessThan(0.5)
  expect(Math.abs(edgeHover!.x - beforeHover!.x)).toBeLessThan(0.5)
  expect(Math.abs(edgeHover!.y - beforeHover!.y)).toBeLessThan(0.5)
  expect(Math.abs(edgeHover!.height - beforeHover!.height)).toBeLessThan(0.5)

  // 3. Double-click inline edit has zero animation jump and aligns with card position
  await card1.dblclick()
  const inlineForm = page.getByTestId('topic-editor')
  await expect(inlineForm).toBeVisible()
  const inlineBox = await inlineForm.boundingBox()
  const animName = await inlineForm.evaluate(el => getComputedStyle(el).animationName)
  expect(animName).toBe('none')
  expect(Math.abs(inlineBox!.x - beforeHover!.x)).toBeLessThanOrEqual(1.5)
  expect(Math.abs(inlineBox!.y - beforeHover!.y)).toBeLessThanOrEqual(1.5)
  await expect(inlineForm.locator('..').locator('.mind-inspect')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(inlineForm).toBeHidden()

  // 4. Global card height handle (.mind-resize-y) removed to prevent accidental drag interference
  await expect(mark1.locator('.mind-resize-y')).toHaveCount(0)

  // 5. Drag 3rd sibling onto 2nd sibling's left edge -> reorders to 2nd position
  const card2 = page.locator(`[data-mind-key="t${sub2.id}"]`)
  const card3 = page.locator(`[data-mind-key="t${sub3.id}"]`)
  const box2 = (await card2.boundingBox())!
  const box3 = (await card3.boundingBox())!
  await page.mouse.move(box3.x + box3.width / 2, box3.y + box3.height / 2)
  await page.mouse.down()
  await page.mouse.move(box2.x + 12, box2.y + 8, { steps: 10 })
  await page.mouse.move(box2.x + 13, box2.y + 8)
  await expect(viewport).toHaveAttribute('data-drag-preview', 'target')
  await expect(card2).toHaveAttribute('data-drop', 'before')
  await page.mouse.up()

  await expect.poll(async () => {
    const snap = await requestJSON<{ tasks: { parentId: number; position: number; title: string }[] }>(request, app, '/api/workspace')
    return snap.tasks
      .filter(t => t.parentId === root1.id)
      .sort((a, b) => a.position - b.position)
      .map(t => t.title)
  }).toEqual(['子项一', '子项三', '子项二'])

  // 6. Drag nested child out to Level 1 left edge and hold >= 650ms -> promotes to standalone top-level root
  const rootBox = (await page.locator(`[data-mind-key="t${root1.id}"]`).boundingBox())!
  const sub3Box = (await page.locator(`[data-mind-key="t${sub3.id}"]`).boundingBox())!
  await page.mouse.move(sub3Box.x + sub3Box.width / 2, sub3Box.y + sub3Box.height / 2)
  await page.mouse.down()
  await page.mouse.move(rootBox.x - 10, rootBox.y + 4, { steps: 10 })
  await page.mouse.move(rootBox.x - 11, rootBox.y + 4)
  await page.waitForTimeout(750)
  await expect(viewport).toHaveAttribute('data-drag-preview', 'root')
  await page.mouse.up()

  await expect.poll(async () => {
    const snap = await requestJSON<{ tasks: { id: number; parentId: number }[] }>(request, app, '/api/workspace')
    return snap.tasks.find(t => t.id === sub3.id)?.parentId
  }).toBe(0)

  // 7. Multi-sibling completed collapse pill follows hovered/selected 2nd or 3rd sibling (not only 1st)
  const { tasks: [, done2, done3] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
    projectId: project.id, parentId: root1.id, status: 'done', titles: ['已完成甲', '已完成乙', '已完成丙'],
  })
  await openMind(page, app, `project=${project.id}`)
  const done3Card = page.locator(`[data-mind-key="t${done3.id}"]`)
  const done3Mark = done3Card.locator('..')
  await done3Card.hover()
  const collectBtn = done3Mark.locator('.completed-collect')
  await expect(collectBtn).toBeVisible()
  await expect(collectBtn).toContainText('收起 3 项已完成')

  // Also check hovering 2nd completed sibling moves the pill there
  const done2Card = page.locator(`[data-mind-key="t${done2.id}"]`)
  const done2Mark = done2Card.locator('..')
  await done2Card.hover()
  await expect(done2Mark.locator('.completed-collect')).toBeVisible()
  await done2Mark.locator('.completed-collect').click()
  await expect(page.locator('.mind-completed-group')).toBeVisible()
})

test.describe('motion and rich preview', () => {
  test.use({ reducedMotion: 'no-preference' })
  test('任务导图: flowing chain stream, mini fireworks below completed card, and compact rich preview with paste', async ({ app, page, request }) => {
    const { projects: [project] } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects', {
      name: '流光与富内容', color: 'blue',
    })
    const { tasks: [r1] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
      projectId: project.id, parentId: 0, status: 'todo', titles: ['主线目标'],
    })
    const { tasks: [mid] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
      projectId: project.id, parentId: r1.id, status: 'doing', titles: ['中间节点'],
    })
    const { tasks: [leaf] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
      projectId: project.id, parentId: mid.id, status: 'todo', titles: ['末端交付'],
    })

    await openMind(page, app, `project=${project.id}`)
    const viewport = page.getByTestId('mind-scroll')

    // 1. Clicking leaf highlights the calm traced chain with zero spinning .flow-sheen border
    const leafCard = page.locator(`[data-mind-key="t${leaf.id}"]`)
    const midCard = page.locator(`[data-mind-key="t${mid.id}"]`)
    const rootCard = page.locator(`[data-mind-key="t${r1.id}"]`)
    await leafCard.click()
    await expect(leafCard).toHaveAttribute('data-in-flow', 'true')
    await expect(midCard).toHaveAttribute('data-in-flow', 'true')
    await expect(rootCard).toHaveAttribute('data-in-flow', 'true')
    await expect(leafCard.locator('.flow-sheen')).toHaveCount(0)
    await expect(viewport).not.toHaveAttribute('data-flowing', 'true', { timeout: 2000 })

    // 2. Clicking complete triggers subtle mini fireworks below the card and cleans up
    await leafCard.locator('.mind-check').click()
    const sparks = leafCard.locator('.completion-sparks')
    await expect(sparks).toBeVisible()
    await expect(sparks.locator('.firework-spark')).toHaveCount(9)
    await expect(sparks).toHaveCount(0, { timeout: 1500 })

    // 3. Inline note edit via quick details button + compact 1-line preview on card
    await midCard.click()
    await midCard.getByRole('button', { name: '查看详情与备注' }).click()
    await expect(page.getByRole('button', { name: '添加备注' })).toBeVisible()
    await page.getByRole('button', { name: '添加备注' }).click()
    await page.getByLabel('快速编辑备注').fill('这里有很多详细设计要点与接口说明，卡片只展示精简一行摘要保持紧凑。')
    await page.getByRole('button', { name: '保存备注' }).click()
    await expect(midCard.locator('.mind-preview-note')).toContainText('这里有很多详细设计要点')

    // 4. Direct image paste onto selected canvas card attaches image and shows compact thumbnail + count
    await page.getByRole('button', { name: '关闭任务详情' }).click()
    await expect(page.getByRole('complementary', { name: '任务详情' })).toBeHidden()
    await midCard.locator('.mind-label').click()
    await expect(midCard).toBeFocused()
    const samplePng = await page.screenshot({ clip: { x: 20, y: 20, width: 64, height: 40 }, animations: 'disabled' })
    await midCard.evaluate((el, bytes) => {
      const dt = new DataTransfer()
      dt.items.add(new File([new Uint8Array(bytes)], 'diagram.png', { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }))
    }, [...samplePng])
    await expect(midCard.locator('.mind-preview-count')).toHaveText('1图')
    await expect(midCard.locator('.mind-preview-thumb')).toBeVisible()
    const richBox = (await midCard.boundingBox())!
    expect(richBox.height).toBeLessThanOrEqual(112)
  })

  test('任务导图: collapsing completed siblings or auto-folding a far completed card keeps viewport rock-steady without jumping to the first completed item', async ({ app, page, request }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    const { projects: [project] } = await requestJSON<{ projects: { id: number }[] }>(request, app, '/api/projects', {
      name: '稳定收起验证', color: 'blue',
    })
    const { tasks: [release] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
      projectId: project.id, parentId: 0, status: 'todo', titles: ['0.0.44 版本发布'],
    })
    await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
      projectId: project.id, parentId: release.id, status: 'done', titles: ['首个已完成'],
    })
    const { tasks: todos } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
      projectId: project.id, parentId: release.id, status: 'todo',
      titles: Array.from({ length: 18 }, (_, i) => `进行项 ${i + 1}`),
    })
    const { tasks: [lateDone] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
      projectId: project.id, parentId: release.id, status: 'done', titles: ['底部已完成'],
    })
    const { tasks: [farTodo] } = await requestJSON<{ tasks: { id: number }[] }>(request, app, '/api/tasks', {
      projectId: project.id, parentId: release.id, status: 'todo', titles: ['底部待完成'],
    })

    await openMind(page, app, `project=${project.id}`)
    const view = page.getByTestId('mind-scroll')
    await view.evaluate(el => el.scrollTo(0, el.scrollHeight))
    await expect(page.locator(`[data-mind-key="t${lateDone.id}"]`)).toBeInViewport()

    const neighbor = page.locator(`[data-mind-key="t${todos[16].id}"]`)
    const beforeCollectTop = await view.evaluate(el => Math.round(el.scrollTop))
    const beforeCollectY = Math.round((await neighbor.boundingBox())!.y)

    // 1. Clicking .completed-collect on a far non-first completed item must not jump viewport up to the first completed item.
    await page.locator(`[data-mind-key="t${lateDone.id}"]`).hover()
    await page.locator('.completed-collect').click()
    await expect(page.locator(`[data-mind-key="t${lateDone.id}"]`)).toHaveCount(0)
    await expect(view).toHaveAttribute('data-moving', 'false')
    expect(await view.evaluate(el => Math.round(el.scrollTop))).toBe(beforeCollectTop)
    expect(Math.abs(Math.round((await neighbor.boundingBox())!.y) - beforeCollectY)).toBeLessThanOrEqual(40)

    // 2. Marking a far task done while the completed group is folded off-screen above must neither clamp nor jump to top.
    const beforeCompleteTop = await view.evaluate(el => Math.round(el.scrollTop))
    const beforeCompleteY = Math.round((await neighbor.boundingBox())!.y)
    const scrollSamples: number[] = []
    await page.evaluate(() => {
      const el = document.querySelector('.mind-scroll')!
      ;(window as unknown as { __st: number[] }).__st = [Math.round(el.scrollTop)]
      const onScroll = () => (window as unknown as { __st: number[] }).__st.push(Math.round(el.scrollTop))
      el.addEventListener('scroll', onScroll, true)
      ;(window as unknown as { __stopSt: () => void }).__stopSt = () => el.removeEventListener('scroll', onScroll, true)
    })
    await page.locator(`[data-mind-key="t${farTodo.id}"] .mind-check`).click()
    await expect(page.locator(`[data-mind-key="t${farTodo.id}"]`)).toHaveCount(0)
    await expect(view).toHaveAttribute('data-moving', 'false')
    scrollSamples.push(...await page.evaluate(() => {
      ;(window as unknown as { __stopSt: () => void }).__stopSt()
      return (window as unknown as { __st: number[] }).__st
    }))
    expect(scrollSamples.every(top => top === beforeCompleteTop)).toBe(true)
    expect(Math.round((await neighbor.boundingBox())!.y)).toBe(beforeCompleteY)
  })
})
