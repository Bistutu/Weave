import { computed, watch } from 'vue'
import type { Ref } from 'vue'
import type { Preferences } from './preferences.ts'
import { useMediaQuery } from './useMotionPreference.ts'
import { applyLocale } from './locale.ts'

export function useThemePreference(preferences: Ref<Preferences>) {
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)')
  const theme = computed<'light' | 'dark'>(() =>
    preferences.value.theme === 'system' ? (systemDark.value ? 'dark' : 'light') : preferences.value.theme,
  )
  watch(theme, mode => {
    document.documentElement.dataset.theme = mode
  }, { immediate: true })
  watch(() => preferences.value.locale, lang => {
    document.documentElement.lang = lang
    void applyLocale(lang)
  }, { immediate: true })
  return { theme, systemDark }
}
