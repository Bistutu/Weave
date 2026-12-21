import { createApp } from 'vue'
import App from './App.vue'
import { applyLocale } from './locale'
import './ui-tokens.css'
import './base.css'
import './style.css'
import './mind.css'
import './menu.css'

if (import.meta.env.DEV && new URLSearchParams(location.search).get('window') === 'settings') {
  location.replace('/settings.html')
} else {
  let savedEn = false
  try {
    const raw = localStorage.getItem('parallel.preferences')
    savedEn = Boolean(raw && JSON.parse(raw)?.locale === 'en')
  } catch {}
  if (savedEn) {
    void applyLocale('en').finally(() => createApp(App).mount('#app'))
  } else {
    createApp(App).mount('#app')
  }
}
