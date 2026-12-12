<script lang="ts">
import { message } from './api'

export async function runOpenMenu(
  key: string,
  anchor: Element,
  statusOnly: boolean,
  ctx: {
    active: { value: string }; selectedKeys: { value: ReadonlySet<string> | undefined }; diagramKey: { value: string }
    busy: { value: boolean }; inline: { value: unknown }; viewport: { value: HTMLElement | undefined }; error: { value: string }
    camera: { reveal: (key: string) => Promise<unknown> }
    choose: (key: string, focus?: boolean, keepSelection?: boolean) => void
    closeMenu: () => void
  },
  menuAnchor: { value: { view: DOMRectReadOnly; bounds: DOMRectReadOnly; statusOnly: boolean } | undefined },
  nextRequest: () => number,
  getRequest: () => number,
  invalidateInlineOpening: () => void,
  closeActions: () => void,
) {
  invalidateInlineOpening()
  if (menuAnchor.value?.statusOnly === statusOnly && key === ctx.active.value) { closeActions(); return }
  const kept = ctx.selectedKeys.value?.has(key)
  const select = key !== ctx.active.value || Boolean(ctx.selectedKeys.value && !kept)
  if (select) ctx.choose(key, false, kept)
  else ctx.closeMenu()
  const request = nextRequest(), scope = ctx.diagramKey.value
  const current = () => request === getRequest() && key === ctx.active.value && scope === ctx.diagramKey.value && !ctx.busy.value && !ctx.inline.value
  try {
    if (select) await ctx.camera.reveal(key)
    const view = ctx.viewport.value
    if (current()) menuAnchor.value = view && anchor.isConnected ? { view: view.getBoundingClientRect(), bounds: anchor.getBoundingClientRect(), statusOnly } : undefined
  } catch (e) { if (current()) ctx.error.value = message(e) }
}
</script>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { placement } from './topicPlacement'
import type { Outline, Topic, TopicAction } from './outline'
import { statuses, statusLabels } from './model'
import type { Status, Task } from './model'
import type { PlanFormat } from './branchClipboard'
import { shortcutLabel, shortcutName } from './shortcuts'
import { t } from './locale'

const props = defineProps<{
  anchor: { view: DOMRectReadOnly; bounds: DOMRectReadOnly; statusOnly: boolean }
  topic: Topic
  graph: Outline
  focusedTask: number | null
  reviewing: boolean
  branches: number
  changing: boolean
  inherited: boolean
  canFoldCompleted: boolean
  canShowDependencies: boolean
  customWidth: boolean
}>()
const emit = defineEmits<{
  close: []
  details: []; locate: [id: number]; dependencies: [id: number]; reviewBranch: [id: number]; returnToDiagram: []; move: []
  status: [task: Task, status: Status]; marks: []; foldCompleted: []; add: [action: 'after' | 'child']
  rename: []; focusBranch: []; editProject: [id: number]; resetWidth: []
  copy: [format: PlanFormat]
  arrange: [action: TopicAction]; delete: [task: Task]
}>()

const movements: [TopicAction, string, ...string[]][] = [
  ['up', '同级上移', 'Alt', '↑'],
  ['down', '同级下移', 'Alt', '↓'],
  ['outdent', '提升一级', 'Shift', 'Tab'],
  ['indent', '降一级', 'Alt', '→'],
]
const availableMovements = computed(() => movements.filter(([action]) => placement(props.graph, props.topic.key, action)))
const task = computed(() => props.topic.task)
const panel = ref<HTMLElement>()
const choosingStatus = ref(props.anchor.statusOnly)

function placeMenu() {
  const menu = panel.value!, { view, bounds } = props.anchor, { offsetWidth: w, offsetHeight: h } = menu
  const below = bounds.bottom - view.top + 6, top = below + h <= view.height - 8 ? below : bounds.top - view.top - h - 6
  const clamp = (v: number, max: number) => Math.max(8, Math.min(v, max - 8)) + 'px'
  menu.style.left = clamp(bounds.right - view.left - w, view.width - w)
  menu.style.top = clamp(top, view.height - h)
  menu.querySelector<HTMLElement>(choosingStatus.value ? 'button[aria-pressed="true"]' : 'button:not(:disabled)')?.focus({ preventScroll: true })
}
onMounted(placeMenu)
watch(choosingStatus, placeMenu, { flush: 'post' })

function chooseWithArrow(e: KeyboardEvent) {
  const k = e.key
  if (k !== 'ArrowDown' && k !== 'ArrowUp' && k !== 'Home' && k !== 'End') return
  const list = [...panel.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []]
  if (!list.length) return
  e.preventDefault()
  const at = list.indexOf(e.target as HTMLButtonElement)
  list[k === 'Home' ? 0 : k === 'End' ? list.length - 1 : at < 0 ? 0 : (at + list.length + (k === 'ArrowDown' ? 1 : -1)) % list.length].focus({ preventScroll: true })
}
</script>

<template>
  <div ref="panel" class="mind-menu-list" :class="{ 'mind-status-menu': choosingStatus }" role="group"
    :aria-label="t(choosingStatus ? '任务状态' : '主题操作')" @keydown.esc.stop.prevent="emit('close')" @keydown="chooseWithArrow">
    <template v-if="choosingStatus && task">
      <button v-for="status in statuses" :key="status" type="button" :data-state="status" :aria-pressed="task.status === status"
        :disabled="changing || inherited" @click="emit('status', task, status)">
        <Icon :name="status" :size="15" /><span>{{ t(statusLabels[status]) }}</span>
        <Icon v-if="task.status === status" name="check" :size="13" />
      </button>
    </template>
    <button v-else-if="!reviewing && branches > 1" type="button" @click="emit('move')">
      <Icon name="branch" :size="16" /><span>{{ t('移动所选分支（{count}）…', { count: branches }) }}</span>
    </button>
    <template v-else>
      <button v-if="task && !inherited" type="button" :disabled="changing" @click="choosingStatus = true">
        <Icon name="doing" :size="16" /><span>{{ t('更改状态') }}</span><Icon name="chevron" :size="13" />
      </button>
      <button v-if="task" type="button" :disabled="changing" @click="emit('marks')">
        <Icon name="smile" :size="16" /><span>{{ t('等级与表情标记') }}</span><kbd>E</kbd>
      </button>
      <template v-if="reviewing">
        <template v-if="task">
          <button type="button" @click="emit('details')"><Icon name="panel" :size="16" /><span>{{ t('打开任务详情') }}</span></button>
          <button v-if="canShowDependencies" type="button" @click="emit('dependencies', task.id)">
            <Icon name="map" :size="16" /><span>{{ t('查看依赖关系') }}</span>
          </button>
          <button type="button" @click="emit('locate', task.id)"><Icon name="focus" :size="16" /><span>{{ t('在导图中定位') }}</span></button>
        </template>
        <button v-else type="button" @click="emit('returnToDiagram')"><Icon name="back" :size="16" /><span>{{ t('返回导图') }}</span></button>
      </template>
      <template v-else>
        <button v-if="canFoldCompleted" type="button" @click="emit('foldCompleted')">
          <Icon name="done" :size="16" /><span>{{ t('收起同级已完成') }}</span>
        </button>
        <button v-if="task && task.id !== focusedTask" type="button" @click="emit('add', 'after')">
          <Icon name="sibling" :size="16" /><span>{{ t('添加同级主题') }}</span><kbd :title="shortcutName('Enter')">{{ shortcutLabel('Enter') }}</kbd>
        </button>
        <button type="button" @click="emit('add', 'child')">
          <Icon name="branch" :size="16" /><span>{{ t('添加子主题') }}</span><kbd :title="shortcutName('Tab')">{{ shortcutLabel('Tab') }}</kbd>
        </button>
        <template v-if="task">
          <button type="button" @click="emit('rename')"><Icon name="edit" :size="16" /><span>{{ t('编辑标题') }}</span><kbd>F2</kbd></button>
          <button type="button" @click="emit('details')"><Icon name="panel" :size="16" /><span>{{ t('打开任务详情') }}</span></button>
          <button v-if="canShowDependencies" type="button" @click="emit('dependencies', task.id)">
            <Icon name="map" :size="16" /><span>{{ t('查看依赖关系') }}</span>
          </button>
          <button v-if="topic.children.length" type="button" @click="emit('reviewBranch', task.id)">
            <Icon name="branch" :size="16" /><span>{{ t('查看分支末端任务') }}</span>
          </button>
          <button v-if="task.id !== focusedTask" type="button" @click="emit('focusBranch')">
            <Icon name="focus" :size="16" /><span>{{ t('聚焦分支') }}</span><kbd>F</kbd>
          </button>
          <div class="menu-rule"></div>
          <button v-if="customWidth" type="button" @click="emit('resetWidth')"><span>{{ t('恢复默认卡片宽度') }}</span></button>
          <button v-for="[action, label, ...keys] in availableMovements" :key="action" type="button" @click="emit('arrange', action)">
            <span>{{ t(label) }}</span><kbd :title="shortcutName(...keys)">{{ shortcutLabel(...keys) }}</kbd>
          </button>
          <button type="button" @click="emit('move')"><span>{{ t('移动到…') }}</span></button>
          <button type="button" class="danger-text" @click="emit('delete', task)">
            <span>{{ t(graph.topics.get(topic.key)?.children.length ? '删除分支…' : '删除主题…') }}</span>
          </button>
        </template>
        <button v-else type="button" @click="emit('editProject', topic.projectId)">
          <Icon name="edit" :size="16" /><span>{{ t('编辑当前项目') }}</span>
        </button>
      </template>
    </template>
    <template v-if="!choosingStatus && !reviewing && branches">
      <div class="menu-rule"></div>
      <button type="button" @click="emit('copy', 'markdown')"><span>{{ t('复制 Markdown') }}</span></button>
      <button type="button" @click="emit('copy', 'json')"><span>{{ t('复制 Weave JSON') }}</span></button>
    </template>
  </div>
</template>

<style>
.mind-menu-list {
  position: absolute;
  z-index: 4;
  width: min(198px, calc(100% - 16px));
  max-height: calc(100% - 16px);
  overflow: auto;
  padding: 6px;
  border: 1px solid var(--ui-line);
  border-radius: 11px;
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-menu);
  transform-origin: top right;
}
.mind-menu-list button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 31px;
  padding: 4px 8px;
  border: 0;
  border-radius: var(--ui-radius-sm);
  background: transparent;
  text-align: left;
  font-size: 12px;
}
.mind-menu-list button svg { color: var(--ui-icon-muted); }
.mind-menu-list button span { flex: 1; }
.mind-menu-list button:hover:not(:disabled) { background: var(--ui-hover); }
.mind-status-menu { width: min(146px, calc(100% - 16px)); }
.mind-status-menu button[data-state] svg { color: var(--state-color); }
.mind-status-menu button[data-state]:hover:not(:disabled) { background: var(--state-tint); }
.mind-status-menu button[data-state][aria-pressed="true"] { color: var(--state-color); background: var(--state-tint); font-weight: 600; }
.mind-menu-list button:focus-visible { outline-offset: -2px; }
.mind-menu-list button.danger-text { color: var(--ui-danger); }
.menu-rule { height: 1px; margin: 4px; background: var(--ui-line-subtle); }
</style>
