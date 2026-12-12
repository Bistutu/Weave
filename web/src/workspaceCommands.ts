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

const directCommands: Record<string, WorkspaceCommand> = {
  ',': 'settings', n: 'newTask', f: 'search', k: 'search', '0': 'fit', '1': 'zoomActual', z: 'undo',
}

export function shortcutCommand(event: Pick<KeyboardEvent,
  'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'keyCode'>, mac = isMac): WorkspaceCommand | undefined {
  if (event.isComposing || event.keyCode === 229 || !(event.metaKey || event.ctrlKey) || event.altKey) return
  const key = event.key.toLowerCase()
  if (key === workspaceCommands.zoomIn || key === '=' && !event.shiftKey) return 'zoomIn'
  if (key === workspaceCommands.zoomOut && !event.shiftKey) return 'zoomOut'
  if (event.shiftKey) return key === workspaceCommands.undo ? 'redo' : undefined
  if (!mac && !event.metaKey && key === workspaceCommands.redo) return 'redo'
  return Object.hasOwn(directCommands, key) ? directCommands[key] : undefined
}

export function isWorkspaceCommand(value: unknown): value is WorkspaceCommand {
  return typeof value === 'string' && Object.hasOwn(workspaceCommands, value)
}
