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

/**
 * Lightweight fuzzy scorer supporting substring matches, word boundaries, and ordered subsequences
 * across both Latin and CJK strings. Returns 0 when unmatched.
 */
export function fuzzyScore(query: string, target: string): number {
  const q = query.trim().toLowerCase()
  if (!q) return 1
  const text = target.toLowerCase()
  const direct = text.indexOf(q)
  if (direct >= 0) {
    const boundary = direct === 0 || /[\s·/_-]/.test(text[direct - 1]) ? 30 : 0
    return 100 + boundary - Math.min(direct, 50) + (q.length / Math.max(1, text.length)) * 20
  }
  let qi = 0
  let score = 0
  let consecutive = 0
  for (let ti = 0; ti < text.length && qi < q.length; ti++) {
    if (text[ti] === q[qi]) {
      qi++
      consecutive++
      const boundary = ti === 0 || /[\s·/_-]/.test(text[ti - 1]) ? 8 : 0
      score += 5 + consecutive * 3 + boundary
    } else {
      consecutive = 0
    }
  }
  return qi === q.length ? score : 0
}

export const groupLabels: Record<CommandGroup, string> = {
  recent: '最近使用',
  views: '视图切换',
  actions: '快捷操作',
  projects: '项目',
  tasks: '任务',
}

export function buildCommandPaletteItems(ctx: CommandPaletteContext): CommandItem[] {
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

  const activeProjects = ctx.projects.filter(p => !p.archived)
  const archivedProjects = ctx.projects.filter(p => p.archived)
  for (const project of [...activeProjects, ...archivedProjects]) {
    const count = ctx.projectCounts.get(project.id) ?? 0
    items.push({
      id: `project:${project.id}`,
      group: 'projects',
      label: project.name,
      hint: project.archived ? t('已归档') : t('{count} 项', { count }),
      icon: 'project',
      keywords: project.archived ? 'archived 归档' : undefined,
      run: () => ctx.jumpToProject(project.id),
    })
  }

  const projectNames = new Map(ctx.projects.map(p => [p.id, p.name]))
  for (const task of ctx.tasks) {
    const pName = projectNames.get(task.projectId) ?? ''
    items.push({
      id: `task:${task.id}`,
      group: 'tasks',
      label: task.title,
      hint: pName ? `${pName} · #${task.id}` : `#${task.id}`,
      icon: task.status,
      keywords: [task.owner, ...(task.tags ?? []), `#${task.id}`, pName].filter(Boolean).join(' '),
      run: () => ctx.jumpToTask(task.id),
    })
  }
  return items
}

export interface CommandSection {
  group: CommandGroup
  label: string
  items: CommandItem[]
}

export function filterCommandSections(
  allItems: readonly CommandItem[],
  query: string,
  recentIds: readonly string[],
  t: (text: string) => string,
): CommandSection[] {
  const trimmed = query.trim()
  if (!trimmed) {
    const byId = new Map(allItems.map(item => [item.id, item]))
    const recents = recentIds
      .map(id => byId.get(id))
      .filter((item): item is CommandItem => Boolean(item))
      .slice(0, maxShownRecent)
      .map(item => ({ ...item, group: 'recent' as const }))
    const sections: CommandSection[] = []
    if (recents.length) sections.push({ group: 'recent', label: t(groupLabels.recent), items: recents })
    for (const group of ['views', 'actions', 'projects', 'tasks'] as const) {
      const grouped = allItems.filter(item => item.group === group)
      const limited = group === 'tasks' ? grouped.slice(0, 6) : grouped
      if (limited.length) sections.push({ group, label: t(groupLabels[group]), items: limited })
    }
    return sections
  }

  const byGroup = new Map<CommandGroup, { item: CommandItem; score: number }[]>()
  for (const item of allItems) {
    const best = Math.max(
      fuzzyScore(trimmed, item.label),
      item.hint ? fuzzyScore(trimmed, item.hint) * .85 : 0,
      item.keywords ? fuzzyScore(trimmed, item.keywords) * .8 : 0,
    )
    if (best <= 0) continue
    const list = byGroup.get(item.group)
    if (list) list.push({ item, score: best })
    else byGroup.set(item.group, [{ item, score: best }])
  }

  const sections: CommandSection[] = []
  for (const group of ['views', 'actions', 'projects', 'tasks'] as const) {
    const scored = byGroup.get(group)
    if (!scored?.length) continue
    scored.sort((a, b) => b.score - a.score)
    const limit = group === 'tasks' ? maxTaskResults : scored.length
    sections.push({
      group,
      label: t(groupLabels[group]),
      items: scored.slice(0, limit).map(entry => entry.item),
    })
  }
  return sections
}
