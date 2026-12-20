import { clampCardHeight, clampCardWidth } from './cardWidths.ts'
import { isMainWorkspaceView } from './workspaceViews.ts'
import type { MainWorkspaceView } from './workspaceViews.ts'

export type Background = 'plain' | 'dots'
export type CardSize = 'compact' | 'roomy'
export type MindAlign = 'top' | 'compact'
export type MindLayout = 'right' | 'two-sided' | 'org-chart'
export type MotionStyle = 'expressive' | 'quiet' | 'reduced'
export type Theme = 'system' | 'light' | 'dark'
export type Locale = 'zh-CN' | 'en'
export type StartupView = MainWorkspaceView | 'last'
export const cardFontSizes = [13, 14, 16, 18] as const
export type CardFontSize = typeof cardFontSizes[number]

export interface Preferences {
  theme: Theme
  locale: Locale
  background: Background
  startupView: StartupView
  motion: MotionStyle
  sidebarPinned: boolean
  cardSize: CardSize
  cardWidth: number | null
  cardHeight: number | null
  cardFontSize: CardFontSize
  showOwner: boolean
  showLevels: boolean
  mindAlign: MindAlign
  mindLayout: MindLayout
  singleKeyShortcuts: boolean
}

export const preferencesKey = 'parallel.preferences'
export const defaultPreferences = {
  theme: 'system',
  locale: 'zh-CN',
  background: 'plain',
  startupView: 'mind',
  motion: 'expressive',
  sidebarPinned: true,
  cardSize: 'compact',
  cardWidth: null,
  cardHeight: null,
  cardFontSize: 14,
  showOwner: true,
  showLevels: true,
  mindAlign: 'top',
  mindLayout: 'right',
  singleKeyShortcuts: true,
} as const satisfies Preferences

type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>

export function readPreferences(storage: PreferenceStorage): Preferences {
  let value: (Partial<Preferences> & { reduceMotion?: boolean }) | null = null
  try { value = JSON.parse(storage.getItem(preferencesKey) ?? 'null') } catch { /* Try legacy settings. */ }
  try {
    const background = value?.background ?? storage.getItem('parallel.canvas.background')
    const startup = value?.startupView
    const width = value?.cardWidth
    const height = value?.cardHeight
    return {
      theme: value?.theme === 'light' || value?.theme === 'dark' ? value.theme : 'system',
      locale: value?.locale === 'en' ? 'en' : 'zh-CN',
      background: background === 'dots' ? 'dots' : 'plain',
      startupView: startup === 'last' || isMainWorkspaceView(startup) ? startup : 'mind',
      motion: value?.motion === 'quiet' || value?.motion === 'reduced' || value?.motion === 'expressive'
        ? value.motion : value?.reduceMotion === true ? 'reduced' : 'expressive',
      sidebarPinned: typeof value?.sidebarPinned === 'boolean' ? value.sidebarPinned : true,
      cardSize: value?.cardSize === 'roomy' ? 'roomy' : 'compact',
      cardWidth: typeof width === 'number' && Number.isFinite(width) ? clampCardWidth(width) : null,
      cardHeight: typeof height === 'number' && Number.isFinite(height) ? clampCardHeight(height) : null,
      cardFontSize: cardFontSizes.find(size => size === value?.cardFontSize) ?? 14,
      showOwner: value?.showOwner !== false,
      showLevels: value?.showLevels !== false,
      mindAlign: value?.mindAlign === 'compact' ? 'compact' : 'top',
      mindLayout: value?.mindLayout === 'two-sided' || value?.mindLayout === 'org-chart' ? value.mindLayout : 'right',
      singleKeyShortcuts: typeof value?.singleKeyShortcuts === 'boolean' ? value.singleKeyShortcuts : true,
    }
  } catch { return { ...defaultPreferences } }
}

export function storePreferences(storage: PreferenceStorage, preferences: Preferences) {
  try { storage.setItem(preferencesKey, JSON.stringify(preferences)) } catch { /* Retain in-memory settings. */ }
}

