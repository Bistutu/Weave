<script setup lang="ts">
import { computed } from 'vue'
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
function prepareOverview() {
  if (!props.overviewOpen) void import('./CanvasOverview.vue').catch(() => undefined)
}
</script>

<template>
  <section id="workspace-options" class="workspace-options" :aria-label="t('工作区选项')">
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
    <div class="options-section">
      <button v-if="overviewOpen !== undefined" class="nav-item" type="button" :aria-label="t('小地图')" aria-keyshortcuts="M" :aria-pressed="Boolean(overviewOpen)"
        @pointerenter="prepareOverview" @focus="prepareOverview" @click="emit('overview')">
        <Icon name="focus" :size="17" /><span>{{ t('小地图') }}</span><kbd>M</kbd>
      </button>
      <button v-if="overviewOpen !== undefined" class="nav-item" type="button" :aria-label="t('导图快捷键')" @click="emit('help')">
        <Icon name="keys" :size="17" /><span>{{ t('导图快捷键') }}</span><kbd>?</kbd>
      </button>
      <button class="nav-item" type="button" @click="emit('settings')">
        <Icon name="settings" :size="17" /><span>{{ t('设置') }}</span>
        <kbd :title="shortcutName('CmdOrCtrl', workspaceCommands.settings)">{{ shortcutLabel('CmdOrCtrl', workspaceCommands.settings) }}</kbd>
      </button>
    </div>
  </section>
</template>
