import { isWorkspaceCommand, shortcutCommand } from './workspaceCommands.ts'
import type { WorkspaceCommand } from './workspaceCommands.ts'
import { isComposing, isEditingTarget } from './shortcuts.ts'
import type { HistoryCommand } from './taskUndo.ts'

export interface WorkspaceKeyHost {
  openDialog: () => Element | null
  modalOpen: () => boolean
  getUndoAction: (command: HistoryCommand) => { kind: string; id?: number } | undefined
  inspectorTaskId: () => number | undefined
  mind: () => {
    inlineOpening?: unknown
    helpOpen?: boolean
    closeHelp: () => void
    fit: () => void
    zoomTo: (value: number) => Promise<unknown>
    zoomBy: (step: number) => Promise<unknown>
  } | undefined
  hasSnapshot: () => boolean
  settingsOpen: () => boolean
  paletteOpen?: () => boolean
  interopOpen?: () => boolean
  quickCaptureOpen?: () => boolean
  cockpitOpen?: () => boolean
  navOpen: () => boolean
  optionsOpen: () => boolean
  projectMenuOpen: () => boolean
  searchActive: () => boolean
  showInspector: () => boolean
  inLeaves: () => boolean
  hasBranch: () => boolean
  hasSelected: () => boolean
  replayTaskChange: (command: HistoryCommand) => void
  openSettings: () => void
  openPalette?: () => void
  openQuickCapture?: () => void
  startFocus?: () => void
  addTask: () => void
  showSearch: () => void
  openHelp: () => void
  closeSettings: () => void
  closePalette?: () => void
  closeInterop?: () => void
  closeQuickCapture?: () => void
  closeCockpit?: () => void
  closeProjectMenu: () => void
  closeNavigation: () => void
  closeOptions: (focus?: boolean) => void
  closeSearch: () => void
  closeInspector: () => void
  toggleTerminalView: () => void
  returnToMap: () => void
  clearSelection: () => void
}

export function runWorkspaceCommand(command: WorkspaceCommand, target: EventTarget | null, host: WorkspaceKeyHost, repeat = false) {
  const modal = host.openDialog()
  const modalOpen = host.modalOpen() || Boolean(modal)
  if (command === 'undo' || command === 'redo') {
    const action = host.getUndoAction(command)
    const imagePreview = action?.kind === 'images' && action.id === host.inspectorTaskId() &&
      modal?.matches('.image-preview:not([aria-busy="true"])')
    if ((modalOpen && !imagePreview) || !action || isEditingTarget(target) || host.mind()?.inlineOpening) return false
    if (!repeat) host.replayTaskChange(command)
    return true
  }
  if (command === 'palette') {
    if (repeat) return true
    if (host.paletteOpen?.()) { host.closePalette?.(); return true }
    if (modalOpen) return true
    host.openPalette?.()
    return true
  }
  if (command === 'quickCapture') {
    if (repeat) return true
    if (host.quickCaptureOpen?.()) { host.closeQuickCapture?.(); return true }
    if (modalOpen) return true
    if (host.hasSnapshot()) host.openQuickCapture?.()
    return true
  }
  if (modalOpen || repeat) return true
  const mind = host.mind()
  if (command === 'settings') host.openSettings()
  else if (command === 'newTask') { if (host.hasSnapshot()) host.addTask() }
  else if (command === 'search') host.showSearch()
  else if (command === 'fit') {
    if (mind) { mind.fit(); if (host.navOpen()) host.closeNavigation(); host.closeOptions() }
  } else {
    if (!mind || isEditingTarget(target)) return false
    if (command === 'zoomActual') void mind.zoomTo(1)
    else void mind.zoomBy(command === 'zoomIn' ? .15 : -.15)
  }
  return true
}

export function handleDesktopCommand(detail: unknown, activeElement: EventTarget | null, host: WorkspaceKeyHost) {
  return isWorkspaceCommand(detail) && runWorkspaceCommand(detail, activeElement, host)
}

export function handleWorkspaceKey(event: KeyboardEvent, host: WorkspaceKeyHost) {
  if (event.defaultPrevented || isComposing(event)) return
  const command = shortcutCommand(event)
  if (command) {
    if (runWorkspaceCommand(command, event.target, host, event.repeat)) event.preventDefault()
    return
  }
  if (host.modalOpen() || host.openDialog()) {
    if (event.key === 'Escape' && (host.paletteOpen?.() || host.interopOpen?.() || host.quickCaptureOpen?.() || host.cockpitOpen?.() || host.settingsOpen() || host.mind()?.helpOpen) && !host.openDialog()) {
      event.preventDefault()
      if (host.paletteOpen?.()) host.closePalette?.()
      else if (host.interopOpen?.()) host.closeInterop?.()
      else if (host.quickCaptureOpen?.()) host.closeQuickCapture?.()
      else if (host.cockpitOpen?.()) host.closeCockpit?.()
      else host.settingsOpen() ? host.closeSettings() : host.mind()?.closeHelp()
    }
    return
  }
  const key = event.key
  if (event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && key.toLowerCase() === 'f' && host.hasSelected() && !isEditingTarget(event.target)) {
    event.preventDefault()
    host.startFocus?.()
    return
  }
  if ((key === '?' || key === 'F1') && host.mind() && !isEditingTarget(event.target)) {
    event.preventDefault()
    host.openHelp()
  }
  if (key === 'Escape') {
    if (host.projectMenuOpen()) host.closeProjectMenu()
    else if (host.navOpen()) host.closeNavigation()
    else if (host.optionsOpen()) host.closeOptions(true)
    else if (host.searchActive()) host.closeSearch()
    else if (host.showInspector()) host.closeInspector()
    else if (host.inLeaves()) host.toggleTerminalView()
    else if (host.hasBranch()) host.returnToMap()
    else if (host.hasSelected()) host.clearSelection()
  }
}
