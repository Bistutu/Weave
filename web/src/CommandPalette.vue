<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { buildStaticCommandItems, readRecentCommands, recordRecentCommand, searchCommandPaletteSections } from './commandPalette'
import type { CommandItem } from './commandPalette'
import type { Project, Task, TaskIndex } from './model'
import type { MindAlign, MindLayout, Theme } from './preferences'
import type { WorkspaceView } from './workspaceViews'
import { t } from './locale'

const props = defineProps<{
  projects: readonly Project[]
  tasks: readonly Task[]
  taskIndex?: TaskIndex
  projectCounts: ReadonlyMap<number, number>
  currentView: WorkspaceView
  theme: Theme
  mindAlign: MindAlign
  mindLayout?: MindLayout
  hasSelectedTask?: boolean
}>()

const emit = defineEmits<{
  close: []
  switchView: [view: WorkspaceView]
  jumpToProject: [projectId: number]
  jumpToTask: [taskId: number]
  createTask: []
  openQuickCapture: []
  createProject: []
  cycleTheme: []
  toggleMindAlign: []
  setMindLayout: [layout: MindLayout]
  openSettings: []
  createSnapshot: []
  openInterop: [tab: 'export' | 'import']
  exportRoadmapHtml: []
  cloneBranch: []
  openCockpit: []
  startFocus: []
}>()

const query = ref('')
const debouncedQuery = ref('')
let queryTimer = 0
watch(query, value => {
  clearTimeout(queryTimer)
  if (!value.trim()) { debouncedQuery.value = ''; return }
  queryTimer = window.setTimeout(() => { debouncedQuery.value = value }, 70)
})
onBeforeUnmount(() => clearTimeout(queryTimer))

const input = ref<HTMLInputElement>()
const list = ref<HTMLElement>()
const activeIndex = ref(0)
const recentIds = ref<string[]>(readRecentCommands(localStorage))

const projectNames = computed(() => {
  const map = new Map<number, string>()
  for (const p of props.projects) map.set(p.id, p.name)
  return map
})

const staticItems = computed(() => buildStaticCommandItems({
  projects: props.projects,
  projectCounts: props.projectCounts,
  currentView: props.currentView,
  theme: props.theme,
  mindAlign: props.mindAlign,
  mindLayout: props.mindLayout,
  t,
  switchView: view => emit('switchView', view),
  jumpToProject: id => emit('jumpToProject', id),
  jumpToTask: id => emit('jumpToTask', id),
  createTask: () => emit('createTask'),
  openQuickCapture: () => emit('openQuickCapture'),
  createProject: () => emit('createProject'),
  cycleTheme: () => emit('cycleTheme'),
  toggleMindAlign: () => emit('toggleMindAlign'),
  setMindLayout: layout => emit('setMindLayout', layout),
  openSettings: () => emit('openSettings'),
  createSnapshot: () => emit('createSnapshot'),
  openInterop: (tab = 'export') => emit('openInterop', tab),
  exportRoadmapHtml: () => emit('exportRoadmapHtml'),
  cloneBranch: () => emit('cloneBranch'),
  openCockpit: () => emit('openCockpit'),
  startFocus: () => emit('startFocus'),
  hasSelectedTask: props.hasSelectedTask,
}))

const sections = computed(() => searchCommandPaletteSections(
  staticItems.value,
  props.tasks,
  projectNames.value,
  debouncedQuery.value,
  recentIds.value,
  t,
  id => emit('jumpToTask', id),
  props.taskIndex?.tasks,
))
const flatItems = computed(() => sections.value.flatMap(section => section.items))
const activeItem = computed(() => flatItems.value[activeIndex.value])

watch(flatItems, items => {
  if (activeIndex.value >= items.length) activeIndex.value = 0
})

watch(query, () => { activeIndex.value = 0 })

function execute(item: CommandItem) {
  recentIds.value = recordRecentCommand(localStorage, item.id)
  emit('close')
  item.run()
}

function scrollActiveIntoView() {
  void nextTick(() => {
    list.value?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  })
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  const total = flatItems.value.length
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }
  if (!total) return
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % total
    scrollActiveIntoView()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + total) % total
    scrollActiveIntoView()
  } else if (event.key === 'Home') {
    event.preventDefault()
    activeIndex.value = 0
    scrollActiveIntoView()
  } else if (event.key === 'End') {
    event.preventDefault()
    activeIndex.value = total - 1
    scrollActiveIntoView()
  } else if (event.key === 'Enter') {
    event.preventDefault()
    if (debouncedQuery.value !== query.value) {
      clearTimeout(queryTimer)
      debouncedQuery.value = query.value
    }
    if (activeItem.value) execute(activeItem.value)
  }
}

function indexOfItem(sectionIdx: number, itemIdx: number): number {
  let offset = 0
  for (let i = 0; i < sectionIdx; i++) offset += sections.value[i].items.length
  return offset + itemIdx
}

onMounted(() => {
  void nextTick(() => input.value?.focus({ preventScroll: true }))
})
</script>

<template>
  <div class="cmdp-scrim" role="presentation" @pointerdown.self="emit('close')">
    <div class="cmdp-dialog" role="dialog" aria-modal="true" :aria-label="t('命令面板')" data-testid="command-palette"
      @keydown="onKeydown">
      <div class="cmdp-input-row">
        <Icon name="search" :size="16" />
        <input ref="input" v-model="query" type="search" role="combobox" aria-autocomplete="list"
          aria-expanded="true" aria-controls="cmdp-listbox"
          :aria-activedescendant="activeItem ? 'cmdp-opt-' + activeIndex : undefined"
          :aria-label="t('搜索命令、视图、项目或任务')" :placeholder="t('输入命令、视图、项目或任务…')" maxlength="140">
        <kbd aria-hidden="true">Esc</kbd>
      </div>
      <div ref="list" id="cmdp-listbox" class="cmdp-list" role="listbox" :aria-label="t('命令列表')">
        <template v-if="sections.length">
          <div v-for="(section, sIdx) in sections" :key="section.group" class="cmdp-section" role="group" :aria-label="section.label">
            <div class="cmdp-section-label">{{ section.label }}</div>
            <button v-for="(item, iIdx) in section.items" :key="section.group + ':' + item.id"
              :id="'cmdp-opt-' + indexOfItem(sIdx, iIdx)" type="button" class="cmdp-item" role="option"
              :aria-selected="activeIndex === indexOfItem(sIdx, iIdx)"
              @pointerenter="activeIndex = indexOfItem(sIdx, iIdx)"
              @click="execute(item)">
              <Icon :name="item.icon" :size="15" />
              <span class="cmdp-label">{{ item.label }}</span>
              <span v-if="item.hint" class="cmdp-hint">{{ item.hint }}</span>
              <kbd v-if="item.shortcut" aria-hidden="true">{{ item.shortcut }}</kbd>
            </button>
          </div>
        </template>
        <p v-else class="cmdp-empty" role="status">{{ t('没有匹配的命令或任务') }}</p>
      </div>
    </div>
  </div>
</template>

<style>
.cmdp-scrim {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: min(14vh, 96px) 16px 24px;
  background: var(--ui-scrim);
}
.cmdp-dialog {
  width: min(560px, 100%);
  max-height: min(68vh, 500px);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-panel);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-dialog);
  overflow: hidden;
}
.cmdp-input-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--ui-line-subtle);
  color: var(--ui-muted);
}
.cmdp-input-row input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--ui-ink);
  font-size: 14px;
}
.cmdp-input-row kbd, .cmdp-item kbd {
  flex: none;
  padding: 2px 6px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-xs);
  background: var(--ui-control);
  color: var(--ui-muted);
  font-size: 11px;
  font-family: inherit;
}
.cmdp-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px;
  scrollbar-width: thin;
  scrollbar-color: var(--ui-scrollbar) transparent;
}
.cmdp-section + .cmdp-section {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--ui-line-subtle);
}
.cmdp-section-label {
  padding: 4px 10px;
  color: var(--ui-muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: .04em;
}
.cmdp-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border: 0;
  border-radius: var(--ui-radius-control);
  background: transparent;
  color: var(--ui-ink);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.cmdp-item svg { flex: none; color: var(--ui-icon-muted); }
.cmdp-item[aria-selected="true"] {
  background: var(--ui-selection);
  color: var(--ui-brand);
}
.cmdp-item[aria-selected="true"] svg { color: var(--ui-brand); }
.cmdp-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cmdp-hint {
  flex: none;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ui-muted);
  font-size: 11.5px;
}
.cmdp-empty {
  padding: 28px 12px;
  text-align: center;
  color: var(--ui-muted);
  font-size: 13px;
}
</style>
