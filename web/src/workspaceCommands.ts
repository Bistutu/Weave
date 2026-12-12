import { isMac } from './shortcuts.ts'

export const workspaceCommands = {
  settings: ',',
  newTask: 'n',
  search: 'f',
  fit: '0',
  zoomActual: '1',
  zoomIn: '+',
  zoomOut: '-',
  undo: 'z',
  redo: 'y',
} as const

export type WorkspaceCommand = keyof typeof workspaceCommands

export function shortcutCommand(event: Pick<KeyboardEvent,
  'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'keyCode'>, mac = isMac): WorkspaceCommand | undefined {
  if (event.isComposing || event.keyCode === 229 || !(event.metaKey || event.ctrlKey) || event.altKey) return
  const key = event.key.toLowerCase()
  if (key === workspaceCommands.zoomIn || key === '=' && !event.shiftKey) return 'zoomIn'
  if (key === workspaceCommands.zoomOut && !event.shiftKey) return 'zoomOut'
  if (event.shiftKey) return key === workspaceCommands.undo ? 'redo' : undefined
  if (!mac && !event.metaKey && key === workspaceCommands.redo) return 'redo'
  switch (key) {
    case workspaceCommands.settings: return 'settings'
    case workspaceCommands.newTask: return 'newTask'
    case workspaceCommands.search:
    case 'k': return 'search'
    case workspaceCommands.fit: return 'fit'
    case workspaceCommands.zoomActual: return 'zoomActual'
    case workspaceCommands.undo: return 'undo'
  }
}

export function isWorkspaceCommand(value: unknown): value is WorkspaceCommand {
  return typeof value === 'string' && Object.hasOwn(workspaceCommands, value)
}
