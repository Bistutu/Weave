<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import type { WorkspaceController } from './workspaceController'

const WorkspaceSettingsDialog = defineAsyncComponent(() => import('./WorkspaceSettingsDialog.vue'))
const CommandPalette = defineAsyncComponent(() => import('./CommandPalette.vue'))
const TaskEditor = defineAsyncComponent(() => import('./TaskEditor.vue'))
const ProjectEditor = defineAsyncComponent(() => import('./ProjectEditor.vue'))
const ProjectMenu = defineAsyncComponent(() => import('./ProjectMenu.vue'))
const WorkspaceInteropDialog = defineAsyncComponent(() => import('./WorkspaceInteropDialog.vue'))
const QuickCaptureDialog = defineAsyncComponent(() => import('./QuickCaptureDialog.vue'))
const AgentCockpitDrawer = defineAsyncComponent(() => import('./AgentCockpitDrawer.vue'))

const { ctrl } = defineProps<{ ctrl: WorkspaceController }>()
const a = ctrl.app
</script>

<template>
  <WorkspaceSettingsDialog v-if="a.settingsOpen.value" :preferences="a.preferences.value"
    :motion="a.motion.value" :system-reduced="a.systemReduced.value"
    @close="ctrl.closeSettings" @change="a.updatePreferences" />
  <CommandPalette v-else-if="a.paletteOpen.value" :projects="a.projects.value" :tasks="a.allTasks.value"
    :task-index="a.index.value"
    :project-counts="a.counts.value.projects" :current-view="a.state.view"
    :theme="a.preferences.value.theme" :mind-align="a.preferences.value.mindAlign"
    :mind-layout="a.preferences.value.mindLayout"
    :has-selected-task="Boolean(a.selected.value)"
    @close="ctrl.closePalette"
    @switch-view="view => ctrl.switchView(view)"
    @toggle-sidebar="ctrl.run('runToggleNavigation')"
    @jump-to-project="id => ctrl.navigateScope('all', id)"
    @jump-to-task="id => ctrl.jumpToTask(id)"
    @create-task="ctrl.addTask()"
    @open-quick-capture="ctrl.openQuickCapture()"
    @create-project="ctrl.editProject()"
    @cycle-theme="ctrl.cycleTheme()"
    @toggle-mind-align="ctrl.toggleMindAlign()"
    @set-mind-layout="layout => ctrl.setMindLayout(layout)"
    @open-settings="ctrl.openSettings()"
    @create-snapshot="ctrl.createLocalSnapshot()"
    @open-interop="tab => ctrl.openInterop(undefined, tab)"
    @export-roadmap-html="ctrl.exportRoadmapHtml()"
    @clone-branch="ctrl.cloneSelectedBranch()"
    @open-cockpit="ctrl.openCockpit()"
    @start-focus="ctrl.startFocus()" />
  <AgentCockpitDrawer v-else-if="a.cockpitOpen.value"
    :index="a.index.value" :revision="a.snapshot.value?.revision" :busy="a.changing.value"
    @close="ctrl.closeCockpit"
    @jump-task="id => ctrl.jumpToTask(id)"
    @reviewed="res => ctrl.handleTaskReviewed(res)"
    @released="res => ctrl.handleRunReleased(res)" />
  <WorkspaceInteropDialog v-else-if="a.interopDialog.value"
    :projects="a.projects.value" :tasks="a.allTasks.value" :index="a.index.value"
    :initial-project-id="a.interopDialog.value.projectId ?? a.project.value?.id"
    :initial-tab="a.interopDialog.value.tab"
    :card-font-size="a.preferences.value.cardFontSize"
    :mind-layout="a.preferences.value.mindLayout" :theme="a.theme.value" :refresh="a.refresh"
    @close="ctrl.closeInterop"
    @imported="res => ctrl.handleInteropImported(res)" />
  <QuickCaptureDialog v-else-if="a.quickCaptureDialog.value"
    :projects="a.projects.value" :default-project-id="a.project.value?.id"
    :preset="a.quickCaptureDialog.value"
    @close="ctrl.closeQuickCapture"
    @captured="res => ctrl.handleQuickCaptured(res)" />
  <TaskEditor v-else-if="a.editor.value?.type === 'task'" :task="a.editor.value.task"
    :destination="a.editor.value.destination" :draft-slot="a.editor.value.draft"
    :default-status="a.editor.value.status" :projects="a.projects.value" :tasks="a.allTasks.value"
    :task-index="a.index.value" :project-index="a.projectIndex.value"
    :create="ctrl.saveNewTasks" :update="ctrl.saveTaskDetails" :refresh="a.refresh"
    :remove-task="ctrl.removeTask"
    @close="ctrl.closeEditor" @saved="ctrl.savedTask" />
  <ProjectEditor v-else-if="a.editor.value?.type === 'project'" :project="a.editor.value.project"
    :start-deleting="a.editor.value.remove" :task-count="ctrl.projectTaskCount()"
    :refresh="a.refresh" :adopt-snapshot="a.adoptSnapshot"
    @saved="ctrl.savedProject" @close="ctrl.closeEditor" />
  <Transition name="task-menu" @before-leave="el => el.setAttribute('aria-hidden', 'true')">
    <ProjectMenu v-if="a.projectMenu.value" :menu="a.projectMenu.value" :projects="a.projects.value"
      @close="a.projectMenu.value = undefined" @edit="ctrl.editProject"
      @add="ctrl.addProjectTask" @move="(id, down) => ctrl.moveProject(id, undefined, down)"
      @interop="project => ctrl.openInterop(project.id, 'export')"
      @roadmap="project => ctrl.exportRoadmapHtml(project.id)"
      @archive="ctrl.archiveProject" />
  </Transition>
</template>
