import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { APIRequestContext, BrowserContext, TestInfo } from '@playwright/test'
import type { AgentAccess, AgentConnection, AgentSetup } from '../web/src/agentConnection'
import type { Change, Task } from '../web/src/model'
import { artifact, closeCoveredPage, expect, gotoPage, inspectSelected, mapCards, newCoveredPage, openWorkspace, requestJSON, test } from './fixture'

test.use({ demo: false, preview: true })

type AgentCommand = Pick<AgentConnection, 'command' | 'args'> & { env: { WEAVE_AGENT_TOKEN: string } }

function connectAgent({ command, args, env }: AgentCommand) {
  const server = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } })
  const closed = once(server, 'close')
  let errors = ''
  server.stderr.on('data', chunk => { errors += String(chunk) })
  server.stdin.on('error', () => {})
  const reader = createInterface({ input: server.stdout })
  const lines = reader[Symbol.asyncIterator]()
  let id = 0
  const send = (method: string, params: unknown, requestID?: number) =>
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, id: requestID }) + '\n')
  async function request<T>(method: string, params: unknown) {
    const requestID = ++id
    send(method, params, requestID)
    let next = await lines.next()
    while (!next.done) {
      const reply = JSON.parse(next.value)
      if (reply.id === requestID) {
        if (reply.error) throw new Error(JSON.stringify(reply.error))
        return reply.result as T
      }
      next = await lines.next()
    }
    throw new Error('Weave MCP stream closed. ' + errors)
  }
  return {
    async initialize() {
      await request('initialize', { protocolVersion: '2025-11-25', clientInfo: { name: 'parallel-test', version: '1' }, capabilities: {} })
      send('notifications/initialized', {})
      return request<{ tools: { name: string }[] }>('tools/list', {})
    },
    async call<T>(name: string, args: unknown) {
      const result = await request<{ isError?: boolean; content: unknown; structuredContent: T }>('tools/call', { name, arguments: args })
      if (result.isError) throw new Error(JSON.stringify(result.content))
      return result.structuredContent
    },
    async close() {
      server.stdin.end()
      const timer = setTimeout(() => server.kill('SIGKILL'), 2500)
      try {
        const [code, signal] = await closed
        return { pid: server.pid, code, signal, errors }
      } finally {
        clearTimeout(timer)
        reader.close()
      }
    },
  }
}

async function createProject(request: APIRequestContext, app: string, name: string) {
  const { projects: [project] } = await requestJSON<{ projects: [{ id: number }] }>(request, app, '/api/projects',
    { name, color: 'blue' })
  return project.id
}

async function copyAgentConfiguration(context: BrowserContext, app: string, projectId: number, allowWrite: boolean, info: TestInfo) {
  const settings = await newCoveredPage(context)
  try {
    await settings.setViewportSize({ width: 720, height: 450 })
    await settings.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          async writeText(text: string) {
            const root = document.documentElement
            if (root.dataset.clipboardDenied) throw new Error('Clipboard denied')
            if (root.dataset.clipboardHeld) {
              await new Promise<void>(resolve => {
                document.addEventListener('release-test-clipboard', () => resolve(), { once: true })
              })
            }
            root.dataset.copiedConfiguration = text
          },
        },
      })
    })
    let reads = 0
    settings.on('request', request => {
      if (request.url().endsWith('/api/agent/v1/connection')) reads++
    })
    await gotoPage(settings, app + '/?window=settings')
    const general = settings.getByRole('tab', { name: '通用' })
    await expect(general).toHaveAttribute('aria-selected', 'true')
    expect(reads).toBe(0)
    await general.press('End')
    await expect(settings.getByRole('tab', { name: '快捷键' })).toBeFocused()
    await settings.keyboard.press('ArrowUp')
    await expect(settings.getByRole('tab', { name: 'Agent' })).toBeFocused()
    const pane = settings.getByRole('tabpanel', { name: 'Agent' })
    const config = pane.getByRole('textbox', { name: 'MCP 配置' })
    const consent = pane.getByRole('switch', { name: '启用 MCP' })
    const write = pane.getByRole('switch', { name: '允许创建和修改' })
    const copyPrompt = pane.getByRole('button', { name: '复制接入提示词' })
    const disclosure = pane.getByRole('button', { name: /^(查看配置|收起配置|收起提示词)$/ })
    const copy = pane.getByRole('button', { name: '复制配置', exact: true })
    const clipboard = settings.locator('html')
    if (await consent.isChecked()) {
      await consent.click()
      await expect(consent).not.toBeChecked()
    }
    await expect(copyPrompt).toHaveCount(0)
    await pane.getByLabel('授权项目').selectOption(String(projectId))
    await expect(write).not.toBeChecked()
    if (allowWrite) await write.check()
    await consent.click()
    await expect(consent).toBeChecked()
    await expect(copyPrompt).toBeVisible()
    await expect(config).toHaveCount(0)
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
    await expect(copy).toHaveCount(0)
    expect(reads).toBe(1)
    if (process.env.PARALLEL_EVIDENCE) {
      const name = allowWrite ? 'agent-settings.png' : 'agent-read-only-settings.png'
      await artifact(info, name, await settings.screenshot(), 'image/png')
    }

    await copyPrompt.click()
    await expect(pane.getByRole('status')).toHaveText('已复制接入提示词')
    const tomlPrompt = await clipboard.getAttribute('data-copied-configuration')
    await expect(config).toHaveCount(0)
    await disclosure.press('Enter')
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true')
    const name = 'weave-preview'
    const toml = await config.inputValue()
    expect(toml.startsWith('[mcp_servers.' + name + ']')).toBe(true)
    expect(tomlPrompt?.includes('WEAVE_AGENT_TOKEN')).toBe(false)
    const format = pane.getByLabel('配置格式')
    await format.selectOption('json')
    await copyPrompt.click()
    await expect(pane.getByRole('status')).toHaveText('已复制接入提示词')
    const prompt = await clipboard.getAttribute('data-copied-configuration')
    expect(prompt).toContain('weave_get_capabilities')
    expect(prompt).toContain('weave_ready_leaves')
    expect(prompt?.includes('weave_update_task')).toBe(allowWrite)
    expect(prompt).toBe(tomlPrompt)
    const actionTop = (await copyPrompt.boundingBox())!.y
    await copy.click()
    await expect(pane.getByRole('status')).toHaveText('已复制配置')
    expect((await copyPrompt.boundingBox())!.y).toBe(actionTop)
    await expect(clipboard).toHaveAttribute('data-copied-configuration', await config.inputValue())
    const servers = JSON.parse(await config.inputValue()).mcpServers
    expect(Object.keys(servers)).toEqual([name])
    const entry = servers[name] as AgentCommand
    const binary = resolve(process.env.PARALLEL_BIN ?? '.parallel')
    expect([binary, await realpath(binary)]).toContain(entry.command)
    expect(entry.args).toEqual(['agent', '-preview', ...(allowWrite ? [] : ['-read-only'])])
    expect(/^[a-f0-9]{64}$/.test(entry.env.WEAVE_AGENT_TOKEN)).toBe(true)
    expect(prompt?.includes(entry.env.WEAVE_AGENT_TOKEN)).toBe(false)

    await clipboard.evaluate(element => { element.dataset.clipboardHeld = 'true' })
    await copyPrompt.click()
    await expect(format).toBeDisabled()
    await expect(write).toBeDisabled()
    await expect(copy).toBeDisabled()
    await clipboard.evaluate(element => {
      delete element.dataset.clipboardHeld
      document.dispatchEvent(new Event('release-test-clipboard'))
    })
    await expect(pane.getByRole('status')).toHaveText('已复制接入提示词')
    const queryPrompt = await clipboard.getAttribute('data-copied-configuration')
    expect(queryPrompt).toContain(name + ' MCP')
    await clipboard.evaluate(element => { element.dataset.clipboardDenied = 'true' })
    await copy.click()
    await expect(config).toBeFocused()
    await expect(pane.getByRole('status')).toContainText('已选中配置')
    expect(await config.evaluate(element => {
      const field = element as HTMLTextAreaElement
      return field.value.slice(field.selectionStart, field.selectionEnd)
    })).toBe(await config.inputValue())
    await config.press('Escape')
    await expect(disclosure).toBeFocused()
    await expect(config).toHaveCount(0)
    await copyPrompt.click()
    const manualPrompt = pane.getByRole('textbox', { name: '接入提示词' })
    await expect(manualPrompt).toBeFocused()
    await expect(manualPrompt).toHaveValue(queryPrompt!)
    await expect(pane.getByRole('status')).toContainText('已选中接入提示词')
    await expect(copy).toHaveCount(0)
    expect(await manualPrompt.evaluate(element => {
      const field = element as HTMLTextAreaElement
      return field.value.slice(field.selectionStart, field.selectionEnd)
    })).toBe(queryPrompt)
    await manualPrompt.press('Escape')
    await expect(disclosure).toBeFocused()
    await expect(manualPrompt).toHaveCount(0)
    return entry
  } finally {
    await closeCoveredPage(settings)
  }
}

test('keeps Agent actions in place while configuration opens in a narrow window', async ({ app, page, request }, info) => {
  const projectId = await createProject(request, app, '周末清单')
  await page.setViewportSize({ width: 320, height: 440 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await gotoPage(page, app + '/?window=settings')
  await page.getByRole('tab', { name: 'Agent' }).click()
  const pane = page.getByRole('tabpanel', { name: 'Agent' })
  await pane.getByLabel('授权项目').selectOption(String(projectId))
  await pane.getByRole('switch', { name: '启用 MCP' }).click()
  const primary = pane.getByRole('button', { name: '复制接入提示词' })
  const show = pane.getByRole('button', { name: '查看配置' })
  const config = pane.getByRole('textbox', { name: 'MCP 配置' })
  await expect(primary).toBeVisible()
  await expect(config).toHaveCount(0)
  const before = (await primary.boundingBox())!
  await pane.evaluate(element => {
    element.addEventListener('transitionrun', event => {
      const transition = event as TransitionEvent
      if (transition.propertyName === 'opacity' && (transition.target as Element).classList.contains('agent-details')) {
        element.setAttribute('data-config-transition', 'started')
      }
    })
  })
  await show.click()
  await expect(pane).toHaveAttribute('data-config-transition', 'started')
  await expect(config).toBeVisible()
  await expect(page.locator('.agent-details')).toHaveCSS('opacity', '1')
  const after = (await primary.boundingBox())!
  expect([after.x, after.y]).toEqual([before.x, before.y])
  expect(await pane.evaluate(element => element.scrollWidth)).toBe(await pane.evaluate(element => element.clientWidth))
  if (process.env.PARALLEL_EVIDENCE) {
    await artifact(info, 'agent-settings-narrow.png', await page.screenshot({ mask: [config] }), 'image/png')
  }

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.locator('.settings-layout')).toHaveAttribute('data-motion', 'reduced')
  await pane.getByRole('button', { name: '收起配置' }).click()
  await expect(config).toHaveCount(0)
  await pane.evaluate(element => element.removeAttribute('data-config-transition'))
  await show.click()
  await expect(config).toBeVisible()
  expect(await pane.evaluate(element => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(element.getAttribute('data-config-transition'))))
  ))).toBeNull()
})

test('discovers MCP tools and follows a weekend plan on the open canvas', async ({ app, context, page, request }, info) => {
  const projectId = await createProject(request, app, '周末出游')
  const privateProject = await createProject(request, app, '私人笔记')
  const feed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/agent/v1/revisions' && response.ok())
  await gotoPage(page, app + '/?view=mind&project=' + projectId)
  await expect(page.getByRole('button', { name: '添加首个任务', exact: true })).toBeVisible()
  await feed
  const reader = connectAgent(await copyAgentConfiguration(context, app, projectId, false, info))
  let agent: ReturnType<typeof connectAgent> | undefined
  try {
    const queryTools = await reader.initialize()
    expect(queryTools.tools.map(tool => tool.name).sort()).toEqual([
      'parallel_get_task', 'parallel_list_projects', 'parallel_list_tasks',
      'weave_get_backlinks', 'weave_get_capabilities', 'weave_get_task',
      'weave_list_projects', 'weave_list_runs', 'weave_ready_leaves',
      'weave_search_tasks',
    ])
    const shared = await reader.call<{ projects: { id: number }[] }>('parallel_list_projects', {})
    expect(shared.projects.map(project => project.id)).toEqual([projectId])
    await expect(reader.call('parallel_list_tasks', { projectId: privateProject })).rejects.toThrow()
    await expect(reader.call('parallel_update_task', {})).rejects.toThrow(/unknown tool.*parallel_update_task/)

    agent = connectAgent(await copyAgentConfiguration(context, app, projectId, true, info))
    const { tools } = await agent.initialize()
    expect(tools.map(tool => tool.name)).toContain('parallel_create_plan')
    await expect(reader.call('parallel_list_projects', {})).rejects.toThrow(/配置已失效/)
    const changes = await agent.call<Change>('parallel_create_plan', {
      projectId, requestId: randomUUID(),
      items: [
        { key: 'prep', title: '出发准备' },
        { key: 'route', parent: 'prep', title: '确认两天路线' },
        { key: 'stay', parent: 'prep', title: '订好住宿' },
        { key: 'packing', parent: 'prep', title: '核对行李', dependsOnKeys: ['route', 'stay'] },
      ],
    })
    const [prep, itinerary, stay, packing] = changes.tasks!
    expect(await agent.call<Task>('parallel_get_task', { id: itinerary.id })).toMatchObject({ id: itinerary.id, status: 'todo' })
    const node = (title: string) => mapCards(page).filter({ hasText: title })
    await expect(node(prep.title)).toBeVisible()
    const childLevel = String(Number(await node(prep.title).getAttribute('aria-level')) + 1)
    await expect(node(itinerary.title)).toHaveAttribute('aria-level', childLevel)
    await expect(node(stay.title)).toHaveAttribute('aria-level', childLevel)
    await expect(node(packing.title)).toHaveAttribute('data-state', 'blocked')
    await node(packing.title).click()
    const route = page.url()

    await agent.call<Change>('parallel_update_task', {
      id: itinerary.id, requestId: randomUUID(), version: itinerary.version, status: 'done',
    })
    await expect(node(itinerary.title)).toHaveAttribute('data-state', 'done')
    await expect(node(packing.title)).toHaveAttribute('data-state', 'blocked')
    await agent.call<Change>('parallel_update_task', {
      id: stay.id, requestId: randomUUID(), version: stay.version, status: 'done',
    })
    await expect(node(stay.title)).toHaveAttribute('data-state', 'done')
    await expect(node(packing.title)).toHaveAttribute('data-state', 'todo')
    await expect(node(packing.title)).toHaveAttribute('aria-selected', 'true')
    expect(page.url()).toBe(route)
    await page.keyboard.press('d')
    await expect(node(packing.title)).toHaveAttribute('data-state', 'done')
    const saved = await agent.call<Task>('parallel_get_task', { id: packing.id })
    expect(saved).toMatchObject({ status: 'done', parentId: prep.id, dependsOn: [itinerary.id, stay.id] })
    if (process.env.PARALLEL_EVIDENCE) await artifact(info, 'agent-plan-canvas.png', await page.screenshot(), 'image/png')
    const collected = await agent.call<Change>('parallel_create_plan', {
      requestId: randomUUID(),
      items: [{ key: 'receipt', title: '收好出游收据' }],
    })
    expect(collected.tasks).toMatchObject([{ projectId, parentId: 0, title: '收好出游收据' }])
    await expect(node('收好出游收据')).toBeVisible()
    await expect(node(packing.title)).toHaveAttribute('aria-selected', 'true')
    expect(page.url()).toBe(route)

    const settings = await newCoveredPage(context)
    try {
      await gotoPage(settings, app + '/?window=settings')
      await settings.getByRole('tab', { name: 'Agent' }).click()
      const consent = settings.getByRole('switch', { name: '启用 MCP' })
      await expect(consent).toBeChecked()
      await consent.click()
      await expect(consent).not.toBeChecked()
      await expect(settings.getByRole('button', { name: '复制接入提示词' })).toHaveCount(0)
      await expect(reader.call('parallel_get_task', { id: packing.id })).rejects.toThrow(/启用 MCP/)
      await expect(agent.call('parallel_update_task', {
        id: packing.id, version: saved.version, requestId: randomUUID(), status: 'todo',
      })).rejects.toThrow(/启用 MCP/)
      await expect(node(packing.title)).toHaveAttribute('data-state', 'done')
    } finally {
      await closeCoveredPage(settings)
    }
  } finally {
    const [exit, readOnlyExit] = await Promise.all([agent?.close(), reader.close()])
    await artifact(info, 'agent-lifecycle.json', JSON.stringify({ writable: exit, readOnly: readOnlyExit }, null, 2), 'application/json')
    if (exit) expect(exit).toMatchObject({ code: 0, signal: null })
    expect(readOnlyExit).toMatchObject({ code: 0, signal: null })
  }
})

test('refreshes history after a concurrent Agent edit and recovers the branch', async ({ app, context, page, request, diagnostics }, info) => {
  const projectId = await createProject(request, app, '周末整理')
  await gotoPage(page, app + '/?view=mind')
  const agent = connectAgent(await copyAgentConfiguration(context, app, projectId, true, info))
  try {
    await agent.initialize()
    const change = await agent.call<Change>('parallel_create_plan', {
      projectId, requestId: randomUUID(),
      items: [{ key: 'root', title: '整理书架' }, { key: 'child', parent: 'root', title: '收好借来的书' }],
    })
    const [root, child] = change.tasks!
    const card = (id: number) => page.locator('.mind-node[data-task="' + id + '"]')
    await expect(card(root.id)).toBeVisible()
    const edited = await agent.call<Change>('parallel_update_task', {
      id: root.id, version: root.version, requestId: randomUUID(), title: '整理所有书架', notes: 'Agent 加的备注',
    })
    await expect(card(root.id)).toHaveAttribute('aria-label', '整理所有书架')
    await card(root.id).click()
    await inspectSelected(page)
    await page.getByRole('button', { name: '更多任务操作', exact: true }).click()
    await page.getByRole('menuitem', { name: '版本历史', exact: true }).click()
    const versions = page.getByRole('dialog', { name: '版本历史' })
    await versions.getByRole('button', { name: /版本 1 · Agent 修改前/ }).click()
    await expect(versions.getByRole('heading', { name: root.title })).toBeVisible()
    if (process.env.PARALLEL_EVIDENCE) await artifact(info, 'task-versions.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
    await agent.call<Change>('parallel_update_task', {
      id: root.id, version: edited.tasks![0].version, requestId: randomUUID(), title: '整理书架和书桌', notes: 'Agent 的追加备注',
    })
    await expect(card(root.id)).toHaveAttribute('aria-label', '整理书架和书桌')
    diagnostics.expected(app + '/api/tasks/' + root.id + '/versions/1/restore', 409)
    await versions.getByRole('button', { name: '恢复此版本' }).click()
    await expect(versions.getByRole('alert')).toHaveText('任务已更新，历史版本已刷新。请重新选择要恢复的版本。')
    await expect(versions.getByRole('button', { name: '恢复此版本' })).toHaveCount(0)
    await versions.getByRole('button', { name: /版本 2 · Agent 修改前/ }).click()
    await expect(versions.getByText('Agent 加的备注')).toBeVisible()
    await versions.getByRole('button', { name: /版本 1 · Agent 修改前/ }).click()
    await versions.getByRole('button', { name: '恢复此版本' }).click()
    await expect(versions.getByRole('status')).toHaveText('已恢复版本 1')
    await versions.getByRole('button', { name: /版本 3 · 恢复前/ }).click()
    await expect(versions.getByText('Agent 的追加备注')).toBeVisible()
    await versions.getByRole('button', { name: '完成', exact: true }).click()
    await expect(card(root.id)).toHaveAttribute('aria-label', root.title)
    await page.getByRole('button', { name: '编辑任务', exact: true }).click()
    const editor = page.getByRole('dialog', { name: '编辑任务' })
    await editor.getByRole('button', { name: '删除任务', exact: true }).click()
    await editor.getByRole('button', { name: '确认删除', exact: true }).click()
    await expect(card(root.id)).toHaveCount(0)
    await expect(card(child.id)).toHaveCount(0)

    const settings = await newCoveredPage(context)
    try {
      await settings.setViewportSize({ width: 720, height: 450 })
      await gotoPage(settings, app + '/?window=settings')
      await settings.getByRole('tab', { name: '回收站', exact: true }).click()
      const trash = settings.getByRole('tabpanel', { name: '回收站' })
      await expect(trash.getByText(/周末整理 · 2 项/)).toBeVisible()
      if (process.env.PARALLEL_EVIDENCE) {
        await expect(settings.locator('#settings-pane-general')).toHaveCount(0)
        await artifact(info, 'workspace-trash.png', await settings.screenshot({ animations: 'disabled' }), 'image/png')
      }
      await trash.getByRole('button', { name: '恢复 ' + root.title }).click()
      await expect(trash.getByRole('status')).toHaveText('已恢复到原位置')
      await expect(trash.getByText('回收站为空')).toBeVisible()
      await expect(card(root.id)).toBeVisible()
      await expect(card(child.id)).toBeVisible()
      expect(await requestJSON<Task>(request, app, '/api/tasks/' + child.id)).toMatchObject({ parentId: root.id })
    } finally {
      await closeCoveredPage(settings)
    }
  } finally {
    expect(await agent.close()).toMatchObject({ code: 0, signal: null })
  }
})

test('recovers historical content when an Agent plan has lost its former parent', async ({ app, page, request, diagnostics }, info) => {
  const projectId = await createProject(request, app, '搬家准备')
  const headers = { Origin: app }
  const consent = await request.put(app + '/api/agent/v1/access', { headers, data: { enabled: true, projectId, allowWrite: true } })
  expect(consent.ok()).toBe(true)
  const { token } = await consent.json() as AgentAccess
  const authorized = { ...headers, Authorization: 'Bearer ' + token }
  const submitted = await request.post(app + '/api/agent/v1/plans', { headers: authorized, data: {
      projectId, requestId: randomUUID(),
      items: [
        { key: 'before', title: '周六安排' },
        { key: 'current', title: '周日安排' },
        { key: 'books', parent: 'before', title: '整理书架', notes: '记录书架尺寸' },
        { key: 'labels', parent: 'books', title: '给书箱编号' },
      ],
    } })
  expect(submitted.ok()).toBe(true)
  const { tasks: [before, current, saved, child] } = await submitted.json() as { tasks: [Task, Task, Task, Task] }
  const task = await requestJSON<Task>(request, app, '/api/tasks/' + saved.id)
  const taskPath = '/api/tasks/' + task.id
  const edit = await request.patch(app + '/api/agent/v1/tasks/' + task.id, { headers: authorized, data: {
    version: task.version, requestId: randomUUID(), parentId: current.id,
    title: '整理整套房子', notes: '列出全部家具',
  } })
  expect(edit.ok()).toBe(true)
  const removed = await request.delete(app + '/api/tasks/' + before.id, { headers, data: { version: before.version } })
  expect(removed.ok()).toBe(true)

  await gotoPage(page, app + '/?view=mind&project=' + task.projectId + '&task=' + task.id)
  const card = page.locator('[data-task="' + task.id + '"]')
  await expect(card).toHaveAttribute('aria-label', '整理整套房子')
  await inspectSelected(page)
  await page.getByRole('button', { name: '更多任务操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '版本历史', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '版本历史' })
  await dialog.getByRole('button', { name: /版本 1 · Agent 修改前/ }).click()
  await expect(dialog.getByText('记录书架尺寸')).toBeVisible()
  await expect(dialog.getByRole('button', { name: '仅恢复内容' })).toHaveCount(0)
  diagnostics.expected(app + taskPath + '/versions/1/restore', 422)
  await dialog.getByRole('button', { name: '恢复此版本' }).click()
  await expect(dialog.getByRole('alert')).toContainText('仅恢复内容会保留当前位置和前置任务')
  if (process.env.PARALLEL_EVIDENCE) {
    await artifact(info, 'recover-historical-content.png', await page.screenshot({ animations: 'disabled' }), 'image/png')
  }
  await dialog.getByRole('button', { name: '仅恢复内容' }).click()
  await expect(dialog.getByRole('status')).toHaveText('已恢复版本 1 的内容')
  await expect(dialog.getByRole('button', { name: '仅恢复内容' })).toHaveCount(0)
  await dialog.getByRole('button', { name: /版本 2 · 恢复前/ }).click()
  await expect(dialog.getByText('列出全部家具')).toBeVisible()
  await dialog.getByRole('button', { name: '完成', exact: true }).click()
  await expect(card).toHaveAttribute('aria-label', task.title)
  expect(await requestJSON<Task>(request, app, taskPath)).toMatchObject({
    parentId: current.id, version: 3, title: task.title, notes: task.notes,
  })
  expect(await requestJSON<Task>(request, app, '/api/tasks/' + child.id)).toMatchObject({
    parentId: task.id, version: child.version,
  })
})

test('applies Agent plans and updates without reloading the workspace and recovers a missed revision', async ({ app, page, request }, info) => {
  test.setTimeout(55_000)
  const project = (name: string) => requestJSON<{ projects: [{ id: number }]; revision: number }>(request, app, '/api/projects',
    { name, color: 'blue' })
  const { projects: [{ id: move }] } = await project('搬家计划')
  const { projects: [{ id: archive }] } = await project('资料整理')
  const { tasks: [branch] } = await requestJSON<{ tasks: [Task] }>(request, app, '/api/tasks',
    { projectId: move, status: 'todo', titles: ['入住准备'] })
  for (let batch = 0; batch < 25; batch++) {
    await requestJSON(request, app, '/api/tasks', { projectId: archive, status: 'todo',
      titles: Array.from({ length: 200 }, (_, index) => '资料 ' + (batch * 200 + index + 1)) })
  }

  const feed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/agent/v1/revisions' && response.ok())
  await gotoPage(page, app + '/?view=mind&project=' + move + '&task=' + branch.id)
  await feed
  const card = (id: number) => page.locator('.mind-node[data-task="' + id + '"]')
  await expect(card(branch.id)).toHaveAttribute('aria-selected', 'true')
  const route = page.url()
  const initial = await page.evaluate(() => performance.getEntriesByName(location.origin + '/api/workspace').length)
  const reads: string[] = []
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/workspace') reads.push(request.url())
  })
  const consent = await request.put(app + '/api/agent/v1/access', {
    headers: { Origin: app }, data: { enabled: true, projectId: move, allowWrite: true },
  })
  expect(consent.ok()).toBe(true)
  const connection = await requestJSON<AgentSetup>(request, app, '/api/agent/v1/connection')
  const agent = connectAgent({ ...connection, env: { WEAVE_AGENT_TOKEN: connection.token! } })
  try {
    await agent.initialize()
    const plan = { projectId: move, parentId: branch.id, requestId: randomUUID(),
      items: [{ key: 'pack', title: '封箱' }, { key: 'check', title: '入住检查', dependsOnKeys: ['pack'] }] }
    const { tasks: [pack, check] } = await agent.call<{ tasks: [Task, Task] }>('parallel_create_plan', plan)
    await expect(card(check.id)).toHaveAttribute('data-state', 'blocked')
    await expect(card(branch.id)).toHaveAttribute('aria-selected', 'true')
    expect(page.url()).toBe(route)

    await card(branch.id).click()
    await page.keyboard.press('F2')
    const draft = page.getByRole('textbox', { name: '主题标题' })
    await draft.fill('入住准备（草稿）')
    const { tasks: [packed] } = await agent.call<{ tasks: [Task] }>('parallel_update_task', {
      id: pack.id, requestId: randomUUID(), version: pack.version, status: 'done',
    })
    await expect(card(check.id)).toHaveAttribute('data-state', 'todo')
    const liveReads = reads.length
    const snapshotBytes = await page.evaluate(initial => (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
      .filter(entry => new URL(entry.name).pathname === '/api/workspace')
      .slice(initial).reduce((bytes, entry) => bytes + entry.encodedBodySize, 0), initial)

    // A regular write made outside this window creates a gap in the Agent event stream.
    const { projects: [{ id: luggage }] } = await project('行李清单')
    await agent.call<Change>('parallel_update_task', { id: pack.id, requestId: randomUUID(), version: packed.version, status: 'review' })
    await expect((await openWorkspace(page)).getByRole('button', { name: /行李清单/ })).toBeVisible()
    await expect(card(check.id)).toHaveAttribute('data-state', 'blocked')
    await expect(draft).toBeFocused()
    await expect(draft).toHaveValue('入住准备（草稿）')
    expect(page.url()).toBe(route)
    const recoveryReads = reads.length - liveReads
    await page.keyboard.press('Escape')

    await card(check.id).click()
    await page.keyboard.press('F2')
    await page.getByRole('textbox', { name: '主题标题' }).fill('入住后检查')
    await page.keyboard.press('Enter')
    await expect(card(check.id)).toHaveAttribute('aria-label', '入住后检查')
    const saved = await agent.call<Task>('parallel_get_task', { id: check.id })
    expect(saved).toMatchObject({ projectId: move, parentId: branch.id, dependsOn: [pack.id], title: '入住后检查' })
    if (process.env.PARALLEL_EVIDENCE) {
      await artifact(info, 'moving-plan-edited.png', await page.screenshot({ animations: 'disabled', scale: 'css' }), 'image/png')
    }

    await (await openWorkspace(page)).getByRole('button', { name: /行李清单/ }).click()
    await expect.poll(() => new URL(page.url()).searchParams.get('project')).toBe(String(luggage))
    const otherRoute = page.url()
    const retry = await agent.call<Change>('parallel_create_plan', plan)
    expect(retry.replayed).toBe(true)
    expect(retry.tasks?.map(task => task.id)).toEqual([pack.id, check.id])
    const workspace = await requestJSON<{ tasks: Task[] }>(request, app, '/api/workspace')
    expect(workspace.tasks.filter(task => task.parentId === branch.id).map(task => task.id)).toEqual([pack.id, check.id])
    expect(page.url()).toBe(otherRoute)
    await artifact(info, 'agent-plan-sync.json', JSON.stringify({ tasks: workspace.tasks.length, liveReads, snapshotBytes,
      recoveryReads, replayKeptIds: retry.replayed }, null, 2), 'application/json')
    expect(liveReads).toBe(0)
    expect(recoveryReads).toBe(1)
  } finally {
    const exit = await agent.close()
    await artifact(info, 'agent-lifecycle.json', JSON.stringify(exit, null, 2), 'application/json')
    expect(exit).toMatchObject({ code: 0, signal: null })
  }
})
