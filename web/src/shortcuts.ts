export const isMac = /Mac/.test(globalThis.navigator?.platform ?? '')

const macKeys: Record<string, string> = {
  CmdOrCtrl: '⌘', Ctrl: '⌃', Shift: '⇧', Alt: '⌥', Enter: '↩', Tab: '⇥', Escape: '⎋',
}
const otherKeys: Record<string, string> = { CmdOrCtrl: 'Ctrl', Escape: 'Esc' }
const macNames: Record<string, string> = { CmdOrCtrl: 'Command', Ctrl: 'Control', Alt: 'Option', Enter: 'Return' }

export function shortcutText(keys: string[], mac = isMac) {
  const labels = mac ? macKeys : otherKeys
  const names = mac ? macNames : otherKeys
  return {
    label: keys.map(key => labels[key] ?? key).join(mac ? ' ' : ' + '),
    name: keys.map(key => names[key] ?? key).join(' + '),
  }
}

export const shortcutLabel = (...keys: string[]) => shortcutText(keys).label
export const shortcutName = (...keys: string[]) => shortcutText(keys).name
export const modShiftKeys = (key: string, mac = isMac) => mac ? ['Shift', 'CmdOrCtrl', key] : ['CmdOrCtrl', 'Shift', key]

export function isEditingTarget(target: EventTarget | null) {
  return target instanceof Element && target.closest('input,textarea,select,[contenteditable]') !== null
}

export const isComposing = (e: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>) => e.isComposing || e.keyCode === 229

export function isSaveShortcut(event: Pick<KeyboardEvent,
  'key' | 'keyCode' | 'isComposing' | 'repeat' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>) {
  return event.key === 'Enter' && !isComposing(event) && !event.repeat &&
    (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey
}
