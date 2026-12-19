<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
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

const triggerButton = () => (props.menu.e.target as Element | null)?.closest<HTMLElement>('button')

function dismiss(restore = false) {
  const trigger = restore ? triggerButton() : undefined
  emit('close')
  trigger?.focus({ preventScroll: true })
}

function run(action: ProjectMenuAction) {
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

const index = computed(() => props.projects.findIndex(item => item.id === props.menu.project.id))
const canUp = computed(() => index.value > 0)
const canDown = computed(() => index.value >= 0 && index.value < props.projects.length - 1)
const panel = ref<HTMLElement>()
const events = new AbortController()

function placeMenu() {
  const menu = panel.value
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
  const left = x + 2 + width <= vw - 8 ? x + 2 : x - width - 2
  const top = y + 2 + height <= vh - 8 ? y + 2 : y - height - 2
  menu.style.left = Math.max(8, Math.min(left, vw - width - 8)) + 'px'
  menu.style.top = Math.max(8, Math.min(top, vh - height - 8)) + 'px'
  menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
}

function chooseWithKey(event: KeyboardEvent) {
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
  placeMenu()
  const opt = { signal: events.signal }
  window.addEventListener('pointerdown', (event: PointerEvent) => {
    if (event.target instanceof Node && !panel.value?.contains(event.target)) dismiss()
  }, { ...opt, capture: true })
  window.addEventListener('resize', () => dismiss(), opt)
  window.addEventListener('blur', () => dismiss(), opt)
})
onBeforeUnmount(() => events.abort())
watch(() => props.menu, placeMenu, { flush: 'post' })
</script>

<template>
  <div ref="panel" class="project-menu" role="menu" :aria-label="t('项目操作') + ' ' + menu.project.name"
    @keydown="chooseWithKey" @contextmenu.prevent>
    <button type="button" role="menuitem" @click="run('edit')">
      <Icon name="edit" :size="15" /><span>{{ t('编辑项目') }}</span><kbd>F2</kbd>
    </button>
    <button type="button" role="menuitem" @click="run('add')">
      <Icon name="plus" :size="15" /><span>{{ t('新建任务') }}</span>
    </button>
    <template v-if="canUp || canDown">
      <div class="menu-rule" role="separator"></div>
      <button v-if="canUp" type="button" role="menuitem" @click="run('up')">
        <span>{{ t('上移') }}</span><kbd :title="shortcutName('Alt', '↑')">{{ shortcutLabel('Alt', '↑') }}</kbd>
      </button>
      <button v-if="canDown" type="button" role="menuitem" @click="run('down')">
        <span>{{ t('下移') }}</span><kbd :title="shortcutName('Alt', '↓')">{{ shortcutLabel('Alt', '↓') }}</kbd>
      </button>
    </template>
    <div class="menu-rule" role="separator"></div>
    <button type="button" role="menuitem" @click="run('interop')">
      <Icon name="export" :size="15" /><span>{{ t('导入 / 导出…') }}</span>
    </button>
    <button type="button" role="menuitem" @click="run('roadmap')">
      <Icon name="external" :size="15" /><span>{{ t('导出只读路线图 (.html)') }}</span>
    </button>
    <button type="button" role="menuitem" @click="run('archive')">
      <Icon name="export" :size="15" /><span>{{ t(menu.project.archived ? '取消归档' : '归档项目') }}</span>
    </button>
    <button type="button" role="menuitem" class="danger-text" @click="run('remove')">
      <Icon name="trash" :size="15" /><span>{{ t('删除项目…') }}</span>
    </button>
  </div>
</template>
