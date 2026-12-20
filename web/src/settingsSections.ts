export type SettingsGroupId = 'preferences' | 'workspace' | 'integrations'

export const settingsSectionGroups: readonly { id: SettingsGroupId; label: string }[] = [
  { id: 'preferences', label: '偏好设置' },
  { id: 'workspace', label: '数据与同步' },
  { id: 'integrations', label: '集成与帮助' },
]

export const settingsSections = [
  { id: 'general', label: '通用', icon: 'settings', group: 'preferences', resettable: true },
  { id: 'canvas', label: '画布', icon: 'mind', group: 'preferences', resettable: true },
  { id: 'motion', label: '动效', icon: 'sliders', group: 'preferences', resettable: true },
  { id: 'data', label: '数据', icon: 'database', group: 'workspace', resettable: false, keepAlive: true },
  { id: 'sync', label: '同步', icon: 'sync', group: 'workspace', resettable: false },
  { id: 'trash', label: '回收站', icon: 'trash', group: 'workspace', resettable: false },
  { id: 'agent', label: 'Agent', icon: 'bot', group: 'integrations', resettable: false },
  { id: 'shortcuts', label: '快捷键', icon: 'keys', group: 'integrations', resettable: false },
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
