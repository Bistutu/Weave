export const mainWorkspaceViews = {
  mind: '任务导图',
  board: '看板',
} as const
export type MainWorkspaceView = keyof typeof mainWorkspaceViews

export const workspaceViews = {
  ...mainWorkspaceViews,
  leaves: '末端任务',
  map: '依赖图',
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
