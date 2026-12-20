<script setup lang="ts">
import Icon from './Icon.vue'
import SettingsPreview from './SettingsPreview.vue'
import { cardFontSizes } from './preferences'
import type { CardFontSize, MindLayout, MotionStyle, Preferences } from './preferences'

defineProps<{
  section: 'canvas' | 'motion'
  preferences: Preferences
  motion: MotionStyle
  systemReduced: boolean
  t: (text: string) => string
}>()
const emit = defineEmits<{ change: [patch: Partial<Preferences>] }>()
const sample = defineModel<number>('sample', { required: true })

function setMotion(event: Event) {
  sample.value = 0
  emit('change', { motion: (event.target as HTMLSelectElement).value as MotionStyle })
}
</script>

<template>
  <template v-if="section === 'canvas'">
    <SettingsPreview class="settings-preview-top" :preferences :t />

    <div class="settings-section-group">
      <h3 class="settings-group-title">{{ t('画布与布局') }}</h3>
      <div class="settings-card">
        <div class="settings-field settings-row">
          <div class="settings-row-copy">
            <label for="canvas-paper">{{ t('画布背景') }}</label>
            <p>{{ t('选择纯色背景或辅助对齐的点阵网格。') }}</p>
          </div>
          <select id="canvas-paper" :value="preferences.background"
            @change="emit('change', { background: ($event.target as HTMLSelectElement).value === 'dots' ? 'dots' : 'plain' })">
            <option value="plain">{{ t('纯色') }}</option>
            <option value="dots">{{ t('点阵') }}</option>
          </select>
        </div>
        <div class="settings-field settings-row">
          <div class="settings-row-copy">
            <label for="mind-layout">{{ t('导图结构') }}</label>
            <p>{{ t('调整任务分支在画布上的展开方向。') }}</p>
          </div>
          <select id="mind-layout" :value="preferences.mindLayout"
            @change="emit('change', { mindLayout: ($event.target as HTMLSelectElement).value as MindLayout })">
            <option value="right">{{ t('逻辑图（向右）') }}</option>
            <option value="two-sided">{{ t('双向导图') }}</option>
            <option value="org-chart">{{ t('组织架构图') }}</option>
          </select>
        </div>
        <div class="settings-field settings-row">
          <div class="settings-row-copy">
            <label for="mind-align">{{ t('导图对齐') }}</label>
            <p>{{ t('顶对齐适合阅读清单，紧凑居中可减少纵向空白。') }}</p>
          </div>
          <select id="mind-align" :value="preferences.mindAlign"
            @change="emit('change', { mindAlign: ($event.target as HTMLSelectElement).value === 'compact' ? 'compact' : 'top' })">
            <option value="top">{{ t('顶对齐') }}</option>
            <option value="compact">{{ t('紧凑居中') }}</option>
          </select>
        </div>
      </div>
    </div>

    <div class="settings-section-group">
      <h3 class="settings-group-title">{{ t('卡片与信息') }}</h3>
      <div class="settings-card">
        <div class="settings-field settings-row">
          <div class="settings-row-copy">
            <label for="card-size">{{ t('卡片宽度') }}</label>
            <p>{{ t('控制导图卡片的默认宽度，也可在画布直接拖动调整。') }}</p>
          </div>
          <div class="settings-row-control">
            <button v-if="preferences.cardWidth !== null" type="button" class="text-button settings-inline-reset"
              @click="emit('change', { cardWidth: null })">{{ t('重置') }}</button>
            <select id="card-size" :value="preferences.cardWidth ?? preferences.cardSize"
              @change="emit('change', { cardSize: ($event.target as HTMLSelectElement).value === 'roomy' ? 'roomy' : 'compact', cardWidth: null })">
              <option value="compact">{{ t('紧凑') }}</option>
              <option value="roomy">{{ t('宽松') }}</option>
              <option v-if="preferences.cardWidth !== null" :value="preferences.cardWidth" disabled>{{ t('自定') }} · {{ preferences.cardWidth }} px</option>
            </select>
          </div>
        </div>
        <div class="settings-field settings-row">
          <div class="settings-row-copy">
            <label for="card-height">{{ t('卡片高度') }}</label>
            <p>{{ t('设定卡片最小高度，留出更充裕的阅读空间。') }}</p>
          </div>
          <div class="settings-row-control">
            <button v-if="preferences.cardHeight !== null && preferences.cardHeight !== 56 && preferences.cardHeight !== 74"
              type="button" class="text-button settings-inline-reset"
              @click="emit('change', { cardHeight: null })">{{ t('重置') }}</button>
            <select id="card-height" :value="preferences.cardHeight === null ? 'auto' : String(preferences.cardHeight)"
              @change="emit('change', { cardHeight: ($event.target as HTMLSelectElement).value === 'auto' ? null : Number(($event.target as HTMLSelectElement).value) })">
              <option value="56">{{ t('紧凑') }}</option>
              <option value="auto">{{ t('默认') }}</option>
              <option value="74">{{ t('宽松') }}</option>
              <option v-if="preferences.cardHeight !== null && preferences.cardHeight !== 56 && preferences.cardHeight !== 74"
                :value="String(preferences.cardHeight)" disabled>{{ t('自定') }} · {{ preferences.cardHeight }} px</option>
            </select>
          </div>
        </div>
        <div class="settings-field settings-row">
          <div class="settings-row-copy">
            <label for="card-font-size">{{ t('卡片字号') }}</label>
            <p>{{ t('同步应用于任务导图与看板卡片标题。') }}</p>
          </div>
          <select id="card-font-size" :value="preferences.cardFontSize"
            @change="emit('change', { cardFontSize: Number(($event.target as HTMLSelectElement).value) as CardFontSize })">
            <option v-for="size in cardFontSizes" :key="size" :value="size">{{ size }} px</option>
          </select>
        </div>
        <label class="settings-field settings-row">
          <span class="settings-row-copy">
            <span class="settings-row-title">{{ t('显示负责人') }}</span>
            <span class="settings-row-desc">{{ t('在导图卡片上展示已指派的负责人名称。') }}</span>
          </span>
          <input type="checkbox" role="switch" :checked="preferences.showOwner"
            @change="emit('change', { showOwner: ($event.target as HTMLInputElement).checked })">
        </label>
        <label class="settings-field settings-row">
          <span class="settings-row-copy">
            <span class="settings-row-title">{{ t('显示层级标题') }}</span>
            <span class="settings-row-desc">{{ t('在画布顶部显示主主题与子主题层级标签。') }}</span>
          </span>
          <input type="checkbox" role="switch" :checked="preferences.showLevels"
            @change="emit('change', { showLevels: ($event.target as HTMLInputElement).checked })">
        </label>
      </div>
    </div>
  </template>

  <template v-else>
    <div class="settings-section-group">
      <div class="settings-card">
        <div class="settings-field settings-row">
          <div class="settings-row-copy">
            <label for="motion-style">{{ t('动效风格') }}</label>
            <p>{{ t('控制弹窗、分支展开与状态切换的过渡节奏。') }}</p>
          </div>
          <select id="motion-style" :value="preferences.motion" @change="setMotion">
            <option value="expressive">{{ t('细腻') }}</option>
            <option value="quiet">{{ t('简洁') }}</option>
            <option value="reduced">{{ t('减少动效') }}</option>
          </select>
        </div>
      </div>
      <p v-if="systemReduced" class="settings-note">{{ t('当前跟随系统的「减少动态效果」。') }}</p>
    </div>

    <div class="settings-section-group">
      <div class="settings-preview-header">
        <h3 class="settings-group-title">{{ t('动效预览') }}</h3>
        <button type="button" class="settings-play" @click="sample++">
          <Icon name="play" :size="13" />{{ t(motion === 'reduced' ? '查看示例结果' : '播放动效预览') }}
        </button>
      </div>
      <SettingsPreview :key="sample" :preferences :play="sample > 0" :t />
    </div>
  </template>
</template>
