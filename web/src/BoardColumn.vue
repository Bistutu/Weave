<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { cardMarkersHeight, cardTitleHeight, hasCardMarkers } from './cardWidths'
import { firstAtOrAfter } from './layout'
import { inheritsCompletion, taskState, toggledCompletion } from './completion'
import { priorityLabels, statusLabels } from './model'
import { taskLocation } from './taskLocation'
import { t } from './locale'
import type { Project, Status, Task, TaskIndex } from './model'

const now = new Date()
const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
const dueDay = (iso?: string) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : '')

const props = defineProps<{
  status: Status; tasks: Task[]; index: TaskIndex; projects: Map<number, Project>; projectId?: number; selected: number | null
  dragging: number | null; busy: boolean; cardFontSize: number; singleKeyShortcuts?: boolean
}>()
const emit = defineEmits<{
  select: [number]; start: [number | null]; move: [Task, Status]; reorder: [Task, Task, 'before' | 'after']; add: [Status]; remove: [Task]; navigate: [Status, -1 | 1, number]
}>()
const scroller = ref<HTMLElement>()
const top = ref(0)
const viewportHeight = ref(0)
const width = ref(232)
const canDrop = ref(false)
const dropTarget = ref<{ taskId: number; position: 'before' | 'after' } | null>(null)
const focused = ref<number | null>(null)
const pendingIds = computed<ReadonlySet<number>>(prev => {
  const pending = props.index.pending
  if (!pending.size) return prev?.size === 0 ? prev : new Set()
  const ids: number[] = []
  for (let i = 0; i < props.tasks.length; i++) {
    const id = props.tasks[i].id
    if (pending.has(id)) ids.push(id)
  }
  if (prev && prev.size === ids.length && ids.every(id => prev.has(id))) return prev
  return new Set(ids)
})
const layout = computed(() => {
  const pending = pendingIds.value
  let bottom = 0
  const rows = new Map<number, number>()
  const cards = props.tasks.map((task, index) => {
    const minimum = (pending.has(task.id) ? 60 : 40) + props.cardFontSize +
      (hasCardMarkers(task) ? cardMarkersHeight : 0)
    const height = cardTitleHeight(task.title, width.value, minimum, props.cardFontSize)
    const card = { task, top: bottom, height }
    rows.set(task.id, index)
    bottom += height + 8
    return card
  })
  return { cards, height: bottom, rows }
})
const rowFor = (id: number | null) => layout.value.rows.get(id ?? 0) ?? -1
const retained = computed(() => [...new Set([rowFor(focused.value), rowFor(props.dragging)])]
  .filter(row => row >= 0).sort((a, b) => a - b))
const visibleBand = computed(() => Math.floor(top.value / 60) * 60)
const visible = computed(() => {
  const { cards } = layout.value
  const band = visibleBand.value
  const start = firstAtOrAfter(cards, band - 150, card => card.top + card.height)
  const end = firstAtOrAfter(cards, band + viewportHeight.value + 210, card => card.top)
  // Keep the interaction elements and their DOM order when they leave the rendered band.
  return [
    ...retained.value.filter(row => row < start).map(row => cards[row]),
    ...cards.slice(start, end),
    ...retained.value.filter(row => row >= end).map(row => cards[row]),
  ].map(card => {
    const project = props.projects.get(card.task.projectId)
    const location = taskLocation(card.task, props.index, project, props.projectId) || project?.name
    return { ...card, location, color: project?.color }
  })
})
const selectedIndex = computed(() => rowFor(props.selected))
let resize: ResizeObserver | undefined

function startDrag(event: DragEvent, task: Task) {
  if (!event.dataTransfer || props.busy) return
  event.dataTransfer.setData('text/plain', String(task.id))
  event.dataTransfer.effectAllowed = 'move'
  emit('start', task.id)
}
function over(event: DragEvent) {
  if (props.dragging === null || props.busy) return
  const task = props.index.tasks.get(props.dragging)
  if (!task) return
  if (task.status === props.status) {
    const cardEl = (event.target as Element | null)?.closest<HTMLElement>('.board-card')
    const targetId = cardEl ? Number(cardEl.dataset.task) : null
    if (targetId && targetId !== task.id) {
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      const rect = cardEl!.getBoundingClientRect()
      dropTarget.value = { taskId: targetId, position: event.clientY < rect.top + rect.height / 2 ? 'before' : 'after' }
      canDrop.value = false
    } else {
      dropTarget.value = null
    }
    return
  }
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dropTarget.value = null
  canDrop.value = true
}
function leave(event: DragEvent) {
  const host = event.currentTarget as Element
  const related = event.relatedTarget as Node | null
  if (related && host.contains(related)) return
  if (!related) {
    const rect = host.getBoundingClientRect()
    if (event.clientX >= rect.left && event.clientX <= rect.right &&
        event.clientY >= rect.top && event.clientY <= rect.bottom) return
  }
  canDrop.value = false
  dropTarget.value = null
}
function drop(event: DragEvent) {
  if (props.dragging === null) return
  event.preventDefault()
  const reorder = dropTarget.value
  canDrop.value = false
  dropTarget.value = null
  const task = props.index.tasks.get(props.dragging)
  emit('start', null)
  if (!task || props.busy) return
  if (task.status === props.status) {
    if (reorder) {
      const targetTask = props.tasks.find(item => item.id === reorder.taskId)
      if (targetTask && targetTask.id !== task.id) emit('reorder', task, targetTask, reorder.position)
    }
    return
  }
  emit('move', task, props.status)
}

let scrollFrame = 0
function trackScroll() {
  top.value = scroller.value?.scrollTop ?? 0
}
function queueScroll() {
  if (!scrollFrame) scrollFrame = requestAnimationFrame(() => { scrollFrame = 0; trackScroll() })
}
function reveal(row: number) {
  const el = scroller.value
  const card = layout.value.cards[row]
  if (!el || !card) return
  const bottom = card.top + card.height + 8
  if (card.top < el.scrollTop || card.height >= el.clientHeight) el.scrollTop = card.top
  else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight
  el.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  trackScroll()
}
function revealSelected() { reveal(selectedIndex.value) }

function taskId(target: EventTarget | null) {
  return target instanceof HTMLButtonElement && target.classList.contains('board-card') ? Number(target.dataset.task) : null
}
async function focusCard(row: number) {
  const el = scroller.value
  const card = layout.value.cards[row]
  if (!el || !card) return false
  const previous = document.activeElement
  reveal(row)
  await nextTick()
  if (scroller.value !== el || (document.activeElement !== previous && document.activeElement !== document.body)) return false
  const button = el.querySelector<HTMLButtonElement>(`.board-card[data-task="${card.task.id}"]`)
  if (!button) return false
  button.focus({ preventScroll: true })
  return document.activeElement === button
}
function focusTask(id: number) { return focusCard(rowFor(id)) }
function focusNear(offset: number) {
  const el = scroller.value
  const { cards } = layout.value
  if (!el || !cards.length) return
  const row = firstAtOrAfter(cards, el.scrollTop + offset, card => card.top + card.height)
  void focusCard(Math.min(row, cards.length - 1))
}
function navigateByKey(event: KeyboardEvent) {
  const el = scroller.value
  if (!el || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const row = rowFor(taskId(event.target))
  if (event.target !== el && row < 0) return
  const { cards } = layout.value
  const currentTask = row >= 0 ? cards[row]?.task : undefined
  if (currentTask && !props.busy && props.singleKeyShortcuts !== false && event.key.toLowerCase() === 'd') {
    if (!inheritsCompletion(currentTask, props.index)) {
      event.preventDefault()
      emit('move', currentTask, toggledCompletion(currentTask.status))
    }
    return
  }
  if (currentTask && !props.busy && (event.key === 'Delete' || event.key === 'Backspace')) {
    event.preventDefault()
    emit('remove', currentTask)
    return
  }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault()
    const card = cards[row]
    const offset = card ? card.top + card.height / 2 - el.scrollTop : 0
    emit('navigate', props.status, event.key === 'ArrowLeft' ? -1 : 1, Math.max(0, Math.min(offset, el.clientHeight)))
    return
  }
  if (!cards.length) return
  let next: number
  if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = cards.length - 1
  else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    next = row < 0 ? firstAtOrAfter(cards, el.scrollTop, card => card.top + card.height) :
      row + (event.key === 'ArrowUp' ? -1 : 1)
  } else return
  event.preventDefault()
  const target = Math.max(0, Math.min(next, cards.length - 1))
  if (target !== row || event.key === 'Home' || event.key === 'End') void focusCard(target)
}

defineExpose({ status: props.status, focusTask, focusNear })
watch([() => props.selected, selectedIndex], revealSelected, { flush: 'post' })
watch(() => props.tasks, async () => { await nextTick(); trackScroll() })
watch(() => props.dragging, id => { if (id === null) { canDrop.value = false; dropTarget.value = null } })
onMounted(() => {
  if (!scroller.value) return
  const el = scroller.value
  function measure() {
    const prevWidth = width.value
    viewportHeight.value = el.clientHeight
    if (el.clientWidth > 0) width.value = el.clientWidth
    trackScroll()
    if (el.clientWidth > 0 && el.clientWidth !== prevWidth && selectedIndex.value >= 0) void nextTick(revealSelected)
  }
  resize = new ResizeObserver(measure)
  resize.observe(el)
  measure()
  void nextTick(revealSelected)
})
onBeforeUnmount(() => { cancelAnimationFrame(scrollFrame); resize?.disconnect() })
</script>

<template>
  <section class="board-column" :class="{ 'drop-target': canDrop }" :data-column="status"
    :aria-label="t(statusLabels[status])" @dragenter="over" @dragover="over" @dragleave="leave" @drop="drop">
    <header class="board-col-header">
      <div class="task-state" :data-state="status"><Icon :name="status" :size="16" /></div>
      <h2>{{ t(statusLabels[status]) }}</h2>
      <span class="board-count">{{ tasks.length }}</span>
      <button class="icon-button" type="button" :aria-label="t('在{status}新建任务', { status: t(statusLabels[status]) })"
        :title="t('在{status}新建任务', { status: t(statusLabels[status]) })" @click="emit('add', status)">
        <Icon name="plus" :size="16" />
      </button>
    </header>
    <div ref="scroller" class="board-col-scroll" tabindex="0" @scroll.passive="queueScroll" @keydown="navigateByKey"
      @focusin="focused = taskId($event.target)" @focusout="focused = null">
      <div v-if="tasks.length" class="board-extent" :style="{ height: layout.height + 'px' }">
        <button v-for="{ task, top: cardTop, height, location, color } in visible" :key="task.id" class="board-card" type="button"
          :draggable="!busy && !inheritsCompletion(task, index)"
          :data-task="task.id" :data-state="taskState(task, index)"
          :data-drop-position="dropTarget?.taskId === task.id ? dropTarget.position : undefined"
          :title="inheritsCompletion(task, index) ? task.title + ' · ' + t('随上级任务完成') : task.title" data-testid="board-card" :aria-pressed="selected === task.id"
          :class="{ selected: selected === task.id }" :style="{ transform: 'translateY(' + cardTop + 'px)', height: height + 'px' }"
          @click="emit('select', task.id)" @dragstart="startDrag($event, task)" @dragend="emit('start', null)">
          <span v-if="index.pending.has(task.id)" class="task-state"><Icon name="blocked" :size="14" />{{ t('受阻') }}</span>
          <span class="board-title">{{ task.title }}</span>
          <span v-if="task.markers?.length" class="board-markers" :aria-label="t('表情标记')">
            <span v-for="emoji in task.markers" :key="emoji" class="board-marker">{{ emoji }}</span>
          </span>
          <span class="board-meta">
            <span class="board-project" :title="location"><i :data-color="color"></i>
              <span>{{ location }}</span>
            </span>
            <span class="board-meta-right">
              <span v-if="task.activeRun" class="agent-run-dot" data-testid="agent-run-dot"
                :data-run-status="task.activeRun.status"
                :title="t('Agent 运行中：{name}', { name: task.activeRun.agentName })">
                <i aria-hidden="true"></i><span>{{ task.activeRun.agentName }}</span>
              </span>
              <span v-if="dueDay(task.dueAt)" class="board-due" :class="{ overdue: dueDay(task.dueAt) < todayIso && taskState(task, index) !== 'done' }"
                :title="task.dueAt">{{ dueDay(task.dueAt).slice(5) }}</span>
              <span v-if="task.priority" class="board-priority" :data-priority="task.priority">{{ t(priorityLabels[task.priority]) }}</span>
              <span v-if="task.owner" class="node-owner">{{ task.owner }}</span>
            </span>
          </span>
        </button>
      </div>
      <button v-else type="button" class="board-empty" :disabled="busy" @click="emit('add', status)">
        <Icon name="plus" :size="13" /><span>{{ t('添加任务') }}</span>
      </button>
    </div>
  </section>
</template>
