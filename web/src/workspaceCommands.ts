import { isComposing, isMac } from './shortcuts.ts'

export const workspaceCommands = {
  settings: ',', newTask: 'n', quickCapture: 'N', search: 'f', palette: 'k', toggleSidebar: '\\', fit: '0', zoomActual: '1', zoomIn: '+', zoomOut: '-', undo: 'z', redo: 'y',
} as const

export type WorkspaceCommand = keyof typeof workspaceCommands

const directCommands = new Map<string, WorkspaceCommand>()
for (const [cmd, key] of Object.entries(workspaceCommands) as [WorkspaceCommand, string][]) {
  if (cmd !== 'zoomIn' && cmd !== 'zoomOut' && cmd !== 'redo' && cmd !== 'quickCapture') directCommands.set(key, cmd)
}

export function shortcutCommand(event: Pick<KeyboardEvent,
  'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'keyCode'> & { code?: string }, mac = isMac): WorkspaceCommand | undefined {
  const primary = mac ? (event.metaKey && !event.ctrlKey) : (event.metaKey || event.ctrlKey)
  if (isComposing(event) || !primary || event.altKey) return
  const key = event.key.toLowerCase()
  if (key === '+' || key === '=' && !event.shiftKey) return 'zoomIn'
  if (key === '-' && !event.shiftKey) return 'zoomOut'
  if (event.shiftKey) return key === 'z' ? 'redo' : key === 'n' ? 'quickCapture' : undefined
  if (!mac && !event.metaKey && key === 'y') return 'redo'
  return directCommands.get(key) ?? (event.code === 'Backslash' ? 'toggleSidebar' : event.code === 'Comma' ? 'settings' : undefined)
}

export function isWorkspaceCommand(value: unknown): value is WorkspaceCommand {
  return typeof value === 'string' && Object.hasOwn(workspaceCommands, value)
}
