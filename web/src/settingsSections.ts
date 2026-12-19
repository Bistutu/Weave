export const settingsSections = [
  { id: 'general', label: '通用', icon: 'settings', resettable: true },
  { id: 'canvas', label: '画布', icon: 'mind', resettable: true },
  { id: 'motion', label: '动效', icon: 'ready', resettable: true },
  { id: 'data', label: '数据', icon: 'export', resettable: false, keepAlive: true },
  { id: 'sync', label: '同步', icon: 'sync', resettable: false },
  { id: 'trash', label: '回收站', icon: 'trash', resettable: false },
  { id: 'agent', label: 'Agent', icon: 'map', resettable: false },
  { id: 'shortcuts', label: '快捷键', icon: 'keys', resettable: false },
] as const

export type SettingsSection = typeof settingsSections[number]
export type SettingsSectionId = SettingsSection['id']

const sectionMap = new Map<string, SettingsSection>(settingsSections.map(section => [section.id, section]))

export function isSettingsSection(value: unknown): value is SettingsSectionId {
  return typeof value === 'string' && sectionMap.has(value)
}

export function settingsSectionById(id: SettingsSectionId): SettingsSection {
  return sectionMap.get(id)!
}

export function canResetPreferences(id: SettingsSectionId): boolean {
  return settingsSectionById(id).resettable
}
