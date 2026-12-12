<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { ComponentPublicInstance, CSSProperties } from 'vue'
import Icon from './Icon.vue'
import { message, workspaceResourceURL } from './api'
import { priorities, priorityLabels, statusLabels } from './model'
import type { Change, Placement, Priority, Project, Status, Task, TaskBatch, TaskIndex, TopicMoveGroup } from './model'
import { draftKey, layoutOutline, moveInOutline, outline, outlineCompletion, outlineSpacing, topicKey, topicsInScope, wouldNestInItself, workspaceKey } from './outline'
import type { FlowLayout, MindNode, Outline, TopicAction } from './outline'
import { reuseCanvasCards } from './canvasCards'
import type { CanvasCards, CardAppearance } from './canvasCards'
import { firstAtOrAfter } from './layout'
import type { Point } from './layout'
import type { BranchDrop } from './canvasLinks'
import type { DragPromoteState } from './canvasDrop'
import { useMindCamera } from './useMindCamera'
import type { TerminalGrid } from './terminalGrid'
import { isMac, shortcutLabel } from './shortcuts'
import { inheritsCompletion, taskState, toggledCompletion } from './completion'
import { completedCollectKey, groupCompletedNodes } from './completedGroups'
import type { CardSize, MotionStyle } from './preferences'
import { hasCardPreview } from './cardWidths'
import type { CanvasPosition, CanvasPositions } from './canvasPositions'
import type { CanvasFolds } from './useCanvasFolds'
import type { TaskMarks, TaskWrite } from './taskUndo'
import type { nextVisibleTask } from './taskResultNavigation'
import { readTextPaste } from './clipboardInput'
import { diagramViewLabels } from './workspaceViews'
import type { createInlineEditor, InlineEdit } from './inlineDraft'
import type { PlanFormat } from './branchClipboard'

const ShortcutGuideDialog = defineAsyncComponent(() => import('./ShortcutGuideDialog.vue'))
const CanvasOverview = defineAsyncComponent(() => import('./CanvasOverview.vue'))
const CanvasZoomControls = defineAsyncComponent(() => import('./CanvasZoomControls.vue'))
const MoveTopicDialog = defineAsyncComponent(() => import('./MoveTopicDialog.vue'))
const DeleteTopicDialog = defineAsyncComponent(() => import('./DeleteTopicDialog.vue'))

const props = defineProps<{
  projects: Project[]; tasks: Task[]; graph: Outline; layout: FlowLayout; results?: Task[]; projectId?: number; branch: number | null
  terminals?: typeof import('./terminalTopics')
  outlineProjections?: typeof import('./outlineProjections')
  loadOutlineProjections: () => Promise<void>
  selected: number | null; index: TaskIndex; background: 'plain' | 'dots'; motion: MotionStyle; theme: 'light' | 'dark'; changing: boolean
  cardSize: CardSize; cardWidth: number | null; cardHeight: number | null; cardFontSize: number; showOwner: boolean; showLevels: boolean
  positions: CanvasPositions; folds: CanvasFolds; resumePosition: boolean
  toolbar?: HTMLElement; tools?: HTMLElement; inspecting: boolean
  create: (batch: TaskBatch, published?: () => void) => Promise<Change>; refresh: () => Promise<void>
  writeTask: (task: Task, mutation: TaskWrite) => Promise<Change | undefined>
  writeTopicGroups: (moves: TopicMoveGroup[], id: number) => Promise<Change | undefined>
  captureViewFocus: () => () => boolean
  pastePlan: (text: string, projectId: number, parentId?: number) => Promise<void>
}>()
const emit = defineEmits<{
  select: [id: number | null]; branch: [id: number | null]; details: [id: number]
  clearFilters: []; createTask: []; editProject: [id: number]; status: [task: Task, status: Status]; marks: [task: Task, marks: TaskMarks]
  returnToMap: []
  toggleTerminals: []; reviewBranch: [id: number]; locateInDiagram: [id: number]; dependencies: [id: number]
  cardWidth: [width: number | null]; cardHeight: [height: number | null]; attachImages: [id: number, files: File[]]
}>()

const emptyFolds = new Set<string>()
const revealedColumns = shallowRef(new Set<string>())
const resizing = shallowRef<{ id: number; axis: 'x' | 'y'; pointer: number; pos: number; start: number; size: number }>()
const base = computed(() => props.graph)
const moveGraph = computed(() => base.value.root === workspaceKey ? base.value : outline(props.projects, props.tasks))
const active = ref(props.selected ? topicKey(props.selected) : base.value.root)
const selectedKeys = shallowRef<ReadonlySet<string>>()
const inline = shallowRef<InlineEdit>()
const openingInline = shallowRef<{ scope?: string }>()
const InlineTopicForm = shallowRef<typeof import('./InlineTopicForm.vue')['default']>()
const text = ref('')
let inlineEditor: ReturnType<typeof createInlineEditor> | undefined
let inlineRequest: object | undefined
const busy = ref(false)
const error = ref('')
const conflict = ref(false)
const help = ref(false)
const overviewOpen = ref(false)
const chooser = shallowRef<{ task: Task; roots: Task[] }>()
const pendingDeletion = shallowRef<Task>()
const menuContent = shallowRef<typeof import('./TopicMenu.vue')['default']>()
const menuAnchor = shallowRef<{ view: DOMRectReadOnly; bounds: DOMRectReadOnly; statusOnly: boolean }>()
const menuOpen = computed(() => !!menuAnchor.value || !!markAnchor.value)
let menuRequest = 0
const markContent = shallowRef<typeof import('./TaskMarkPopover.vue')['default']>()
const markAnchor = shallowRef<{ view: DOMRectReadOnly; bounds: DOMRectReadOnly }>()
const notice = ref('')
const dragged = shallowRef<{ source: string; branches: Task[]; keys: Set<string> }>()
const drop = shallowRef<BranchDrop>()
const dragPoint = shallowRef<Point>()
const promoteState = shallowRef<DragPromoteState>()
const hoveredTopic = ref<string>()
const openedForDrag = shallowRef<Set<string>>()
let dragCtrl: ReturnType<typeof import('./canvasDrop')['createMindDragController']> | undefined
const draftPlacement = computed(() => inline.value?.placement)
const display = computed(() => {
  const draft = draftPlacement.value
  const tools = props.outlineProjections
  if (!tools) return base.value
  if (draft) return tools.withOutlineDraft(base.value, draft)
  if (props.results) return tools.filterOutline(base.value, new Set(props.results.map(task => task.id)), props.projectId)
  return base.value
})
const viewWidth = ref(window.innerWidth)
const spacing = computed(() => outlineSpacing(viewWidth.value))
const grid = computed<TerminalGrid | undefined>(previous => props.terminals?.terminalGridForViewport(viewWidth.value, previous))
let sizeObserver: ResizeObserver | undefined
const inlineKey = computed(() => inline.value?.key)
const reviewing = computed(() => props.layout === 'leaves')
const solo = computed(() => props.layout === 'mind' && !!props.branch && !props.results)
const foldsInView = computed<ReadonlySet<string>>(previous =>
  props.folds.branches.value?.inView(display.value, active.value, inlineKey.value, openedForDrag.value, previous) ?? emptyFolds)
const scopedCompletion = computed<ReadonlySet<number> | undefined>(previous =>
  props.layout === 'mind' && base.value.root !== workspaceKey
    ? outlineCompletion(base.value, props.index.completed, previous) : undefined)
const ungrouped = computed(() => reviewing.value
  ? props.terminals!.layoutTerminals(base.value, grid.value!, props.results && new Set(props.results.map(task => task.id)), props.index, props.cardFontSize)
  : layoutOutline(display.value, foldsInView.value, {
    spacing: spacing.value, layout: props.layout, cardSize: props.cardSize,
    index: scopedCompletion.value ? undefined : props.index, completed: scopedCompletion.value,
    cardWidth: props.cardWidth, cardHeight: props.cardHeight, cardFontSize: props.cardFontSize,
    dependencies: props.outlineProjections?.dependencyLayout,
  }))
const completionGroups = computed(() => reviewing.value || display.value.filtered ? undefined : groupCompletedNodes(ungrouped.value))
const scene = computed(() => completionGroups.value
  ? props.folds.columns.value?.project(ungrouped.value, revealedColumns.value, completionGroups.value) ?? ungrouped.value
  : ungrouped.value)
const diagramKey = computed(() => props.layout + ':' + base.value.root)
const draftPrefix = 'parallel.topicDraft.'
const positionScope = computed(() => props.results ? null : diagramKey.value)
const zoomControlRequest = shallowRef<{ focus?: () => boolean }>()
const camera = useMindCamera(scene, active, inlineKey, () => props.motion, () => props.theme, positionScope, props.positions, {
  toolbars: () => [props.toolbar, props.tools], inspecting: () => props.inspecting,
  dragSource: () => dragged.value?.source,
  dragPreview: () => dragPoint.value && {
    point: dragPoint.value,
    drop: drop.value,
    promote: promoteState.value,
  },
  refreshDrop,
  navigate: invalidateInlineOpening,
  zoom: () => showZoom(),
  hover: () => dragged.value ? undefined : hoveredTopic.value,
})
const { viewport, canvas, visible, viewportX, viewportY, viewportWidth, dragging, zoom, origin, extent, frame, poses, ghosts, faded, pulseStart, flowing, tracedNodes } = camera
const visibleKeys = computed(() => new Set(visible.value.map(node => node.topic.key)))
watch(solo, enabled => {
  if (enabled) void props.folds.loadColumns().catch(() => undefined)
}, { immediate: true })
const cardSlots = computed<CanvasCards>(previous => {
  const locked = poses.value || inlineKey.value || dragged.value || resizing.value || busy.value || props.changing || menuOpen.value
  return reuseCanvasCards(scene.value, visible.value, previous, locked ? undefined : reusableCard, inlineKey.value)
})
function reusableCard(node: MindNode): CardAppearance | undefined {
  const key = node.topic.key
  if (node.completed || node.topic.context || key === active.value || key === hoveredTopic.value ||
    selectedKeys.value?.has(key)) return
  const state = stateFor(node)
  return state && tracedNodes.value.has(key) ? `${state}:traced` : state
}
let filteredDiagram: { key: string; position: CanvasPosition } | undefined
watch(() => [props.layout, base.value.root, Boolean(props.results)] as const, ([layout], [previous, root, filtered]) => {
  if (layout === previous) return
  hoveredTopic.value = undefined
  if (layout === 'leaves') {
    const position = filtered && camera.capturePosition()
    filteredDiagram = position ? { key: previous + ':' + root, position } : undefined
  } else if (previous === 'leaves' && props.results && filteredDiagram?.key === diagramKey.value) {
    camera.restorePosition(filteredDiagram.position)
  }
})
function firstResultNode() {
  for (const n of scene.value.nodes.values()) if (n.width && n.topic.task && !n.topic.context) return n
}
watch(() => props.results, results => {
  const n = results?.length && !props.selected && frame.value.width ? firstResultNode() : undefined
  if (n && (n.x < viewportX.value || n.x + n.width > viewportX.value + viewportWidth.value ||
    n.y < viewportY.value || n.y + n.height > viewportY.value + frame.value.height / zoom.value))
    requestAnimationFrame(() => { if (props.results === results && !props.selected && scene.value.nodes.has(n.topic.key)) void camera.reveal(n.topic.key) })
}, { flush: 'post' })
const showColumns = computed(() => props.showLevels && !reviewing.value && viewportY.value <= 70 &&
  (props.layout !== 'mind' || scene.value.columns.length >= 2))
const columns = computed(() => {
  if (!showColumns.value) return []
  const cols = scene.value.columns
  const first = firstAtOrAfter(cols, viewportX.value, col => col.right)
  const last = firstAtOrAfter(cols, viewportX.value+viewportWidth.value, col => col.left)
  return cols.slice(first, last).filter(column => column.nodes.length)
})
const activeTopic = computed(() => scene.value.nodes.get(active.value)?.topic)
const activeTask = computed(() => activeTopic.value?.task)
function groupForTask(key: string) {
  const group = completionGroups.value?.byTask.get(key)
  return group && (solo.value || group.roots > 1) ? group : undefined
}
function completedCount(key: string) {
  const group = groupForTask(key)
  if (!group) return 0
  return completedCollectKey(group, active.value, hoveredTopic.value, visibleKeys.value) === key ? group.members.length : 0
}
const selectedRoots = computed(() => selectedKeys.value
  ? [...topicsInScope(base.value, selectedKeys.value)].flatMap(topic => topic.task && selectedKeys.value!.has(topic.key) ? [topic.task] : [])
  : [])
const moveRoots = computed(() => activeTask.value
  ? selectedKeys.value?.has(active.value) ? selectedRoots.value : [activeTask.value] : [])
function closeMenu() { ++menuRequest; menuAnchor.value = undefined; markAnchor.value = undefined }
function revealCompleted(key: string) {
  const group = scene.value.foldedTasks?.get(key)
  if (group) revealedColumns.value = new Set([...revealedColumns.value, group])
}
const motionCtx = {
  diagramKey, scene, base, active, solo, display, viewport, reviewing, inline, busy, error, chooser,
  selectedKeys, revealedColumns, props, camera, groupForTask, choose, closeMenu, focusTopic,
  clearFilters: () => emit('clearFilters'), clearBranch: () => emit('branch', null), selectTask: (id: number) => emit('select', id),
}
async function showCompleted(node: MindNode) {
  if (node.completed) await (await import('./foldViewport')).runShowCompleted(motionCtx, node)
}
async function foldCompleted(id = active.value) {
  await (await import('./foldViewport')).runFoldCompleted(motionCtx, id)
}
let localReveal: { task: number | null } | undefined
function choose(key: string, focus = true, keepSelection = false, anchored = false) {
  const node = scene.value.nodes.get(key)
  if (!node || key === draftKey) return
  if (!keepSelection) selectedKeys.value = undefined
  active.value = key
  if (hoveredTopic.value && hoveredTopic.value !== key) hoveredTopic.value = undefined
  closeMenu()
  const reveal = { task: node.topic.task?.id ?? null }
  localReveal = reveal
  emit('select', reveal.task)
  void camera.reveal(key, focus ? cardSelector(key) : undefined, false, anchored).finally(() => {
    if (localReveal === reveal) localReveal = undefined
  })
}
function isSelected(key: string) { return selectedKeys.value ? selectedKeys.value.has(key) : active.value === key }
function toggleSelected(key: string, keyboard = false) {
  const previous = selectedKeys.value ?? (!keyboard && activeTask.value ? [active.value] : [])
  const next = new Set(previous)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  selectedKeys.value = next
  choose(key, true, true)
}
function sweepRoute(revealSelection = true) {
  const root = scene.value.root.topic.key
  const key = props.selected ? topicKey(props.selected) : root
  if (props.selected || !scene.value.nodes.has(active.value) || active.value[0] === 't') {
    active.value = key
    revealCompleted(key)
    if (!scene.value.nodes.has(key)) active.value = root
  }
  if (revealSelection && props.selected && !inline.value) void camera.reveal(active.value)
}
watch(() => [props.selected, props.branch, props.projectId, props.layout] as const, async (current, previous) => {
  const enteringReview = props.layout === 'leaves' && previous[3] !== 'leaves'
  const leavingReview = props.layout !== 'leaves' && previous[3] === 'leaves'
  const reviewSwitch = enteringReview || leavingReview
  const remembered = reviewSwitch && (props.positions.get(positionScope.value) ||
    leavingReview && props.results && filteredDiagram?.key === diagramKey.value)
  // The route notification for a local selection can arrive before its camera move.
  const alreadyRevealing = localReveal?.task === current[0] &&
    current[1] === previous[1] && current[2] === previous[2] && current[3] === previous[3]
  if (leavingReview) filteredDiagram = undefined
  sweepRoute(!remembered && !alreadyRevealing)
  if (enteringReview && !remembered) {
    await camera.setZoom(1)
    if (props.layout === current[3]) await camera.reveal(active.value, undefined, true)
  }
}, { flush: 'post' })
watch(() => [props.layout, props.branch, props.projectId], () => { selectedKeys.value = undefined })
watch(scene, (next, previous) => {
  if (!next.nodes.has(active.value) && (reviewing.value || previous.nodes.get(active.value)?.completed)) {
    const focused = document.activeElement?.getAttribute('data-mind-key') === active.value
    active.value = next.root.topic.key
    if (focused) void nextTick(focusViewport)
  }
  if (selectedKeys.value && [...selectedKeys.value].some(key => !next.nodes.has(key))) {
    selectedKeys.value = new Set([...selectedKeys.value].filter(key => next.nodes.has(key)))
  }
})
function dismissOutside(event: PointerEvent) {
  if (event.target instanceof Element && !event.target.closest('.mind-menu-list, .mark-popover, .topic-more, .mind-complete, .mind-react, .mind-priority, .marker-add')) closeMenu()
}
onMounted(() => {
  sweepRoute(!props.resumePosition || !props.positions.get(positionScope.value))
  if (viewport.value) {
    sizeObserver = new ResizeObserver(([entry]) => { viewWidth.value = entry.contentRect.width })
    sizeObserver.observe(viewport.value)
  }
  window.addEventListener('pointerdown', dismissOutside)
  void resumeInline()
})
onBeforeUnmount(() => {
  invalidateInlineOpening()
  inlineEditor?.dispose()
  dragCtrl?.dispose()
  sizeObserver?.disconnect()
  window.removeEventListener('pointerdown', dismissOutside)
})
watch([diagramKey, () => !!props.results], ([scope, filtered], [previousScope, wasFiltered]) => {
  stopDrag()
  resizing.value = undefined
  const pendingScope = openingInline.value?.scope
  if (pendingScope && (pendingScope !== scope || filtered !== wasFiltered)) invalidateInlineOpening()
  if (previousScope !== scope) inlineEditor?.leave()
  void resumeInline()
})

const eventAnchor = (t: Element | Event) => t instanceof Element ? t : t.currentTarget as Element | null
async function openActions(key: string, target: Element | Event, statusOnly = false) {
  const anchor = eventAnchor(target)
  if (!anchor || busy.value || inline.value) return
  invalidateInlineOpening()
  if (menuAnchor.value?.statusOnly === statusOnly && key === active.value) { closeActions(); return }
  const select = key !== active.value || selectedKeys.value && !selectedKeys.value.has(key)
  if (select) choose(key, false, selectedKeys.value?.has(key))
  else closeMenu()
  const request = ++menuRequest, scope = diagramKey.value
  const current = () => request === menuRequest && key === active.value && scope === diagramKey.value && !busy.value && !inline.value
  try {
    const mod = await import('./TopicMenu.vue')
    menuContent.value ??= mod.default
    await mod.runOpenMenu(anchor, statusOnly, Boolean(select), () => camera.reveal(key), current, () => viewport.value,
      m => { menuAnchor.value = m }, t => { error.value = t })
  } catch (e) { if (request === menuRequest) error.value = message(e) }
}
async function openMarks(key: string, target: Element | Event) {
  const anchor = eventAnchor(target)
  if (!anchor || busy.value || inline.value) return
  const mod = await import('./TaskMarkPopover.vue')
  markContent.value ??= mod.default
  await mod.openMarkPopover(key, anchor, motionCtx, markAnchor, () => ++menuRequest, () => menuRequest, invalidateInlineOpening, closeActions)
}
const locked = computed(() => busy.value || props.changing)
function markTask(task: Task, marks: TaskMarks) {
  if (!locked.value && !inline.value) emit('marks', task, marks)
}
function closeActions() {
  closeMenu()
  void camera.reveal(active.value, cardSelector(active.value))
}

function closeHelp() {
  help.value = false
  if (scene.value.nodes.get(active.value)?.width) closeActions()
  else void nextTick(focusViewport)
}

const canFold = (node: MindNode) => Boolean(node.topic.children.length && (!node.topic.task || node.topic.key !== scene.value.root.topic.key))
async function toggle(key: string) {
  await (await import('./foldViewport')).runMindToggle(motionCtx, key)
}

async function start(action: 'before' | 'after' | 'child', key = active.value) {
  if (inline.value || openingInline.value || busy.value) return
  const { resolveStartDraft } = await import('./inlineDraftRecord')
  const draft = resolveStartDraft(base.value, action, key, props.branch, Boolean(props.results),
    () => emit('createTask'), () => emit('branch', null), () => emit('clearFilters'))
  if (draft) await beginInline(draft, '')
}

async function beginInline(draft: InlineEdit, label: string) {
  if (inline.value || openingInline.value || busy.value) return
  const pending: { scope?: string } = {}
  const current = () => inlineRequest === pending && pending.scope === diagramKey.value && !!viewport.value
  inlineRequest = pending; openingInline.value = pending
  if (menuOpen.value) closeMenu()
  const view = viewport.value
  ;(view?.querySelector<HTMLElement>(cardSelector(draft.task ? draft.key : active.value)) ?? view)?.focus({ preventScroll: true })
  try {
    await nextTick()
    pending.scope = diagramKey.value
    if (!current()) return
    const [editor] = await Promise.all([loadInlineEditor(current), draft.placement && props.loadOutlineProjections()])
    if (editor && current()) await editor.begin(draft, label, current)
  } catch { if (current()) error.value = '暂时无法打开主题编辑，请重试。' }
  finally { if (inlineRequest === pending) invalidateInlineOpening() }
}

function invalidateInlineOpening() {
  if (!inlineRequest) return
  inlineRequest = undefined
  openingInline.value = undefined
}

async function loadInlineEditor(current: () => boolean) {
  if (inlineEditor) return inlineEditor
  const mod = await import('./InlineTopicForm.vue')
  if (!current()) return
  InlineTopicForm.value = mod.default
  return inlineEditor = mod.createInlineEditor({
    scope: diagramKey, outline: base, edit: inline, title: text, conflict, busy, error, notice,
    revealCompleted, focusTask: focusTopic,
    revealInput: key => camera.reveal(key, '[data-topic-editor]'),
    revealSelection: () => { void camera.reveal(active.value, cardSelector(active.value)) },
    actions: props,
  }, draftPrefix, () => import('./inlineWrites'))
}

function canResumeInline() {
  return !reviewing.value && !openingInline.value && !inline.value && !props.results && !busy.value && !menuOpen.value
}

async function resumeInline() {
  if (!canResumeInline()) return
  const diagram = diagramKey.value, scope = draftPrefix + diagram
  try { if (!Object.keys(localStorage).some(k => k === scope || k.startsWith(scope + '.'))) return } catch { return }
  const pending = inlineRequest = {}
  const current = () => inlineRequest === pending && diagram === diagramKey.value && !!viewport.value && canResumeInline()
  const { runResumeInline } = await import('./inlineDraftRecord')
  await runResumeInline(scope, current, props.loadOutlineProjections, () => loadInlineEditor(current),
    () => base.value, text => { error.value = text }, () => { if (inlineRequest === pending) invalidateInlineOpening() })
}

async function rename(task = activeTask.value) {
  if (task) await beginInline({ key: topicKey(task.id), task }, task.title)
}

function commitInline() { return inlineEditor?.commit(false) ?? true }

async function selectNode(event: MouseEvent, node: MindNode) {
  event.stopPropagation()
  if (!inline.value) invalidateInlineOpening()
  else if (!await commitInline()) return
  if (!reviewing.value && node.topic.task && (isMac ? event.metaKey : event.ctrlKey)) toggleSelected(node.topic.key)
  else choose(node.topic.key)
}

function focusTopic(id: number, focus = true) {
  const key = topicKey(id)
  const graph = display.value
  if (!wouldNestInItself(graph, graph.root, key)) return false
  const previous = active.value
  active.value = key
  revealCompleted(key)
  if (!scene.value.nodes.has(key)) {
    active.value = previous
    return false
  }
  choose(key, focus)
  return true
}

function focusNextResult(id: number, next: typeof nextVisibleTask) {
  const key = next(base.value, scene.value.nodes, topicKey(id))
  if (key) choose(key)
  else focusViewport()
}

async function move(task: Task, target: Placement, branches = [task]) {
  if (!busy.value && !inline.value) await (await import('./topicMove')).runTopicMove(motionCtx, task, target, branches)
}

function arrange(action: TopicAction, key = active.value) {
  if (!busy.value && !inline.value) void import('./topicMove').then(m => m.runArrange(motionCtx, key, action))
}

function focusBranch() {
  if (!activeTask.value || busy.value || inline.value || activeTask.value.id === props.branch) return
  closeMenu()
  emit('branch', activeTask.value.id)
  void camera.reveal(active.value, cardSelector(active.value), true)
}

function acceptKey(event: KeyboardEvent) {
  const target = event.target
  if (event.defaultPrevented || !(target instanceof Element)) return
  const { key: pressed } = event, composing = event.isComposing || event.keyCode === 229
  const consume = () => { event.preventDefault(); event.stopPropagation() }
  if (inline.value) {
    if (!target.matches('[data-topic-editor]') || !inlineEditor) return
    if (composing || inlineEditor.composing.value) return event.stopPropagation()
    if (pressed === 'Enter' || pressed === 'Escape') { consume(); pressed === 'Enter' ? void inlineEditor.commit() : inlineEditor.cancel() }
    return
  }
  if (composing || busy.value || help.value) return
  if (openingInline.value) { consume(); if (pressed === 'Escape') invalidateInlineOpening(); return }
  const item = target.closest<HTMLElement>('[data-mind-key]')
  if (!item && target !== viewport.value) return
  const letter = pressed.toLowerCase(), plain = !event.altKey && !event.metaKey && !event.ctrlKey, unmodified = plain && !event.shiftKey
  const run = (fn: () => void) => { consume(); if (event.repeat && !pressed.startsWith('Arrow')) return; invalidateInlineOpening(); fn() }
  if (letter === 'm' && unmodified) return run(toggleOverview)
  if (letter === 'c' && (isMac ? event.metaKey : event.ctrlKey) && !event.altKey && !event.shiftKey && moveRoots.value.length) return run(() => copyBranch('markdown'))
  const key = item?.dataset.mindKey ?? active.value, node = scene.value.nodes.get(key)
  if (!node) return
  const task = node.topic.task, canFold = !reviewing.value && node.topic.children.length > 0 && (!task || key !== scene.value.root.topic.key)
  if (node.completed && (pressed === 'Enter' || pressed === ' ')) run(() => showCompleted(node))
  else if ((pressed === 'ContextMenu' || (event.shiftKey && pressed === 'F10')) && item && !node.completed) run(() => { void openActions(key, item) })
  else if (letter === 'l' && unmodified) run(() => emit('toggleTerminals'))
  else if (pressed === 'Escape') {
    if (props.inspecting) return
    run(() => {
      closeMenu()
      if (reviewing.value) emit('toggleTerminals')
      else if (selectedKeys.value) selectedKeys.value = undefined
      else if (props.branch) emit('returnToMap')
      else { active.value = scene.value.root.topic.key; emit('select', null); focusViewport() }
    })
  } else if (pressed === 'Enter' && !event.altKey && !event.shiftKey && (event.metaKey || event.ctrlKey)) { if (task) run(() => { void rename(task) }) }
  else if (pressed === 'Enter' && plain) {
    if (reviewing.value) { if (task) run(() => emit('details', task.id)) }
    else run(() => { void start(event.shiftKey ? 'before' : 'after', key) })
  } else if (pressed === 'Tab' && item && plain && !reviewing.value) {
    if (!event.shiftKey && node.topic.projectId) run(() => { void start('child', key) })
    else if (event.shiftKey && task && node.topic.parentKey && base.value.topics.get(node.topic.parentKey)?.task) run(() => arrange('outdent', key))
  } else if (pressed === 'F2' && task) run(() => { void rename(task) })
  else if (!reviewing.value && pressed === ' ' && event.shiftKey && task && plain) run(() => toggleSelected(key, true))
  else if (pressed === ' ' && canFold && node.width) run(() => toggle(key))
  else if (!reviewing.value && event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && task && pressed.startsWith('Arrow')) {
    const dir = ({ ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'outdent', ArrowRight: 'indent' } as const)[pressed as 'ArrowUp']
    if (dir) run(() => arrange(dir, key))
  } else if (unmodified && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(pressed)) {
    run(() => {
      if (pressed === 'ArrowRight' && canFold && !node.children.length && !display.value.filtered) toggle(key)
      else {
        const next = (reviewing.value ? props.terminals!.moveInTerminals : moveInOutline)(scene.value, key, pressed)
        if (next) choose(next, true, Boolean(selectedKeys.value))
      }
    })
  } else if (letter === 'd' && unmodified && task) run(() => toggleDone(task))
  else if (letter === 'e' && unmodified && task && item) run(() => { void openMarks(key, item) })
  else if (unmodified && task && pressed >= '0' && pressed <= '4') run(() => {
    const p: Priority = pressed === '0' ? '' : priorities[+pressed - 1]
    if ((task.priority ?? '') !== p) markTask(task, { priority: p })
  })
  else if (!reviewing.value && letter === 'f' && plain && task) run(focusBranch)
  else if ((pressed === 'Backspace' || pressed === 'Delete') && task && !event.metaKey && !event.ctrlKey) {
    run(() => { pendingDeletion.value = task; error.value = '' })
  }
}

function setStatus(task: Task, status: Status) {
  if (props.changing || busy.value || inline.value || inheritsCompletion(task, props.index)) return
  const key = topicKey(task.id)
  if (active.value !== key) choose(key, false)
  closeMenu()
  void camera.reveal(key, '[data-task="' + task.id + '"]')
  emit('status', task, status)
}

const resizeAxes = [['x', 'mind-resize', '宽度'], ['y', 'mind-resize-y', '高度']] as const
function beginResize(event: PointerEvent, node: MindNode, axis: 'x' | 'y') {
  if (event.button !== 0 || !node.topic.task || resizing.value) return
  const el = event.currentTarget as HTMLElement
  el.setPointerCapture(event.pointerId)
  void import('./mindActions').then(m => m.runBeginResize(event, el, node, axis, props, zoom, resizing, camera, resizeCard))
}

function resizeCard(axis: 'x' | 'y', key: string, value: number | null) {
  if (value === (axis === 'x' ? props.cardWidth : props.cardHeight)) return
  camera.holdPosition(key)
  if (axis === 'x') emit('cardWidth', value)
  else emit('cardHeight', value)
  void camera.reveal(key)
}

function createOnBlank(event: MouseEvent) {
  if (!busy.value && !inline.value && !(event.target as HTMLElement).closest('[data-mind-key],button,form')) emit('createTask')
}

async function blank(event: MouseEvent) {
  if (camera.wasDrag() || (event.target as HTMLElement).closest('[data-mind-key],button,form')) return
  if (!inline.value) invalidateInlineOpening()
  else if (!await commitInline()) return
  active.value = scene.value.root.topic.key
  selectedKeys.value = undefined
  emit('select', null)
  closeMenu()
  focusViewport()
}

function getDragCtrl() {
  const tools = camera.dropTools()
  return tools && (dragCtrl ??= tools.createMindDragFromRefs(scene, base, viewport, visible, faded, poses, zoom, camera, dragged, drop, dragPoint, promoteState, openedForDrag, move))
}
function startDrag(event: DragEvent, node: MindNode) {
  if (reviewing.value || !node.topic.task || !event.dataTransfer || busy.value || props.changing || inline.value) return
  const source = node.topic.key
  const branches = selectedKeys.value?.has(source) ? selectedRoots.value : [node.topic.task]
  if (!branches.length) return
  hoveredTopic.value = undefined
  dragged.value = { source, branches, keys: new Set(branches.map(task => topicKey(task.id))) }
  void camera.prepareDrop()
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', node.topic.key)
  camera.dropTools()?.hideNativeDragImage(event.dataTransfer)
}
function stopDrag(placing = false) {
  if (dragCtrl) { dragCtrl.stop(placing); return }
  if (!dragged.value) return
  dragged.value = dragPoint.value = drop.value = promoteState.value = undefined
  if (!placing) openedForDrag.value = undefined
}
function refreshDrop(point: Point) { getDragCtrl()?.refresh(point) }
function handleBranchDrag(event: DragEvent) {
  const g = dragged.value
  if (!g) return
  const ctrl = getDragCtrl()
  if (ctrl) return ctrl.handle(event)
  const key = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-mind-key]')?.dataset.mindKey : undefined
  const topic = key ? base.value.topics.get(key) : undefined
  const ok = Boolean(key && topic && !g.keys.has(key) && !g.branches.some(b => wouldNestInItself(base.value, topicKey(b.id), key)))
  if (event.type === 'drop') {
    event.preventDefault()
    stopDrag(ok)
    if (ok) void move(g.branches.find(b => topicKey(b.id) === g.source) ?? g.branches[0], { projectId: topic!.projectId, parentId: topic!.task?.id ?? 0 }, g.branches)
    return
  }
  drop.value = ok ? { key: key!, intent: 'child' } : undefined
  if (ok) event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = ok ? 'move' : 'none'
}
function leaveCanvasDrag(event: DragEvent) {
  const ctrl = getDragCtrl()
  if (ctrl) return ctrl.leave(event)
  const card = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-mind-key]') : null
  if (card && card.dataset.mindKey === drop.value?.key && !(event.relatedTarget instanceof Node && card.contains(event.relatedTarget))) drop.value = undefined
}

const focusViewport = () => viewport.value?.focus({ preventScroll: true })
const cardSelector = (key: string) => '[data-mind-key="' + key + '"]'
const statusLocked = (task: Task) => busy.value || props.changing || inheritsCompletion(task, props.index)
const statusTitle = (task: Task, label: string) => inheritsCompletion(task, props.index) ? '随上级任务完成' : label
const checkLabel = (task: Task) => '标为' + statusLabels[toggledCompletion(task.status)]
const toggleDone = (task: Task) => setStatus(task, toggledCompletion(task.status))
const foldLabel = (node: MindNode) => (node.children.length ? '折叠 ' : '展开 ') + node.topic.title

function openMove() {
  const roots = moveRoots.value, task = roots.find(b => b.id === activeTask.value?.id) ?? roots[0]
  if (task) { closeMenu(); error.value = ''; chooser.value = { task, roots } }
}
const deletedTopic = () => { pendingDeletion.value = undefined; void nextTick(() => { if (!props.selected || !focusTopic(props.selected)) focusViewport() }) }
const cancelDeletion = () => { pendingDeletion.value = undefined; scene.value.nodes.has(active.value) ? closeActions() : choose(scene.value.root.topic.key) }
function connectCanvas(element: Element | ComponentPublicInstance | null) {
  canvas.value = element instanceof HTMLCanvasElement ? element : undefined
}
function stateFor(node: MindNode) {
  const task = node.topic.task
  return task ? taskState(task, props.index) : undefined
}
function boxStyle(node: MindNode): CSSProperties {
  const p = camera.coordinates(node)
  const box = camera.cardBox(node)
  const x = node.progress ? Math.max(p.x, viewportX.value+scene.value.margin) : p.x + box.x - node.x
  const opacity = faded.value?.get(node.topic.key)
  return {
    width: (node.progress ? Math.max(0, scene.value.width-scene.value.margin-x) : box.width)+'px',
    height: node.height+'px',
    transform: 'translate('+x+'px,'+p.y+'px)',
    opacity,
    pointerEvents: opacity === 0 ? 'none' : undefined,
  }
}
function showDetails() { if (activeTask.value) { closeMenu(); emit('details', activeTask.value.id) } }
async function inspectCard(id: number) { if (!inline.value || await commitInline()) emit('details', id) }
function isTerminal(node: MindNode) {
  return Boolean(node.topic.task && !base.value.topics.get(node.topic.key)?.children.length)
}
function description(node: MindNode) {
  if (!node.topic.task) return
  const s = statusLabels[stateFor(node)!]
  return reviewing.value && node.topic.origin ? s + ' · ' + node.topic.origin.path
    : props.layout === 'mind' && isTerminal(node) ? s + ' · 末端任务' : s
}
const closeOverview = () => { overviewOpen.value = false; focusViewport() }
function finishedTopic(id: number) {
  const task = topicKey(id)
  const key = scene.value.foldedTasks?.get(task) ?? task
  if (active.value === task && key !== task) {
    // Keep the details attached to the task while its card is represented by the folded group.
    if (props.inspecting) active.value = key
    else choose(key, true, false, true)
  }
  camera.celebrateTopic(key)
}
function toggleOverview() {
  invalidateInlineOpening()
  if (overviewOpen.value) closeOverview()
  else overviewOpen.value = true
}
function showZoom(focus?: () => boolean) {
  invalidateInlineOpening()
  zoomControlRequest.value = { focus }
}
function zoomTo(value: number) { showZoom(); return camera.setZoom(value) }
function zoomBy(step: number) { return zoomTo(zoom.value + step) }
function fit() { showZoom(); return camera.fit() }
function copyBranch(format: PlanFormat) {
  if (!moveRoots.value.length) return
  closeMenu()
  void import('./mindActions').then(m => m.runCopyBranch(base.value, moveRoots.value, format, t => { notice.value = t }, e => { error.value = e }))
}
function pasteBranch(event: Event) {
  if (event.defaultPrevented || inline.value || openingInline.value || reviewing.value || busy.value || props.changing ||
      !viewport.value?.contains(document.activeElement)) return
  if (event.type === 'paste' && activeTask.value) {
    const images = Array.from((event as ClipboardEvent).clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'))
    if (images.length) { event.preventDefault(); emit('attachImages', activeTask.value.id, images); return }
  }
  const text = readTextPaste(event)
  if (!text) return
  error.value = ''
  void props.pastePlan(text, activeTopic.value?.projectId || props.projectId || 0, activeTopic.value?.task?.id).catch(e => { error.value = message(e) })
}
const hideLeaving = (el: Element) => el.setAttribute('aria-hidden', 'true')
const cardCoverURL = (task: Task) => task.coverImageId ? workspaceResourceURL(`/api/tasks/${task.id}/images/${task.coverImageId}?preview=1`) : ''
defineExpose({
  beforeLeave: () => {
    stopDrag()
    if (!inline.value) invalidateInlineOpening()
    return commitInline()
  },
  inlineOpening: openingInline,
  deletionOpen: () => pendingDeletion.value !== undefined,
  focusTopic,
  focusNextResult,
  activeProjectId: () => activeTopic.value?.project?.id,
  helpOpen: help, openHelp: () => { help.value = true }, closeHelp,
  focusCanvas: focusViewport,
  fit, showZoom,
  firstResult: () => firstResultNode()?.topic.task?.id,
  zoomBy, zoomTo, overviewOpen, toggleOverview, finishedTopic,
})
</script>

<template>
  <section class="mind-shell" :aria-label="diagramViewLabels[layout].region">
    <div class="mind-stage" :data-background="background">
      <div ref="viewport" class="mind-scroll" :class="{ dragging }" data-testid="mind-scroll"
        :data-layout="layout" :data-moving="!!poses" :data-pulsing="pulseStart !== undefined"
        :data-flowing="flowing || undefined"
        :aria-busy="!!openingInline || undefined"
        :data-drag-preview="dragPoint ? (promoteState?.ready ? 'root' : drop ? 'target' : 'free') : undefined"
        tabindex="0" role="tree" :aria-multiselectable="!reviewing" :aria-label="diagramViewLabels[layout].tree"
        :aria-owns="cardSlots.treeOrder"
        @keydown="acceptKey" @beforepaste="pasteBranch" @paste="pasteBranch"
        @click.self="blank" @dblclick="createOnBlank"
        @dragover="handleBranchDrag" @dragleave="leaveCanvasDrag" @drop="handleBranchDrag">
        <div class="mind-extent" role="presentation" :style="{ width: extent.width+'px', height: extent.height+'px' }" @click="blank">
          <canvas :ref="connectCanvas" class="mind-ink" aria-hidden="true"></canvas>
          <div class="mind-plane" role="presentation" :style="{ left: origin.x+'px', top: origin.y+'px',
            width: scene.width+'px', height: scene.height+'px', transform: 'scale('+zoom+')' }">
            <div v-for="column in columns" :key="column.rank" class="flow-column" aria-hidden="true"
              :style="{ left: column.left+'px' }">
              <Icon v-if="column.rank === 0" :name="layout === 'map' ? 'arrow' : 'branch'" :size="14" />
              {{ layout === 'map' ? (column.rank === 0 ? '起点' : '依赖层 '+(column.rank+1)) : (column.rank === 0 ? '主主题' : '子主题 '+column.rank) }}
            </div>
            <component :is="camera.ghostLayer()" v-if="ghosts.length" :ghosts :index />
            <div v-for="{ node, id } in cardSlots.slots" :key="id" class="mind-mark" :style="boxStyle(node)"
              :class="{ 'mind-lane': node.progress }" :data-color="node.topic.project?.color" role="presentation"
              @pointerenter="$event.pointerType !== 'touch' && node.topic.task && (hoveredTopic = node.topic.key)"
              @pointerleave="hoveredTopic === node.topic.key && (hoveredTopic = undefined)">
              <InlineTopicForm v-if="inline?.key === node.topic.key && inlineEditor" :editor="inlineEditor" />
              <button v-else-if="node.completed" type="button" class="mind-completed-group" role="treeitem" tabindex="-1"
                :id="'canvas-' + node.topic.key" :data-mind-key="node.topic.key" :aria-level="node.layer" aria-expanded="false"
                :data-in-flow="tracedNodes.has(node.topic.key) || undefined"
                :data-drop="drop?.key === node.topic.key ? drop.intent : undefined"
                :aria-selected="isSelected(node.topic.key)" :aria-label="'展开 ' + node.topic.title"
                @click.stop="showCompleted(node)">
                <Icon name="done" :size="14" /><span>{{ node.topic.title }}</span><Icon name="chevron" :size="12" />
              </button>
              <div v-else class="mind-node" :class="{ current: isSelected(node.topic.key),
                  group: node.progress, context: node.topic.context,
                  'being-dragged': dragged?.source === node.topic.key || dragged?.keys.has(node.topic.key) }"
                :id="'canvas-' + node.topic.key" :data-state="stateFor(node)" :data-mind-key="node.topic.key" :data-task="node.topic.task?.id" data-testid="mind-node"
                :data-in-flow="tracedNodes.has(node.topic.key) || undefined"
                :data-terminal="isTerminal(node) || undefined"
                :data-drop="drop?.key === node.topic.key ? drop.intent : undefined"
                tabindex="-1" role="treeitem" :aria-level="node.layer" :aria-posinset="node.step" :aria-setsize="node.siblings"
                :aria-label="node.topic.task ? node.topic.title : undefined"
                :aria-description="description(node)"
                :aria-expanded="!reviewing && canFold(node) ? Boolean(node.children.length) : undefined"
                :aria-selected="isSelected(node.topic.key)" :draggable="!reviewing && !!node.topic.task && !busy && !changing && !inline"
                @click="selectNode($event, node)"
                @dblclick.stop.prevent="node.topic.task && (reviewing ? emit('details', node.topic.task.id) : rename(node.topic.task))"
                @contextmenu.prevent.stop="openActions(node.topic.key, $event)"
                @dragstart="startDrag($event, node)" @dragend="stopDrag()">
                <span v-if="flowing && tracedNodes.has(node.topic.key) && node.topic.task" class="flow-sheen"
                  :style="{ '--flow-delay': (node.rank * 150) + 'ms' }" aria-hidden="true"></span>
                <span v-if="node.topic.task" class="mind-meta">
                  <span class="mind-status-group" @dblclick.stop>
                    <button type="button" class="mind-check" tabindex="-1"
                      :disabled="statusLocked(node.topic.task)"
                      :aria-label="checkLabel(node.topic.task) + ' ' + node.topic.title"
                      :title="statusTitle(node.topic.task, checkLabel(node.topic.task))"
                      @click.stop="toggleDone(node.topic.task)">
                      <Icon :name="stateFor(node) || 'todo'" :size="14" />
                    </button>
                    <button type="button" class="mind-complete mind-status-slot" tabindex="-1"
                      :disabled="statusLocked(node.topic.task)"
                      :aria-label="'更改状态 ' + node.topic.title"
                      :aria-expanded="!!menuAnchor?.statusOnly && active === node.topic.key"
                      :title="statusTitle(node.topic.task, '更改任务状态')"
                      @click.stop="openActions(node.topic.key, $event, true)">
                      <Transition name="card-status">
                        <span :key="stateFor(node)" class="mind-state" :data-state="stateFor(node)">
                          {{ statusLabels[stateFor(node)!] }}<Icon class="mind-status-chevron" name="down" :size="10" />
                        </span>
                      </Transition>
                    </button>
                  </span>
                  <button v-if="node.topic.task.priority" type="button" class="mind-priority" tabindex="-1"
                    :data-priority="node.topic.task.priority" :disabled="locked" @dblclick.stop
                    @click.stop="openMarks(node.topic.key, $event)">{{ priorityLabels[node.topic.task.priority] }}</button>
                  <span class="mind-meta-end" @dblclick.stop>
                    <span v-if="showOwner && node.topic.task.owner" class="node-owner">{{ node.topic.task.owner }}</span>
                    <button v-if="!inline && (hoveredTopic || active) === node.topic.key" type="button" class="mind-inspect" tabindex="-1"
                      aria-label="查看详情与备注" :disabled="busy"
                      @click.stop="inspectCard(node.topic.task.id)">
                      <Icon name="panel" :size="13" />
                    </button>
                  </span>
                </span>
                <span v-else class="project-glyph"><Icon name="project" :size="14" /></span>
                <span class="mind-label">{{ node.topic.title }}</span>
                <div v-if="node.topic.task?.markers?.length" class="mind-markers" role="group" aria-label="表情标记" @dblclick.stop>
                  <button v-for="emoji in node.topic.task.markers" :key="emoji" type="button" class="marker-chip" tabindex="-1"
                    :disabled="locked" @click.stop="markTask(node.topic.task!, { markers: node.topic.task!.markers!.filter(m => m !== emoji) })">{{ emoji }}</button>
                  <button v-if="node.topic.task.markers.length < 8" type="button" class="marker-add" tabindex="-1"
                    aria-label="添加表情标记" :disabled="locked"
                    @click.stop="openMarks(node.topic.key, $event)">+</button>
                </div>
                <span v-if="!reviewing && hasCardPreview(node.topic.task)" class="mind-preview"
                  :title="node.topic.task!.noteSnippet || '查看备注与图片'" @click.stop="emit('details', node.topic.task!.id)">
                  <img v-if="node.topic.task!.coverImageId" class="mind-preview-thumb" :src="cardCoverURL(node.topic.task!)" alt="" loading="lazy" decoding="async">
                  <span v-if="node.topic.task!.imageCount" class="mind-preview-count">{{ node.topic.task!.imageCount }}图</span>
                  <span v-if="node.topic.task!.noteSnippet" class="mind-preview-note">{{ node.topic.task!.noteSnippet }}</span>
                  <Icon v-if="node.topic.task!.hasLink" class="mind-preview-link" name="external" :size="11" />
                </span>
                <span v-if="layout === 'mind' && isTerminal(node)" class="terminal-mark" aria-hidden="true"></span>
                <span v-if="reviewing && node.topic.origin" class="terminal-origin" :title="node.topic.origin.path">{{ node.topic.origin.parent }}</span>
                <span v-if="node.progress?.count" class="lane-progress" :class="{ complete: !results && node.progress.done === node.progress.count }">
                  {{ results ? node.progress.count + ' 项' : node.progress.done + ' / ' + node.progress.count + ' 完成' }}
                </span>
              </div>
              <template v-if="!reviewing && !inline && node.topic.task">
                <button v-for="[axis, cls, label] in resizeAxes" :key="axis" :class="cls" type="button" tabindex="-1"
                  :aria-label="'统一调整导图卡片' + label" :title="'拖动调整全部卡片' + label + '，双击恢复默认'"
                  @pointerdown.stop.prevent="beginResize($event, node, axis)"
                  @dblclick.stop="resizeCard(axis, node.topic.key, null)" />
              </template>
              <span v-if="resizing && resizing.id === node.topic.task?.id"
                :class="resizing.axis === 'x' ? 'mind-width-preview' : 'mind-height-preview'" aria-hidden="true"
                :style="resizing.axis === 'x' ? { left: resizing.size+'px' } : { top: resizing.size+'px' }"><span>{{ resizing.size }} px</span></span>
              <button v-if="!reviewing && !inline && !display.filtered && canFold(node)"
                class="mind-fold" type="button" tabindex="-1" :class="{ closed: !node.children.length }"
                :aria-expanded="!!node.children.length"
                :aria-label="foldLabel(node)" :title="foldLabel(node)"
                @click.stop="toggle(node.topic.key)">
                <span class="mind-fold-mark">
                  <Icon name="chevron" :size="12" />
                  <span v-if="!node.children.length && !node.progress">{{ node.topic.children.length }}</span>
                </span>
              </button>
              <button v-if="!inline && completedCount(node.topic.key)" type="button" class="completed-collect"
                :aria-label="'收起同级 ' + completedCount(node.topic.key) + ' 项已完成'"
                @click.stop="foldCompleted(node.topic.key)">收起 {{ completedCount(node.topic.key) }} 项已完成</button>
              <button v-if="node.topic.task && inline?.key === node.topic.key" type="button" class="mind-inspect inline-inspect"
                aria-label="查看详情与备注" :disabled="busy" @click.stop="inspectCard(node.topic.task.id)">
                <Icon name="panel" :size="13" />
              </button>
              <button v-if="!node.completed && !inline && active === node.topic.key" type="button" class="topic-more"
                aria-label="更多主题操作" :title="'更多主题操作 · ' + shortcutLabel('Shift', 'F10')" :aria-expanded="menuOpen && !menuAnchor?.statusOnly"
                @click.stop="openActions(node.topic.key, $event)">
                <Icon name="menu" :size="15" />
              </button>
              <button v-if="!inline && !results && node.progress?.count === 0 && node.topic.projectId === projectId"
                type="button" class="text-button mind-first-task" :disabled="changing || busy || !!openingInline"
                @click.stop="start('child', node.topic.key)">
                <Icon name="plus" :size="14" />添加首个任务
              </button>
              <span v-if="node.progress" class="lane-rule" aria-hidden="true"></span>
            </div>
          </div>
        </div>
      </div>

      <CanvasZoomControls v-if="zoomControlRequest" :zoom :request="zoomControlRequest"
        @step="zoomBy" @set="zoomTo" @fit="fit" @dismiss="focusViewport" />
      <Transition name="overview-panel" @before-leave="el => el.setAttribute('inert', '')">
        <CanvasOverview v-if="overviewOpen" :scene :frame :origin :zoom :extent :theme @pan="camera.panTo" @close="closeOverview" />
      </Transition>
      <div v-if="reviewing && !scene.columns.length" class="terminal-empty">
        <span role="status">{{ results ? '没有匹配的末端任务' : '还没有末端任务' }}</span>
        <button v-if="results" type="button" class="text-button" @click="emit('clearFilters')">重置筛选</button>
      </div>
      <Transition name="task-menu" @before-leave="hideLeaving">
        <component :is="menuContent" v-if="menuAnchor && activeTopic" :key="String(menuAnchor.statusOnly)"
          :anchor="menuAnchor" :topic="activeTopic" :graph="base" :focused-task="branch" :reviewing
          :branches="moveRoots.length" :changing :inherited="!!activeTask && inheritsCompletion(activeTask, index)"
          :can-show-dependencies="!!activeTask && (activeTask.dependsOn.length > 0 || index.dependents.has(activeTask.id))"
          :can-fold-completed="!!groupForTask(active)"
          :custom-width="cardWidth !== null"
          @details="showDetails" @locate="(id: number) => { closeMenu(); emit('locateInDiagram', id) }"
          @dependencies="(id: number) => { closeMenu(); emit('dependencies', id) }"
          @review-branch="(id: number) => { closeMenu(); emit('reviewBranch', id) }"
          @return-to-diagram="closeMenu(); emit('toggleTerminals')" @move="openMove" @status="setStatus"
          @marks="viewport?.querySelector(cardSelector(active)) && openMarks(active, viewport.querySelector(cardSelector(active))!)"
          @fold-completed="foldCompleted" @add="start" @rename="rename()" @focus-branch="focusBranch" @arrange="arrange" @copy="copyBranch"
          @edit-project="(id: number) => { closeMenu(); emit('editProject', id) }"
          @reset-width="resizeCard('x', active, null); closeActions()" @close="closeActions"
          @delete="(task: Task) => { pendingDeletion = task; error = ''; closeMenu() }" />
      </Transition>
      <Transition name="task-menu" @before-leave="hideLeaving">
        <component :is="markContent" v-if="markAnchor && activeTask" :anchor="markAnchor" :task="activeTask" :changing
          @marks="(task: Task, marks: TaskMarks) => emit('marks', task, marks)" @close="closeActions" />
      </Transition>
      <div v-if="error && !chooser && !pendingDeletion" class="mind-error" role="alert">
        {{ error }}
        <button v-if="conflict" class="text-button" :disabled="busy" @click="inlineEditor?.keepDraft()">保留草稿并读取最新版本</button>
        <button v-else-if="!inline" class="icon-button" aria-label="关闭提示" @click="error = ''"><Icon name="close" :size="14" /></button>
      </div>
    </div>
    <span class="sr-only" role="status" aria-live="polite">{{ selectedKeys?.size ? '已选 ' + selectedKeys.size + ' 张卡片' : notice }}</span>

    <ShortcutGuideDialog v-if="help" :layout @close="closeHelp" />
    <MoveTopicDialog v-if="chooser" :roots="chooser.roots" :graph="moveGraph" :busy :error
      @move="move(chooser.task, $event, chooser.roots)"
      @close="chooser = undefined; error = ''; closeActions()" />
    <DeleteTopicDialog v-else-if="pendingDeletion" v-model:busy="busy" :task="pendingDeletion" :tasks :write-task :refresh
      @deleted="deletedTopic" @close="cancelDeletion" />
  </section>
</template>
