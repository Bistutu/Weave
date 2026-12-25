<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { buildStaticCommandItems, readRecentCommands, recordRecentCommand, searchCommandPaletteSections } from './commandPalette'
import type { CommandItem } from './commandPalette'
import { prefersReducedMotion, trapFocusKeydown } from './focusTrap'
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
  toggleSidebar: []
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

const visible = ref(true)
let closing = false
const dialogEl = ref<HTMLElement>()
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
  toggleSidebar: () => emit('toggleSidebar'),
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

function requestClose() {
  if (closing) return
  closing = true
  if (prefersReducedMotion()) emit('close')
  else visible.value = false
}

function clearQuery() {
  query.value = ''
  debouncedQuery.value = ''
  clearTimeout(queryTimer)
  void nextTick(() => input.value?.focus({ preventScroll: true }))
}

function execute(item: CommandItem) {
  if (closing) return
  closing = true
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
  if (trapFocusKeydown(event, dialogEl.value)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    requestClose()
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    if (debouncedQuery.value !== query.value) {
      clearTimeout(queryTimer)
      debouncedQuery.value = query.value
    }
    const items = flatItems.value
    if (!items.length) return
    if (activeIndex.value >= items.length) activeIndex.value = 0
    const item = items[activeIndex.value]
    if (item) execute(item)
    return
  }
  const total = flatItems.value.length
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
  <Transition name="cmdp-fade" appear @after-leave="emit('close')">
    <div v-if="visible" class="cmdp-scrim" role="presentation" @pointerdown.self="requestClose">
      <div ref="dialogEl" class="cmdp-dialog" role="dialog" aria-modal="true" :aria-label="t('命令面板')" data-testid="command-palette"
        @keydown="onKeydown">
        <div class="cmdp-input-row">
          <Icon name="search" :size="16" />
          <input ref="input" v-model="query" type="search" role="combobox" aria-autocomplete="list"
            aria-expanded="true" aria-controls="cmdp-listbox"
            :aria-activedescendant="activeItem ? 'cmdp-opt-' + activeIndex : undefined"
            :aria-label="t('搜索命令、视图、项目或任务')" :placeholder="t('输入命令、视图、项目或任务…')" maxlength="140">
          <button v-if="query" type="button" class="icon-button cmdp-clear" :aria-label="t('清空搜索')" :title="t('清空搜索')"
            @click="clearQuery">
            <Icon name="close" :size="13" />
          </button>
          <button type="button" class="icon-button cmdp-close" :aria-label="t('关闭')" :title="t('关闭') + ' (Esc)'"
            @click="requestClose">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <div ref="list" id="cmdp-listbox" class="cmdp-list" role="listbox" :aria-label="t('命令列表')">
          <template v-if="sections.length">
            <div v-for="(section, sIdx) in sections" :key="section.group" class="cmdp-section" role="group" :aria-label="section.label">
              <div class="cmdp-section-label">{{ section.label }}</div>
              <button v-for="(item, iIdx) in section.items" :key="section.group + ':' + item.id"
                :id="'cmdp-opt-' + indexOfItem(sIdx, iIdx)" type="button" class="cmdp-item" role="option" tabindex="-1"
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
        <footer class="cmdp-footer" aria-hidden="true">
          <span><kbd>↑</kbd><kbd>↓</kbd> {{ t('选择') }}</span>
          <span><kbd>↵</kbd> {{ t('确认') }}</span>
          <span><kbd>Esc</kbd> {{ t('关闭') }}</span>
        </footer>
      </div>
    </div>
  </Transition>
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
  max-height: min(68vh, 516px);
  display: flex;
  flex-direction: column;
  border: 0;
  border-radius: var(--ui-radius-panel);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-dialog);
  overflow: hidden;
}
.cmdp-fade-enter-active {
  transition: opacity var(--popover-enter-time) var(--motion-ease);
}
.cmdp-fade-leave-active {
  transition: opacity var(--popover-exit-time) var(--motion-ease);
  pointer-events: none;
}
.cmdp-fade-enter-active .cmdp-dialog {
  transition: opacity var(--popover-enter-time) var(--motion-ease), transform var(--popover-enter-time) var(--motion-ease);
}
.cmdp-fade-leave-active .cmdp-dialog {
  transition: opacity var(--popover-exit-time) var(--motion-ease), transform var(--popover-exit-time) var(--motion-ease);
}
.cmdp-fade-enter-from,
.cmdp-fade-leave-to {
  opacity: 0;
}
.cmdp-fade-enter-from .cmdp-dialog {
  opacity: 0;
  transform: translateY(6px) scale(.975);
}
.cmdp-fade-leave-to .cmdp-dialog {
  opacity: 0;
  transform: translateY(3px) scale(.985);
}
[data-motion="reduced"] .cmdp-fade-enter-active,
[data-motion="reduced"] .cmdp-fade-leave-active,
[data-motion="reduced"] .cmdp-fade-enter-active .cmdp-dialog,
[data-motion="reduced"] .cmdp-fade-leave-active .cmdp-dialog {
  transition: none;
}
.cmdp-input-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 10px 10px 14px;
  border-bottom: 1px solid var(--ui-line-subtle);
  color: var(--ui-muted);
  transition: border-color var(--micro-time) var(--motion-ease);
}
.cmdp-input-row:focus-within {
  border-bottom-color: var(--ui-focus);
  box-shadow: inset 0 -1px 0 var(--ui-focus);
}
.cmdp-input-row:focus-within > svg {
  color: var(--ui-brand);
}
.cmdp-input-row input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 2px solid transparent;
  background: transparent;
  color: var(--ui-ink);
  font-size: 14px;
}
.cmdp-input-row input::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; }
.cmdp-clear {
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--ui-control);
  color: var(--ui-muted);
}
.cmdp-clear:hover { background: var(--ui-hover); color: var(--ui-ink); }
.cmdp-close {
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: var(--ui-radius-sm);
  color: var(--ui-muted);
}
.cmdp-close:hover { background: var(--ui-hover); color: var(--ui-ink); }
.cmdp-item kbd,
.cmdp-footer kbd {
  flex: none;
}
.cmdp-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px 6px 10px;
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
  font-variant-numeric: tabular-nums;
}
.cmdp-empty {
  padding: 28px 12px;
  text-align: center;
  color: var(--ui-muted);
  font-size: 13px;
  text-wrap: pretty;
}
.cmdp-footer {
  flex: none;
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 7px 14px;
  border-top: 1px solid var(--ui-border-subtle);
  background: var(--ui-surface-subtle);
  color: var(--ui-muted);
  font-size: 11px;
}
.cmdp-footer span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.cmdp-footer kbd {
  min-width: 18px;
  padding: 1px 4px;
  font-size: 10px;
  line-height: 1.4;
}
@media (max-width: 760px) {
  .cmdp-input-row input { font-size: 16px; }
}
</style>
