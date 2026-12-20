<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import Icon from './Icon.vue'
import { t } from './locale'
import { defaultPreferences } from './preferences'
import { canResetPreferences, settingsSectionGroups, settingsSections } from './settingsSections'
import type { SettingsSection } from './settingsSections'
import type { MotionStyle, Preferences } from './preferences'
import { fetchSystemVersion, OFFICIAL_RELEASES_URL } from './agentCockpit'
import type { SystemVersionInfo } from './agentCockpit'
import { useMediaQuery } from './useMotionPreference'

const ShortcutGuide = defineAsyncComponent(() => import('./ShortcutGuide.vue'))
const WorkspaceCanvasSettings = defineAsyncComponent(() => import('./WorkspaceCanvasSettings.vue'))
const WorkspaceBackupSettings = defineAsyncComponent(() => import('./WorkspaceBackupSettings.vue'))
const WorkspaceSyncSettings = defineAsyncComponent(() => import('./WorkspaceSyncSettings.vue'))
const WorkspaceAgentSettings = defineAsyncComponent(() => import('./WorkspaceAgentSettings.vue'))
const WorkspaceTrash = defineAsyncComponent(() => import('./WorkspaceTrash.vue'))

const props = defineProps<{
  preferences: Preferences
  motion: MotionStyle
  systemReduced: boolean
  closable?: boolean
}>()
const emit = defineEmits<{ change: [patch: Partial<Preferences>]; close: [] }>()

const sections = settingsSections
const groupedSections = settingsSectionGroups.map(group => ({
  ...group,
  items: sections.filter(section => section.group === group.id),
}))
const current = shallowRef<SettingsSection>(sections[0])
const tabList = ref<HTMLElement>()
const sample = ref(0)
const visitedData = ref(false)
const confirmingReset = ref(false)
const versionInfo = shallowRef<SystemVersionInfo>()
const updatePromptVisible = ref(false)
const isNarrow = useMediaQuery('(max-width: 600px)')

const startupOptions = ['mind', 'outline', 'board', 'today', 'last'] as const
const effectiveStartupView = computed(() =>
  startupOptions.includes(props.preferences.startupView as typeof startupOptions[number])
    ? props.preferences.startupView
    : 'mind',
)

const pick = <K extends 'theme' | 'locale' | 'startupView'>(key: K, event: Event) =>
  emit('change', { [key]: (event.target as HTMLSelectElement).value as Preferences[K] })

onMounted(() => {
  void fetchSystemVersion().then(info => { versionInfo.value = info }, () => undefined)
})

function checkForUpdates() {
  updatePromptVisible.value = true
}

function confirmReset() {
  emit('change', defaultPreferences)
  confirmingReset.value = false
}

function cancelReset() {
  if (!confirmingReset.value) return false
  confirmingReset.value = false
  return true
}

function setSingleKeyShortcuts(enabled: boolean) {
  emit('change', { singleKeyShortcuts: enabled })
}

function onLayoutKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && confirmingReset.value) {
    event.preventDefault()
    event.stopPropagation()
    confirmingReset.value = false
  }
}

watch(current, section => {
  confirmingReset.value = false
  if (section.id === 'data') visitedData.value = true
})

function moveTab(event: KeyboardEvent) {
  const index = sections.indexOf(current.value)
  const prevKey = isNarrow.value ? 'ArrowLeft' : 'ArrowUp'
  const nextKey = isNarrow.value ? 'ArrowRight' : 'ArrowDown'
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? sections.length - 1
    : event.key === prevKey || event.key === 'ArrowUp' || event.key === 'ArrowLeft'
      ? (index + sections.length - 1) % sections.length
    : event.key === nextKey || event.key === 'ArrowDown' || event.key === 'ArrowRight'
      ? (index + 1) % sections.length : -1
  if (next < 0) return
  event.preventDefault()
  current.value = sections[next]
  void nextTick(() => tabList.value?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus())
}

defineExpose({ cancelReset })
</script>

<template>
  <div class="settings-layout" :data-motion="motion" @keydown="onLayoutKeydown">
    <aside class="settings-rail">
      <div class="settings-rail-brand">{{ t('设置') }}</div>
      <div ref="tabList" class="settings-tabs" role="tablist" :aria-label="t('设置分类')"
        :aria-orientation="isNarrow ? 'horizontal' : 'vertical'" @keydown="moveTab">
        <div v-for="group in groupedSections" :key="group.id" class="settings-tab-group" role="presentation">
          <div class="settings-tab-group-label" aria-hidden="true">{{ t(group.label) }}</div>
          <button v-for="section in group.items" :id="'settings-tab-' + section.id" :key="section.id" type="button"
            role="tab" :aria-selected="current.id === section.id" :aria-controls="'settings-pane-' + section.id"
            :tabindex="current.id === section.id ? 0 : -1" @click="current = section">
            <span class="settings-tab-icon"><Icon :name="section.icon" :size="15" /></span>
            <span class="settings-tab-label">{{ t(section.label) }}</span>
          </button>
        </div>
      </div>

      <div v-if="canResetPreferences(current.id)" class="settings-rail-footer">
        <button v-if="!confirmingReset" type="button" class="settings-reset" @click="confirmingReset = true">
          {{ t('恢复默认设置') }}
        </button>
        <div v-else class="settings-reset-confirm" role="alert">
          <span>{{ t('恢复全部默认偏好？') }}</span>
          <div class="settings-reset-actions">
            <button type="button" class="button quiet settings-btn-xs" @click="confirmingReset = false">{{ t('取消') }}</button>
            <button type="button" class="button danger settings-btn-xs" @click="confirmReset">{{ t('确认恢复') }}</button>
          </div>
        </div>
      </div>
    </aside>

    <div class="settings-main">
      <header class="settings-pane-head">
        <h2>{{ t(current.label) }}</h2>
        <button v-if="closable" type="button" class="icon-button settings-close-btn"
          :aria-label="t('关闭')" :title="t('关闭') + ' (Esc)'" @click="emit('close')">
          <Icon name="close" :size="17" />
        </button>
      </header>

      <div class="settings-pane-body">
        <section v-if="current.id !== 'data'" :id="'settings-pane-' + current.id" :key="current.id"
          class="settings-pane" role="tabpanel" :aria-labelledby="'settings-tab-' + current.id">
          <template v-if="current.id === 'general'">
            <div class="settings-section-group">
              <h3 class="settings-group-title">{{ t('外观与语言') }}</h3>
              <div class="settings-card">
                <div class="settings-field settings-row">
                  <div class="settings-row-copy">
                    <label for="theme-mode">{{ t('外观主题') }}</label>
                    <p>{{ t('切换浅色、深色或跟随系统外观。') }}</p>
                  </div>
                  <select id="theme-mode" :value="preferences.theme" @change="pick('theme', $event)">
                    <option value="system">{{ t('跟随系统') }}</option>
                    <option value="light">{{ t('浅色') }}</option>
                    <option value="dark">{{ t('深色') }}</option>
                  </select>
                </div>
                <div class="settings-field settings-row">
                  <div class="settings-row-copy">
                    <label for="ui-locale">{{ t('界面语言') }}</label>
                    <p>{{ t('更改界面文字与日期格式。') }}</p>
                  </div>
                  <select id="ui-locale" :value="preferences.locale" @change="pick('locale', $event)">
                    <option value="zh-CN">简体中文</option>
                    <option value="en">English</option>
                  </select>
                </div>
              </div>
            </div>

            <div class="settings-section-group">
              <h3 class="settings-group-title">{{ t('启动与布局') }}</h3>
              <div class="settings-card">
                <div class="settings-field settings-row">
                  <div class="settings-row-copy">
                    <label for="startup-view">{{ t('下次启动打开') }}</label>
                    <p>{{ t('打开应用时默认进入的工作区视图。') }}</p>
                  </div>
                  <select id="startup-view" :value="effectiveStartupView" @change="pick('startupView', $event)">
                    <option value="mind">{{ t('任务导图') }}</option>
                    <option value="outline">{{ t('大纲') }}</option>
                    <option value="board">{{ t('看板') }}</option>
                    <option value="today">{{ t('今日焦点') }}</option>
                    <option value="last">{{ t('恢复上次视图') }}</option>
                  </select>
                </div>
                <label class="settings-field settings-row">
                  <span class="settings-row-copy">
                    <span class="settings-row-title">{{ t('固定侧栏') }}</span>
                    <span class="settings-row-desc">{{ t('宽屏下保持左侧导航栏常驻显示。') }}</span>
                  </span>
                  <input type="checkbox" role="switch" :checked="preferences.sidebarPinned"
                    @change="emit('change', { sidebarPinned: ($event.target as HTMLInputElement).checked })">
                </label>
              </div>
            </div>

            <div class="settings-section-group" data-testid="system-version-section">
              <h3 class="settings-group-title">{{ t('关于 Weave') }}</h3>
              <div class="settings-card">
                <div class="settings-field settings-row">
                  <div class="settings-row-copy">
                    <span class="settings-row-title">{{ t('版本信息') }}</span>
                    <p class="settings-version-line" data-testid="system-version-text">
                      <template v-if="versionInfo">
                        <strong class="settings-version-main">v{{ versionInfo.version }}</strong>
                        <span class="settings-version-meta">
                          {{ ' build ' + versionInfo.build + (versionInfo.fts5Enabled ? ' · FTS5' : '') + ' · Schema v' + versionInfo.schemaVersion }}
                        </span>
                      </template>
                      <template v-else>{{ t('正在读取版本信息…') }}</template>
                    </p>
                  </div>
                  <button type="button" class="button quiet settings-btn" data-testid="check-updates-btn" @click="checkForUpdates">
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
            </div>
          </template>

          <WorkspaceCanvasSettings v-else-if="current.id === 'canvas' || current.id === 'motion'"
            v-model:sample="sample" :section="current.id" :preferences :motion :system-reduced="systemReduced" :t
            @change="emit('change', $event)" />
          <WorkspaceAgentSettings v-else-if="current.id === 'agent'" :t />
          <WorkspaceSyncSettings v-else-if="current.id === 'sync'" :t />
          <WorkspaceTrash v-else-if="current.id === 'trash'" :t />
          <ShortcutGuide v-else :single-key-shortcuts="preferences.singleKeyShortcuts"
            :show-single-key-toggle="true" @toggle-single-key="setSingleKeyShortcuts" />
        </section>
        <WorkspaceBackupSettings v-if="visitedData" :active="current.id === 'data'" :t />
      </div>
    </div>
  </div>
</template>
