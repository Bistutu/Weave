<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { prefersReducedMotion } from './focusTrap'
import type { Project } from './model'
import { shortcutLabel, shortcutName } from './shortcuts'
import { t } from './locale'

export type ProjectMenuAction = 'edit' | 'add' | 'up' | 'down' | 'interop' | 'roadmap' | 'archive' | 'remove'

const props = defineProps<{
  menu: { project: Project; e: MouseEvent | KeyboardEvent }
  projects: readonly Project[]
}>()
const emit = defineEmits<{
  close: []
  edit: [project: Project, remove?: boolean]
  add: [projectId: number]
  move: [projectId: number, down: boolean]
  interop: [project: Project]
  roadmap: [project: Project]
  archive: [project: Project]
}>()

const visible = ref(true)
let closing = false
const triggerButton = () => (props.menu.e.target as Element | null)?.closest<HTMLElement>('button')

function dismiss(restore = false) {
  if (closing) return
  closing = true
  const trigger = restore ? triggerButton() : undefined
  if (prefersReducedMotion()) {
    emit('close')
    trigger?.focus({ preventScroll: true })
    return
  }
  visible.value = false
  trigger?.focus({ preventScroll: true })
}

function onMenuBeforeLeave(el: Element) {
  el.setAttribute('aria-hidden', 'true')
  el.setAttribute('inert', '')
}

function onMenuAfterLeave() {
  if (closing) emit('close')
}

function run(action: ProjectMenuAction) {
  if (closing) return
  closing = true
  const p = props.menu.project
  if (action === 'up' || action === 'down') triggerButton()?.focus({ preventScroll: true })
  emit('close')
  if (action === 'add') emit('add', p.id)
  else if (action === 'up' || action === 'down') emit('move', p.id, action === 'down')
  else if (action === 'interop') emit('interop', p)
  else if (action === 'roadmap') emit('roadmap', p)
  else if (action === 'archive') emit('archive', p)
  else emit('edit', p, action === 'remove')
}

const archived = computed(() => Boolean(props.menu.project.archived))
const activeProjects = computed(() => props.projects.filter(item => !item.archived))
const index = computed(() => archived.value ? -1 : activeProjects.value.findIndex(item => item.id === props.menu.project.id))
const canUp = computed(() => !archived.value && index.value > 0)
const canDown = computed(() => !archived.value && index.value >= 0 && index.value < activeProjects.value.length - 1)
const panel = ref<HTMLElement>()
const events = new AbortController()

function placeMenu(el?: HTMLElement) {
  const menu = el ?? panel.value
  if (!menu) return
  const width = menu.offsetWidth
  const height = menu.offsetHeight
  const vw = window.innerWidth
  const vh = window.innerHeight
  let x = 0, y = 0
  if ('clientX' in props.menu.e && (props.menu.e.clientX || props.menu.e.clientY)) {
    x = props.menu.e.clientX
    y = props.menu.e.clientY
  } else {
    const rect = triggerButton()?.getBoundingClientRect()
    if (rect) { x = rect.right - 12; y = rect.bottom + 2 }
  }
  const openRight = x + 2 + width <= vw - 8
  const openDown = y + 2 + height <= vh - 8
  const left = openRight ? x + 2 : x - width - 2
  const top = openDown ? y + 2 : y - height - 2
  menu.style.left = Math.max(8, Math.min(left, vw - width - 8)) + 'px'
  menu.style.top = Math.max(8, Math.min(top, vh - height - 8)) + 'px'
  menu.style.transformOrigin = `${openDown ? 'top' : 'bottom'} ${openRight ? 'left' : 'right'}`
  menu.style.setProperty('--menu-enter-y', openDown ? '-4px' : '4px')
  menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
}

function onMenuEnter(el: Element) {
  placeMenu(el as HTMLElement)
}

function chooseWithKey(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape' || event.key === 'Tab') {
    event.preventDefault()
    event.stopPropagation()
    dismiss(true)
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const choices = Array.from(panel.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
  if (!choices.length) return
  event.preventDefault()
  const at = choices.findIndex(choice => choice === event.target)
  const next = event.key === 'Home' ? 0
    : event.key === 'End' ? choices.length - 1
    : (at < 0 ? 0 : (at + choices.length + (event.key === 'ArrowDown' ? 1 : -1)) % choices.length)
  choices[next].focus({ preventScroll: true })
}

onMounted(() => {
  if (panel.value && !panel.value.style.left) placeMenu()
  const opt = { signal: events.signal }
  window.addEventListener('pointerdown', (event: PointerEvent) => {
    if (event.target instanceof Node && !panel.value?.contains(event.target)) dismiss()
  }, { ...opt, capture: true })
  window.addEventListener('wheel', (event: WheelEvent) => {
    if (event.target instanceof Node && panel.value?.contains(event.target)) return
    dismiss()
  }, { ...opt, passive: true })
  window.addEventListener('resize', () => dismiss(), opt)
  window.addEventListener('blur', () => dismiss(), opt)
})
onBeforeUnmount(() => events.abort())
watch(() => props.menu, () => {
  closing = false
  visible.value = true
  void nextTick(() => placeMenu())
}, { flush: 'post' })
</script>

<template>
  <Transition name="task-menu" appear @enter="onMenuEnter" @before-leave="onMenuBeforeLeave" @after-leave="onMenuAfterLeave">
    <div v-if="visible" ref="panel" class="ui-menu project-menu-panel" role="menu" :aria-label="t('项目操作') + ' ' + menu.project.name"
      @keydown="chooseWithKey" @contextmenu.prevent>
      <button type="button" role="menuitem" class="ui-menu-item" @click="run('edit')">
        <span class="ui-menu-icon"><Icon name="edit" :size="15" /></span>
        <span class="ui-menu-label">{{ t('编辑项目') }}</span>
        <span class="ui-menu-trailing"><kbd aria-hidden="true">F2</kbd></span>
      </button>
      <button v-if="!archived" type="button" role="menuitem" class="ui-menu-item" @click="run('add')">
        <span class="ui-menu-icon"><Icon name="plus" :size="15" /></span>
        <span class="ui-menu-label">{{ t('新建任务') }}</span>
      </button>
      <template v-if="canUp || canDown">
        <div class="ui-menu-rule" role="separator"></div>
        <button v-if="canUp" type="button" role="menuitem" class="ui-menu-item" @click="run('up')">
          <span class="ui-menu-icon"><Icon name="arrow-up" :size="15" /></span>
          <span class="ui-menu-label">{{ t('上移') }}</span>
          <span class="ui-menu-trailing"><kbd aria-hidden="true" :title="shortcutName('Alt', '↑')">{{ shortcutLabel('Alt', '↑') }}</kbd></span>
        </button>
        <button v-if="canDown" type="button" role="menuitem" class="ui-menu-item" @click="run('down')">
          <span class="ui-menu-icon"><Icon name="arrow-down" :size="15" /></span>
          <span class="ui-menu-label">{{ t('下移') }}</span>
          <span class="ui-menu-trailing"><kbd aria-hidden="true" :title="shortcutName('Alt', '↓')">{{ shortcutLabel('Alt', '↓') }}</kbd></span>
        </button>
      </template>
      <div class="ui-menu-rule" role="separator"></div>
      <button type="button" role="menuitem" class="ui-menu-item" @click="run('interop')">
        <span class="ui-menu-icon"><Icon name="export" :size="15" /></span>
        <span class="ui-menu-label">{{ t('导入 / 导出…') }}</span>
      </button>
      <button type="button" role="menuitem" class="ui-menu-item" @click="run('roadmap')">
        <span class="ui-menu-icon"><Icon name="external" :size="15" /></span>
        <span class="ui-menu-label">{{ t('导出只读路线图 (.html)') }}</span>
      </button>
      <button type="button" role="menuitem" class="ui-menu-item" @click="run('archive')">
        <span class="ui-menu-icon"><Icon name="archive" :size="15" /></span>
        <span class="ui-menu-label">{{ t(archived ? '取消归档' : '归档项目') }}</span>
      </button>
      <div class="ui-menu-rule" role="separator"></div>
      <button type="button" role="menuitem" class="ui-menu-item danger" @click="run('remove')">
        <span class="ui-menu-icon"><Icon name="trash" :size="15" /></span>
        <span class="ui-menu-label">{{ t('删除项目…') }}</span>
      </button>
    </div>
  </Transition>
</template>

<style>
.project-menu-panel {
  width: min(220px, calc(100vw - 16px));
  transform-origin: top left;
}
</style>
