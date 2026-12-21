<script setup lang="ts">
import { watchEffect } from 'vue'
import WorkspaceSettings from './WorkspaceSettings.vue'
import { t } from './locale'
import { useMotionPreference } from './useMotionPreference'
import { useThemePreference } from './useThemePreference'
import { useWorkspacePreferences } from './useWorkspacePreferences'

const { preferences, updatePreferences } = useWorkspacePreferences()
const { motion, systemReduced } = useMotionPreference(preferences)
useThemePreference(preferences)
watchEffect(() => { document.title = t('Weave · 设置') })
</script>

<template>
  <main class="preferences-window" :aria-label="t('Weave 设置')" :data-motion="motion">
    <WorkspaceSettings :preferences :motion :system-reduced="systemReduced" @change="updatePreferences" />
  </main>
</template>
