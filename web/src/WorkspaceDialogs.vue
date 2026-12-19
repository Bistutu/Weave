<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import type { WorkspaceController } from './workspaceController'

const WorkspaceSettingsDialog = defineAsyncComponent(() => import('./WorkspaceSettingsDialog.vue'))
const CommandPalette = defineAsyncComponent(() => import('./CommandPalette.vue'))
const TaskEditor = defineAsyncComponent(() => import('./TaskEditor.vue'))
const ProjectEditor = defineAsyncComponent(() => import('./ProjectEditor.vue'))
const ProjectMenu = defineAsyncComponent(() => import('./ProjectMenu.vue'))

const { ctrl } = defineProps<{ ctrl: WorkspaceController }>()
const a = ctrl.app
</script>

<template>
  <WorkspaceSettingsDialog v-if="a.settingsOpen.value" :preferences="a.preferences.value"
    :motion="a.motion.value" :system-reduced="a.systemReduced.value"
    @close="ctrl.closeSettings" @change="a.updatePreferences" />
  <CommandPalette v-else-if="a.paletteOpen.value" :projects="a.projects.value" :tasks="a.allTasks.value"
    :project-counts="a.counts.value.projects" :current-view="a.state.view"
    :theme="a.preferences.value.theme" :mind-align="a.preferences.value.mindAlign"
    @close="ctrl.closePalette"
    @switch-view="view => ctrl.switchView(view)"
    @jump-to-project="id => ctrl.navigateScope('all', id)"
    @jump-to-task="id => ctrl.jumpToTask(id)"
    @create-task="ctrl.addTask()"
    @create-project="ctrl.editProject()"
    @cycle-theme="ctrl.cycleTheme()"
    @toggle-mind-align="ctrl.toggleMindAlign()"
    @open-settings="ctrl.openSettings()"
    @create-snapshot="ctrl.createLocalSnapshot()" />
  <TaskEditor v-else-if="a.editor.value?.type === 'task'" :task="a.editor.value.task"
    :destination="a.editor.value.destination" :draft-slot="a.editor.value.draft"
    :default-status="a.editor.value.status" :projects="a.projects.value" :tasks="a.allTasks.value"
    :create="ctrl.saveNewTasks" :update="ctrl.saveTaskDetails" :refresh="a.refresh"
    :remove-task="ctrl.removeTask"
    @close="ctrl.closeEditor" @saved="ctrl.savedTask" />
  <ProjectEditor v-else-if="a.editor.value?.type === 'project'" :project="a.editor.value.project"
    :start-deleting="a.editor.value.remove" :task-count="ctrl.projectTaskCount()"
    :refresh="a.refresh" :adopt-snapshot="a.adoptSnapshot"
    @saved="ctrl.savedProject" @close="ctrl.closeEditor" />
  <ProjectMenu v-if="a.projectMenu.value" :menu="a.projectMenu.value" :projects="a.projects.value"
    @close="a.projectMenu.value = undefined" @edit="ctrl.editProject"
    @add="ctrl.addProjectTask" @move="(id, down) => ctrl.moveProject(id, undefined, down)"
    @archive="ctrl.archiveProject" />
</template>
