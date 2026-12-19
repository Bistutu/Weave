<script setup lang="ts">
import { defineAsyncComponent, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import Icon from './Icon.vue'
import { t } from './locale'
import { defaultPreferences } from './preferences'
import { canResetPreferences, settingsSections } from './settingsSections'
import type { SettingsSection } from './settingsSections'
import type { MotionStyle, Preferences } from './preferences'
import { fetchSystemVersion, formatSystemVersionSummary, OFFICIAL_RELEASES_URL } from './agentCockpit'
import type { SystemVersionInfo } from './agentCockpit'

const ShortcutGuide = defineAsyncComponent(() => import('./ShortcutGuide.vue'))
const WorkspaceCanvasSettings = defineAsyncComponent(() => import('./WorkspaceCanvasSettings.vue'))
const WorkspaceBackupSettings = defineAsyncComponent(() => import('./WorkspaceBackupSettings.vue'))
const WorkspaceSyncSettings = defineAsyncComponent(() => import('./WorkspaceSyncSettings.vue'))
const WorkspaceAgentSettings = defineAsyncComponent(() => import('./WorkspaceAgentSettings.vue'))
const WorkspaceTrash = defineAsyncComponent(() => import('./WorkspaceTrash.vue'))

const props = defineProps<{ preferences: Preferences; motion: MotionStyle; systemReduced: boolean }>()
const emit = defineEmits<{ change: [patch: Partial<Preferences>] }>()

const sections = settingsSections
const current = shallowRef<SettingsSection>(sections[0])
const tabList = ref<HTMLElement>()
const sample = ref(0)
const visitedData = ref(false)
const versionInfo = shallowRef<SystemVersionInfo>()
const updatePromptVisible = ref(false)
const pick = <K extends 'theme' | 'locale' | 'startupView'>(key: K, event: Event) =>
  emit('change', { [key]: (event.target as HTMLSelectElement).value as Preferences[K] })

onMounted(() => {
  void fetchSystemVersion().then(info => { versionInfo.value = info }, () => undefined)
})

function checkForUpdates() {
  updatePromptVisible.value = true
}

watch(current, section => { if (section.id === 'data') visitedData.value = true })

function moveTab(event: KeyboardEvent) {
  const index = sections.indexOf(current.value)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? sections.length-1
    : event.key === 'ArrowUp' ? (index+sections.length-1)%sections.length
    : event.key === 'ArrowDown' ? (index+1)%sections.length : -1
  if (next < 0) return
  event.preventDefault()
  current.value = sections[next]
  void nextTick(() => tabList.value?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus())
}
</script>

<template>
  <div class="settings-layout" :data-motion="motion">
    <div class="settings-rail">
      <div ref="tabList" class="settings-tabs" role="tablist" :aria-label="t('设置分类')" aria-orientation="vertical" @keydown="moveTab">
        <button v-for="section in sections" :id="'settings-tab-'+section.id" :key="section.id" type="button"
          role="tab" :aria-selected="current.id === section.id" :aria-controls="'settings-pane-'+section.id"
          :tabindex="current.id === section.id ? 0 : -1" @click="current = section">
          <span class="settings-tab-icon"><Icon :name="section.icon" :size="16" /></span>
          {{ t(section.label) }}
        </button>
      </div>
      <button v-if="canResetPreferences(current.id)" type="button" class="settings-reset" @click="emit('change', defaultPreferences)">{{ t('恢复默认设置') }}</button>
    </div>

    <div class="settings-main">
      <Transition name="settings-pane" @before-leave="el => el.setAttribute('aria-hidden', 'true')">
        <section v-if="current.id !== 'data'" :id="'settings-pane-'+current.id" :key="current.id" class="settings-pane" role="tabpanel"
          :aria-labelledby="'settings-tab-'+current.id">
          <h2>{{ t(current.label) }}</h2>
          <template v-if="current.id === 'general'">
            <div class="settings-field">
              <label for="theme-mode">{{ t('外观主题') }}</label>
              <select id="theme-mode" :value="preferences.theme" @change="pick('theme', $event)">
                <option value="system">{{ t('跟随系统') }}</option>
                <option value="light">{{ t('浅色') }}</option>
                <option value="dark">{{ t('深色') }}</option>
              </select>
            </div>
            <div class="settings-field">
              <label for="ui-locale">{{ t('界面语言') }}</label>
              <select id="ui-locale" :value="preferences.locale" @change="pick('locale', $event)">
                <option value="zh-CN">简体中文</option>
                <option value="en">English</option>
              </select>
            </div>
            <div class="settings-field">
              <label for="startup-view">{{ t('下次启动打开') }}</label>
              <select id="startup-view" :value="preferences.startupView" @change="pick('startupView', $event)">
                <option value="mind">{{ t('任务导图') }}</option>
                <option value="map">{{ t('依赖图') }}</option>
                <option value="board">{{ t('看板') }}</option>
                <option value="last">{{ t('恢复上次视图') }}</option>
              </select>
            </div>
            <label class="settings-field">
              <span>{{ t('固定侧栏') }}</span>
              <input type="checkbox" role="switch" :checked="preferences.sidebarPinned"
                @change="emit('change', { sidebarPinned: ($event.target as HTMLInputElement).checked })">
            </label>
            <div class="settings-version-block" data-testid="system-version-section">
              <div class="settings-field settings-data-row">
                <div>
                  <h3>{{ t('版本信息') }}</h3>
                  <p data-testid="system-version-text">{{ versionInfo ? formatSystemVersionSummary(versionInfo) : t('正在读取版本信息…') }}</p>
                </div>
                <button type="button" class="settings-data-button" data-testid="check-updates-btn" @click="checkForUpdates">
                  {{ t('检查更新') }}
                </button>
              </div>
              <div v-if="updatePromptVisible" class="settings-update-manual" data-testid="manual-update-panel" role="status">
                <span>{{ t('Weave 绝不在后台自动联网检查更新。可手动前往官方 Releases 页面核对最新版本。') }}</span>
                <a :href="OFFICIAL_RELEASES_URL" target="_blank" rel="noopener noreferrer" class="settings-update-link">
                  {{ t('打开 GitHub Releases') }}
                  <Icon name="external" :size="12" />
                </a>
              </div>
            </div>
          </template>
          <WorkspaceCanvasSettings v-else-if="current.id === 'canvas' || current.id === 'motion'"
            v-model:sample="sample" :section="current.id" :preferences :motion :system-reduced="systemReduced" :t
            @change="emit('change', $event)" />
          <WorkspaceAgentSettings v-else-if="current.id === 'agent'" :t />
          <WorkspaceSyncSettings v-else-if="current.id === 'sync'" :t />
          <WorkspaceTrash v-else-if="current.id === 'trash'" :t />
          <ShortcutGuide v-else />
        </section>
      </Transition>
      <WorkspaceBackupSettings v-if="visitedData" :active="current.id === 'data'" :t />
    </div>
  </div>
</template>
