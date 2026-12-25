<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import { filters, filterLabels, priorities, priorityLabels } from './model'
import type { Filter, PriorityFilter, Task } from './model'
import { shortcutLabel, shortcutName } from './shortcuts'
import { workspaceCommands } from './workspaceCommands'
import { currentLocale, t } from './locale'

const props = defineProps<{
  filter: Filter; priority: PriorityFilter; owner: string; tasks: readonly Task[]; filtered: boolean
  visibleCount: number; overviewOpen?: boolean
}>()
const collators = new Map<string, Intl.Collator>()
function getCollator(locale: string) {
  let c = collators.get(locale)
  if (!c) collators.set(locale, c = new Intl.Collator(locale))
  return c
}
const owners = computed(() => {
  const unique = new Set<string>()
  const tasks = props.tasks
  for (let i = 0; i < tasks.length; i++) {
    const owner = tasks[i].owner
    if (owner) unique.add(owner)
  }
  return [...unique].sort(getCollator(currentLocale.value).compare)
})
const emit = defineEmits<{
  filter: [Event, 'filter' | 'priority' | 'owner']; reset: []; overview: []; help: []; settings: []
}>()
const panel = ref<HTMLElement>()
const actionsSection = ref<HTMLElement>()

function prepareOverview() {
  if (!props.overviewOpen) void import('./CanvasOverview.vue').catch(() => undefined)
}

function onActionsKeydown(event: KeyboardEvent) {
  const k = event.key
  if (k !== 'ArrowDown' && k !== 'ArrowUp' && k !== 'Home' && k !== 'End') return
  const list = Array.from(actionsSection.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
  if (!list.length) return
  event.preventDefault()
  const at = list.indexOf(event.target as HTMLButtonElement)
  const next = k === 'Home' ? 0
    : k === 'End' ? list.length - 1
    : at < 0 ? 0 : (at + list.length + (k === 'ArrowDown' ? 1 : -1)) % list.length
  list[next].focus({ preventScroll: true })
}

onMounted(() => {
  void nextTick(() => {
    panel.value?.querySelector<HTMLElement>('select:not(:disabled), button:not(:disabled)')?.focus({ preventScroll: true })
  })
})
</script>

<template>
  <section id="workspace-options" ref="panel" class="ui-menu ui-menu--anchored workspace-options" :aria-label="t('工作区选项')" @contextmenu.prevent>
    <div class="ui-menu-heading">{{ t('任务筛选') }}</div>
    <div class="menu-filters" :aria-label="t('任务筛选')">
      <label><span>{{ t('状态') }}</span><select :aria-label="t('按状态筛选')" :value="filter" @change="emit('filter', $event, 'filter')">
        <option v-for="item in filters" :key="item" :value="item">{{ t(filterLabels[item]) }}</option>
      </select></label>
      <label><span>{{ t('等级') }}</span><select :aria-label="t('按重要等级筛选')" :value="priority" @change="emit('filter', $event, 'priority')">
        <option value="">{{ t('全部') }}</option>
        <option value="any">{{ t('已设等级') }}</option>
        <option v-for="level in priorities" :key="level" :value="level">{{ t(priorityLabels[level]) }}</option>
      </select></label>
      <label><span>{{ t('负责人') }}</span><select :aria-label="t('按负责人筛选')" :value="owner" @change="emit('filter', $event, 'owner')">
        <option value="">{{ t('全部') }}</option>
        <option v-for="name in owners" :key="name" :value="name">{{ name }}</option>
        <option v-if="owner && !owners.includes(owner)" :value="owner">{{ owner }}</option>
      </select></label>
      <div v-if="filtered" class="active-filter">
        <span>{{ t('{visible} / {total} 项', { visible: visibleCount, total: tasks.length }) }}</span>
        <button class="text-button" type="button" @click="emit('reset')">{{ t('重置筛选') }}</button>
      </div>
    </div>
    <div class="ui-menu-rule" role="separator"></div>
    <div class="ui-menu-heading">{{ t('工作区') }}</div>
    <div ref="actionsSection" class="options-actions" @keydown="onActionsKeydown">
      <button v-if="overviewOpen !== undefined" class="ui-menu-item" type="button" :aria-label="t('小地图')" aria-keyshortcuts="M" :aria-pressed="Boolean(overviewOpen)"
        @pointerenter="prepareOverview" @focus="prepareOverview" @click="emit('overview')">
        <span class="ui-menu-icon"><Icon name="focus" :size="15" /></span>
        <span class="ui-menu-label">{{ t('小地图') }}</span>
        <span class="ui-menu-trailing"><kbd aria-hidden="true">M</kbd></span>
      </button>
      <button class="ui-menu-item" type="button" :aria-label="t('快捷键指南')" @click="emit('help')">
        <span class="ui-menu-icon"><Icon name="keys" :size="15" /></span>
        <span class="ui-menu-label">{{ t('快捷键指南') }}</span>
        <span class="ui-menu-trailing"><kbd aria-hidden="true">?</kbd></span>
      </button>
      <button class="ui-menu-item" type="button" @click="emit('settings')">
        <span class="ui-menu-icon"><Icon name="settings" :size="15" /></span>
        <span class="ui-menu-label">{{ t('设置') }}</span>
        <span class="ui-menu-trailing"><kbd aria-hidden="true" :title="shortcutName('CmdOrCtrl', workspaceCommands.settings)">{{ shortcutLabel('CmdOrCtrl', workspaceCommands.settings) }}</kbd></span>
      </button>
    </div>
  </section>
</template>

<style>
.ui-menu.workspace-options {
  width: min(252px, calc(100vw - 24px));
  padding: 6px;
  border-radius: var(--ui-radius-menu, 10px);
}
.ui-menu.workspace-options .menu-filters {
  display: grid;
  gap: 6px;
  padding: 2px 6px 4px;
}
.ui-menu.workspace-options .menu-filters label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--ui-ink-secondary);
  font-size: 12px;
}
.ui-menu.workspace-options .menu-filters select {
  width: 134px;
  max-width: 62%;
  min-height: 28px;
  padding: 2px 8px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-sm);
  background-color: var(--ui-control);
  color: var(--ui-ink);
  font-size: 12px;
  cursor: pointer;
  transition: background-color .12s ease, border-color .12s ease;
}
.ui-menu.workspace-options .menu-filters select:hover {
  background-color: var(--ui-hover);
}
.ui-menu.workspace-options .options-actions {
  display: grid;
  gap: 1px;
}
</style>
