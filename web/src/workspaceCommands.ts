import { isComposing, isMac } from './shortcuts.ts'

export const workspaceCommands = {
  settings: ',', newTask: 'n', search: 'f', fit: '0', zoomActual: '1', zoomIn: '+', zoomOut: '-', undo: 'z', redo: 'y',
} as const

export type WorkspaceCommand = keyof typeof workspaceCommands

const directCommands = new Map<string, WorkspaceCommand>([['k', 'search']])
for (const [cmd, key] of Object.entries(workspaceCommands) as [WorkspaceCommand, string][]) {
  if (cmd !== 'zoomIn' && cmd !== 'zoomOut' && cmd !== 'redo') directCommands.set(key, cmd)
}

export function shortcutCommand(event: Pick<KeyboardEvent,
  'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'keyCode'>, mac = isMac): WorkspaceCommand | undefined {
  if (isComposing(event) || !(event.metaKey || event.ctrlKey) || event.altKey) return
  const key = event.key.toLowerCase()
  if (key === '+' || key === '=' && !event.shiftKey) return 'zoomIn'
  if (key === '-' && !event.shiftKey) return 'zoomOut'
  if (event.shiftKey) return key === 'z' ? 'redo' : undefined
  if (!mac && !event.metaKey && key === 'y') return 'redo'
  return directCommands.get(key)
}

export function isWorkspaceCommand(value: unknown): value is WorkspaceCommand {
  return typeof value === 'string' && Object.hasOwn(workspaceCommands, value)
}
