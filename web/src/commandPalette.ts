import type { Project, Task } from './model.ts'
import type { MindAlign, MindLayout, Theme } from './preferences.ts'
import { modShiftKeys, shortcutLabel } from './shortcuts.ts'
import type { WorkspaceView } from './workspaceViews.ts'

export type CommandGroup = 'recent' | 'views' | 'actions' | 'projects' | 'tasks'

export interface CommandItem {
  id: string
  group: CommandGroup
  label: string
  hint?: string
  shortcut?: string
  icon: string
  keywords?: string
  run: () => void
}

export interface CommandPaletteContext {
  projects: readonly Project[]
  tasks: readonly Task[]
  projectCounts: ReadonlyMap<number, number>
  currentView: WorkspaceView
  theme: Theme
  mindAlign: MindAlign
  mindLayout?: MindLayout
  t: (text: string, vars?: Record<string, string | number>) => string
  switchView: (view: WorkspaceView) => void
  toggleSidebar?: () => void
  jumpToProject: (projectId: number) => void
  jumpToTask: (taskId: number) => void
  createTask: () => void
  openQuickCapture?: () => void
  createProject: () => void
  cycleTheme: () => void
  toggleMindAlign: () => void
  setMindLayout?: (layout: MindLayout) => void
  openSettings: () => void
  createSnapshot: () => void
  openInterop?: (tab?: 'export' | 'import') => void
  exportRoadmapHtml?: () => void
  cloneBranch?: () => void
  openCockpit?: () => void
  startFocus?: () => void
  hasSelectedTask?: boolean
}

export const recentCommandsKey = 'weave.commandPalette.recent'
const maxStoredRecent = 5
const maxShownRecent = 3
const maxTaskResults = 12

type SimpleStorage = Pick<Storage, 'getItem' | 'setItem'>

export function readRecentCommands(storage: SimpleStorage): string[] {
  try {
    const raw = JSON.parse(storage.getItem(recentCommandsKey) ?? '[]')
    if (!Array.isArray(raw)) return []
    return raw.filter((item): item is string => typeof item === 'string' && item.length > 0).slice(0, maxStoredRecent)
  } catch {
    return []
  }
}

export function recordRecentCommand(storage: SimpleStorage, id: string): string[] {
  const next = [id, ...readRecentCommands(storage).filter(item => item !== id)].slice(0, maxStoredRecent)
  try { storage.setItem(recentCommandsKey, JSON.stringify(next)) } catch { /* ignore quota */ }
  return next
}

const maxShownEmptyTasks = 6

function isBoundaryCharCode(code: number): boolean {
  // whitespace (<=32), '/', '-', '_', '·' (183)
  return code <= 32 || code === 47 || code === 45 || code === 95 || code === 183
}

function fuzzyScorePreLower(q: string, text: string): number {
  if (!q) return 1
  const qLen = q.length
  const tLen = text.length
  if (tLen < qLen) return 0
  const direct = text.indexOf(q)
  if (direct >= 0) {
    const boundary = direct === 0 || isBoundaryCharCode(text.charCodeAt(direct - 1)) ? 30 : 0
    return 100 + boundary - (direct < 50 ? direct : 50) + (qLen / (tLen || 1)) * 20
  }
  let pos = 0
  let prevMatch = -2
  let consecutive = 0
  let score = 0
  for (let qi = 0; qi < qLen; qi++) {
    const ti = text.indexOf(q[qi], pos)
    if (ti < 0) return 0
    consecutive = ti === prevMatch + 1 ? consecutive + 1 : 1
    const boundary = ti === 0 || isBoundaryCharCode(text.charCodeAt(ti - 1)) ? 8 : 0
    score += 5 + consecutive * 3 + boundary
    prevMatch = ti
    pos = ti + 1
  }
  return score
}

function fuzzyScoreLower(q: string, target: string): number {
  if (!q) return 1
  return fuzzyScorePreLower(q, target.toLowerCase())
}

interface CachedTaskSearch {
  titleRef: string
  ownerRef: string
  tagsRef?: readonly string[]
  titleLower: string
  ownerLower: string
  tagsLower?: readonly string[]
  idStr?: string
}

const taskSearchCache = new WeakMap<Task, CachedTaskSearch>()

function getCachedTaskSearch(task: Task): CachedTaskSearch {
  let entry = taskSearchCache.get(task)
  if (entry && entry.titleRef === task.title && entry.ownerRef === task.owner && entry.tagsRef === task.tags) {
    return entry
  }
  entry = {
    titleRef: task.title,
    ownerRef: task.owner,
    tagsRef: task.tags,
    titleLower: task.title.toLowerCase(),
    ownerLower: task.owner ? task.owner.toLowerCase() : '',
    tagsLower: task.tags?.length ? task.tags.map(tag => tag.toLowerCase()) : undefined,
  }
  taskSearchCache.set(task, entry)
  return entry
}

/**
 * Lightweight fuzzy scorer supporting substring matches, word boundaries, and ordered subsequences
 * across both Latin and CJK strings. Returns 0 when unmatched.
 */
export function fuzzyScore(query: string, target: string): number {
  const q = query.trim().toLowerCase()
  if (!q) return 1
  return fuzzyScoreLower(q, target)
}

interface HeapEntry<T> {
  item: T
  score: number
}

function pushTopK<T>(heap: HeapEntry<T>[], item: T, score: number, limit: number) {
  if (heap.length < limit) {
    heap.push({ item, score })
    let i = heap.length - 1
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (heap[parent].score <= heap[i].score) break
      const tmp = heap[parent]
      heap[parent] = heap[i]
      heap[i] = tmp
      i = parent
    }
    return
  }
  if (score <= heap[0].score) return
  heap[0] = { item, score }
  let i = 0
  const len = heap.length
  while (true) {
    const left = (i << 1) + 1
    const right = left + 1
    let smallest = i
    if (left < len && heap[left].score < heap[smallest].score) smallest = left
    if (right < len && heap[right].score < heap[smallest].score) smallest = right
    if (smallest === i) break
    const tmp = heap[i]
    heap[i] = heap[smallest]
    heap[smallest] = tmp
    i = smallest
  }
}

export const groupLabels: Record<CommandGroup, string> = {
  recent: '最近使用',
  views: '视图切换',
  actions: '快捷操作',
  projects: '项目',
  tasks: '任务',
}

export function buildStaticCommandItems(ctx: Omit<CommandPaletteContext, 'tasks'>): CommandItem[] {
  const { t } = ctx
  const items: CommandItem[] = [
    { id: 'view:mind', group: 'views', label: t('任务导图'), shortcut: shortcutLabel('Alt', '1'), icon: 'mind', keywords: 'mind map 导图', run: () => ctx.switchView('mind') },
    { id: 'view:outline', group: 'views', label: t('大纲'), shortcut: shortcutLabel('Alt', '2'), icon: 'outline', keywords: 'outline tree list 大纲 树形', run: () => ctx.switchView('outline') },
    { id: 'view:board', group: 'views', label: t('看板'), shortcut: shortcutLabel('Alt', '3'), icon: 'board', keywords: 'kanban board 看板', run: () => ctx.switchView('board') },
    { id: 'view:timeline', group: 'views', label: t('时间轴'), shortcut: shortcutLabel('Alt', '4'), icon: 'timeline', keywords: 'timeline schedule calendar gantt 时间轴 排期 日程', run: () => ctx.switchView('timeline') },
    { id: 'view:today', group: 'views', label: t('今日焦点'), shortcut: shortcutLabel('Alt', '5'), icon: 'ready', keywords: 'today focus daily 今日 焦点', run: () => ctx.switchView('today') },
    { id: 'view:review', group: 'views', label: t('本周回顾'), icon: 'overview', keywords: 'weekly review summary 回顾 周报', run: () => ctx.switchView('review') },

    { id: 'action:new-task', group: 'actions', label: t('新建任务'), shortcut: shortcutLabel('CmdOrCtrl', 'N'), icon: 'plus', keywords: 'create add task 新建 任务', run: ctx.createTask },
    { id: 'action:new-project', group: 'actions', label: t('新建项目'), icon: 'project', keywords: 'create add project 新建 项目', run: ctx.createProject },
    {
      id: 'action:toggle-theme',
      group: 'actions',
      label: t('切换外观主题'),
      hint: t(ctx.theme === 'dark' ? '深色' : ctx.theme === 'light' ? '浅色' : '跟随系统'),
      icon: 'controls',
      keywords: 'theme light dark appearance 主题 深色 浅色 暗色 亮色',
      run: ctx.cycleTheme,
    },
    {
      id: 'action:toggle-align',
      group: 'actions',
      label: t('切换导图紧凑居中布局'),
      hint: t(ctx.mindAlign === 'compact' ? '紧凑居中' : '顶对齐'),
      icon: 'mind',
      keywords: 'flextree compact align top layout 紧凑 居中 顶对齐 布局',
      run: ctx.toggleMindAlign,
    },
    { id: 'action:settings', group: 'actions', label: t('打开设置'), shortcut: shortcutLabel('CmdOrCtrl', ','), icon: 'settings', keywords: 'settings preferences 设置', run: ctx.openSettings },
    { id: 'action:snapshot', group: 'actions', label: t('创建本地安全快照'), icon: 'export', keywords: 'backup snapshot local 备份 快照', run: ctx.createSnapshot },
  ]
  if (ctx.toggleSidebar) {
    items.push({
      id: 'action:toggle-sidebar',
      group: 'actions',
      label: t('切换侧栏'),
      shortcut: shortcutLabel('CmdOrCtrl', '\\'),
      icon: 'panel',
      keywords: 'sidebar navigation pin collapse toggle 侧栏 导航 收起 展开',
      run: ctx.toggleSidebar,
    })
  }
  if (ctx.openCockpit) {
    items.push({
      id: 'action:agent-cockpit',
      group: 'actions',
      label: t('打开 Agent 指挥台'),
      icon: 'cockpit',
      keywords: 'agent cockpit review lease hitl 指挥台 验收 租约',
      run: ctx.openCockpit,
    })
  }
  if (ctx.hasSelectedTask && ctx.startFocus) {
    items.push({
      id: 'action:focus-timer',
      group: 'actions',
      label: t('开始专注计时'),
      shortcut: shortcutLabel('Shift', 'F'),
      icon: 'timer',
      keywords: 'focus timer pomodoro stopwatch 专注 番茄 计时',
      run: ctx.startFocus,
    })
  }
  if (ctx.openQuickCapture) {
    items.push({
      id: 'action:quick-capture',
      group: 'actions',
      label: t('快速速记…'),
      shortcut: shortcutLabel(...modShiftKeys('N')),
      icon: 'plus',
      keywords: 'quick capture inbox add 速记 收集箱 快速',
      run: ctx.openQuickCapture,
    })
  }
  if (ctx.setMindLayout) {
    const setMindLayout = ctx.setMindLayout
    const current = ctx.mindLayout ?? 'right'
    items.push(
      {
        id: 'action:layout-right',
        group: 'actions',
        label: t('导图结构：逻辑图（向右）'),
        hint: current === 'right' ? t('当前') : undefined,
        icon: 'mind',
        keywords: 'right logic map layout 逻辑图 向右 布局',
        run: () => setMindLayout('right'),
      },
      {
        id: 'action:layout-two-sided',
        group: 'actions',
        label: t('导图结构：双向导图'),
        hint: current === 'two-sided' ? t('当前') : undefined,
        icon: 'mind',
        keywords: 'two-sided balanced mind map layout 双向 导图 布局',
        run: () => setMindLayout('two-sided'),
      },
      {
        id: 'action:layout-org-chart',
        group: 'actions',
        label: t('导图结构：组织架构图'),
        hint: current === 'org-chart' ? t('当前') : undefined,
        icon: 'mind',
        keywords: 'org-chart org chart hierarchy top-down layout 组织 架构图 布局',
        run: () => setMindLayout('org-chart'),
      },
    )
  }
  if (ctx.exportRoadmapHtml) {
    items.push({
      id: 'action:export-roadmap-html',
      group: 'actions',
      label: t('导出只读路线图网页 (.html)'),
      icon: 'external',
      keywords: 'roadmap share html static export 路线图 分享 网页 导出',
      run: ctx.exportRoadmapHtml,
    })
  }
  if (ctx.hasSelectedTask && ctx.cloneBranch) {
    items.push({
      id: 'action:clone-branch',
      group: 'actions',
      label: t('克隆所选分支'),
      shortcut: shortcutLabel('CmdOrCtrl', 'D'),
      icon: 'copy',
      keywords: 'clone duplicate branch copy 克隆 复制 分支',
      run: ctx.cloneBranch,
    })
  }
  if (ctx.openInterop) {
    const openInterop = ctx.openInterop
    items.push(
      {
        id: 'action:interop-export',
        group: 'actions',
        label: t('导出 Markdown / XMind / SVG / PNG…'),
        icon: 'export',
        keywords: 'export markdown xmind opml mermaid svg png 导出 矢量',
        run: () => openInterop('export'),
      },
      {
        id: 'action:interop-import',
        group: 'actions',
        label: t('导入 Markdown / XMind / OPML / Mermaid…'),
        icon: 'plus',
        keywords: 'import markdown xmind opml mermaid 导入',
        run: () => openInterop('import'),
      },
    )
  }

  const archivedProjects: Project[] = []
  for (const project of ctx.projects) {
    if (project.archived) { archivedProjects.push(project); continue }
    const count = ctx.projectCounts.get(project.id) ?? 0
    items.push({
      id: `project:${project.id}`,
      group: 'projects',
      label: project.name,
      hint: t('{count} 项', { count }),
      icon: 'project',
      run: () => ctx.jumpToProject(project.id),
    })
  }
  for (const project of archivedProjects) {
    items.push({
      id: `project:${project.id}`,
      group: 'projects',
      label: project.name,
      hint: t('已归档'),
      icon: 'project',
      keywords: 'archived 归档',
      run: () => ctx.jumpToProject(project.id),
    })
  }
  return items
}

function makeTaskCommandItem(task: Task, projectName: string, jumpToTask: (id: number) => void): CommandItem {
  return {
    id: `task:${task.id}`,
    group: 'tasks',
    label: task.title,
    hint: projectName ? `${projectName} · #${task.id}` : `#${task.id}`,
    icon: task.status,
    keywords: [task.owner, ...(task.tags ?? []), `#${task.id}`, projectName].filter(Boolean).join(' '),
    run: () => jumpToTask(task.id),
  }
}

export function buildCommandPaletteItems(ctx: CommandPaletteContext): CommandItem[] {
  const items = buildStaticCommandItems(ctx)
  const projectNames = new Map<number, string>()
  for (const p of ctx.projects) projectNames.set(p.id, p.name)
  for (const task of ctx.tasks) {
    items.push(makeTaskCommandItem(task, projectNames.get(task.projectId) ?? '', ctx.jumpToTask))
  }
  return items
}

function scoreTaskDirect(
  task: Task,
  projectScore: number,
  projectLower: string | undefined,
  qLower: string,
  qMayMatchId: boolean,
  qMayMatchHintCombo: boolean,
): number {
  const fields = getCachedTaskSearch(task)
  let best = fuzzyScorePreLower(qLower, fields.titleLower)
  if (projectScore > best) best = projectScore
  if (qMayMatchId) {
    const idStr = fields.idStr ??= '#' + task.id
    const idScore = fuzzyScorePreLower(qLower, idStr) * 0.85
    if (idScore > best) best = idScore
  } else if (qMayMatchHintCombo && projectLower) {
    const idStr = fields.idStr ??= '#' + task.id
    const comboScore = fuzzyScorePreLower(qLower, projectLower + ' · ' + idStr) * 0.85
    if (comboScore > best) best = comboScore
  }
  if (fields.ownerLower) {
    const s = fuzzyScorePreLower(qLower, fields.ownerLower) * 0.8
    if (s > best) best = s
  }
  const tags = fields.tagsLower
  if (tags) {
    for (let i = 0; i < tags.length; i++) {
      const s = fuzzyScorePreLower(qLower, tags[i]) * 0.8
      if (s > best) best = s
    }
  }
  return best
}

export interface CommandSection {
  group: CommandGroup
  label: string
  items: CommandItem[]
}

export function searchCommandPaletteSections(
  staticItems: readonly CommandItem[],
  tasks: readonly Task[],
  projectNames: ReadonlyMap<number, string>,
  query: string,
  recentIds: readonly string[],
  t: (text: string) => string,
  jumpToTask: (id: number) => void,
  taskMap?: ReadonlyMap<number, Task>,
): CommandSection[] {
  const trimmed = query.trim()
  if (!trimmed) {
    const byId = new Map<string, CommandItem>()
    for (let i = 0; i < staticItems.length; i++) byId.set(staticItems[i].id, staticItems[i])
    const recents: CommandItem[] = []
    for (let i = 0; i < recentIds.length && recents.length < maxShownRecent; i++) {
      const rid = recentIds[i]
      const staticHit = byId.get(rid)
      if (staticHit) {
        recents.push({ ...staticHit, group: 'recent' })
      } else if (rid.startsWith('task:')) {
        const tid = Number(rid.slice(5))
        const hit = taskMap ? taskMap.get(tid) : tasks.find(task => task.id === tid)
        if (hit) recents.push({ ...makeTaskCommandItem(hit, projectNames.get(hit.projectId) ?? '', jumpToTask), group: 'recent' })
      }
    }
    const sections: CommandSection[] = []
    if (recents.length) sections.push({ group: 'recent', label: t(groupLabels.recent), items: recents })
    const views: CommandItem[] = [], actions: CommandItem[] = [], projects: CommandItem[] = []
    for (let i = 0; i < staticItems.length; i++) {
      const item = staticItems[i]
      if (item.group === 'views') views.push(item)
      else if (item.group === 'actions') actions.push(item)
      else if (item.group === 'projects') projects.push(item)
    }
    if (views.length) sections.push({ group: 'views', label: t(groupLabels.views), items: views })
    if (actions.length) sections.push({ group: 'actions', label: t(groupLabels.actions), items: actions })
    if (projects.length) sections.push({ group: 'projects', label: t(groupLabels.projects), items: projects })
    if (tasks.length) {
      const limited: CommandItem[] = []
      const count = Math.min(maxShownEmptyTasks, tasks.length)
      for (let i = 0; i < count; i++) {
        const task = tasks[i]
        limited.push(makeTaskCommandItem(task, projectNames.get(task.projectId) ?? '', jumpToTask))
      }
      sections.push({ group: 'tasks', label: t(groupLabels.tasks), items: limited })
    }
    return sections
  }

  const qLower = trimmed.toLowerCase()
  const byGroup = new Map<CommandGroup, HeapEntry<CommandItem>[]>()
  for (let i = 0; i < staticItems.length; i++) {
    const item = staticItems[i]
    let best = fuzzyScoreLower(qLower, item.label)
    if (item.hint) {
      const hs = fuzzyScoreLower(qLower, item.hint) * 0.85
      if (hs > best) best = hs
    }
    if (item.keywords) {
      const ks = fuzzyScoreLower(qLower, item.keywords) * 0.8
      if (ks > best) best = ks
    }
    if (best <= 0) continue
    let list = byGroup.get(item.group)
    if (!list) byGroup.set(item.group, list = [])
    list.push({ item, score: best })
  }

  const taskHeap: HeapEntry<Task>[] = []
  const exactIdMatch = taskMap ? /^#0*(\d+)$/.exec(qLower) : null
  const exactTask = exactIdMatch ? taskMap!.get(Number(exactIdMatch[1])) : undefined
  if (exactTask) {
    pushTopK(taskHeap, exactTask, 200, maxTaskResults)
  } else {
    const qMayMatchId = /^#?\d+$/.test(qLower)
    const qMayMatchHintCombo = !qMayMatchId && (qLower.includes('#') || qLower.includes('·') || qLower.includes(' ')) && /\d/.test(qLower)
    const projectScores = new Map<number, number>()
    const projectNamesLower = qMayMatchHintCombo ? new Map<number, string>() : undefined
    for (const [pid, name] of projectNames) {
      if (!name) continue
      const lower = name.toLowerCase()
      if (projectNamesLower) projectNamesLower.set(pid, lower)
      const s = fuzzyScorePreLower(qLower, lower) * 0.85
      if (s > 0) projectScores.set(pid, s)
    }
    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i]
      const score = scoreTaskDirect(
        task,
        projectScores.get(task.projectId) ?? 0,
        projectNamesLower?.get(task.projectId),
        qLower,
        qMayMatchId,
        qMayMatchHintCombo,
      )
      if (score > 0) pushTopK(taskHeap, task, score, maxTaskResults)
    }
  }

  const sections: CommandSection[] = []
  for (const group of ['views', 'actions', 'projects'] as const) {
    const scored = byGroup.get(group)
    if (!scored?.length) continue
    scored.sort((a, b) => b.score - a.score)
    sections.push({ group, label: t(groupLabels[group]), items: scored.map(entry => entry.item) })
  }
  if (taskHeap.length) {
    taskHeap.sort((a, b) => b.score - a.score)
    sections.push({
      group: 'tasks',
      label: t(groupLabels.tasks),
      items: taskHeap.map(entry => makeTaskCommandItem(entry.item, projectNames.get(entry.item.projectId) ?? '', jumpToTask)),
    })
  }
  return sections
}

export function filterCommandSections(
  allItems: readonly CommandItem[],
  query: string,
  recentIds: readonly string[],
  t: (text: string) => string,
): CommandSection[] {
  const trimmed = query.trim()
  if (!trimmed) {
    const wanted = new Set(recentIds.slice(0, maxShownRecent))
    const recentMap = new Map<string, CommandItem>()
    const views: CommandItem[] = [], actions: CommandItem[] = [], projects: CommandItem[] = [], tasks: CommandItem[] = []
    for (let i = 0; i < allItems.length; i++) {
      const item = allItems[i]
      if (wanted.has(item.id)) recentMap.set(item.id, item)
      if (item.group === 'views') views.push(item)
      else if (item.group === 'actions') actions.push(item)
      else if (item.group === 'projects') projects.push(item)
      else if (item.group === 'tasks' && tasks.length < maxShownEmptyTasks) tasks.push(item)
    }
    const recents: CommandItem[] = []
    for (let i = 0; i < recentIds.length && recents.length < maxShownRecent; i++) {
      const hit = recentMap.get(recentIds[i])
      if (hit) recents.push({ ...hit, group: 'recent' })
    }
    const sections: CommandSection[] = []
    if (recents.length) sections.push({ group: 'recent', label: t(groupLabels.recent), items: recents })
    if (views.length) sections.push({ group: 'views', label: t(groupLabels.views), items: views })
    if (actions.length) sections.push({ group: 'actions', label: t(groupLabels.actions), items: actions })
    if (projects.length) sections.push({ group: 'projects', label: t(groupLabels.projects), items: projects })
    if (tasks.length) sections.push({ group: 'tasks', label: t(groupLabels.tasks), items: tasks })
    return sections
  }

  const qLower = trimmed.toLowerCase()
  const byGroup = new Map<CommandGroup, HeapEntry<CommandItem>[]>()
  const taskHeap: HeapEntry<CommandItem>[] = []
  for (let i = 0; i < allItems.length; i++) {
    const item = allItems[i]
    let best = fuzzyScoreLower(qLower, item.label)
    if (item.hint) {
      const hs = fuzzyScoreLower(qLower, item.hint) * 0.85
      if (hs > best) best = hs
    }
    if (item.keywords) {
      const ks = fuzzyScoreLower(qLower, item.keywords) * 0.8
      if (ks > best) best = ks
    }
    if (best <= 0) continue
    if (item.group === 'tasks') {
      pushTopK(taskHeap, item, best, maxTaskResults)
    } else {
      let list = byGroup.get(item.group)
      if (!list) byGroup.set(item.group, list = [])
      list.push({ item, score: best })
    }
  }

  const sections: CommandSection[] = []
  for (const group of ['views', 'actions', 'projects'] as const) {
    const scored = byGroup.get(group)
    if (!scored?.length) continue
    scored.sort((a, b) => b.score - a.score)
    sections.push({ group, label: t(groupLabels[group]), items: scored.map(entry => entry.item) })
  }
  if (taskHeap.length) {
    taskHeap.sort((a, b) => b.score - a.score)
    sections.push({ group: 'tasks', label: t(groupLabels.tasks), items: taskHeap.map(entry => entry.item) })
  }
  return sections
}
