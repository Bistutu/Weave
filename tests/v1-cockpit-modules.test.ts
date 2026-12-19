import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  clampReviewIndex,
  countActiveAgentTasks,
  fetchActiveRuns,
  fetchSystemVersion,
  fetchTaskBacklinks,
  formatRemainingTtl,
  formatSystemVersionSummary,
  OFFICIAL_RELEASES_URL,
  releaseTaskRun,
} from '../web/src/agentCockpit.ts'
import { agentClientTabs, formatMcpInstallCommand, selectedAgentProjects } from '../web/src/agentConnection.ts'
import { buildCommandPaletteItems } from '../web/src/commandPalette.ts'
import { buildDetailsWithoutDependency } from '../web/src/edgeHitTest.ts'
import {
  clampFocusSeconds,
  computeDisplaySeconds,
  computeProgressRatio,
  focusModes,
  focusModeSeconds,
  formatFocusDuration,
  formatTimerClock,
  logTaskFocus,
} from '../web/src/focusTimer.ts'
import { parseInlineMarkdown } from '../web/src/markdownNotes.ts'
import { indexTasks } from '../web/src/model.ts'
import type { Project, Task } from '../web/src/model.ts'
import {
  buildRescheduleDetails,
  buildTimelineDays,
  diffIsoDays,
  projectTimelineTasks,
  shiftIsoDate,
  toIsoDate,
} from '../web/src/timelineLayout.ts'
import { buildSparklineGeometry, fetchVelocityAnalytics, formatCycleHours } from '../web/src/velocityAnalytics.ts'
import { handleWorkspaceKey } from '../web/src/workspaceKeyboard.ts'
import type { WorkspaceKeyHost } from '../web/src/workspaceKeyboard.ts'
import { isWorkspaceView, workspaceViews } from '../web/src/workspaceViews.ts'

function withMockFetch<T>(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
  run: () => Promise<T>,
): Promise<T> {
  const prev = globalThis.fetch
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(handler(String(input), init))) as typeof fetch
  return run().finally(() => { globalThis.fetch = prev })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

test('agentCockpit helpers format TTL, version summaries, counts, indices, and call APIs', async () => {
  assert.equal(OFFICIAL_RELEASES_URL, 'https://github.com/Bistutu/Weave/releases')
  assert.deepEqual(formatRemainingTtl(undefined, 5000), { seconds: 0, label: '—', expired: false })
  assert.deepEqual(formatRemainingTtl(90, 5000), { seconds: 85, label: '01:25', expired: false })
  assert.deepEqual(formatRemainingTtl(3665, 0), { seconds: 3665, label: '1:01:05', expired: false })
  assert.deepEqual(formatRemainingTtl(10, 15000), { seconds: 0, label: '00:00', expired: true })

  assert.equal(
    formatSystemVersionSummary({ version: '0.9.0', build: '41', fts5Enabled: true, schemaVersion: 13 }),
    'v0.9.0 build 41 · FTS5 · Schema v13',
  )
  assert.equal(
    formatSystemVersionSummary({ version: '0.9.0', build: '41', fts5Enabled: false, schemaVersion: 13 }),
    'v0.9.0 build 41 · Schema v13',
  )

  const projects = new Map<number, Project>([
    [1, { id: 1, name: 'Active', color: 'blue', version: 1 }],
    [2, { id: 2, name: 'Archived', color: 'slate', version: 1, archived: true }],
  ])
  const tasks: Task[] = [
    { id: 1, projectId: 1, parentId: 0, position: 1, title: 'Run', owner: '', status: 'doing', dependsOn: [], version: 1, activeRun: { id: 11, agentName: 'codex', status: 'running' } },
    { id: 2, projectId: 1, parentId: 0, position: 2, title: 'Review', owner: '', status: 'review', dependsOn: [], version: 1, activeRun: { id: 12, agentName: 'claude', status: 'review' } },
    { id: 3, projectId: 1, parentId: 0, position: 3, title: 'Idle', owner: '', status: 'todo', dependsOn: [], version: 1 },
    { id: 4, projectId: 2, parentId: 0, position: 1, title: 'Arch', owner: '', status: 'doing', dependsOn: [], version: 1, activeRun: { id: 13, agentName: 'codex', status: 'running' } },
  ]
  assert.equal(countActiveAgentTasks(tasks, projects), 2)

  assert.equal(clampReviewIndex(0, 0, 1), 0)
  assert.equal(clampReviewIndex(0, 3, 1), 1)
  assert.equal(clampReviewIndex(2, 3, 1), 0)
  assert.equal(clampReviewIndex(0, 3, -1), 2)

  const seen: { url: string; method?: string; body?: string }[] = []
  await withMockFetch((url, init) => {
    seen.push({ url, method: init?.method, body: typeof init?.body === 'string' ? init.body : undefined })
    if (url.endsWith('/api/v1/runs/active')) return jsonResponse({ generatedAt: '2026-12-20T00:00:00Z', running: [], pendingReview: [], counts: { running: 0, pendingReview: 0 } })
    if (url.includes('/release')) return jsonResponse({ revision: 2, task: tasks[0], run: { id: 11, taskId: 1, agentName: 'codex', status: 'failed', startedAt: '2026-12-20T00:00:00Z' } })
    if (url.endsWith('/api/v1/tasks/1/backlinks')) return jsonResponse({ taskId: 1, backlinks: [] })
    return jsonResponse({ version: '0.9.0', build: '41', fts5Enabled: true, schemaVersion: 13 })
  }, async () => {
    const active = await fetchActiveRuns()
    assert.equal(active.counts.running, 0)
    const rel1 = await releaseTaskRun(1, 11)
    assert.equal(rel1.revision, 2)
    const rel2 = await releaseTaskRun(1, 11, '  Manual release  ')
    assert.equal(rel2.run.status, 'failed')
    const bl = await fetchTaskBacklinks(1)
    assert.deepEqual(bl.backlinks, [])
    const ver = await fetchSystemVersion()
    assert.equal(ver.schemaVersion, 13)
  })
  assert.equal(seen[1].body, '{}')
  assert.equal(seen[2].body, JSON.stringify({ note: 'Manual release' }))
})

test('timelineLayout projects overdue items, spans, clippings, and reschedule payloads', () => {
  assert.equal(isWorkspaceView('timeline'), true)
  assert.equal(workspaceViews.timeline, '时间轴')
  assert.equal(toIsoDate(new Date(Date.UTC(2026, 11, 20))), '2026-12-20')
  assert.equal(shiftIsoDate('2026-12-20', 5), '2026-12-25')
  assert.equal(shiftIsoDate('2026-12-20', -2), '2026-12-18')
  assert.equal(diffIsoDays('2026-12-18', '2026-12-20'), 2)

  const days = buildTimelineDays('2026-12-18', 14, '2026-12-20')
  assert.equal(days.length, 14)
  assert.equal(days[2].isToday, true)
  assert.equal(days[1].isWeekend, true) // 2026-12-19 Saturday

  const tasks: Task[] = [
    { id: 1, projectId: 1, parentId: 0, position: 1, title: 'Overdue', owner: '', status: 'doing', dueAt: '2026-12-16', dependsOn: [], version: 1 },
    { id: 2, projectId: 1, parentId: 0, position: 2, title: 'Done past', owner: '', status: 'done', dueAt: '2026-12-16', dependsOn: [], version: 1 },
    { id: 3, projectId: 1, parentId: 0, position: 3, title: 'Span', owner: 'Alice', status: 'todo', deferUntil: '2026-12-19', dueAt: '2026-12-23', dependsOn: [], version: 1 },
    { id: 4, projectId: 1, parentId: 0, position: 4, title: 'Inverted', owner: '', status: 'todo', deferUntil: '2026-12-24', dueAt: '2026-12-21', dependsOn: [], version: 1 },
    { id: 5, projectId: 1, parentId: 0, position: 5, title: 'Clipped', owner: '', status: 'todo', deferUntil: '2026-12-10', dueAt: '2027-01-10', dependsOn: [], version: 1 },
    { id: 6, projectId: 1, parentId: 0, position: 6, title: 'DeferOnly', owner: '', status: 'todo', deferUntil: '2026-12-22', dependsOn: [], version: 1 },
    { id: 7, projectId: 1, parentId: 0, position: 7, title: 'Unscheduled', owner: '', status: 'todo', dependsOn: [], version: 1 },
    { id: 8, projectId: 1, parentId: 0, position: 8, title: 'DoneUnsched', owner: '', status: 'done', dependsOn: [], version: 1 },
    { id: 9, projectId: 1, parentId: 0, position: 9, title: 'Overdue2', owner: '', status: 'todo', dueAt: '2026-12-16', dependsOn: [], version: 1 },
  ]
  const idx = indexTasks(tasks)
  const proj = projectTimelineTasks(tasks, idx, '2026-12-18', 14, '2026-12-20')
  assert.equal(proj.todayIndex, 2)
  assert.equal(proj.overdue.map(o => o.task.id).join(','), '1,9')
  assert.equal(proj.overdue[0].overdueDays, 4)
  assert.equal(proj.unscheduledCount, 1)
  assert.equal(proj.bars.length, 4) // ids 5, 3, 4, 6
  const clipped = proj.bars.find(b => b.task.id === 5)!
  assert.equal(clipped.clippedLeft, true)
  assert.equal(clipped.clippedRight, true)
  assert.equal(clipped.startCol, 0)
  assert.equal(clipped.endCol, 13)

  const defaultToday = buildTimelineDays('2026-12-18', 14)
  assert.equal(defaultToday.length, 14)
  const defaultProj = projectTimelineTasks(tasks, idx, '2026-12-18', 14)
  assert.equal(defaultProj.days.length, 14)

  const richTask: Task = {
    ...tasks[2],
    priority: 'high',
    markers: ['🔥'],
    notes: 'keep me',
    link: 'https://example.com',
    links: [{ url: 'https://example.com', label: 'Ex' }],
    recurrenceRule: 'weekly',
    tags: ['v1'],
    acceptanceCriteria: [{ text: 'Ships cleanly', done: true }],
  }
  const resched1 = buildRescheduleDetails(richTask, { dueAt: '2026-12-25' })
  assert.equal(resched1.dueAt, '2026-12-25')
  assert.equal(resched1.deferUntil, '2026-12-19')
  assert.deepEqual(resched1.acceptanceCriteria, [{ text: 'Ships cleanly', done: true }])

  const linkOnlyTask: Task = { ...tasks[0], link: 'https://example.org' }
  const resched2 = buildRescheduleDetails(linkOnlyTask, { deferUntil: '2026-12-15' })
  assert.equal(resched2.link, 'https://example.org')
  assert.equal(resched2.deferUntil, '2026-12-15')

  const minimalResched = buildRescheduleDetails(tasks[6], {})
  assert.equal(minimalResched.link, '')
  assert.equal(minimalResched.dueAt, '')
})

test('focusTimer computes modes, clocks, durations, clamping, and logs sessions', async () => {
  assert.deepEqual(focusModes, ['25m', '50m', 'stopwatch'])
  assert.equal(focusModeSeconds('25m'), 1500)
  assert.equal(focusModeSeconds('50m'), 3000)
  assert.equal(focusModeSeconds('stopwatch'), 0)

  assert.equal(computeDisplaySeconds('25m', 65), 1435)
  assert.equal(computeDisplaySeconds('25m', 2000), 0)
  assert.equal(computeDisplaySeconds('stopwatch', 125), 125)

  assert.equal(computeProgressRatio('25m', 750), 0.5)
  assert.equal(computeProgressRatio('stopwatch', 750), 0)

  assert.equal(formatTimerClock(65), '01:05')
  assert.equal(formatTimerClock(3665), '1:01:05')
  assert.equal(formatFocusDuration(45), '45 秒')
  assert.equal(formatFocusDuration(1500), '25 分钟')
  assert.equal(formatFocusDuration(3600), '1 小时')
  assert.equal(formatFocusDuration(5400), '1 小时 30 分')

  assert.equal(clampFocusSeconds(0), 1)
  assert.equal(clampFocusSeconds(99999), 28800)
  assert.equal(clampFocusSeconds(120.4), 120)

  await withMockFetch((url, init) => {
    assert.ok(url.endsWith('/api/v1/tasks/5/focus'))
    assert.equal(init?.method, 'POST')
    assert.equal(init?.body, JSON.stringify({ seconds: 1500, setDoing: true }))
    return jsonResponse({ revision: 9, focusSeconds: 1500, task: { id: 5, focusSeconds: 1500 } })
  }, async () => {
    const res = await logTaskFocus(5, 1500)
    assert.equal(res.focusSeconds, 1500)
  })
})

test('velocityAnalytics builds sparkline SVG geometry, formats cycle hours, and fetches analytics', async () => {
  assert.deepEqual(buildSparklineGeometry([]), { linePath: '', areaPath: '', dots: [], maxCount: 0, totalCompleted: 0 })
  const single = buildSparklineGeometry([{ date: '2026-12-20', count: 3 }])
  assert.equal(single.dots.length, 1)
  assert.equal(single.totalCompleted, 3)

  const multi = buildSparklineGeometry([
    { date: '2026-12-18', count: 0 },
    { date: '2026-12-19', count: 2 },
    { date: '2026-12-20', count: 4 },
  ], 280, 56)
  assert.equal(multi.maxCount, 4)
  assert.equal(multi.totalCompleted, 6)
  assert.ok(multi.linePath.startsWith('M'))
  assert.ok(multi.areaPath.endsWith('Z'))

  assert.equal(formatCycleHours(0), '—')
  assert.equal(formatCycleHours(4.25), '4.3 小时')
  assert.equal(formatCycleHours(48), '2 天')

  const urls: string[] = []
  await withMockFetch(url => {
    urls.push(url)
    return jsonResponse({
      generatedAt: '2026-12-20T00:00:00Z',
      windowDays: 14,
      dailyCompleted: [],
      avgCycleHours: 0,
      medianCycleHours: 0,
      blockedCount: 0,
      waitingCount: 0,
      reviewCount: 0,
      totalFocusSeconds: 0,
      tagCounts: [],
    })
  }, async () => {
    await fetchVelocityAnalytics()
    await fetchVelocityAnalytics(30, 7)
  })
  assert.ok(urls[0].endsWith('/api/v1/views/analytics?days=14'))
  assert.ok(urls[1].endsWith('/api/v1/views/analytics?days=30&projectId=7'))
})

test('markdownNotes parses word-bounded #id and weave://task/id references without false positives', () => {
  const tokens = parseInlineMarkdown('See #42 and WEAVE://task/7, ignore foo#99 ##88 #12x aweave://task/3 weave://task/4z.')
  const refs = tokens.filter(t => t.kind === 'taskRef')
  assert.deepEqual(refs, [
    { kind: 'taskRef', text: '#42', taskId: 42 },
    { kind: 'taskRef', text: 'WEAVE://task/7', taskId: 7 },
  ])
  const startRef = parseInlineMarkdown('#5 and weave://task/6')
  assert.deepEqual(startRef.filter(t => t.kind === 'taskRef'), [
    { kind: 'taskRef', text: '#5', taskId: 5 },
    { kind: 'taskRef', text: 'weave://task/6', taskId: 6 },
  ])
})

test('agentConnection Antigravity tab, CLI install command, commandPalette, edgeHitTest, and Shift+F keyboard shortcut', () => {
  assert.ok(agentClientTabs.some(tab => tab.id === 'antigravity' && tab.label === 'Antigravity'))
  assert.equal(formatMcpInstallCommand('antigravity'), 'weave mcp install --client antigravity')
  assert.equal(
    formatMcpInstallCommand('claude', { projectId: 3, allowWrite: true, allowImages: true }),
    'weave mcp install --client claude --project-id 3 --write --images',
  )
  assert.deepEqual(selectedAgentProjects(2, [3, 2, 9], new Set([1, 2, 3])), [2, 3])
  assert.deepEqual(selectedAgentProjects('', [1, 1]), [1])

  const calls: string[] = []
  const items = buildCommandPaletteItems({
    projects: [],
    tasks: [],
    projectCounts: new Map(),
    currentView: 'mind',
    theme: 'light',
    mindAlign: 'compact',
    t: s => s,
    switchView: v => calls.push('view:' + v),
    jumpToProject: () => {},
    jumpToTask: () => {},
    createTask: () => {},
    createProject: () => {},
    cycleTheme: () => {},
    toggleMindAlign: () => {},
    openSettings: () => {},
    createSnapshot: () => {},
    openCockpit: () => calls.push('cockpit'),
    startFocus: () => calls.push('focus'),
    hasSelectedTask: true,
  })
  items.find(i => i.id === 'view:timeline')!.run()
  items.find(i => i.id === 'action:agent-cockpit')!.run()
  items.find(i => i.id === 'action:focus-timer')!.run()
  assert.deepEqual(calls, ['view:timeline', 'cockpit', 'focus'])

  const taskWithAc: Task = {
    id: 2, projectId: 1, parentId: 0, position: 1, title: 'T', owner: '', status: 'todo',
    dependsOn: [1], acceptanceCriteria: [{ text: 'Pass', done: false }], version: 1,
  }
  const stripped = buildDetailsWithoutDependency(taskWithAc, 1)
  assert.deepEqual(stripped.acceptanceCriteria, [{ text: 'Pass', done: false }])

  let focused = 0
  let cockpitClosed = 0
  const makeHost = (overrides: Partial<WorkspaceKeyHost> = {}): WorkspaceKeyHost => ({
    openDialog: () => null,
    modalOpen: () => false,
    getUndoAction: () => undefined,
    inspectorTaskId: () => undefined,
    mind: () => undefined,
    hasSnapshot: () => true,
    settingsOpen: () => false,
    navOpen: () => false,
    optionsOpen: () => false,
    projectMenuOpen: () => false,
    searchActive: () => false,
    showInspector: () => false,
    inLeaves: () => false,
    hasBranch: () => false,
    hasSelected: () => true,
    replayTaskChange: () => {},
    openSettings: () => {},
    addTask: () => {},
    showSearch: () => {},
    openHelp: () => {},
    closeSettings: () => {},
    closeProjectMenu: () => {},
    closeNavigation: () => {},
    closeOptions: () => {},
    closeSearch: () => {},
    closeInspector: () => {},
    toggleTerminalView: () => {},
    returnToMap: () => {},
    clearSelection: () => {},
    startFocus: () => { focused++ },
    cockpitOpen: () => false,
    closeCockpit: () => { cockpitClosed++ },
    ...overrides,
  })

  const makeKey = (init: Partial<KeyboardEvent>): KeyboardEvent => ({
    key: '',
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    keyCode: 0,
    target: null,
    preventDefault() {},
    ...init,
  } as KeyboardEvent)

  const prevElement = globalThis.Element
  ;(globalThis as unknown as { Element: unknown }).Element = class FakeElement {}
  try {
    handleWorkspaceKey(makeKey({ key: 'F', shiftKey: true }), makeHost())
    assert.equal(focused, 1)

    handleWorkspaceKey(makeKey({ key: 'Escape' }), makeHost({ modalOpen: () => true, cockpitOpen: () => true }))
    assert.equal(cockpitClosed, 1)
  } finally {
    if (prevElement === undefined) delete (globalThis as unknown as { Element?: unknown }).Element
    else globalThis.Element = prevElement
  }
})
