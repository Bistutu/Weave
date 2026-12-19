import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ref, shallowRef } from 'vue'
import { layoutFlexTree } from '../web/src/flextree.ts'
import type { FlexTreeInput } from '../web/src/flextree.ts'
import { computeFoldDestination } from '../web/src/foldViewport.ts'
import { hitTestLodNode, lodCardPath, lodTextBarWidth, paintLodNodes, readLodPalette, snapPhysical } from '../web/src/canvasLod.ts'
import type { LodPalette } from '../web/src/canvasLod.ts'
import { breakDependencyCycles, dagreDependencyLayout, reduceLayerCrossings, sugiyamaRanks } from '../web/src/dagreLayout.ts'
import { buildCommandPaletteItems, filterCommandSections, fuzzyScore, readRecentCommands, recordRecentCommand } from '../web/src/commandPalette.ts'
import { parseInlineMarkdown, parseMarkdownNotes, toggleMarkdownCheckbox } from '../web/src/markdownNotes.ts'
import { dailyApi, formatShortDate, formatSnapshotBytes, isDateOverdue, recurrenceLabels, recurrenceRules, savedViewPresets, toDateInputValue } from '../web/src/dailyViews.ts'
import { createWorkspaceBackup } from '../web/src/useWorkspaceBackup.ts'
import { projectWrites } from '../web/src/projectWrites.ts'
import { handleWorkspaceKey, runWorkspaceCommand } from '../web/src/workspaceKeyboard.ts'
import type { WorkspaceKeyHost } from '../web/src/workspaceKeyboard.ts'
import { runCloseInspector, runLocateInDiagram, runSwitchView } from '../web/src/workspaceActions.ts'
import type { AppActionHost } from '../web/src/workspaceActions.ts'
import { indexTasks } from '../web/src/model.ts'
import type { Project, Task, ViewState } from '../web/src/model.ts'
import { layoutOutline, outline, rowGap } from '../web/src/outline.ts'
import { defaultPreferences, readPreferences } from '../web/src/preferences.ts'

const projects: Project[] = [
  { id: 1, name: 'Alpha', color: 'blue', version: 1 },
  { id: 2, name: 'ArchiveProj', color: 'slate', version: 1, archived: true },
]

function makeTask(id: number, overrides: Partial<Task> = {}): Task {
  return {
    id, projectId: 1, parentId: 0, title: `Task ${id}`, status: 'todo', owner: '',
    version: 1, position: id * 1024, dependsOn: [], ...overrides,
  }
}

test('flextree lays out variable-height interlocking trees without overlap and centers parents', () => {
  assert.equal(layoutFlexTree([], 12, 80).size, 0)

  // Deep left subtree + shallow middle sibling + deep right subtree exercises threading & distributeExtra
  const roots: FlexTreeInput[] = [
    {
      key: 'a', height: 64, children: [
        {
          key: 'a1', height: 96, children: [
            { key: 'a1a', height: 64, children: [{ key: 'a1a1', height: 110, children: [] }] },
          ],
        },
        { key: 'a2', height: 64, children: [] },
        { key: 'a3', height: 64, children: [] },
        {
          key: 'a4', height: 80, children: [
            { key: 'a4a', height: 70, children: [{ key: 'a4a1', height: 90, children: [{ key: 'a4a1x', height: 64, children: [] }] }] },
          ],
        },
      ],
    },
    {
      key: 'b', height: 72, children: [
        { key: 'b1', height: 64, children: [] },
        { key: 'b2', height: 88, children: [] },
      ],
    },
  ]

  const pos = layoutFlexTree(roots, 12, 100)
  assert.equal(Math.min(...pos.values()), 100)
  // Parent 'b' is centered on b1..b2 vertical envelope
  const b1Top = pos.get('b1')!
  const b2Bottom = pos.get('b2')! + 88
  const bCenter = pos.get('b')! + 72 / 2
  assert.ok(Math.abs(bCenter - (b1Top + b2Bottom) / 2) <= 1)
  // Siblings in same column never overlap
  assert.ok(pos.get('a1')! + 96 + 12 <= pos.get('a2')!)
  assert.ok(pos.get('b1')! + 64 + 12 <= pos.get('b2')!)
  // Right-thread branch: taller left sibling followed by shorter right sibling
  const tallerLeft: FlexTreeInput[] = [
    { key: 'L', height: 64, children: [{ key: 'L1', height: 64, children: [{ key: 'L2', height: 64, children: [] }] }] },
    { key: 'R', height: 64, children: [{ key: 'R1', height: 64, children: [] }] },
  ]
  const pos2 = layoutFlexTree(tallerLeft, 12, 0)
  assert.ok(pos2.get('L1')! + 64 + 12 <= pos2.get('R1')!)

  // Deep sibling 0 collides with deep sibling 2 across shallow intermediate sibling 1 -> triggers distributeExtra
  const wideSpan: FlexTreeInput[] = [
    {
      key: 'S0', height: 64, children: [
        { key: 'S0a', height: 64, children: [] },
        { key: 'S0b', height: 64, children: [] },
        { key: 'S0c', height: 64, children: [{ key: 'S0c1', height: 220, children: [] }] },
      ],
    },
    { key: 'S1', height: 64, children: [] },
    {
      key: 'S2', height: 64, children: [
        { key: 'S2a', height: 64, children: [{ key: 'S2a1', height: 220, children: [] }] },
      ],
    },
  ]
  const pos3 = layoutFlexTree(wideSpan, 12, 0)
  assert.ok(pos3.get('S0c1')! + 220 + 12 <= pos3.get('S2a1')!)
})

test('outline layout supports compact Flextree mode and foldViewport anchors parent center smoothly', () => {
  const tasks = [
    makeTask(1, { title: 'Parent' }),
    makeTask(2, { parentId: 1, title: 'Child 1' }),
    makeTask(3, { parentId: 1, title: 'Child 2' }),
    makeTask(4, { parentId: 1, title: 'Child 3' }),
    makeTask(5, { title: 'Sibling Root' }),
  ]
  const g = outline(projects.slice(0, 1), tasks, { projectId: 1 })
  const compact = layoutOutline(g, new Set(), { mindAlign: 'compact', flextree: layoutFlexTree })
  const top = layoutOutline(g, new Set(), { mindAlign: 'top' })
  // In compact mode, parent t1 is centered vertically relative to its children (lower than child 1 top)
  assert.ok(compact.nodes.get('t1')!.y > compact.nodes.get('t2')!.y)
  assert.equal(top.nodes.get('t1')!.y, top.nodes.get('t2')!.y)

  // Preferences read/write for mindAlign
  const prefs = readPreferences({ getItem: () => JSON.stringify({ mindAlign: 'compact' }), setItem() {} })
  assert.equal(prefs.mindAlign, 'compact')
  assert.equal(defaultPreferences.mindAlign, 'top')

  // computeFoldDestination anchors center & clamps negative scroll when Flextree collapses near top
  const dest = computeFoldDestination(
    { root: 'p1', key: 't1', frame: { left: 10, top: 50, width: 800, height: 600 }, origin: { x: 40, y: 0 }, point: { x: 100, y: 200 }, height: 64 },
    { x: 100, y: 80, height: 64 },
    1,
    { x: 40, y: 0 },
  )
  assert.deepEqual(dest, { x: 10, y: 0 })

  const destUnclamped = computeFoldDestination(
    { root: 'p1', key: 't1', frame: { left: 20, top: 300, width: 800, height: 600 }, origin: { x: 40, y: 0 }, point: { x: 100, y: 200 }, height: 0 },
    { x: 120, y: 260, height: 64 },
    1.5,
    { x: 50, y: 10 },
  )
  assert.deepEqual(destUnclamped, { x: 60, y: 400 })
})

test('canvasLod draws cards in text and color-bar modes, caches Path2D, reads CSS tokens, and hit-tests', () => {
  assert.equal(snapPhysical(10.3, 2), 10.5)
  assert.equal(lodTextBarWidth('hello', 0), 0)
  assert.ok(lodTextBarWidth('hello world', 120) > 24)

  const prevGetComputedStyle = globalThis.getComputedStyle
  const prevPath2D = globalThis.Path2D
  class FakePath2D {
    ops: string[] = []
    moveTo() { this.ops.push('m') }
    arcTo() { this.ops.push('a') }
    closePath() { this.ops.push('c') }
  }
  globalThis.Path2D = FakePath2D as unknown as typeof Path2D
  globalThis.getComputedStyle = (() => ({
    getPropertyValue: (name: string) => name === '--ui-font' ? '' : `token(${name})`,
  })) as unknown as typeof getComputedStyle

  try {
    const palette: LodPalette = readLodPalette({} as Element)
    assert.equal(palette.surface.doing, 'token(--ui-card-doing)')
    assert.equal(palette.font, 'system-ui, sans-serif')

    const tasks = [
      makeTask(1, { title: 'Root A', status: 'done' }),
      makeTask(2, { parentId: 1, title: 'Child B', status: 'doing' }),
      makeTask(3, { parentId: 1, title: 'Child C', status: 'todo' }),
    ]
    const idx = indexTasks(tasks)
    const g = outline(projects.slice(0, 1), tasks, { projectId: 1 })
    const scene = layoutOutline(g, new Set(), { index: idx })

    // Mark t3 as context and attach a completed synthetic node to exercise every branch
    scene.nodes.get('t3')!.topic.context = true
    const t2 = scene.nodes.get('t2')!
    const p1 = lodCardPath(t2, 0, 0, 180, 64)
    const p2 = lodCardPath(t2, 0, 0, 180, 64)
    assert.equal(p1, p2) // WeakMap cache hit
    const p3 = lodCardPath(t2, 1, 0, 180, 64)
    assert.notEqual(p1, p3)

    const ops: string[] = []
    const ctx = {
      font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1,
      textBaseline: '', textAlign: '',
      save() { ops.push('save') },
      restore() { ops.push('restore') },
      fill() { ops.push('fill') },
      stroke() { ops.push('stroke') },
      fillRect() { ops.push('fillRect') },
      fillText() { ops.push('fillText') },
    } as unknown as CanvasRenderingContext2D

    // Low zoom (< 3px screen font => sketch bars, no fillText)
    paintLodNodes(ctx, scene, { x: 0, y: 0, width: 2000, height: 2000 }, idx, palette, {
      zoom: 0.2, density: 2, cardFontSize: 14, activeKey: 't1', tracedNodes: new Set(['t2']),
    })
    assert.ok(ops.includes('fillRect'))
    assert.ok(!ops.includes('fillText'))

    // Mid zoom (>= 3px screen font => fillText with font dedup + rollup bar)
    ops.length = 0
    const completedNode = { ...t2, y: t2.y + 300, topic: { ...t2.topic, key: 'done-1', task: undefined }, completed: { count: 2, first: 't1', dropAfter: '' } }
    scene.columns[t2.rank].nodes.push(completedNode)
    const zeroNode = { ...t2, width: 0, height: 0, topic: { ...t2.topic, key: 'zero' } }
    scene.columns[t2.rank].nodes.push(zeroNode)
    paintLodNodes(ctx, scene, { x: 0, y: 0, width: 2000, height: 2000 }, idx, palette, {
      zoom: 0.4, density: 1, cardFontSize: 14, activeKey: 't2',
    })
    assert.ok(ops.includes('fillText'))

    // Empty viewport box hits early return
    ops.length = 0
    paintLodNodes(ctx, scene, { x: 99999, y: 99999, width: 10, height: 10 }, idx, palette, {
      zoom: 0.4, density: 1, cardFontSize: 14,
    })
    assert.equal(ops.length, 0)

    // Hit testing headings, cards, and misses
    const heading = scene.headings[0]
    assert.equal(hitTestLodNode(scene, { x: heading.x + 5, y: heading.y + 5 })?.topic.key, heading.topic.key)
    assert.equal(hitTestLodNode(scene, { x: t2.x + 10, y: t2.y + 10 })?.topic.key, 't2')
    assert.equal(hitTestLodNode(scene, { x: 99999, y: 99999 }), undefined)
    assert.equal(hitTestLodNode(scene, { x: t2.x + 10, y: 0 }), undefined)
  } finally {
    globalThis.getComputedStyle = prevGetComputedStyle
    globalThis.Path2D = prevPath2D
  }
})

test('dagreLayout breaks cycles, ranks DAGs, reduces crossings, and places balanced coordinates', () => {
  // Cyclic + self-loop + crossing graph
  const tasks = [
    makeTask(1, { dependsOn: [1, 3] }), // self-loop + cycle 1 -> 2 -> 3 -> 1
    makeTask(2, { dependsOn: [1] }),
    makeTask(3, { dependsOn: [2] }),
    makeTask(4, { dependsOn: [] }),
    makeTask(5, { dependsOn: [4] }),
    makeTask(6, { dependsOn: [1, 4] }),
    makeTask(7, { dependsOn: [4] }),
  ]
  const idx = indexTasks(tasks)
  const acyclic = breakDependencyCycles(idx)
  assert.ok(acyclic.edges.size > 0)

  const ranks1 = sugiyamaRanks(idx)
  const ranks2 = sugiyamaRanks(idx) // WeakMap cache hit
  assert.equal(ranks1, ranks2)
  assert.ok((ranks1.get(5) ?? 0) > (ranks1.get(4) ?? 0))

  // Layout full map scene via dagreDependencyLayout
  const g = outline(projects.slice(0, 1), tasks, { projectId: 1 })
  const scene = layoutOutline(g, new Set(), { layout: 'map', index: idx, dependencies: dagreDependencyLayout })
  assert.ok(scene.links.length > 0)
  for (const col of scene.columns) {
    for (let i = 1; i < col.nodes.length; i++) {
      assert.ok(col.nodes[i - 1].y + col.nodes[i - 1].height + rowGap <= col.nodes[i].y + 1)
    }
  }

  // Direct crossing reduction test: swapped layer 1 nodes with crossed edges should untangle to 0 crossings
  const nA = { topic: { key: 'a' } } as never
  const nB = { topic: { key: 'b' } } as never
  const nC = { topic: { key: 'c' } } as never
  const nD = { topic: { key: 'd' } } as never
  const fwd = new Map([['a', ['c']], ['b', ['d']]])
  const bwd = new Map([['c', ['a']], ['d', ['b']]])
  const untangled = reduceLayerCrossings([[nA, nB], [nD, nC]], fwd, bwd)
  assert.deepEqual(untangled[1].map(n => n.topic.key), ['c', 'd'])
  // Multi-pass backward sweep (pass 1) on K_{2,2} where crossing persists across passes
  const fwdK22 = new Map([['a', ['c', 'd']], ['b', ['c', 'd']]])
  const bwdK22 = new Map([['c', ['a', 'b']], ['d', ['a', 'b']]])
  const swept = reduceLayerCrossings([[nA, nB], [nC, nD]], fwdK22, bwdK22, 2)
  assert.equal(swept.length, 2)
  // Upper node pulled down toward its downstream target without overlapping sibling below
  const fanTasks = [
    makeTask(10, { dependsOn: [] }),
    makeTask(11, { dependsOn: [] }),
    makeTask(12, { dependsOn: [10] }),
    makeTask(13, { dependsOn: [10] }),
    makeTask(14, { dependsOn: [10] }),
    makeTask(15, { dependsOn: [11] }),
    makeTask(16, { dependsOn: [11] }),
  ]
  const fanIdx = indexTasks(fanTasks)
  const fanScene = layoutOutline(outline(projects.slice(0, 1), fanTasks, { projectId: 1 }), new Set(), {
    layout: 'map', index: fanIdx, dependencies: dagreDependencyLayout,
  })
  assert.ok(fanScene.nodes.get('t10')!.y >= fanScene.nodes.get('t12')!.y)
  // Large fan-out (>480px span) anchors upstream prerequisite near top instead of pushing it off-screen
  const hugeFan = [
    makeTask(20, { dependsOn: [] }),
    ...Array.from({ length: 12 }, (_, i) => makeTask(21 + i, { dependsOn: [20] })),
  ]
  const hugeIdx = indexTasks(hugeFan)
  const hugeScene = layoutOutline(outline(projects.slice(0, 1), hugeFan, { projectId: 1 }), new Set(), {
    layout: 'map', index: hugeIdx, dependencies: dagreDependencyLayout,
  })
  assert.equal(hugeScene.nodes.get('t20')!.y, hugeScene.nodes.get('t21')!.y)
  // Single layer early return
  assert.equal(reduceLayerCrossings([[nA]], fwd, bwd).length, 1)
  // Empty groups early return
  assert.equal(dagreDependencyLayout.place([], new Map(), [], new Map(), 50, 12), 50)
})

test('commandPalette scores fuzzy queries, manages LRU recents, and builds grouped sections', () => {
  assert.equal(fuzzyScore('', 'Anything'), 1)
  assert.ok(fuzzyScore('mind', 'Task Mind Map') > fuzzyScore('mmp', 'Task Mind Map'))
  assert.ok(fuzzyScore('tm', 'Task Mind') > 0)
  assert.equal(fuzzyScore('xyz', 'Task Mind'), 0)

  const map = new Map<string, string>()
  const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v) } }
  assert.deepEqual(readRecentCommands(storage), [])
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'b']) recordRecentCommand(storage, id)
  assert.deepEqual(readRecentCommands(storage), ['b', 'f', 'e', 'd', 'c'])

  // Malformed & throwing storage
  assert.deepEqual(readRecentCommands({ getItem: () => '{bad', setItem() {} }), [])
  assert.deepEqual(readRecentCommands({ getItem: () => '"not-array"', setItem() {} }), [])
  assert.doesNotThrow(() => recordRecentCommand({ getItem: () => '[]', setItem() { throw new Error('full') } }, 'x'))

  const ran: string[] = []
  const items = buildCommandPaletteItems({
    projects,
    tasks: [makeTask(1, { title: 'Deploy release', tags: ['ops'], owner: 'Alice' }), makeTask(2, { projectId: 99, title: 'Orphan' })],
    projectCounts: new Map([[1, 1]]),
    currentView: 'mind',
    theme: 'dark',
    mindAlign: 'compact',
    t: (s, vars) => vars ? s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k])) : s,
    switchView: v => ran.push('view:' + v),
    jumpToProject: id => ran.push('proj:' + id),
    jumpToTask: id => ran.push('task:' + id),
    createTask: () => ran.push('newTask'),
    createProject: () => ran.push('newProject'),
    cycleTheme: () => ran.push('theme'),
    toggleMindAlign: () => ran.push('align'),
    openSettings: () => ran.push('settings'),
    createSnapshot: () => ran.push('snapshot'),
  })
  for (const item of items) item.run()
  assert.ok(ran.includes('view:today'))
  assert.ok(ran.includes('snapshot'))
  assert.ok(ran.includes('align'))

  const defaultSections = filterCommandSections(items, '', ['view:today', 'action:snapshot'], s => s)
  assert.equal(defaultSections[0].group, 'recent')
  assert.equal(defaultSections[0].items.length, 2)

  const searched = filterCommandSections(items, 'Deploy', [], s => s)
  assert.equal(searched.length, 1)
  assert.equal(searched[0].group, 'tasks')
  assert.equal(searched[0].items[0].id, 'task:1')

  const noHit = filterCommandSections(items, 'zzzzzz', [], s => s)
  assert.equal(noHit.length, 0)
})

test('markdownNotes parses headings, formatting, links, code blocks, bullets, and toggles checkboxes', () => {
  const md = [
    '# Heading 1',
    '## Heading 2',
    '### Heading 3',
    '- [ ] Unchecked **bold** *italic* `code` [link](https://example.com)',
    '- [x] Checked https://weave.dev',
    '- Bullet item',
    '```',
    'const x = 1',
    '```',
    '',
    'Plain paragraph',
    '```',
    'unclosed code',
  ].join('\n')
  const blocks = parseMarkdownNotes(md)
  assert.equal(blocks[0].kind, 'heading')
  assert.equal(blocks[3].kind, 'checkbox')
  assert.equal(blocks[3].kind === 'checkbox' && blocks[3].checked, false)
  assert.equal(blocks[4].kind === 'checkbox' && blocks[4].checked, true)
  assert.equal(blocks[5].kind, 'bullet')
  assert.equal(blocks[6].kind, 'code')
  assert.equal(blocks[7].kind, 'paragraph')
  assert.equal(blocks[8].kind, 'code')

  const inline = parseInlineMarkdown('See [docs](https://a.test) and `fn()`')
  assert.equal(inline.some(tok => tok.kind === 'link'), true)
  assert.equal(inline.some(tok => tok.kind === 'code'), true)

  const toggled1 = toggleMarkdownCheckbox(md, 3)
  assert.ok(toggled1.includes('- [x] Unchecked'))
  const toggled2 = toggleMarkdownCheckbox(toggled1, 3)
  assert.ok(toggled2.includes('- [ ] Unchecked'))
  assert.equal(toggleMarkdownCheckbox(md, -1), md)
  assert.equal(toggleMarkdownCheckbox(md, 999), md)
  assert.equal(toggleMarkdownCheckbox(md, 0), md)
})

test('dailyViews API, date helpers, snapshot backup composable, and project archive contract work cleanly', async () => {
  assert.equal(recurrenceRules.length, 5)
  assert.equal(recurrenceLabels.weekly, '每周')
  assert.equal(savedViewPresets.length, 4)
  assert.equal(toDateInputValue('2026-12-20T00:00:00Z'), '2026-12-20')
  assert.equal(toDateInputValue('invalid'), '')
  assert.equal(toDateInputValue(undefined), '')
  assert.equal(formatShortDate('2026-12-20'), '12-20')
  assert.equal(formatShortDate(''), '')
  assert.equal(isDateOverdue('2020-01-01', new Date('2026-12-19T12:00:00Z')), true)
  assert.equal(isDateOverdue('2026-12-25', new Date('2026-12-19T12:00:00Z')), false)
  assert.equal(isDateOverdue('', new Date('2026-12-19T12:00:00Z')), false)
  assert.equal(formatSnapshotBytes(512), '512 B')
  assert.equal(formatSnapshotBytes(4096), '4.0 KiB')
  assert.equal(formatSnapshotBytes(2 * 1024 * 1024), '2.0 MiB')

  const calls: { url: string; method: string }[] = []
  const prevFetch = globalThis.fetch
  let failNext = false
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET' })
    if (failNext) {
      failNext = false
      return new Response(JSON.stringify({ error: 'boom' }), { status: 500 })
    }
    const u = String(url)
    if (u.includes('/api/v1/views/today')) return new Response(JSON.stringify({ generatedAt: '2026-12-19', revision: 1, overdue: [], dueToday: [], doing: [], review: [], readyLeaves: [], counts: { overdue: 0, dueToday: 0, doing: 0, review: 0, readyLeaves: 0, totalUnique: 0 } }))
    if (u.includes('/api/v1/views/review')) return new Response(JSON.stringify({ generatedAt: '2026-12-19', windowDays: 7, revision: 1, completedRecently: [], blocked: [], waiting: [], overdue: [], counts: { completedRecently: 0, blocked: 0, waiting: 0, overdue: 0, totalTasks: 0, doneTasks: 0, activeTasks: 0 } }))
    if (u.includes('/api/v1/filter')) return new Response(JSON.stringify({ expr: 'overdue:true', tasks: [], total: 0, revision: 1 }))
    if (u.includes('/api/v1/views') && init?.method === 'POST') return new Response(JSON.stringify({ view: { id: 1, name: 'V', query: 'overdue:true', position: 0 }, revision: 2 }), { status: 201 })
    if (u.includes('/api/v1/views/1') && init?.method === 'DELETE') return new Response(JSON.stringify({ deletedId: 1, revision: 3 }))
    if (u.includes('/api/v1/views')) return new Response(JSON.stringify({ views: [] }))
    if (u.includes('/api/v1/backups/snapshots')) return new Response(JSON.stringify({ snapshots: [{ name: 'snap-1.parallel', sizeBytes: 1024, createdAt: '2026-12-19T10:00:00Z' }] }))
    if (u.includes('/api/v1/backups/snapshot')) return new Response(JSON.stringify({ snapshot: { name: 'snap-2.parallel', sizeBytes: 2048, createdAt: '2026-12-19T11:00:00Z' }, retained: 1, pruned: 0, revision: 4 }), { status: 201 })
    if (u.includes('/api/v1/projects/1/archive')) return new Response(JSON.stringify({ revision: 5, projects: [{ id: 1, name: 'Alpha', color: 'blue', version: 2, archived: true }] }))
    return new Response(JSON.stringify({}))
  }) as typeof fetch

  try {
    await dailyApi.today()
    await dailyApi.today(1)
    await dailyApi.review(7)
    await dailyApi.review(14, 1)
    await dailyApi.filter('overdue:true')
    await dailyApi.filter('overdue:true', 1)
    assert.deepEqual(await dailyApi.listSavedViews(), [])
    await dailyApi.createSavedView({ name: 'V', query: 'overdue:true' })
    await dailyApi.deleteSavedView(1)
    assert.equal((await dailyApi.listSnapshots()).length, 1)
    await dailyApi.createSnapshot()
    await dailyApi.createSnapshot(5)
    const archived = await projectWrites.toggleArchive(1, 1, true)
    assert.equal(archived.projects?.[0].archived, true)

    // Backup composable snapshot lifecycle
    const backup = createWorkspaceBackup(undefined, () => {})
    await backup.loadSnapshots()
    assert.equal(backup.snapshots.value.length, 1)
    await backup.createSnapshot()
    assert.ok(backup.notice.value.includes('snap-2.parallel'))
    failNext = true
    await backup.createSnapshot()
    assert.equal(backup.error.value, 'boom')
    failNext = true
    await backup.loadSnapshots()
    backup.dispose()
    await backup.loadSnapshots()
    await backup.createSnapshot()
  } finally {
    globalThis.fetch = prevFetch
  }
})

test('workspaceKeyboard handles Command Palette shortcut and Escape, and workspaceActions supports daily views', async () => {
  let paletteOpen = false
  let opened = 0
  let closed = 0
  const host: WorkspaceKeyHost = {
    openDialog: () => null,
    modalOpen: () => paletteOpen,
    getUndoAction: () => undefined,
    inspectorTaskId: () => undefined,
    mind: () => undefined,
    hasSnapshot: () => true,
    settingsOpen: () => false,
    paletteOpen: () => paletteOpen,
    navOpen: () => false,
    optionsOpen: () => false,
    projectMenuOpen: () => false,
    searchActive: () => false,
    showInspector: () => false,
    inLeaves: () => false,
    hasBranch: () => false,
    hasSelected: () => false,
    replayTaskChange() {},
    openSettings() {},
    openPalette() { paletteOpen = true; opened++ },
    addTask() {},
    showSearch() {},
    openHelp() {},
    closeSettings() {},
    closePalette() { paletteOpen = false; closed++ },
    closeProjectMenu() {},
    closeNavigation() {},
    closeOptions() {},
    closeSearch() {},
    closeInspector() {},
    toggleTerminalView() {},
    returnToMap() {},
    clearSelection() {},
  }
  // Repeat is ignored
  assert.equal(runWorkspaceCommand('palette', null, host, true), true)
  assert.equal(opened, 0)
  // Opens when closed
  assert.equal(runWorkspaceCommand('palette', null, host, false), true)
  assert.equal(paletteOpen, true)
  assert.equal(opened, 1)
  // Closes on second ⌘K
  assert.equal(runWorkspaceCommand('palette', null, host, false), true)
  assert.equal(paletteOpen, false)
  assert.equal(closed, 1)
  // Does not open if another modal is open
  const busyHost: WorkspaceKeyHost = { ...host, modalOpen: () => true, paletteOpen: () => false }
  assert.equal(runWorkspaceCommand('palette', null, busyHost, false), true)
  assert.equal(opened, 1)
  // Escape closes palette
  paletteOpen = true
  let prevented = false
  handleWorkspaceKey({ key: 'Escape', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 0, defaultPrevented: false, target: null, preventDefault() { prevented = true } } as unknown as KeyboardEvent, host)
  assert.equal(prevented, true)
  assert.equal(paletteOpen, false)

  // Daily views in workspaceActions
  const navigated: Partial<ViewState>[] = []
  const state: ViewState = { view: 'mind', project: 1, filter: 'all', priority: '', task: 1, owner: '', query: '', branch: null }
  const t1 = makeTask(1)
  const ctx = {
    state,
    detailsOpen: ref(false),
    searchOpen: ref(true),
    index: { value: indexTasks([t1]) },
    inspector: ref(undefined),
    board: ref(undefined),
    mind: { value: undefined },
    visible: { value: [t1] },
    scope: { value: [t1] },
    leaveCanvas: async () => true,
    hasTerminals: () => true,
    loadTerminals: async () => {},
    previousView: () => undefined,
    reviewOrigin: () => undefined,
    navigate(fields: Partial<ViewState>) { Object.assign(state, fields); navigated.push(fields) },
    checkRoute() {},
    closePopups() {},
    selectTask(id: number | null) { state.task = id },
    captureViewFocus: () => () => true,
  } as unknown as AppActionHost

  await runSwitchView(ctx, 'today')
  assert.equal(state.view, 'today')
  let navFocused = false
  runCloseInspector(ctx, () => { navFocused = true })
  await new Promise(r => setTimeout(r, 0))
  assert.equal(navFocused, true)

  await runLocateInDiagram(ctx, 1)
  assert.equal(state.view, 'mind')
  assert.equal(state.task, 1)
  assert.ok(navigated.length >= 2)
})
