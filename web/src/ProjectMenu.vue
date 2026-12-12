<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import type { Project } from './model'
import { shortcutLabel, shortcutName } from './shortcuts'

export type ProjectMenuAction = 'edit' | 'add' | 'up' | 'down' | 'remove'

const props = defineProps<{
  menu: { project: Project; e: MouseEvent }
  projects: readonly Project[]
}>()
const emit = defineEmits<{
  close: []
  action: [action: ProjectMenuAction]
}>()

function dismiss(restore = false) {
  const trigger = restore ? (props.menu.e.target as Element | null)?.closest<HTMLElement>('button') : undefined
  emit('close')
  trigger?.focus({ preventScroll: true })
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
  const { clientX: x, clientY: y } = props.menu.e
  const left = x + 2 + width <= vw - 8 ? x + 2 : x - width - 2
  const top = y + 2 + height <= vh - 8 ? y + 2 : y - height - 2
  menu.style.left = Math.max(8, Math.min(left, vw - width - 8)) + 'px'
  menu.style.top = Math.max(8, Math.min(top, vh - height - 8)) + 'px'
  menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
}

function chooseWithKey(event: KeyboardEvent) {
  if (event.key === 'Escape') {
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
  <div ref="panel" class="project-menu" role="menu" :aria-label="'项目操作 ' + menu.project.name"
    @keydown="chooseWithKey" @contextmenu.prevent>
    <button type="button" role="menuitem" @click="emit('action', 'edit')">
      <Icon name="edit" :size="15" /><span>编辑项目</span><kbd>F2</kbd>
    </button>
    <button type="button" role="menuitem" @click="emit('action', 'add')">
      <Icon name="plus" :size="15" /><span>新建任务</span>
    </button>
    <template v-if="canUp || canDown">
      <div class="menu-rule" role="separator"></div>
      <button v-if="canUp" type="button" role="menuitem" @click="emit('action', 'up')">
        <span>上移</span><kbd :title="shortcutName('Alt', '↑')">{{ shortcutLabel('Alt', '↑') }}</kbd>
      </button>
      <button v-if="canDown" type="button" role="menuitem" @click="emit('action', 'down')">
        <span>下移</span><kbd :title="shortcutName('Alt', '↓')">{{ shortcutLabel('Alt', '↓') }}</kbd>
      </button>
    </template>
    <div class="menu-rule" role="separator"></div>
    <button type="button" role="menuitem" class="danger-text" @click="emit('action', 'remove')">
      <Icon name="trash" :size="15" /><span>删除项目…</span>
    </button>
  </div>
</template>
