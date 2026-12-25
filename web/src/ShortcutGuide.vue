<script setup lang="ts">
import type { FlowLayout } from './outline'
import { isMac, modShiftKeys, shortcutLabel, shortcutName } from './shortcuts'
import { t } from './locale'

withDefaults(defineProps<{
  layout?: FlowLayout
  singleKeyShortcuts?: boolean
  showSingleKeyToggle?: boolean
}>(), {
  layout: 'mind',
  singleKeyShortcuts: true,
  showSingleKeyToggle: false,
})
const emit = defineEmits<{ toggleSingleKey: [enabled: boolean] }>()
const localizeKeys = (keys: string[]) => keys.map(key => t(key))

interface ShortcutRow {
  label: string
  keys: string[]
  alternative?: string[]
  singleKey?: boolean
}

const groups: readonly { title: string; rows: readonly ShortcutRow[] }[] = [
  {
    title: '编辑与节点',
    rows: [
      { label: '添加下方同级', keys: ['Enter'] },
      { label: '添加上方同级', keys: ['Shift', 'Enter'] },
      { label: '添加子任务', keys: ['Tab'] },
      { label: '提升一级', keys: ['Shift', 'Tab'], alternative: ['Alt', '←'] },
      { label: '降为上一个同级的子任务', keys: ['Alt', '→'] },
      { label: '在同级间调整顺序', keys: ['Alt', '↑'], alternative: ['Alt', '↓'] },
      { label: '编辑标题', keys: ['F2'], alternative: ['CmdOrCtrl', 'Enter'] },
      { label: '标记完成或重新打开', keys: ['D'], singleKey: true },
      { label: '查看或关闭任务详情', keys: ['I'], singleKey: true },
      { label: '折叠或展开子任务', keys: ['空格'] },
      { label: '等级与表情标记', keys: ['E'], singleKey: true },
      { label: '快速设置 / 清除重要等级', keys: ['1-4'], alternative: ['0'], singleKey: true },
      { label: '复制分支为 Markdown', keys: ['CmdOrCtrl', 'C'] },
      { label: '克隆所选分支', keys: ['CmdOrCtrl', 'D'] },
      { label: '删除所选任务', keys: ['Delete'], alternative: ['Backspace'] },
      { label: '多选卡片', keys: ['CmdOrCtrl', '点击'], alternative: ['Shift', '空格'] },
      { label: '打开任务菜单', keys: ['Shift', 'F10'] },
    ],
  },
  {
    title: '视图与画布',
    rows: [
      { label: '切换工作区视图', keys: ['Alt', '1-5'] },
      { label: '切换侧栏', keys: ['CmdOrCtrl', '\\'] },
      { label: '聚焦分支', keys: ['F'], singleKey: true },
      { label: '切换小地图', keys: ['M'], singleKey: true },
      { label: '适应画布 / 实际大小', keys: ['CmdOrCtrl', '0'], alternative: ['CmdOrCtrl', '1'] },
      { label: '放大 / 缩小', keys: ['CmdOrCtrl', '+'], alternative: ['CmdOrCtrl', '-'] },
      { label: '缩放画布', keys: ['CmdOrCtrl', '滚动'], alternative: isMac ? ['Ctrl', '滚动'] : undefined },
    ],
  },
  {
    title: '全局与快捷面板',
    rows: [
      { label: '打开命令面板', keys: ['CmdOrCtrl', 'K'] },
      { label: '快速速记', keys: modShiftKeys('N') },
      { label: '新建任务', keys: ['CmdOrCtrl', 'N'] },
      { label: '搜索任务', keys: ['CmdOrCtrl', 'F'] },
      { label: '开始专注计时', keys: ['Shift', 'F'] },
      { label: '撤销任务操作', keys: ['CmdOrCtrl', 'Z'] },
      {
        label: '重做任务操作',
        keys: modShiftKeys('Z'),
        alternative: isMac ? undefined : ['Ctrl', 'Y'],
      },
      { label: '设置 / 快捷键指南', keys: ['CmdOrCtrl', ','], alternative: ['?'] },
      { label: '取消编辑或关闭菜单', keys: ['Escape'] },
    ],
  },
]
</script>

<template>
  <div v-if="showSingleKeyToggle" class="settings-section-group shortcut-prefs">
    <div class="settings-card">
      <label class="settings-field settings-row">
        <span class="settings-row-copy">
          <span class="settings-row-title">{{ t('单键快捷键') }}</span>
          <span class="settings-row-desc">{{ t('开启后可在导图与大纲中使用 D、I、E、F、M、0–4 等单键快速操作；关闭后仍保留组合键与 Esc。') }}</span>
        </span>
        <input type="checkbox" role="switch" :checked="singleKeyShortcuts"
          @change="emit('toggleSingleKey', ($event.target as HTMLInputElement).checked)">
      </label>
    </div>
  </div>

  <div class="shortcut-section">
    <h3 class="shortcut-group-title">{{ t('导航') }}</h3>
    <div class="shortcut-map" role="group" :aria-label="t('导图方向键')">
      <span class="shortcut-north"><kbd>↑</kbd>{{ t('上一个同级') }}</span>
      <span class="shortcut-west"><kbd>←</kbd>{{ t('上一级') }}</span>
      <strong>{{ t('当前任务') }}</strong>
      <span class="shortcut-east"><kbd>→</kbd>{{ t('下一级') }}</span>
      <span class="shortcut-south"><kbd>↓</kbd>{{ t('下一个同级') }}</span>
    </div>
  </div>

  <div class="shortcut-groups">
    <div class="shortcut-section shortcut-primary">
      <h3 class="shortcut-group-title">{{ t(groups[0].title) }}</h3>
      <dl class="shortcut-list">
        <div v-for="{ label, keys, alternative, singleKey } in groups[0].rows" :key="label"
          :class="{ 'is-disabled': singleKey && !singleKeyShortcuts }">
          <dt>{{ t(label) }}<span v-if="singleKey && !singleKeyShortcuts" class="shortcut-off">{{ t('已关闭') }}</span></dt>
          <dd>
            <kbd :title="shortcutName(...localizeKeys(keys))" :aria-label="shortcutName(...localizeKeys(keys))">{{ shortcutLabel(...localizeKeys(keys)) }}</kbd>
            <template v-if="alternative">
              <span class="shortcut-or">{{ t('或') }}</span>
              <kbd :title="shortcutName(...localizeKeys(alternative))" :aria-label="shortcutName(...localizeKeys(alternative))">{{ shortcutLabel(...localizeKeys(alternative)) }}</kbd>
            </template>
          </dd>
        </div>
      </dl>
    </div>

    <div class="shortcut-secondary">
      <div v-for="group in groups.slice(1)" :key="group.title" class="shortcut-section">
        <h3 class="shortcut-group-title">{{ t(group.title) }}</h3>
        <dl class="shortcut-list">
          <div v-for="{ label, keys, alternative, singleKey } in group.rows" :key="label"
            :class="{ 'is-disabled': singleKey && !singleKeyShortcuts }">
            <dt>{{ t(label) }}<span v-if="singleKey && !singleKeyShortcuts" class="shortcut-off">{{ t('已关闭') }}</span></dt>
            <dd>
              <kbd :title="shortcutName(...localizeKeys(keys))" :aria-label="shortcutName(...localizeKeys(keys))">{{ shortcutLabel(...localizeKeys(keys)) }}</kbd>
              <template v-if="alternative">
                <span class="shortcut-or">{{ t('或') }}</span>
                <kbd :title="shortcutName(...localizeKeys(alternative))" :aria-label="shortcutName(...localizeKeys(alternative))">{{ shortcutLabel(...localizeKeys(alternative)) }}</kbd>
              </template>
            </dd>
          </div>
        </dl>
      </div>
    </div>
  </div>
</template>

<style>
.shortcut-prefs { margin-bottom: 16px; }
.shortcut-groups {
  display: flex;
  flex-direction: column;
  gap: 16px;
  margin-top: 16px;
}
.shortcut-secondary {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.shortcut-dialog .shortcut-groups {
  display: grid;
  grid-template-columns: minmax(0, 1.06fr) minmax(0, 1fr);
  gap: 12px;
  align-items: start;
  margin-top: 10px;
}
.shortcut-dialog .shortcut-secondary { gap: 10px; }
.shortcut-dialog .shortcut-group-title { margin-bottom: 5px; font-size: 11.5px; }
.shortcut-dialog .shortcut-list > div { padding: 3.5px 10px; font-size: 11.5px; }
.shortcut-dialog .shortcut-list kbd { padding: 1.5px 5px; font-size: 10.5px; min-width: 20px; }
.shortcut-dialog .shortcut-map {
  --map-gap-y: 6px;
  --map-gap-x: 10px;
  padding: 6px;
}
.shortcut-dialog .shortcut-map > * { min-height: 23px; padding: 2px 6px; font-size: 11px; }
.shortcut-group-title {
  margin: 0 0 7px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-muted);
}
.shortcut-map {
  --key-rail: var(--ui-line);
  --map-gap-y: 8px;
  --map-gap-x: 12px;
  display: grid;
  grid-template: auto auto auto / repeat(3, minmax(0, 1fr));
  gap: var(--map-gap-y) var(--map-gap-x);
  margin: 0;
  padding: 6px;
  border: 1px solid var(--ui-border-subtle);
  border-radius: var(--ui-radius-lg);
  background: var(--ui-surface-subtle);
  text-align: center;
}
.shortcut-map > * {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 26px;
  padding: 3px 6px;
  border: 1px solid var(--ui-border-subtle);
  border-radius: var(--ui-radius-sm);
  background: var(--ui-surface-raised);
  box-shadow: var(--ui-shadow-xs);
  color: var(--ui-muted);
  font-size: 11.5px;
  white-space: nowrap;
}
.shortcut-map strong {
  grid-area: 2 / 2;
  border-color: var(--ui-brand);
  border-color: color-mix(in srgb, var(--ui-brand) 28%, transparent);
  background: var(--ui-selection);
  box-shadow: none;
  color: var(--ui-brand);
  font-weight: 600;
}
.shortcut-map .shortcut-north { grid-area: 1 / 2; }
.shortcut-map .shortcut-west { grid-area: 2 / 1; }
.shortcut-map .shortcut-east { grid-area: 2 / 3; }
.shortcut-map .shortcut-south { grid-area: 3 / 2; }
.shortcut-map span::after { position: absolute; content: ''; background: var(--key-rail); pointer-events: none; }
.shortcut-north::after, .shortcut-south::after { width: 1px; height: var(--map-gap-y); left: calc(50% - .5px); }
.shortcut-north::after { top: calc(100% + 1px); }
.shortcut-south::after { bottom: calc(100% + 1px); }
.shortcut-west::after, .shortcut-east::after { width: var(--map-gap-x); height: 1px; top: calc(50% - .5px); }
.shortcut-west::after { left: calc(100% + 1px); }
.shortcut-east::after { right: calc(100% + 1px); }
.shortcut-list {
  display: grid;
  margin: 0;
  border: 1px solid var(--ui-border-subtle);
  border-radius: var(--ui-radius-lg);
  background: var(--ui-surface-subtle);
  overflow: hidden;
}
.shortcut-list > div {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: center;
  border-bottom: 1px solid var(--ui-line-subtle);
  padding: 7px 14px;
  font-size: 12.5px;
  transition: opacity var(--micro-time) var(--motion-ease);
}
.shortcut-list > div.is-disabled { opacity: .48; }
.shortcut-list > div:last-child { border-bottom: 0; }
.shortcut-list dt { color: var(--ui-ink); min-width: 0; display: inline-flex; align-items: center; gap: 6px; }
.shortcut-off {
  padding: 1px 5px;
  border-radius: var(--ui-radius-xs);
  background: var(--ui-control);
  color: var(--ui-muted);
  font-size: 10.5px;
  font-weight: 500;
  white-space: nowrap;
}
.shortcut-list dd { display: inline-flex; align-items: center; justify-content: flex-end; flex: none; margin: 0; white-space: nowrap; }
.shortcut-list kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--ui-radius-xs);
  background: var(--ui-surface-raised);
  box-shadow: var(--ui-shadow-kbd);
  color: var(--ui-ink);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.25;
}
.shortcut-map kbd {
  min-width: 0;
  padding: 0 3px;
  border: 0;
  background: none;
  box-shadow: none;
  color: var(--ui-ink);
  font-size: 11.5px;
  font-weight: 600;
}
.shortcut-or { margin: 0 5px; color: var(--ui-muted); font-size: 11px; }
@media (max-width: 680px) {
  .shortcut-dialog .shortcut-groups { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 540px) {
  .shortcut-map { --map-gap-y: 8px; --map-gap-x: 8px; padding: 6px; }
  .shortcut-map > * { padding: 3px 5px; font-size: 11px; }
  .shortcut-list > div { padding: 7px 10px; font-size: 12px; }
}
</style>
