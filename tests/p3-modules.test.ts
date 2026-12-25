import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderSceneToCanvas, renderSceneToSvg } from '../web/src/canvasExport.ts'
import type { CanvasExportContext, ExportPalette } from '../web/src/canvasExport.ts'
import { appendInkArrow, linkTipOffset } from '../web/src/canvasInk.ts'
import { hitTestLodNode } from '../web/src/canvasLod.ts'
import { buildCommandPaletteItems } from '../web/src/commandPalette.ts'
import {
  buildProjectDeepLink,
  buildTaskDeepLink,
  copyDeepLink,
  parseDeepLinkEventDetail,
  parseStartupDeepLink,
  parseTagList,
  stripDeepLinkQuery,
  submitQuickCapture,
} from '../web/src/deepLinks.ts'
import { layoutExtraMindScene } from '../web/src/extraLayouts.ts'
import { indexTasks } from '../web/src/model.ts'
import type { Project, Task } from '../web/src/model.ts'
import { layoutOutline, outline, visibleTopics } from '../web/src/outline.ts'
import { preferencesKey, readPreferences } from '../web/src/preferences.ts'
import { escapeHtml, exportRoadmapHtmlBlob, renderRoadmapShareHtml } from '../web/src/roadmapShareExport.ts'
import {
  buildSyncConfigPayload,
  defaultSyncForm,
  deleteSyncConfig,
  exportSyncJsonl,
  fetchSyncStatus,
  formatSyncTimestamp,
  importSyncJsonl,
  saveSyncConfig,
  syncProviders,
  triggerSyncNow,
  validateSyncForm,
} from '../web/src/syncApi.ts'
import type { SyncPublicConfig, SyncStatus } from '../web/src/syncApi.ts'
import { isWorkspaceCommand, shortcutCommand } from '../web/src/workspaceCommands.ts'
import { handleDesktopCommand, handleWorkspaceKey } from '../web/src/workspaceKeyboard.ts'
import type { WorkspaceKeyHost } from '../web/src/workspaceKeyboard.ts'

const sampleProjects: Project[] = [
  { id: 1, name: 'Weave P3', color: 'blue', version: 1, position: 1 },
  { id: 2, name: 'Empty Project', color: 'green', version: 1, position: 2 },
]

const sampleTasks: Task[] = [
  { id: 1, projectId: 1, parentId: 0, position: 10, title: '核心架构', owner: 'Alice', status: 'doing', priority: 'high', tags: ['core'], notes: 'Line 1 & <script>alert(1)</script>', dependsOn: [], version: 1 },
  { id: 2, projectId: 1, parentId: 1, position: 10, title: '增量同步引擎', owner: 'Bob', status: 'done', dueAt: '2026-12-30', dependsOn: [], version: 1 },
  { id: 3, projectId: 1, parentId: 1, position: 20, title: '双向导图布局', owner: '', status: 'review', dependsOn: [2], version: 1 },
  { id: 4, projectId: 1, parentId: 1, position: 30, title: '组织架构图', owner: '', status: 'todo', dependsOn: [1], version: 1 },
  { id: 5, projectId: 1, parentId: 2, position: 10, title: 'AES-256-GCM 加密', owner: '', status: 'done', noteSnippet: 'snippet text', dependsOn: [], version: 1 },
  { id: 6, projectId: 1, parentId: 3, position: 10, title: '左支子节点', owner: '', status: 'waiting', dependsOn: [], version: 1 },
]

const testPalette: ExportPalette = {
  paper: '#ffffff',
  ink: '#232a2e',
  muted: '#5c6870',
  line: '#e3e8e8',
  brand: '#324e78',
  font: 'system-ui',
  cards: {
    todo: { bg: '#f4f5f6', ink: '#606972' },
    doing: { bg: '#e8f2fd', ink: '#1d63b8' },
    waiting: { bg: '#fdf8ee', ink: '#9a6718' },
    review: { bg: '#f6f3fb', ink: '#67509d' },
    done: { bg: '#eef8f1', ink: '#26744c' },
    blocked: { bg: '#fdf2f0', ink: '#b54333' },
  },
  links: { hierarchy: '#99a', resolved: '#5a8', pending: '#b65' },
}

test('syncApi validates forms, builds payloads preserving secrets, formats timestamps, and calls endpoints', async () => {
  assert.equal(syncProviders.length, 3)
  const fresh = defaultSyncForm()
  assert.equal(fresh.provider, 'local')
  assert.equal(fresh.enabled, true)
  assert.equal(validateSyncForm(fresh), '请填写本地同步文件夹路径。')

  const localDraft = { ...fresh, localDir: ' /tmp/weave-sync ', encrypted: true }
  assert.equal(validateSyncForm(localDraft), '启用端到端加密时请设置加密口令。')
  assert.equal(validateSyncForm({ ...localDraft, passphrase: 'secret' }), undefined)
  const existingEncrypted: SyncPublicConfig = {
    enabled: true,
    provider: 'local',
    localDir: '/tmp/weave-sync',
    s3PathStyle: true,
    encrypted: true,
    hasPassphrase: true,
  }
  assert.equal(validateSyncForm(localDraft, existingEncrypted), undefined)
  assert.deepEqual(buildSyncConfigPayload({ ...localDraft, passphrase: 'pw' }), {
    enabled: true,
    provider: 'local',
    localDir: '/tmp/weave-sync',
    encrypted: true,
    passphrase: 'pw',
  })

  const webdavDraft = { ...fresh, provider: 'webdav' as const }
  assert.equal(validateSyncForm(webdavDraft), '请填写 WebDAV 服务地址。')
  const webdavValid = {
    ...webdavDraft,
    webdavUrl: 'https://dav.example.com/weave',
    webdavUsername: 'alice',
    webdavPassword: 'pw',
    webdavToken: 'tok',
  }
  assert.equal(validateSyncForm(webdavValid), undefined)
  assert.deepEqual(buildSyncConfigPayload(webdavValid), {
    enabled: true,
    provider: 'webdav',
    encrypted: false,
    webdavUrl: 'https://dav.example.com/weave',
    webdavUsername: 'alice',
    webdavPassword: 'pw',
    webdavToken: 'tok',
  })

  const s3Draft = { ...fresh, provider: 's3' as const, s3Region: '' }
  assert.equal(validateSyncForm(s3Draft), '请填写 S3 Endpoint 地址。')
  assert.equal(validateSyncForm({ ...s3Draft, s3Endpoint: 'https://s3.local' }), '请填写 S3 Bucket 名称。')
  assert.equal(validateSyncForm({ ...s3Draft, s3Endpoint: 'https://s3.local', s3Bucket: 'bk' }), '请填写 S3 Access Key。')
  assert.equal(validateSyncForm({ ...s3Draft, s3Endpoint: 'https://s3.local', s3Bucket: 'bk', s3AccessKey: 'ak' }), '请填写 S3 Secret Key。')
  assert.equal(
    validateSyncForm(
      { ...s3Draft, s3Endpoint: 'https://s3.local', s3Bucket: 'bk', s3AccessKey: 'ak' },
      { enabled: true, provider: 's3', s3PathStyle: true, encrypted: false, hasSecretKey: true },
    ),
    undefined,
  )
  const s3Payload = buildSyncConfigPayload({
    ...s3Draft,
    s3Endpoint: 'https://s3.local',
    s3Bucket: 'bk',
    s3Prefix: 'p/',
    s3AccessKey: 'ak',
    s3SecretKey: 'sk',
    s3PathStyle: false,
  })
  assert.equal(s3Payload.s3Region, 'us-east-1')
  assert.equal(s3Payload.s3Prefix, 'p/')
  assert.equal(s3Payload.s3SecretKey, 'sk')
  assert.equal(s3Payload.s3PathStyle, false)

  assert.equal(formatSyncTimestamp(undefined), '—')
  assert.equal(formatSyncTimestamp('2026-12-19T14:55:01.123Z'), '2026-12-19 14:55:01')

  const originalFetch = globalThis.fetch
  const calls: { url: string; method?: string; body?: string }[] = []
  const fakeStatus: SyncStatus = {
    configured: true,
    enabled: true,
    clientId: 'client-1',
    provider: 'local',
    encrypted: false,
    vclock: { 'client-1': 2 },
    pendingOps: 0,
    totalOps: 2,
  }
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method, body: typeof init?.body === 'string' ? init.body : undefined })
    const url = String(input)
    if (url.endsWith('/sync/now')) {
      return new Response(JSON.stringify({ ok: true, result: { pushedOps: 1, pulledOps: 0, appliedProjects: 0, appliedTasks: 0, deletedTasks: 0, resolvedConflicts: 0, cyclesPrevented: 0, uploadedBlobs: 0, downloadedBlobs: 0, revision: 3, syncedAt: '2026-12-19T15:00:00Z' }, status: fakeStatus }), { status: 200 })
    }
    if (url.endsWith('/jsonl/export')) {
      return new Response(JSON.stringify({ projects: 1, tasks: 2, dependencies: 1, projectsJsonl: '{}', tasksJsonl: '{}', dependenciesJsonl: '{}' }), { status: 200 })
    }
    if (url.endsWith('/jsonl/import')) {
      return new Response(JSON.stringify({ revision: 4, projects: 1, tasks: 2, dependencies: 1 }), { status: 200 })
    }
    return new Response(JSON.stringify(fakeStatus), { status: 200 })
  }) as typeof fetch

  try {
    assert.equal((await fetchSyncStatus()).clientId, 'client-1')
    assert.equal((await saveSyncConfig({ enabled: true, provider: 'local', localDir: '/tmp/a' })).configured, true)
    assert.equal((await deleteSyncConfig()).clientId, 'client-1')
    assert.equal((await triggerSyncNow()).ok, true)
    assert.equal((await exportSyncJsonl()).tasks, 2)
    assert.equal((await exportSyncJsonl(' /tmp/jsonl ')).projects, 1)
    assert.equal((await importSyncJsonl({ directory: '/tmp/jsonl' })).revision, 4)
    assert.equal(calls.length, 7)
    assert.equal(calls[4].body, '{}')
    assert.equal(calls[5].body, JSON.stringify({ directory: '/tmp/jsonl' }))
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('extraLayouts produces valid two-sided and org-chart scenes with monotonic columns, links, and LOD hit-testing', () => {
  const index = indexTasks(sampleTasks)
  const graph = outline(sampleProjects, sampleTasks)

  // Two-sided with 1 root task + children + empty project lane
  const twoSided = layoutOutline(graph, new Set(), {
    layout: 'mind',
    mindLayout: 'two-sided',
    extraLayout: layoutExtraMindScene,
    index,
  })
  assert.ok(twoSided.columns.length >= 3)
  assert.ok(twoSided.links.length >= 5)
  const root1 = twoSided.nodes.get('t1')!
  const leftNode = [...twoSided.nodes.values()].find(n => n.side === 'left')
  const rightNode = [...twoSided.nodes.values()].find(n => n.side === 'right')
  assert.equal(root1.side, 'center')
  assert.ok(leftNode && leftNode.x < root1.x)
  assert.ok(rightNode && rightNode.x > root1.x)
  for (let i = 1; i < twoSided.columns.length; i++) {
    assert.ok(twoSided.columns[i].left > twoSided.columns[i - 1].left)
  }
  const allVisibleTwoSided = visibleTopics(twoSided, { x: 0, y: 0, width: twoSided.width + 100, height: twoSided.height + 100 })
  assert.ok(allVisibleTwoSided.some(n => n.topic.key === leftNode!.topic.key))

  // Two-sided with multiple root tasks in one project (no single central root) + focused branch without heading
  const multiRootTasks: Task[] = [
    { id: 10, projectId: 1, parentId: 0, position: 1, title: 'R1', owner: '', status: 'todo', dependsOn: [], version: 1 },
    { id: 11, projectId: 1, parentId: 0, position: 2, title: 'R2', owner: '', status: 'todo', dependsOn: [], version: 1 },
    { id: 12, projectId: 1, parentId: 11, position: 1, title: 'R2-C1', owner: '', status: 'todo', dependsOn: [], version: 1 },
    { id: 13, projectId: 1, parentId: 10, position: 1, title: 'R1-C1', owner: '', status: 'todo', dependsOn: [], version: 1 },
  ]
  const multiGraph = outline([sampleProjects[0]], multiRootTasks, { projectId: 1 })
  const multiTwoSided = layoutOutline(multiGraph, new Set(), {
    layout: 'mind',
    mindLayout: 'two-sided',
    extraLayout: layoutExtraMindScene,
    hideProjectHeading: true,
  })
  assert.ok(multiTwoSided.nodes.get('t10')!.side === 'right')
  assert.ok(multiTwoSided.nodes.get('t11')!.side === 'left')
  assert.ok(multiTwoSided.nodes.get('t12')!.x < multiTwoSided.nodes.get('t11')!.x)

  // Org-chart layout
  const orgScene = layoutOutline(graph, new Set(), {
    layout: 'mind',
    mindLayout: 'org-chart',
    extraLayout: layoutExtraMindScene,
    index,
  })
  const orgRoot = orgScene.nodes.get('t1')!
  const orgChild = orgScene.nodes.get('t2')!
  const orgGrand = orgScene.nodes.get('t5')!
  assert.equal(orgRoot.side, 'down')
  assert.ok(orgChild.y > orgRoot.y + orgRoot.height)
  assert.ok(orgGrand.y > orgChild.y + orgChild.height)
  assert.ok(orgScene.links.every(l => l.points[0].y < l.points.at(-1)!.y))

  // LOD hit-test works even when parent column overlaps child column horizontally in org-chart
  const hitRoot = hitTestLodNode(orgScene, { x: orgRoot.x + 10, y: orgRoot.y + 10 })
  const hitChild = hitTestLodNode(orgScene, { x: orgChild.x + 10, y: orgChild.y + 10 })
  assert.equal(hitRoot?.topic.key, 't1')
  assert.equal(hitChild?.topic.key, 't2')
  assert.equal(hitTestLodNode(orgScene, { x: 99999, y: 99999 }), undefined)

  // Empty graph org-chart & two-sided safety
  const emptyGraph = outline([], [])
  const emptyOrg = layoutOutline(emptyGraph, new Set(), { layout: 'mind', mindLayout: 'org-chart', extraLayout: layoutExtraMindScene })
  assert.equal(emptyOrg.columns.length, 0)

  // SVG & Canvas export render directional arrows (leftward & downward) without errors
  const svgTwo = renderSceneToSvg(twoSided, index, testPalette, { title: 'Two-Sided' })
  const svgOrg = renderSceneToSvg(orgScene, index, testPalette, { title: 'Org Chart' })
  assert.match(svgTwo, /<polygon/)
  assert.match(svgOrg, /<polygon/)

  const ops: string[] = []
  const fakeCtx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textBaseline: 'alphabetic' as CanvasTextBaseline,
    save() {},
    restore() {},
    scale() {},
    translate() {},
    fillRect() {},
    beginPath() {},
    moveTo(x: number, y: number) { ops.push(`M${x},${y}`) },
    lineTo(x: number, y: number) { ops.push(`L${x},${y}`) },
    arcTo() {},
    quadraticCurveTo() {},
    closePath() {},
    stroke() {},
    fill() {},
    setLineDash() {},
    fillText() {},
  } as CanvasExportContext
  renderSceneToCanvas(fakeCtx, orgScene, index, testPalette)
  assert.ok(ops.length > 0)
})

test('canvasInk linkTipOffset and appendInkArrow orient all 4 directions accurately', () => {
  assert.deepEqual(linkTipOffset({ x: 100, y: 50 }), { x: 96, y: 50 })
  assert.deepEqual(linkTipOffset({ x: 100, y: 50 }, { x: 60, y: 50 }), { x: 96, y: 50 })
  assert.deepEqual(linkTipOffset({ x: 100, y: 50 }, { x: 140, y: 50 }), { x: 104, y: 50 })
  assert.deepEqual(linkTipOffset({ x: 100, y: 80 }, { x: 100, y: 40 }), { x: 100, y: 76 })
  assert.deepEqual(linkTipOffset({ x: 100, y: 40 }, { x: 100, y: 80 }), { x: 100, y: 44 })

  const pathOps: string[] = []
  const fakePath = {
    moveTo(x: number, y: number) { pathOps.push(`M${x},${y}`) },
    lineTo(x: number, y: number) { pathOps.push(`L${x},${y}`) },
    closePath() { pathOps.push('Z') },
  } as unknown as Path2D

  appendInkArrow(fakePath, { x: 10, y: 20 }, { x: 30, y: 20 }) // leftward
  assert.deepEqual(pathOps.slice(0, 4), ['M10,20', 'L15,17.4', 'L15,22.6', 'Z'])
  pathOps.length = 0
  appendInkArrow(fakePath, { x: 50, y: 80 }, { x: 50, y: 20 }) // downward
  assert.deepEqual(pathOps.slice(0, 4), ['M50,80', 'L47.4,75', 'L52.6,75', 'Z'])
  pathOps.length = 0
  appendInkArrow(fakePath, { x: 50, y: 20 }, { x: 50, y: 80 }) // upward
  assert.deepEqual(pathOps.slice(0, 4), ['M50,20', 'L47.4,25', 'L52.6,25', 'Z'])
})

test('roadmapShareExport builds self-contained offline HTML with strict escaping, light/dark tokens, and zero CDNs', async () => {
  const index = indexTasks(sampleTasks)
  const graph = outline([sampleProjects[0]], sampleTasks, { projectId: 1 })
  const scene = layoutOutline(graph, new Set(), { layout: 'mind', index })

  assert.equal(escapeHtml('<img src="x" onerror=\'1\'>&'), '&lt;img src=&quot;x&quot; onerror=&apos;1&apos;&gt;&amp;')

  const htmlZh = renderRoadmapShareHtml({
    title: 'Weave <Release> Roadmap',
    project: sampleProjects[0],
    tasks: sampleTasks,
    graph,
    scene,
    index,
    palette: testPalette,
    theme: 'light',
    locale: 'zh-CN',
    generatedAt: '2026-12-19T15:30:00Z',
  })
  assert.match(htmlZh, /^<!DOCTYPE html>/)
  assert.match(htmlZh, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  assert.match(htmlZh, /Weave &lt;Release&gt; Roadmap/)
  assert.match(htmlZh, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.equal(htmlZh.includes('<script>alert(1)</script>'), false)
  assert.equal(/https?:\/\/(cdn|unpkg|cdnjs|fonts\.googleapis)/i.test(htmlZh), false)
  assert.match(htmlZh, /只读路线图快照/)
  assert.match(htmlZh, /#core/)
  assert.match(htmlZh, /2026-12-30/)
  assert.match(htmlZh, /snippet text/)

  const htmlEn = renderRoadmapShareHtml({
    title: 'Launch Roadmap',
    tasks: [],
    graph: outline([], []),
    scene: layoutOutline(outline([], []), new Set()),
    index: indexTasks([]),
    palette: testPalette,
    theme: 'dark',
    locale: 'en',
  })
  assert.match(htmlEn, /lang="en" data-theme="dark"/)
  assert.match(htmlEn, /Read-Only Roadmap Snapshot/)
  assert.match(htmlEn, /data-show="true"/)
  assert.match(htmlEn, /--ui-done-title:#385445/)
  assert.match(htmlEn, /--ui-done-title:#9ad6b6/)
  assert.match(htmlEn, /--ui-on-brand:#0e131b/)
  assert.match(htmlEn, /\.task-row\[data-state="done"\] \.task-title\{color:var\(--ui-done-title\)\}/)

  // CSS-injection values in ExportPalette safely fall back to canonical ui-tokens.css values
  const htmlSafe = renderRoadmapShareHtml({
    title: 'Sanitized',
    tasks: [],
    graph: outline([], []),
    scene: layoutOutline(outline([], []), new Set()),
    index: indexTasks([]),
    palette: { ...testPalette, brand: '#fff;}body{display:none' },
    theme: 'light',
  })
  assert.equal(htmlSafe.includes('body{display:none'), false)
  assert.match(htmlSafe, /--ui-brand:#324e78/)

  // Branch-focused graph where root is a task
  const branchGraph = outline([sampleProjects[0]], sampleTasks, { branch: 1 })
  const branchBlob = exportRoadmapHtmlBlob({
    title: 'Branch',
    tasks: sampleTasks,
    graph: branchGraph,
    scene: layoutOutline(branchGraph, new Set(), { layout: 'mind', index }),
    index,
    palette: testPalette,
  })
  assert.equal(branchBlob.type, 'text/html;charset=utf-8')
  assert.match(await branchBlob.text(), /核心架构/)
})

test('deepLinks parses event details, startup params, strips query keys, copies links, and submits quick capture', async () => {
  assert.equal(buildTaskDeepLink(42), 'weave://task/42')
  assert.equal(buildProjectDeepLink(7), 'weave://project/7')
  assert.deepEqual(parseTagList('#sync, p3  sync, , #ui'), ['sync', 'p3', 'ui'])
  assert.deepEqual(parseTagList(['#a', 'b', 'a', '']), ['a', 'b'])
  assert.equal(parseTagList(123), undefined)
  assert.equal(parseTagList(Array.from({ length: 20 }, (_, i) => `t${i}`))?.length, 16)

  assert.equal(parseDeepLinkEventDetail(null), undefined)
  assert.equal(parseDeepLinkEventDetail({ kind: 'unknown' }), undefined)
  assert.equal(parseDeepLinkEventDetail({ kind: 'task', id: 0 }), undefined)
  assert.deepEqual(parseDeepLinkEventDetail({ kind: 'task', id: '15', url: 'weave://task/15' }), { kind: 'task', id: 15, url: 'weave://task/15' })
  assert.deepEqual(parseDeepLinkEventDetail({ kind: 'project', id: 3 }), { kind: 'project', id: 3, url: undefined })
  assert.deepEqual(
    parseDeepLinkEventDetail({
      kind: 'capture',
      title: '  New note  ',
      notes: '  Details  ',
      projectId: 2,
      dueAt: '2026-12-25',
      priority: 'HIGH',
      tags: 'sync, p3',
    }),
    {
      kind: 'capture',
      title: 'New note',
      notes: 'Details',
      projectId: 2,
      dueAt: '2026-12-25',
      priority: 'high',
      tags: ['sync', 'p3'],
      url: undefined,
    },
  )

  assert.equal(parseStartupDeepLink(''), undefined)
  assert.equal(parseStartupDeepLink('?view=mind'), undefined)
  assert.equal(parseStartupDeepLink('?deeplink=task&taskId=abc'), undefined)
  assert.deepEqual(parseStartupDeepLink('?deeplink=task&taskId=9'), { kind: 'task', id: 9 })
  assert.deepEqual(parseStartupDeepLink('?deeplink=project&projectId=4'), { kind: 'project', id: 4 })
  assert.equal(parseStartupDeepLink('?deeplink=project&projectId=0'), undefined)
  assert.deepEqual(
    parseStartupDeepLink('?deeplink=capture&captureTitle=Hi&captureNotes=Body&captureDueAt=2026-12-31&capturePriority=urgent&captureTags=a,b&projectId=2'),
    {
      kind: 'capture',
      title: 'Hi',
      notes: 'Body',
      dueAt: '2026-12-31',
      priority: 'urgent',
      tags: ['a', 'b'],
      projectId: 2,
    },
  )

  assert.equal(stripDeepLinkQuery(''), '')
  assert.equal(stripDeepLinkQuery('?view=mind&project=1'), '?view=mind&project=1')
  assert.equal(stripDeepLinkQuery('?view=mind&deeplink=task&taskId=9&captureTitle=x'), '?view=mind')
  assert.equal(stripDeepLinkQuery('?deeplink=capture&captureTitle=x'), '')

  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body))
    return new Response(JSON.stringify({
      revision: 10,
      project: sampleProjects[0],
      task: { ...sampleTasks[0], id: 99, title: body.title },
      tasks: [{ ...sampleTasks[0], id: 99, title: body.title }],
    }), { status: 201 })
  }) as typeof fetch
  try {
    const res = await submitQuickCapture({ title: 'Fast capture' })
    assert.equal(res.task.id, 99)
  } finally {
    globalThis.fetch = originalFetch
  }

  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  let copied = ''
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async (text: string) => { copied = text } } },
  })
  assert.equal(await copyDeepLink('weave://task/1'), true)
  assert.equal(copied, 'weave://task/1')
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async () => { throw new Error('denied') } } },
  })
  assert.equal(await copyDeepLink('weave://task/1'), false)
  if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc)
  else Reflect.deleteProperty(globalThis, 'navigator')
})

test('preferences, workspaceCommands, workspaceKeyboard, and commandPalette support P3 features', () => {
  const mem = new Map<string, string>()
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v) } }
  assert.equal(readPreferences(store).mindLayout, 'right')
  mem.set(preferencesKey, JSON.stringify({ mindLayout: 'two-sided' }))
  assert.equal(readPreferences(store).mindLayout, 'two-sided')
  mem.set(preferencesKey, JSON.stringify({ mindLayout: 'org-chart' }))
  assert.equal(readPreferences(store).mindLayout, 'org-chart')
  mem.set(preferencesKey, JSON.stringify({ mindLayout: 'invalid' }))
  assert.equal(readPreferences(store).mindLayout, 'right')

  assert.equal(isWorkspaceCommand('quickCapture'), true)
  assert.equal(shortcutCommand({ key: 'N', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true, isComposing: false, keyCode: 78 }, true), 'quickCapture')
  assert.equal(shortcutCommand({ key: 'n', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 78 }, true), 'newTask')

  let captureOpen = false
  let openedCount = 0
  let closedCount = 0
  const host: WorkspaceKeyHost = {
    openDialog: () => null,
    modalOpen: () => captureOpen,
    getUndoAction: () => undefined,
    inspectorTaskId: () => undefined,
    mind: () => undefined,
    hasSnapshot: () => true,
    settingsOpen: () => false,
    quickCaptureOpen: () => captureOpen,
    navOpen: () => false,
    optionsOpen: () => false,
    projectMenuOpen: () => false,
    searchActive: () => false,
    showInspector: () => false,
    inLeaves: () => false,
    hasBranch: () => false,
    hasSelected: () => false,
    replayTaskChange: () => {},
    openSettings: () => {},
    openQuickCapture: () => { captureOpen = true; openedCount++ },
    closeQuickCapture: () => { captureOpen = false; closedCount++ },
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
  }
  assert.equal(handleDesktopCommand('quickCapture', null, host), true)
  assert.equal(openedCount, 1)
  // Pressing Escape closes quickCapture
  let prevented = false
  handleWorkspaceKey({
    key: 'Escape',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    keyCode: 27,
    defaultPrevented: false,
    target: null,
    preventDefault() { prevented = true },
  } as unknown as KeyboardEvent, host)
  assert.equal(prevented, true)
  assert.equal(closedCount, 1)
  // Calling quickCapture while open toggles it closed; repeat is ignored
  captureOpen = true
  assert.equal(handleDesktopCommand('quickCapture', null, host), true)
  assert.equal(closedCount, 2)
  handleWorkspaceKey({
    key: 'N',
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: true,
    repeat: true,
    isComposing: false,
    keyCode: 78,
    defaultPrevented: false,
    target: null,
    preventDefault() {},
  } as unknown as KeyboardEvent, host)
  assert.equal(openedCount, 1)
  // Blocked when another modal is open
  const busyHost: WorkspaceKeyHost = { ...host, modalOpen: () => true, quickCaptureOpen: () => false }
  assert.equal(handleDesktopCommand('quickCapture', null, busyHost), true)
  assert.equal(openedCount, 1)

  // Command palette items include quick capture, layouts, and HTML roadmap export
  const triggered: string[] = []
  const items = buildCommandPaletteItems({
    projects: sampleProjects,
    tasks: sampleTasks,
    projectCounts: new Map([[1, 6]]),
    currentView: 'mind',
    theme: 'system',
    mindAlign: 'top',
    mindLayout: 'two-sided',
    t: s => s,
    switchView: () => {},
    jumpToProject: () => {},
    jumpToTask: () => {},
    createTask: () => {},
    openQuickCapture: () => triggered.push('capture'),
    createProject: () => {},
    cycleTheme: () => {},
    toggleMindAlign: () => {},
    setMindLayout: l => triggered.push('layout:' + l),
    openSettings: () => {},
    createSnapshot: () => {},
    exportRoadmapHtml: () => triggered.push('roadmap'),
  })
  items.find(i => i.id === 'action:quick-capture')?.run()
  items.find(i => i.id === 'action:layout-right')?.run()
  items.find(i => i.id === 'action:layout-two-sided')?.run()
  items.find(i => i.id === 'action:layout-org-chart')?.run()
  items.find(i => i.id === 'action:export-roadmap-html')?.run()
  assert.deepEqual(triggered, ['capture', 'layout:right', 'layout:two-sided', 'layout:org-chart', 'roadmap'])
})
