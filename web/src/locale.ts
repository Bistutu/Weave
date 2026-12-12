import type { Locale } from './preferences.ts'

export const localeLabels: Record<Locale, string> = {
  'zh-CN': '简体中文',
  en: 'English',
}

export async function loadLocaleMessages(locale: Locale): Promise<Record<string, string> | undefined> {
  if (locale === 'en') return (await import('./localeEn.ts')).enMessages
}

export function translate(text: string, dictionary?: Record<string, string>) {
  return dictionary?.[text] ?? text
}
