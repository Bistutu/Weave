<script lang="ts">
import { message } from './api'

export interface TopicMenuAnchor {
  view: DOMRectReadOnly
  bounds: DOMRectReadOnly
  statusOnly: boolean
  point?: { x: number; y: number }
}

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
  menuAnchor: { value: TopicMenuAnchor | undefined },
  nextRequest: () => number,
  getRequest: () => number,
  invalidateInlineOpening: () => void,
  closeActions: () => void,
  point?: { x: number; y: number },
) {
  invalidateInlineOpening()
  if (menuAnchor.value?.statusOnly === statusOnly && key === ctx.active.value && !point) { closeActions(); return }
  const kept = ctx.selectedKeys.value?.has(key)
  const select = key !== ctx.active.value || Boolean(ctx.selectedKeys.value && !kept)
  if (select) ctx.choose(key, false, kept)
  else ctx.closeMenu()
  const request = nextRequest(), scope = ctx.diagramKey.value
  const current = () => request === getRequest() && key === ctx.active.value && scope === ctx.diagramKey.value && !ctx.busy.value && !ctx.inline.value
  try {
    if (select) await ctx.camera.reveal(key)
    const view = ctx.viewport.value
    if (current()) {
      menuAnchor.value = view && anchor.isConnected
        ? { view: view.getBoundingClientRect(), bounds: anchor.getBoundingClientRect(), statusOnly, ...(point ? { point } : {}) }
        : undefined
    }
  } catch (e) { if (current()) ctx.error.value = message(e) }
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import type { Outline, Topic } from './outline'
import { statuses, statusLabels } from './model'
import type { Status, Task } from './model'
import type { PlanFormat } from './branchClipboard'
import { prefersReducedMotion } from './focusTrap'
import { shortcutLabel, shortcutName } from './shortcuts'
import { t } from './locale'

const props = defineProps<{
  anchor: TopicMenuAnchor
  topic: Topic
  graph: Outline
  focusedTask: number | null
  branches: number
  changing: boolean
  inherited: boolean
  canFoldCompleted: boolean
}>()
const emit = defineEmits<{
  close: []
  details: []; locate: [id: number]; move: []
  status: [task: Task, status: Status]; marks: []; foldCompleted: []; add: [action: 'after' | 'child']
  rename: []; focusBranch: []; editProject: [id: number]
  copy: [format: PlanFormat]
  copyLink: []
  clone: []
  startFocus: [id: number]
  delete: [task: Task]
}>()

const task = computed(() => props.topic.task)
const visible = ref(true)
let closing = false
let pendingSubmenuFocus = false
const panel = ref<HTMLElement>()
const submenuPanel = ref<HTMLElement>()
const statusTrigger = ref<HTMLButtonElement>()
const statusSubmenuOpen = ref(false)
const drilldown = ref(false)
const isStatusPanel = computed(() => props.anchor.statusOnly || drilldown.value)
const events = new AbortController()
let openTimer = 0
let closeTimer = 0

const isNarrowViewport = () => window.innerWidth < 520

function clearTimers() {
  clearTimeout(openTimer)
  clearTimeout(closeTimer)
  openTimer = 0
  closeTimer = 0
}

function requestClose() {
  if (closing) return
  closing = true
  clearTimers()
  statusSubmenuOpen.value = false
  if (prefersReducedMotion()) emit('close')
  else visible.value = false
}

function onPanelBeforeLeave(el: Element) {
  el.setAttribute('aria-hidden', 'true')
  el.setAttribute('inert', '')
}

function onPanelAfterLeave() {
  if (closing) emit('close')
}

function focusFirstItem(container: HTMLElement | undefined, preferChecked = false) {
  if (!container) return
  const target = (preferChecked ? container.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)') : null)
    ?? container.querySelector<HTMLElement>('button:not(:disabled)')
  target?.focus({ preventScroll: true })
}

function placeMenu(focus = true, el?: HTMLElement) {
  const menu = el ?? panel.value
  if (!menu) return
  const { bounds, point, statusOnly } = props.anchor
  const w = menu.offsetWidth
  const h = menu.offsetHeight
  const vw = window.innerWidth
  const vh = window.innerHeight
  const clamp = (v: number, max: number) => Math.max(8, Math.min(v, max - 8)) + 'px'

  if (point && !statusOnly) {
    const openRight = point.x + 2 + w <= vw - 8
    const openDown = point.y + 2 + h <= vh - 8
    const left = openRight ? point.x + 2 : point.x - w - 2
    const top = openDown ? point.y + 2 : point.y - h - 2
    menu.style.left = clamp(left, vw - w)
    menu.style.top = clamp(top, vh - h)
    menu.style.transformOrigin = `${openDown ? 'top' : 'bottom'} ${openRight ? 'left' : 'right'}`
    menu.style.setProperty('--menu-enter-y', openDown ? '-4px' : '4px')
  } else {
    const below = bounds.bottom + 6
    const above = bounds.top - h - 6
    const openDown = below + h <= vh - 8
    const top = openDown ? below : above
    const alignLeft = statusOnly ? bounds.left + w <= vw - 8 : bounds.right - w < 8
    const preferredLeft = alignLeft ? bounds.left : bounds.right - w
    menu.style.left = clamp(preferredLeft, vw - w)
    menu.style.top = clamp(top, vh - h)
    menu.style.transformOrigin = `${openDown ? 'top' : 'bottom'} ${alignLeft ? 'left' : 'right'}`
    menu.style.setProperty('--menu-enter-y', openDown ? '-4px' : '4px')
  }

  if (focus) focusFirstItem(menu, isStatusPanel.value)
}

function onPanelEnter(el: Element) {
  placeMenu(true, el as HTMLElement)
}

function placeSubmenu(focus = false, el?: HTMLElement) {
  const menu = panel.value
  const sub = el ?? submenuPanel.value
  const trigger = statusTrigger.value
  if (!menu || !sub || !trigger) return
  const menuRect = menu.getBoundingClientRect()
  const triggerRect = trigger.getBoundingClientRect()
  const subW = sub.offsetWidth
  const subH = sub.offsetHeight
  const vw = window.innerWidth
  const vh = window.innerHeight

  const rightX = menuRect.right - 2
  const openRight = rightX + subW <= vw - 8
  const left = openRight ? rightX : Math.max(8, menuRect.left - subW + 2)
  const top = Math.max(8, Math.min(triggerRect.top - 5, vh - subH - 8))
  sub.style.left = left + 'px'
  sub.style.top = top + 'px'
  sub.style.transformOrigin = openRight ? 'top left' : 'top right'
  sub.style.setProperty('--menu-enter-x', openRight ? '-4px' : '4px')
  sub.style.setProperty('--menu-enter-y', '0px')
  if (focus) focusFirstItem(sub, true)
}

function onSubmenuEnter(el: Element) {
  placeSubmenu(pendingSubmenuFocus, el as HTMLElement)
  pendingSubmenuFocus = false
}

function openStatusSubmenu(focus = false) {
  if (!task.value || props.changing || props.inherited || closing) return
  clearTimers()
  if (isNarrowViewport()) {
    statusSubmenuOpen.value = false
    drilldown.value = true
    return
  }
  pendingSubmenuFocus = focus
  if (statusSubmenuOpen.value) {
    placeSubmenu(focus)
    pendingSubmenuFocus = false
    return
  }
  statusSubmenuOpen.value = true
}

function closeStatusSubmenu(restoreFocus = false) {
  clearTimers()
  statusSubmenuOpen.value = false
  if (restoreFocus) statusTrigger.value?.focus({ preventScroll: true })
}

function exitDrilldown() {
  drilldown.value = false
  void nextTick(() => {
    placeMenu(false)
    statusTrigger.value?.focus({ preventScroll: true })
  })
}

function toggleStatusSubmenu() {
  if (!task.value || props.changing || props.inherited || closing) return
  if (isNarrowViewport()) {
    openStatusSubmenu(true)
    return
  }
  if (statusSubmenuOpen.value) closeStatusSubmenu(false)
  else openStatusSubmenu(true)
}

function scheduleOpenStatus() {
  if (props.changing || props.inherited || closing || isNarrowViewport()) return
  clearTimeout(closeTimer)
  closeTimer = 0
  if (statusSubmenuOpen.value) return
  clearTimeout(openTimer)
  openTimer = window.setTimeout(() => {
    openTimer = 0
    openStatusSubmenu(false)
  }, 100)
}

function scheduleCloseStatus() {
  clearTimeout(openTimer)
  openTimer = 0
  if (!statusSubmenuOpen.value) return
  clearTimeout(closeTimer)
  closeTimer = window.setTimeout(() => {
    closeTimer = 0
    statusSubmenuOpen.value = false
  }, 180)
}

function cancelCloseStatus() {
  clearTimeout(closeTimer)
  closeTimer = 0
}

function onMainPointerOver(event: PointerEvent) {
  const item = (event.target as Element | null)?.closest('[role="menuitem"]')
  if (!item || item === statusTrigger.value) return
  if (statusSubmenuOpen.value) scheduleCloseStatus()
}

function navigateList(container: HTMLElement | undefined, event: KeyboardEvent) {
  const list = [...container?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []]
  if (!list.length) return false
  const k = event.key
  if (k !== 'ArrowDown' && k !== 'ArrowUp' && k !== 'Home' && k !== 'End') return false
  event.preventDefault()
  event.stopPropagation()
  const at = list.indexOf(event.target as HTMLButtonElement)
  const next = k === 'Home' ? 0
    : k === 'End' ? list.length - 1
    : at < 0 ? 0 : (at + list.length + (k === 'ArrowDown' ? 1 : -1)) % list.length
  list[next].focus({ preventScroll: true })
  return true
}

function onMenuKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  const k = event.key
  if (k === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    if (drilldown.value && !props.anchor.statusOnly) exitDrilldown()
    else requestClose()
    return
  }
  if (k === 'Tab') {
    event.preventDefault()
    event.stopPropagation()
    requestClose()
    return
  }
  if (k === 'ArrowLeft' && drilldown.value && !props.anchor.statusOnly) {
    event.preventDefault()
    event.stopPropagation()
    exitDrilldown()
    return
  }
  if (k === 'ArrowRight' && !isStatusPanel.value && event.target === statusTrigger.value) {
    event.preventDefault()
    event.stopPropagation()
    openStatusSubmenu(true)
    return
  }
  if (navigateList(panel.value, event)) {
    if (statusSubmenuOpen.value && document.activeElement !== statusTrigger.value) {
      closeStatusSubmenu(false)
    }
  }
}

function onSubmenuKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  const k = event.key
  if (k === 'ArrowLeft' || k === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeStatusSubmenu(true)
    return
  }
  if (k === 'Tab') {
    event.preventDefault()
    event.stopPropagation()
    requestClose()
    return
  }
  navigateList(submenuPanel.value, event)
}

onMounted(() => {
  if (panel.value && !panel.value.style.left) placeMenu(true)
  const opt = { signal: events.signal }
  window.addEventListener('pointerdown', (event: PointerEvent) => {
    const target = event.target
    if (!(target instanceof Element)) return
    if (panel.value?.contains(target) || submenuPanel.value?.contains(target)) return
    if (target.closest('.topic-more, .mind-complete')) return
    requestClose()
  }, { ...opt, capture: true })
  window.addEventListener('wheel', (event: WheelEvent) => {
    const target = event.target
    if (target instanceof Node && (panel.value?.contains(target) || submenuPanel.value?.contains(target))) return
    requestClose()
  }, { ...opt, passive: true })
  window.addEventListener('resize', () => requestClose(), opt)
  window.addEventListener('blur', () => requestClose(), opt)
})

onBeforeUnmount(() => {
  clearTimers()
  events.abort()
})

watch(drilldown, open => {
  if (open) void nextTick(() => placeMenu(true))
})

watch(() => props.anchor, () => {
  closing = false
  visible.value = true
  statusSubmenuOpen.value = false
  drilldown.value = false
  void nextTick(() => placeMenu(true))
})
</script>

<template>
  <div class="ui-menu-host">
    <Teleport to="body">
      <Transition name="task-menu" appear @enter="onPanelEnter" @before-leave="onPanelBeforeLeave" @after-leave="onPanelAfterLeave">
        <div v-if="visible" ref="panel" class="ui-menu mind-menu-list" :class="{ 'mind-status-menu': isStatusPanel }" role="menu"
          :aria-label="t(isStatusPanel ? '任务状态' : '主题操作')"
          @contextmenu.prevent @pointerover="onMainPointerOver" @keydown="onMenuKeydown">
          <template v-if="isStatusPanel && task">
            <button v-if="!anchor.statusOnly" type="button" role="menuitem" class="ui-menu-item ui-menu-back" @click="exitDrilldown">
              <span class="ui-menu-icon"><Icon name="back" :size="14" /></span>
              <span class="ui-menu-label">{{ t('返回菜单') }}</span>
            </button>
            <div v-if="!anchor.statusOnly" class="ui-menu-rule" role="separator"></div>
            <button v-for="status in statuses" :key="status" type="button" role="menuitemradio" class="ui-menu-item"
              :data-state="status" :aria-checked="task.status === status"
              :disabled="changing || inherited" @click="emit('status', task, status)">
              <span class="ui-menu-icon"><Icon :name="status" :size="15" /></span>
              <span class="ui-menu-label">{{ t(statusLabels[status]) }}</span>
              <span class="ui-menu-trailing"><Icon v-if="task.status === status" name="check" :size="13" /></span>
            </button>
          </template>

          <template v-else-if="branches > 1">
            <button type="button" role="menuitem" class="ui-menu-item" @click="emit('move')">
              <span class="ui-menu-icon"><Icon name="move" :size="15" /></span>
              <span class="ui-menu-label">{{ t('移动所选分支（{count}）…', { count: branches }) }}</span>
            </button>
            <div class="ui-menu-rule" role="separator"></div>
            <button type="button" role="menuitem" class="ui-menu-item" @click="emit('copy', 'markdown')">
              <span class="ui-menu-icon"><Icon name="file-text" :size="15" /></span>
              <span class="ui-menu-label">{{ t('复制 Markdown') }}</span>
            </button>
          </template>

          <template v-else>
            <template v-if="task">
              <button type="button" role="menuitem" class="ui-menu-item" @click="emit('details')">
                <span class="ui-menu-icon"><Icon name="panel" :size="15" /></span>
                <span class="ui-menu-label">{{ t('打开任务详情') }}</span>
                <span class="ui-menu-trailing"><kbd aria-hidden="true">I</kbd></span>
              </button>
              <button type="button" role="menuitem" class="ui-menu-item" @click="emit('rename')">
                <span class="ui-menu-icon"><Icon name="edit" :size="15" /></span>
                <span class="ui-menu-label">{{ t('编辑标题') }}</span>
                <span class="ui-menu-trailing"><kbd aria-hidden="true">F2</kbd></span>
              </button>
              <button v-if="!inherited" ref="statusTrigger" type="button" role="menuitem" class="ui-menu-item"
                :data-state="task.status" :data-submenu-open="statusSubmenuOpen || undefined"
                aria-haspopup="menu" :aria-expanded="statusSubmenuOpen || drilldown" :disabled="changing"
                @pointerenter="scheduleOpenStatus" @pointerleave="scheduleCloseStatus" @click="toggleStatusSubmenu">
                <span class="ui-menu-icon"><Icon :name="task.status" :size="15" /></span>
                <span class="ui-menu-label">{{ t('更改状态') }}</span>
                <span class="ui-menu-trailing">
                  <span class="ui-menu-status-hint">{{ t(statusLabels[task.status]) }}</span>
                  <Icon name="chevron" :size="12" />
                </span>
              </button>
              <button type="button" role="menuitem" class="ui-menu-item" :disabled="changing" @click="emit('marks')">
                <span class="ui-menu-icon"><Icon name="smile" :size="15" /></span>
                <span class="ui-menu-label">{{ t('等级与表情标记') }}</span>
                <span class="ui-menu-trailing"><kbd aria-hidden="true">E</kbd></span>
              </button>
              <button type="button" role="menuitem" class="ui-menu-item" :disabled="changing" @click="emit('startFocus', task.id)">
                <span class="ui-menu-icon"><Icon name="timer" :size="15" /></span>
                <span class="ui-menu-label">{{ t('开始专注') }}</span>
                <span class="ui-menu-trailing"><kbd aria-hidden="true" :title="shortcutName('Shift', 'F')">{{ shortcutLabel('Shift', 'F') }}</kbd></span>
              </button>
              <div class="ui-menu-rule" role="separator"></div>
            </template>

            <button type="button" role="menuitem" class="ui-menu-item" @click="emit('add', 'child')">
              <span class="ui-menu-icon"><Icon name="branch" :size="15" /></span>
              <span class="ui-menu-label">{{ t('添加子任务') }}</span>
              <span class="ui-menu-trailing"><kbd aria-hidden="true" :title="shortcutName('Tab')">{{ shortcutLabel('Tab') }}</kbd></span>
            </button>
            <button v-if="task && task.id !== focusedTask" type="button" role="menuitem" class="ui-menu-item" @click="emit('add', 'after')">
              <span class="ui-menu-icon"><Icon name="sibling" :size="15" /></span>
              <span class="ui-menu-label">{{ t('添加同级任务') }}</span>
              <span class="ui-menu-trailing"><kbd aria-hidden="true" :title="shortcutName('Enter')">{{ shortcutLabel('Enter') }}</kbd></span>
            </button>

            <template v-if="task">
              <button v-if="task.id !== focusedTask" type="button" role="menuitem" class="ui-menu-item" @click="emit('focusBranch')">
                <span class="ui-menu-icon"><Icon name="focus" :size="15" /></span>
                <span class="ui-menu-label">{{ t('聚焦分支') }}</span>
                <span class="ui-menu-trailing"><kbd aria-hidden="true">F</kbd></span>
              </button>
              <button v-if="canFoldCompleted" type="button" role="menuitem" class="ui-menu-item" @click="emit('foldCompleted')">
                <span class="ui-menu-icon"><Icon name="done" :size="15" /></span>
                <span class="ui-menu-label">{{ t('收起同级已完成') }}</span>
              </button>

              <div class="ui-menu-rule" role="separator"></div>

              <button type="button" role="menuitem" class="ui-menu-item" @click="emit('move')">
                <span class="ui-menu-icon"><Icon name="move" :size="15" /></span>
                <span class="ui-menu-label">{{ t('移动到…') }}</span>
              </button>
              <button type="button" role="menuitem" class="ui-menu-item" @click="emit('clone')">
                <span class="ui-menu-icon"><Icon name="copy" :size="15" /></span>
                <span class="ui-menu-label">{{ t('克隆分支') }}</span>
                <span class="ui-menu-trailing"><kbd aria-hidden="true" :title="shortcutName('CmdOrCtrl', 'D')">{{ shortcutLabel('CmdOrCtrl', 'D') }}</kbd></span>
              </button>
              <button type="button" role="menuitem" class="ui-menu-item" @click="emit('copy', 'markdown')">
                <span class="ui-menu-icon"><Icon name="file-text" :size="15" /></span>
                <span class="ui-menu-label">{{ t('复制 Markdown') }}</span>
                <span class="ui-menu-trailing"><kbd aria-hidden="true" :title="shortcutName('CmdOrCtrl', 'C')">{{ shortcutLabel('CmdOrCtrl', 'C') }}</kbd></span>
              </button>
              <button type="button" role="menuitem" class="ui-menu-item" @click="emit('copyLink')">
                <span class="ui-menu-icon"><Icon name="link" :size="15" /></span>
                <span class="ui-menu-label">{{ t('复制 weave:// 链接') }}</span>
              </button>

              <div class="ui-menu-rule" role="separator"></div>

              <button type="button" role="menuitem" class="ui-menu-item danger" @click="emit('delete', task)">
                <span class="ui-menu-icon"><Icon name="trash" :size="15" /></span>
                <span class="ui-menu-label">{{ t(graph.topics.get(topic.key)?.children.length ? '删除分支…' : '删除任务…') }}</span>
              </button>
            </template>
            <button v-else type="button" role="menuitem" class="ui-menu-item" @click="emit('editProject', topic.projectId)">
              <span class="ui-menu-icon"><Icon name="edit" :size="15" /></span>
              <span class="ui-menu-label">{{ t('编辑当前项目') }}</span>
            </button>
          </template>
        </div>
      </Transition>

      <Transition name="task-menu" @enter="onSubmenuEnter" @before-leave="onPanelBeforeLeave">
        <div v-if="statusSubmenuOpen && task && !isStatusPanel" ref="submenuPanel"
          class="ui-menu ui-submenu mind-menu-list mind-status-menu" role="menu" :aria-label="t('任务状态')"
          @contextmenu.prevent @pointerenter="cancelCloseStatus" @pointerleave="scheduleCloseStatus" @keydown="onSubmenuKeydown">
          <button v-for="status in statuses" :key="status" type="button" role="menuitemradio" class="ui-menu-item"
            :data-state="status" :aria-checked="task.status === status"
            :disabled="changing || inherited" @click="emit('status', task, status)">
            <span class="ui-menu-icon"><Icon :name="status" :size="15" /></span>
            <span class="ui-menu-label">{{ t(statusLabels[status]) }}</span>
            <span class="ui-menu-trailing"><Icon v-if="task.status === status" name="check" :size="13" /></span>
          </button>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style>
.mind-menu-list {
  width: min(232px, calc(100vw - 16px));
  transform-origin: top left;
}
.mind-status-menu {
  width: min(160px, calc(100vw - 16px));
}
</style>
