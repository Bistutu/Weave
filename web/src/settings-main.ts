import { createApp } from 'vue'
import SettingsWindow from './SettingsWindow.vue'
import { applyLocale } from './locale'
import './api'
import './ui-tokens.css'
import './base.css'
import './settings.css'

let savedEn = false
try {
  const raw = localStorage.getItem('parallel.preferences')
  savedEn = Boolean(raw && JSON.parse(raw)?.locale === 'en')
} catch {}

if (savedEn) {
  void applyLocale('en').finally(() => createApp(SettingsWindow).mount('#app'))
} else {
  createApp(SettingsWindow).mount('#app')
}
