export const mainWorkspaceViews = {
  mind: '任务导图',
  outline: '大纲',
  board: '看板',
  today: '今日焦点',
} as const
export type MainWorkspaceView = keyof typeof mainWorkspaceViews

export const workspaceViews = {
  mind: '任务导图',
  outline: '大纲',
  board: '看板',
  timeline: '时间轴',
  today: '今日焦点',
  review: '本周回顾',
} as const

export type WorkspaceView = keyof typeof workspaceViews

export const sidebarViewEntries = [
  { view: 'mind' as const, icon: 'mind' as const },
  { view: 'outline' as const, icon: 'outline' as const },
  { view: 'board' as const, icon: 'board' as const },
  { view: 'timeline' as const, icon: 'timeline' as const },
  { view: 'today' as const, icon: 'ready' as const },
] as const

export const diagramViewLabels = {
  mind: { region: '任务导图', tree: '任务导图主题' },
} as const

export function isMainWorkspaceView(value: unknown): value is MainWorkspaceView {
  return typeof value === 'string' && Object.hasOwn(mainWorkspaceViews, value)
}

export function isWorkspaceView(value: unknown): value is WorkspaceView {
  return typeof value === 'string' && Object.hasOwn(workspaceViews, value)
}

export function isDailyWorkspaceView(view: WorkspaceView): boolean {
  return view === 'today' || view === 'review'
}
