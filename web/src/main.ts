import { createApp } from 'vue'
import App from './App.vue'
import './ui-tokens.css'
import './base.css'
import './style.css'
import './mind.css'
import './menu.css'

if (import.meta.env.DEV && new URLSearchParams(location.search).get('window') === 'settings') {
  location.replace('/settings.html')
} else createApp(App).mount('#app')
