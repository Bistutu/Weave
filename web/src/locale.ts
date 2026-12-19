import { shallowRef } from 'vue'
import type { Locale } from './preferences.ts'
import { setActiveMessages, translate } from './localeText.ts'

export { translate }

export const localeLabels: Record<Locale, string> = {
  'zh-CN': '简体中文',
  en: 'English',
}

export const currentLocale = shallowRef<Locale>('zh-CN')
const messages = shallowRef<Record<string, string>>()

export async function loadLocaleMessages(locale: Locale): Promise<Record<string, string> | undefined> {
  if (locale === 'en') return (await import('./localeEn.ts')).enMessages
}

export async function applyLocale(locale: Locale) {
  currentLocale.value = locale
  try {
    const webkit = (globalThis as { webkit?: { messageHandlers?: { weaveLocale?: { postMessage?: (value: string) => void } } } }).webkit
    webkit?.messageHandlers?.weaveLocale?.postMessage?.(locale)
  } catch { /* Non-macOS host. */ }
  const next = await loadLocaleMessages(locale)
  if (currentLocale.value !== locale) return
  setActiveMessages(next)
  messages.value = next
}

export function t(text: string, vars?: Record<string, string | number>) {
  return translate(text, messages.value, vars)
}
