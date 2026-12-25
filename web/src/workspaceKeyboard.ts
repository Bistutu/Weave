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
  shortcutsOpen?: () => boolean
  paletteOpen?: () => boolean
  interopOpen?: () => boolean
  quickCaptureOpen?: () => boolean
  cockpitOpen?: () => boolean
  singleKeyShortcuts?: () => boolean
  navOpen: () => boolean
  optionsOpen: () => boolean
  projectMenuOpen: () => boolean
  searchHasFocus?: () => boolean
  searchActive: () => boolean
  showInspector: () => boolean
  hasBranch: () => boolean
  hasSelected: () => boolean
  replayTaskChange: (command: HistoryCommand) => void
  openSettings: () => void
  openPalette?: () => void
  openQuickCapture?: () => void
  toggleSidebar?: () => void
  switchView?: (view: 'mind' | 'outline' | 'board' | 'timeline' | 'today') => void
  startFocus?: () => void
  addTask: () => void
  showSearch: () => void
  openHelp: () => void
  closeSettings: () => void
  closeShortcuts?: () => void
  closePalette?: () => void
  closeInterop?: () => void
  closeQuickCapture?: () => void
  closeCockpit?: () => void
  closeProjectMenu: () => void
  closeNavigation: () => void
  closeOptions: (focus?: boolean) => void
  closeSearch: () => void
  closeInspector: () => void
  returnToMap: () => void
  clearSelection: () => void
}

const isHelpKey = (event: KeyboardEvent) =>
  event.key === '?' || event.key === '？' || event.key === 'F1' || (event.shiftKey && event.code === 'Slash')

const viewByDigit: Record<string, 'mind' | 'outline' | 'board' | 'timeline' | 'today'> = {
  Digit1: 'mind',
  Digit2: 'outline',
  Digit3: 'board',
  Digit4: 'timeline',
  Digit5: 'today',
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
  if (command === 'settings') {
    if (repeat) return true
    if (host.settingsOpen()) { host.closeSettings(); return true }
    if (modalOpen) return true
    host.openSettings()
    return true
  }
  if (modalOpen || repeat) return true
  const mind = host.mind()
  if (command === 'toggleSidebar') host.toggleSidebar?.()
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
  const helpActive = Boolean(host.shortcutsOpen?.() || host.mind()?.helpOpen)
  if (host.modalOpen() || host.openDialog()) {
    if (isHelpKey(event) && helpActive && !event.metaKey && !event.ctrlKey && !event.altKey && !isEditingTarget(event.target)) {
      event.preventDefault()
      if (!event.repeat) {
        if (host.shortcutsOpen?.()) host.closeShortcuts?.()
        else host.mind()?.closeHelp()
      }
      return
    }
    if (event.key === 'Escape' && (host.paletteOpen?.() || host.interopOpen?.() || host.quickCaptureOpen?.() || host.cockpitOpen?.() || host.settingsOpen() || helpActive) && !host.openDialog()) {
      event.preventDefault()
      if (host.paletteOpen?.()) host.closePalette?.()
      else if (host.interopOpen?.()) host.closeInterop?.()
      else if (host.quickCaptureOpen?.()) host.closeQuickCapture?.()
      else if (host.cockpitOpen?.()) host.closeCockpit?.()
      else if (host.settingsOpen()) host.closeSettings()
      else if (host.shortcutsOpen?.()) host.closeShortcuts?.()
      else host.mind()?.closeHelp()
    }
    return
  }
  const key = event.key
  if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && !isEditingTarget(event.target)) {
    const nextView = viewByDigit[event.code] ?? (key >= '1' && key <= '5' ? viewByDigit['Digit' + key] : undefined)
    if (nextView && host.switchView) {
      event.preventDefault()
      if (!event.repeat) host.switchView(nextView)
      return
    }
  }
  if (event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && key.toLowerCase() === 'f' && host.hasSelected() && !isEditingTarget(event.target)) {
    event.preventDefault()
    if (!event.repeat) host.startFocus?.()
    return
  }
  if (isHelpKey(event) && !event.metaKey && !event.ctrlKey && !event.altKey && !isEditingTarget(event.target)) {
    event.preventDefault()
    if (!event.repeat) host.openHelp()
    return
  }
  if (key === 'Escape') {
    if (host.projectMenuOpen()) host.closeProjectMenu()
    else if (host.navOpen()) host.closeNavigation()
    else if (host.optionsOpen()) host.closeOptions(true)
    else if (host.searchHasFocus?.()) host.closeSearch()
    else if (host.showInspector()) host.closeInspector()
    else if (host.searchActive()) host.closeSearch()
    else if (host.hasBranch()) host.returnToMap()
    else if (host.hasSelected()) host.clearSelection()
  }
}
