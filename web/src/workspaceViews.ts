export const mainWorkspaceViews = {
  mind: '任务导图',
  map: '依赖图',
  board: '看板',
} as const
export type MainWorkspaceView = keyof typeof mainWorkspaceViews

export const workspaceViews = {
  mind: '任务导图',
  outline: '大纲',
  map: '依赖图',
  leaves: '末端任务',
  board: '看板',
  timeline: '时间轴',
  today: '今日焦点',
  review: '本周回顾',
} as const

export type WorkspaceView = keyof typeof workspaceViews

export const diagramViewLabels = {
  mind: { region: '任务导图', tree: '任务导图主题' },
  map: { region: '任务依赖图', tree: '依赖图任务' },
  leaves: { region: '末端任务', tree: '末端任务卡片' },
} as const

export function isWorkspaceView(value: unknown): value is WorkspaceView {
  return typeof value === 'string' && Object.hasOwn(workspaceViews, value)
}
