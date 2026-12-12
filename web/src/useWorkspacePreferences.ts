import { onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { preferencesKey, readPreferences, storePreferences } from './preferences.ts'
import type { Preferences } from './preferences.ts'

export function useWorkspacePreferences() {
  const preferences = shallowRef(readPreferences(localStorage))
  function sync(event: StorageEvent) {
    if (!event.key || event.key === preferencesKey) preferences.value = readPreferences(localStorage)
  }
  function updatePreferences(patch: Partial<Preferences>) {
    let current = preferences.value
    try {
      if (localStorage.getItem(preferencesKey)) current = readPreferences(localStorage)
    } catch { /* Merge changes into the in-memory settings. */ }
    const next = { ...current, ...patch }
    storePreferences(localStorage, next)
    preferences.value = next
  }
  onMounted(() => window.addEventListener('storage', sync))
  onBeforeUnmount(() => window.removeEventListener('storage', sync))
  return { preferences, updatePreferences }
}
