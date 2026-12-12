<script setup lang="ts">
import WorkspaceSettings from './WorkspaceSettings.vue'
import { useMotionPreference } from './useMotionPreference'
import { useThemePreference } from './useThemePreference'
import { useWorkspacePreferences } from './useWorkspacePreferences'

const { preferences, updatePreferences } = useWorkspacePreferences()
const { motion, systemReduced } = useMotionPreference(preferences)
useThemePreference(preferences)
</script>

<template>
  <main class="preferences-window" aria-label="Weave 设置">
    <WorkspaceSettings :preferences :motion :system-reduced="systemReduced" @change="updatePreferences" />
  </main>
</template>
