<script setup lang="ts">
import { computed } from 'vue'
import Icon from './Icon.vue'
import { filters, filterLabels, priorities, priorityLabels } from './model'
import type { Filter, PriorityFilter, Task } from './model'
import { shortcutLabel, shortcutName } from './shortcuts'
import { workspaceCommands } from './workspaceCommands'
import { workspaceResourceURL } from './api'
import { currentLocale, t } from './locale'

const props = defineProps<{
  filter: Filter; priority: PriorityFilter; owner: string; tasks: readonly Task[]; filtered: boolean
  visibleCount: number; canExport: boolean; overviewOpen?: boolean; canReviewTerminals?: boolean
}>()
const owners = computed(() => [...new Set(props.tasks.map(t => t.owner).filter(Boolean))].sort((a, b) => a.localeCompare(b, currentLocale.value)))
const emit = defineEmits<{
  filter: [Event, 'filter' | 'priority' | 'owner']; reset: []; overview: []; zoom: []; help: []; settings: []; export: []; terminals: []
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
    <div v-if="overviewOpen !== undefined" class="options-section">
      <button v-if="canReviewTerminals" class="nav-item" type="button" aria-keyshortcuts="L" @click="emit('terminals')">
        <Icon name="branch" :size="17" /><span>{{ t('末端任务') }}</span><kbd aria-hidden="true">L</kbd>
      </button>
      <button class="nav-item" type="button" @click="emit('zoom')">
        <Icon name="plus" :size="17" /><span>{{ t('画布缩放') }}</span>
      </button>
      <button class="nav-item" type="button" :aria-label="t('小地图')" aria-keyshortcuts="M" :aria-pressed="Boolean(overviewOpen)"
        @pointerenter="prepareOverview" @focus="prepareOverview" @click="emit('overview')">
        <Icon name="focus" :size="17" /><span>{{ t('小地图') }}</span><kbd>M</kbd>
      </button>
      <button class="nav-item" type="button" :aria-label="t('导图快捷键')" @click="emit('help')">
        <Icon name="keys" :size="17" /><span>{{ t('导图快捷键') }}</span><kbd>?</kbd>
      </button>
    </div>
    <div class="options-section">
      <button class="nav-item" type="button" @click="emit('settings')">
        <Icon name="settings" :size="17" /><span>{{ t('设置') }}</span>
        <kbd :title="shortcutName('CmdOrCtrl', workspaceCommands.settings)">{{ shortcutLabel('CmdOrCtrl', workspaceCommands.settings) }}</kbd>
      </button>
      <a v-if="canExport" :href="workspaceResourceURL('/api/export')" class="nav-item export-link" @click="emit('export')"><Icon name="export" :size="17" /><span>{{ t('导出数据') }}</span></a>
    </div>
  </section>
</template>
