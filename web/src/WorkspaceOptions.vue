<script setup lang="ts">
import { computed } from 'vue'
import Icon from './Icon.vue'
import { filters, filterLabels, priorities, priorityLabels } from './model'
import type { Filter, PriorityFilter, Task } from './model'
import { shortcutLabel, shortcutName } from './shortcuts'
import { workspaceCommands } from './workspaceCommands'
import { workspaceResourceURL } from './api'

const props = defineProps<{
  filter: Filter; priority: PriorityFilter; owner: string; tasks: readonly Task[]; filtered: boolean
  visibleCount: number; canExport: boolean; overviewOpen?: boolean; canReviewTerminals?: boolean
}>()
const owners = computed(() => [...new Set(props.tasks.map(t => t.owner).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN')))
const emit = defineEmits<{
  filter: [Event, 'filter' | 'priority' | 'owner']; reset: []; overview: []; zoom: []; help: []; settings: []; export: []; terminals: []
}>()
function prepareOverview() {
  if (!props.overviewOpen) void import('./CanvasOverview.vue').catch(() => undefined)
}
</script>

<template>
  <section id="workspace-options" class="workspace-options" aria-label="工作区选项">
    <div class="menu-filters" aria-label="任务筛选">
      <label><span>状态</span><select aria-label="按状态筛选" :value="filter" @change="emit('filter', $event, 'filter')">
        <option v-for="item in filters" :key="item" :value="item">{{ filterLabels[item] }}</option>
      </select></label>
      <label><span>等级</span><select aria-label="按重要等级筛选" :value="priority" @change="emit('filter', $event, 'priority')">
        <option value="">全部</option>
        <option value="any">已设等级</option>
        <option v-for="level in priorities" :key="level" :value="level">{{ priorityLabels[level] }}</option>
      </select></label>
      <label><span>负责人</span><select aria-label="按负责人筛选" :value="owner" @change="emit('filter', $event, 'owner')">
        <option value="">全部</option>
        <option v-for="name in owners" :key="name" :value="name">{{ name }}</option>
        <option v-if="owner && !owners.includes(owner)" :value="owner">{{ owner }}</option>
      </select></label>
      <div v-if="filtered" class="active-filter">
        <span>{{ visibleCount }} / {{ tasks.length }} 项</span>
        <button class="text-button" type="button" @click="emit('reset')">重置筛选</button>
      </div>
    </div>
    <div v-if="overviewOpen !== undefined" class="options-section">
      <button v-if="canReviewTerminals" class="nav-item" type="button" aria-keyshortcuts="L" @click="emit('terminals')">
        <Icon name="branch" :size="17" /><span>末端任务</span><kbd aria-hidden="true">L</kbd>
      </button>
      <button class="nav-item" type="button" @click="emit('zoom')">
        <Icon name="plus" :size="17" /><span>画布缩放</span>
      </button>
      <button class="nav-item" type="button" aria-label="小地图" aria-keyshortcuts="M" :aria-pressed="Boolean(overviewOpen)"
        @pointerenter="prepareOverview" @focus="prepareOverview" @click="emit('overview')">
        <Icon name="focus" :size="17" /><span>小地图</span><kbd>M</kbd>
      </button>
      <button class="nav-item" type="button" aria-label="导图快捷键" @click="emit('help')">
        <Icon name="keys" :size="17" /><span>导图快捷键</span><kbd>?</kbd>
      </button>
    </div>
    <div class="options-section">
      <button class="nav-item" type="button" @click="emit('settings')">
        <Icon name="settings" :size="17" /><span>设置</span>
        <kbd :title="shortcutName('CmdOrCtrl', workspaceCommands.settings)">{{ shortcutLabel('CmdOrCtrl', workspaceCommands.settings) }}</kbd>
      </button>
      <a v-if="canExport" :href="workspaceResourceURL('/api/export')" class="nav-item export-link" @click="emit('export')"><Icon name="export" :size="17" /><span>导出数据</span></a>
    </div>
  </section>
</template>
