<script setup lang="ts">
import { computed } from 'vue'
import type { FlowLayout } from './outline'
import { isMac, shortcutLabel, shortcutName } from './shortcuts'
import { t } from './locale'

const props = withDefaults(defineProps<{ layout?: FlowLayout }>(), { layout: 'mind' })
const localizeKeys = (keys: string[]) => keys.map(key => t(key))

const outlineRows = [
  { label: '添加下方同级', keys: ['Enter'] }, { label: '添加上方同级', keys: ['Shift', 'Enter'] },
  { label: '添加子任务', keys: ['Tab'] }, { label: '提升一级', keys: ['Shift', 'Tab'], alternative: ['Alt', '←'] },
  { label: '降为上一个同级的子任务', keys: ['Alt', '→'] }, { label: '在同级间调整顺序', keys: ['Alt', '↑'], alternative: ['Alt', '↓'] },
]
const editTitle = { label: '编辑标题', keys: ['F2'], alternative: ['CmdOrCtrl', 'Enter'] }
const toggleStatus = { label: '标记完成或重新打开', keys: ['D'] }
const inspectTask = { label: '查看或关闭任务详情', keys: ['I'] }
const rows = computed<{ label: string; keys: string[]; alternative?: string[] }[]>(() => [
  ...(props.layout === 'leaves' ? [{ label: '打开任务详情', keys: ['Enter'], alternative: ['I'] }, editTitle, toggleStatus] : [
    ...outlineRows, inspectTask, editTitle, { label: '折叠或展开子任务', keys: ['空格'] }, toggleStatus,
    { label: '等级与表情标记', keys: ['E'] }, { label: '快速设置 / 清除重要等级', keys: ['1-4'], alternative: ['0'] },
    { label: '聚焦分支', keys: ['F'] }, { label: '多选卡片', keys: ['CmdOrCtrl', '点击'], alternative: ['Shift', '空格'] },
  ]),
  { label: '切换依赖图', keys: ['G'] },
  { label: '切换末端任务', keys: ['L'] },
  { label: '切换小地图', keys: ['M'] },
  { label: '撤销任务操作', keys: ['CmdOrCtrl', 'Z'] },
  { label: '重做任务操作', keys: isMac ? ['Shift', 'CmdOrCtrl', 'Z'] : ['CmdOrCtrl', 'Shift', 'Z'],
    alternative: isMac ? undefined : ['Ctrl', 'Y'] },
  { label: '打开任务菜单', keys: ['Shift', 'F10'] }, { label: '搜索任务', keys: ['CmdOrCtrl', 'F'] },
  { label: '新建任务', keys: ['CmdOrCtrl', 'N'] }, { label: '设置', keys: ['CmdOrCtrl', ','] },
  { label: '适应画布', keys: ['CmdOrCtrl', '0'] },
  { label: '放大 / 缩小', keys: ['CmdOrCtrl', '+'], alternative: ['CmdOrCtrl', '-'] },
  { label: '缩放画布', keys: ['CmdOrCtrl', '滚动'], alternative: isMac ? ['Ctrl', '滚动'] : undefined },
  { label: props.layout === 'leaves' ? '返回导图或关闭弹窗' : '取消编辑或关闭菜单', keys: ['Escape'] },
])
</script>

<template>
  <div class="shortcut-map" role="group" :aria-label="t('导图方向键')">
    <span class="shortcut-north"><kbd>↑</kbd>{{ t(layout === 'leaves' ? '往上一行' : layout === 'mind' ? '上一个同级' : '上一张卡片') }}</span>
    <span class="shortcut-west"><kbd>←</kbd>{{ t(layout === 'leaves' ? '左侧卡片' : layout === 'mind' ? '上一级' : '前置方向') }}</span>
    <strong>{{ t('当前任务') }}</strong>
    <span class="shortcut-east"><kbd>→</kbd>{{ t(layout === 'leaves' ? '右侧卡片' : layout === 'mind' ? '下一级' : '后续方向') }}</span>
    <span class="shortcut-south"><kbd>↓</kbd>{{ t(layout === 'leaves' ? '往下一行' : layout === 'mind' ? '下一个同级' : '下一张卡片') }}</span>
  </div>
  <dl class="shortcut-list">
    <div v-for="{ label, keys, alternative } in rows" :key="label">
      <dt>{{ t(label) }}</dt>
      <dd>
        <kbd :title="shortcutName(...localizeKeys(keys))" :aria-label="shortcutName(...localizeKeys(keys))">{{ shortcutLabel(...localizeKeys(keys)) }}</kbd>
        <template v-if="alternative">
          <span class="shortcut-or">{{ t('或') }}</span>
          <kbd :title="shortcutName(...localizeKeys(alternative))" :aria-label="shortcutName(...localizeKeys(alternative))">{{ shortcutLabel(...localizeKeys(alternative)) }}</kbd>
        </template>
      </dd>
    </div>
  </dl>
</template>

<style>
.shortcut-map {
  --key-rail: var(--ui-line);
  display: grid;
  grid-template: auto auto auto / repeat(3, minmax(0, 1fr));
  gap: 5px 12px;
  margin: 0 0 6px;
  padding: 6px 9px;
  border: 1px solid var(--ui-line-subtle);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface-subtle);
  text-align: center;
}
.shortcut-map > * {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 24px;
  padding: 2px 6px;
  border: 1px solid var(--ui-line-subtle);
  border-radius: var(--ui-radius-control);
  background: var(--ui-paper);
  color: var(--ui-muted);
  font-size: 11px;
  white-space: nowrap;
}
.shortcut-map strong {
  grid-area: 2 / 2;
  border-color: color-mix(in srgb, var(--ui-brand) 28%, transparent);
  background: var(--ui-selection);
  color: var(--ui-brand);
  font-weight: 650;
}
.shortcut-map .shortcut-north { grid-area: 1 / 2; }
.shortcut-map .shortcut-west { grid-area: 2 / 1; }
.shortcut-map .shortcut-east { grid-area: 2 / 3; }
.shortcut-map .shortcut-south { grid-area: 3 / 2; }
.shortcut-map span::after { position: absolute; content: ''; background: var(--key-rail); }
.shortcut-north::after, .shortcut-south::after { width: 1px; height: 6px; left: 50%; }
.shortcut-north::after { top: 100%; }
.shortcut-south::after { bottom: 100%; }
.shortcut-west::after, .shortcut-east::after { width: 13px; height: 1px; top: 50%; }
.shortcut-west::after { left: 100%; }
.shortcut-east::after { right: 100%; }
.shortcut-list { display: grid; margin: 0; }
.shortcut-list > div {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  align-items: center;
  border-bottom: 1px solid var(--ui-line-subtle);
  padding: 2.5px 2px;
  font-size: 12px;
}
.shortcut-list > div:last-child { border-bottom: 0; }
.shortcut-list dt { color: var(--ui-ink); min-width: 0; }
.shortcut-list dd { display: inline-flex; align-items: center; justify-content: flex-end; flex: none; margin: 0; white-space: nowrap; }
.shortcut-list kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  padding: 1px 5px;
  border: 1px solid var(--ui-line);
  border-radius: 4px;
  background: var(--ui-control);
  color: var(--ui-ink);
  font-size: 10.5px;
  font-weight: 550;
  line-height: 1.25;
}
.shortcut-map kbd {
  padding: 0 3px;
  border: 0;
  background: none;
  color: var(--ui-ink);
  font-size: 11.5px;
  font-weight: 600;
}
.shortcut-or { margin: 0 5px; color: var(--ui-muted); font-size: 11px; }
@media (max-width: 540px) {
  .shortcut-map { gap: 10px 10px; padding: 10px 8px; }
  .shortcut-map > * { padding: 3px 5px; font-size: 11px; }
  .shortcut-west::after, .shortcut-east::after { width: 11px; }
  .shortcut-list > div { padding: 6px 2px; font-size: 12px; }
}
</style>
