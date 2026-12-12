<script setup lang="ts">
import Icon from './Icon.vue'
import type { Preferences } from './preferences'

defineProps<{ preferences: Preferences; play?: boolean; t: (text: string) => string }>()
</script>

<template>
  <div class="settings-preview" :data-paper="preferences.background" :data-size="preferences.cardSize"
    :style="{ '--sample-width': preferences.cardWidth === null ? undefined : Math.round(preferences.cardWidth * .66) + 'px',
      '--sample-height': preferences.cardHeight === null ? undefined : Math.round(preferences.cardHeight * .78) + 'px',
      '--sample-text': (preferences.cardFontSize - 2) + 'px' }"
    :data-play="play || undefined" aria-hidden="true">
    <span v-if="preferences.showLevels" class="preview-level">{{ t('主主题') }}</span>
    <div class="preview-flow">
      <div class="preview-card preview-parent">
        <div class="preview-state">
          <span class="preview-doing"><Icon name="doing" :size="13" />{{ t('进行中') }}</span>
          <span class="preview-done"><Icon name="done" :size="13" />{{ t('已完成') }}</span>
          <span v-if="preferences.showOwner" class="preview-owner">{{ t('我') }}</span>
        </div>
        <strong>{{ t('整理需求') }}</strong>
      </div>
      <span class="preview-link"></span>
      <div class="preview-card preview-child">
        <div class="preview-state"><span><Icon name="todo" :size="13" />{{ t('待开始') }}</span></div>
        <strong>{{ t('核对方案') }}</strong>
      </div>
    </div>
  </div>
</template>
