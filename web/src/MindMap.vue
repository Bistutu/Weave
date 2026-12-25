<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { Component, ComponentPublicInstance, CSSProperties } from 'vue'
import Icon from './Icon.vue'
import { workspaceResourceURL } from './api'
import { priorityLabels, statusLabels } from './model'
import type { Change, Project, Status, Task, TaskBatch, TaskIndex, TopicMoveGroup } from './model'
import { draftKey, layoutOutline, outlineCompletion, outlineSpacing, refreshOutlineStatus, topicKey, wouldNestInItself, workspaceKey } from './outline'
import type { MindNode, MindScene, Outline, Topic } from './outline'
import { reuseCanvasCards } from './canvasCards'
import type { CanvasCards, CardAppearance } from './canvasCards'
import { firstAtOrAfter } from './layout'
import type { Point } from './layout'
import type { BranchDrop } from './canvasLinks'
import type { DragPromoteState } from './canvasDrop'
import { useMindCamera } from './useMindCamera'
import { shortcutLabel } from './shortcuts'
import { inheritsCompletion, taskState, toggledCompletion } from './completion'
import { completedCollectKey, groupCompletedNodes } from './completedGroups'
import type { CardSize, MindAlign, MindLayout, MotionStyle } from './preferences'
import { hasCardPreview } from './cardWidths'
import type { CanvasPositions } from './canvasPositions'
import type { CanvasFolds } from './useCanvasFolds'
import type { TaskMarks, TaskWrite } from './taskUndo'
import type { nextVisibleTask } from './taskResultNavigation'
import { diagramViewLabels } from './workspaceViews'
import { t } from './locale'
import type { InlineEdit } from './inlineDraft'
import type { MindController, MindState } from './mindController'

const MindOverlays = defineAsyncComponent(() => import('./MindOverlays.vue'))
const CanvasOverview = defineAsyncComponent(() => import('./CanvasOverview.vue'))
const CanvasZoomControls = defineAsyncComponent(() => import('./CanvasZoomControls.vue'))

const props = defineProps<{
  projects: Project[]; tasks: Task[]; graph: Outline; results?: Task[]; projectId?: number; branch: number | null
  outlineProjections?: typeof import('./outlineProjections')
  loadOutlineProjections: () => Promise<void>
  selected: number | null; index: TaskIndex; background: 'plain' | 'dots'; motion: MotionStyle; theme: 'light' | 'dark'; changing: boolean
  cardSize: CardSize; cardWidth: number | null; cardHeight: number | null; cardFontSize: number; showOwner: boolean; showLevels: boolean
  singleKeyShortcuts?: boolean
  searchActive?: boolean
  mindAlign?: MindAlign
  mindLayout?: MindLayout
  hideProjectHeading?: boolean
  positions: CanvasPositions; folds: CanvasFolds; resumePosition: boolean
  toolbar?: HTMLElement; tools?: HTMLElement; inspecting: boolean
  create: (batch: TaskBatch, published?: () => void) => Promise<Change>; refresh: () => Promise<void>
  writeTask: (task: Task, mutation: TaskWrite) => Promise<Change | undefined>
  writeTopicGroups: (moves: TopicMoveGroup[], id: number) => Promise<Change | undefined>
  captureViewFocus: () => () => boolean
  pastePlan: (text: string, projectId: number, parentId?: number) => Promise<void>
}>()
const emit = defineEmits<{
  select: [id: number | null]; branch: [id: number | null]; details: [id: number]; toggleDetails: [id: number]
  clearFilters: []; createTask: []; editProject: [id: number]; status: [task: Task, status: Status]; marks: [task: Task, marks: TaskMarks]
  returnToMap: []
  locateInDiagram: [id: number]
  startFocus: [id: number]
  cardWidth: [width: number | null]; attachImages: [id: number, files: File[]]
}>()

const emptyFolds = new Set<string>()
const revealedColumns = shallowRef(new Set<string>())
const resizing = shallowRef<{ id: number; axis: 'x' | 'y'; pointer: number; pos: number; start: number; size: number }>()
const base = computed(() => props.graph)
const active = ref(props.selected ? topicKey(props.selected) : base.value.root)
const selectedKeys = shallowRef<ReadonlySet<string>>()
const inline = shallowRef<InlineEdit>()
const openingInline = shallowRef<{ scope?: string }>()
const InlineTopicForm = shallowRef<Component>()
const text = ref('')
let inlineRequest: object | undefined
const busy = ref(false)
const error = ref('')
const conflict = ref(false)
const help = ref(false)
const overviewOpen = ref(false)
const chooser = shallowRef<{ task: Task; roots: Task[] }>()
const pendingDeletion = shallowRef<Task>()
const menuContent = shallowRef<Component>()
const menuAnchor = shallowRef<{ view: DOMRectReadOnly; bounds: DOMRectReadOnly; statusOnly: boolean; point?: { x: number; y: number } }>()
const menuOpen = computed(() => !!menuAnchor.value || !!markAnchor.value)
let menuRequest = 0
const markContent = shallowRef<Component>()
const markAnchor = shallowRef<{ view: DOMRectReadOnly; bounds: DOMRectReadOnly }>()
const notice = ref('')
const dragged = shallowRef<{ source: string; branches: Task[]; keys: Set<string> }>()
const drop = shallowRef<BranchDrop>()
const dragPoint = shallowRef<Point>()
const promoteState = shallowRef<DragPromoteState>()
const hoveredTopic = ref<string>()
const openedForDrag = shallowRef<Set<string>>()
const marquee = shallowRef<{ left: number; top: number; width: number; height: number }>()
const ctrl = shallowRef<MindController>()
let loadingCtrl: Promise<MindController | undefined> | undefined
const display = computed(() => {
  const draft = inline.value?.placement, tools = props.outlineProjections
  if (!tools) return base.value
  if (draft) return tools.withOutlineDraft(base.value, draft)
  if (props.results) return tools.filterOutline(base.value, new Set(props.results.map(task => task.id)), props.projectId)
  return base.value
})
const viewWidth = ref(window.innerWidth)
const spacing = computed(() => outlineSpacing(viewWidth.value))
let sizeObserver: ResizeObserver | undefined
const inlineKey = computed(() => inline.value?.key)
const solo = computed(() => !!props.branch && !props.results)
const foldsInView = computed<ReadonlySet<string>>(previous =>
  props.folds.branches.value?.inView(display.value, active.value, inlineKey.value, openedForDrag.value, previous) ?? emptyFolds)
const scopedCompletion = computed<ReadonlySet<number> | undefined>(previous =>
  base.value.root !== workspaceKey
    ? outlineCompletion(base.value, props.index.completed, previous) : undefined)
const flextreeFn = shallowRef<typeof import('./flextree')['layoutFlexTree']>()
watch(() => props.mindAlign, align => {
  if (align === 'compact' && !flextreeFn.value) {
    void import('./flextree').then(m => { flextreeFn.value = m.layoutFlexTree }, () => undefined)
  }
}, { immediate: true })
const extraLayoutFn = shallowRef<typeof import('./extraLayouts')['layoutExtraMindScene']>()
watch(() => props.mindLayout, mode => {
  if (mode && mode !== 'right' && !extraLayoutFn.value) {
    void import('./extraLayouts').then(m => { extraLayoutFn.value = m.layoutExtraMindScene }, () => undefined)
  }
}, { immediate: true })
let lastLayout: {
  graph: Outline
  folds: ReadonlySet<string>
  spacing: ReturnType<typeof outlineSpacing>
  cardSize: CardSize
  mindAlign?: MindAlign
  mindLayout?: MindLayout
  flextree?: typeof import('./flextree')['layoutFlexTree']
  extraLayout?: typeof import('./extraLayouts')['layoutExtraMindScene']
  cardWidth: number | null
  cardHeight: number | null
  cardFontSize: number
  hideProjectHeading: boolean
  completed?: ReadonlySet<number>
  completionRev?: number
  depsRev?: number
} | undefined
const ungrouped = computed<MindScene>(previous => {
  const graph = display.value
  const folds = foldsInView.value
  const sp = spacing.value
  const cs = props.cardSize
  const align = props.mindAlign
  const ml = props.mindLayout
  const ft = flextreeFn.value
  const ex = extraLayoutFn.value
  const cw = props.cardWidth
  const ch = props.cardHeight
  const cf = props.cardFontSize
  const hideHead = Boolean(props.hideProjectHeading && !props.results)
  const scoped = scopedCompletion.value
  const idx = scoped ? undefined : props.index
  const compRev = idx?.completionRev
  const depsRev = idx?.depsRev
  const sameGeometry = Boolean(
    previous && lastLayout &&
    graph.root === lastLayout.graph.root &&
    graph.topics === lastLayout.graph.topics &&
    !graph.filtered && !lastLayout.graph.filtered &&
    !graph.topics.has(draftKey) && !lastLayout.graph.topics.has(draftKey) &&
    graph.structureRev !== undefined && graph.structureRev === lastLayout.graph.structureRev &&
    graph.geometryRev !== undefined && graph.geometryRev === lastLayout.graph.geometryRev &&
    folds === lastLayout.folds && sp === lastLayout.spacing && cs === lastLayout.cardSize &&
    align === lastLayout.mindAlign && ml === lastLayout.mindLayout &&
    ft === lastLayout.flextree && ex === lastLayout.extraLayout &&
    cw === lastLayout.cardWidth && ch === lastLayout.cardHeight && cf === lastLayout.cardFontSize &&
    hideHead === lastLayout.hideProjectHeading
  )
  if (sameGeometry && previous && lastLayout) {
    const sameStatus = scoped !== undefined
      ? scoped === lastLayout.completed
      : lastLayout.completed === undefined && compRev === lastLayout.completionRev && depsRev === lastLayout.depsRev
    lastLayout.graph = graph
    if (sameStatus) return previous
    lastLayout.completed = scoped
    lastLayout.completionRev = compRev
    lastLayout.depsRev = depsRev
    return refreshOutlineStatus(previous, graph, { index: idx, completed: scoped })
  }
  lastLayout = {
    graph, folds, spacing: sp, cardSize: cs, mindAlign: align, mindLayout: ml, flextree: ft, extraLayout: ex,
    cardWidth: cw, cardHeight: ch, cardFontSize: cf, hideProjectHeading: hideHead,
    completed: scoped, completionRev: compRev, depsRev,
  }
  return layoutOutline(graph, folds, {
    spacing: sp, layout: 'mind', cardSize: cs,
    mindAlign: align, mindLayout: ml, flextree: ft, extraLayout: ex,
    index: idx, completed: scoped,
    cardWidth: cw, cardHeight: ch, cardFontSize: cf,
    hideProjectHeading: hideHead,
  })
})
const completionGroups = computed(() => display.value.filtered || (props.mindLayout && props.mindLayout !== 'right') ? undefined : groupCompletedNodes(ungrouped.value))
const scene = computed(() => completionGroups.value
  ? props.folds.columns.value?.project(ungrouped.value, revealedColumns.value, completionGroups.value) ?? ungrouped.value
  : ungrouped.value)
const diagramKey = computed(() => 'mind:' + base.value.root)
const positionScope = computed(() => props.results ? null : diagramKey.value)
const zoomControlRequest = shallowRef<{ focus?: () => boolean }>()
const camera = useMindCamera(scene, active, inlineKey, () => props.motion, () => props.theme, positionScope, props.positions, {
  toolbars: () => [props.toolbar, props.tools], inspecting: () => props.inspecting,
  dragSource: () => dragged.value?.source,
  dragPreview: () => dragPoint.value && { point: dragPoint.value, drop: drop.value, promote: promoteState.value },
  refreshDrop: point => ctrl.value?.refreshDrop(point),
  navigate: invalidateInlineOpening,
  zoom: () => showZoom(),
  hover: () => dragged.value ? undefined : hoveredTopic.value,
  index: () => props.index,
  cardFontSize: () => props.cardFontSize,
})
const { viewport, canvas, visible, viewportX, viewportWidth, bounds, dragging, zoom, origin, extent, frame, poses, ghosts, faded, pulseStart, flowing, tracedNodes } = camera
const lodMode = computed(() => zoom.value < .55 && !inline.value)
watch(() => [props.mindAlign, props.mindLayout], () => {
  if (scene.value.nodes.has(active.value)) camera.holdPosition(active.value)
})
const emptyKeys: ReadonlySet<string> = new Set()
const visibleKeys = computed(() => completionGroups.value ? new Set(visible.value.map(node => node.topic.key)) : emptyKeys)
watch(() => Boolean(solo.value || props.folds.columns.value), enabled => {
  if (!enabled) return
  if (solo.value) void props.folds.loadColumns().catch(() => undefined)
  void camera.prepareFold()
}, { immediate: true })
const cardSlots = computed<CanvasCards>(previous => {
  if (lodMode.value) return { scene: scene.value, slots: [], treeOrder: '' }
  const locked = poses.value || inlineKey.value || dragged.value || resizing.value || busy.value || props.changing || menuOpen.value
  return reuseCanvasCards(scene.value, visible.value, previous, locked ? undefined : reusableCard, inlineKey.value)
})
function reusableCard(node: MindNode): CardAppearance | undefined {
  const key = node.topic.key
  if (node.completed || node.topic.context || key === active.value || key === hoveredTopic.value || selectedKeys.value?.has(key)) return
  const state = stateFor(node)
  return state && tracedNodes.value.has(key) ? `${state}:traced` : state
}
function firstResultNode() {
  for (const n of scene.value.nodes.values()) if (n.width && n.topic.task && !n.topic.context) return n
}
watch([() => props.results, () => Boolean(props.outlineProjections)], ([results, hasProjections]) => {
  if (!results?.length || !hasProjections) return
  const n = !props.selected && frame.value.width ? firstResultNode() : undefined, b = bounds.value
  if (n && (n.x < b.x || n.x + n.width > b.x + b.width || n.y < b.y || n.y + n.height > b.y + b.height))
    requestAnimationFrame(() => { if (props.results === results && !props.selected && scene.value.nodes.has(n.topic.key)) void camera.reveal(n.topic.key) })
}, { flush: 'post' })
const ruler = computed(() => {
  if (!props.showLevels || scene.value.columns.length < 2 || (props.mindLayout && props.mindLayout !== 'right')) return
  const contentTop = origin.value.y + 83 * zoom.value - frame.value.top
  if (contentTop <= 66) return
  const top = Math.max(58, Math.round(contentTop - 26))
  const opacity = contentTop >= 82 ? 1 : Math.max(0, Math.min(1, (contentTop - 66) / 16))
  const cols = scene.value.columns
  const first = firstAtOrAfter(cols, viewportX.value, col => col.right)
  const last = firstAtOrAfter(cols, viewportX.value + viewportWidth.value, col => col.left)
  const items = cols.slice(first, last).filter(column => column.nodes.length)
  return items.length ? { top, opacity, items } : undefined
})
const activeTopic = computed<Topic | undefined>(previous => {
  const topic = scene.value.nodes.get(active.value)?.topic
  if (!topic?.task) return topic
  const fresh = props.index.tasks.get(topic.task.id) ?? topic.task
  if (previous && previous.key === topic.key && previous.task === fresh && previous.title === topic.title && previous.children === topic.children) {
    return previous
  }
  return { ...topic, task: fresh }
})
const activeTask = computed(() => activeTopic.value?.task)
const hasOverlays = computed(() => Boolean(chooser.value || pendingDeletion.value || (markAnchor.value && activeTask.value)))
const locked = computed(() => busy.value || props.changing)
function groupForTask(key: string) {
  const group = completionGroups.value?.byTask.get(key)
  return group && (solo.value || group.roots > 1) ? group : undefined
}
function completedCount(key: string) {
  const group = groupForTask(key)
  return group && completedCollectKey(group, active.value, hoveredTopic.value, visibleKeys.value) === key ? group.members.length : 0
}
function closeMenu() { ++menuRequest; menuAnchor.value = undefined; markAnchor.value = undefined }
function revealCompleted(key: string) {
  const group = scene.value.foldedTasks?.get(key)
  if (group) revealedColumns.value = new Set([...revealedColumns.value, group])
}
function invalidateInlineOpening() { if (inlineRequest) { inlineRequest = undefined; openingInline.value = undefined } }
const focusViewport = () => viewport.value?.focus({ preventScroll: true })
const cardSelector = (key: string) => '[data-mind-key="' + key + '"]'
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
  const task = focus && zoom.value < .55
    ? camera.setZoom(.8).then(() => camera.reveal(key, cardSelector(key), true, anchored))
    : camera.reveal(key, focus ? cardSelector(key) : undefined, false, anchored)
  void task.finally(() => { if (localReveal === reveal) localReveal = undefined })
}
function isSelected(key: string) { return selectedKeys.value ? selectedKeys.value.has(key) : active.value === key }
function sweepRoute(revealSelection = true) {
  const root = scene.value.root.topic.key, key = props.selected ? topicKey(props.selected) : root
  if (props.selected || !scene.value.nodes.has(active.value) || active.value[0] === 't') {
    active.value = key; revealCompleted(key)
    if (!scene.value.nodes.has(key)) active.value = root
  }
  if (revealSelection && props.selected && !inline.value) void camera.reveal(active.value)
}
function focusTopic(id: number, focus = true) {
  const key = topicKey(id), graph = display.value
  if (!wouldNestInItself(graph, graph.root, key)) return false
  const previous = active.value
  active.value = key; revealCompleted(key)
  if (!scene.value.nodes.has(key)) { active.value = previous; return false }
  choose(key, focus)
  return true
}
const mindState: MindState = {
  props, emit: emit as (event: string, ...args: unknown[]) => void, camera, base, display, scene, diagramKey, solo,
  active, activeTopic, activeTask, selectedKeys, revealedColumns, resizing, inline, openingInline, InlineTopicForm, text,
  busy, error, conflict, help, overviewOpen, chooser, pendingDeletion, menuContent, menuAnchor, markContent, markAnchor,
  notice, dragged, drop, dragPoint, promoteState, hoveredTopic, openedForDrag, marquee, groupForTask, choose, revealCompleted,
  focusTopic, focusViewport, closeMenu, invalidateInlineOpening,
  setInlineRequest: req => { inlineRequest = req }, getInlineRequest: () => inlineRequest,
  nextMenuRequest: () => ++menuRequest, getMenuRequest: () => menuRequest,
}
const loadCtrl = () => ctrl.value ? Promise.resolve(ctrl.value)
  : loadingCtrl ??= import('./mindController').then(m => ctrl.value = m.createMindController(mindState), () => { loadingCtrl = undefined; return undefined })
const act = <K extends keyof MindController>(fn: K, ...args: unknown[]) =>
  void (ctrl.value ? (ctrl.value[fn] as (...a: unknown[]) => unknown)(...args) : loadCtrl().then(c => (c?.[fn] as ((...a: unknown[]) => unknown) | undefined)?.(...args)))

watch(() => [props.selected, props.branch, props.projectId] as const, (cur, prev) => {
  const already = localReveal?.task === cur[0] && cur[1] === prev[1] && cur[2] === prev[2]
  sweepRoute(!already)
}, { flush: 'post' })
watch(() => [props.branch, props.projectId], () => { selectedKeys.value = undefined })
watch(scene, (next, previous) => {
  if (!next.nodes.has(active.value) && previous.nodes.get(active.value)?.completed) {
    const focused = document.activeElement?.getAttribute('data-mind-key') === active.value
    active.value = next.root.topic.key
    if (focused) void nextTick(focusViewport)
  }
  if (selectedKeys.value && [...selectedKeys.value].some(key => !next.nodes.has(key))) {
    selectedKeys.value = new Set([...selectedKeys.value].filter(key => next.nodes.has(key)))
  }
})
function dismissOutside(event: PointerEvent) {
  if (event.target instanceof Element && !event.target.closest('.mind-menu-list, .mark-popover, .topic-more, .mind-complete, .mind-priority, .marker-chip, .marker-add')) closeMenu()
}
watch(zoom, () => { if (menuOpen.value) closeMenu() })
onMounted(() => {
  void loadCtrl().then(c => c?.resumeInline())
  sweepRoute(!props.resumePosition || !props.positions.get(positionScope.value))
  if (viewport.value) {
    sizeObserver = new ResizeObserver(([entry]) => { viewWidth.value = entry.contentRect.width })
    sizeObserver.observe(viewport.value)
  }
  window.addEventListener('pointerdown', dismissOutside, true)
})
onBeforeUnmount(() => {
  invalidateInlineOpening()
  ctrl.value?.dispose()
  sizeObserver?.disconnect()
  window.removeEventListener('pointerdown', dismissOutside, true)
})
watch([diagramKey, () => !!props.results], ([scope, filtered], [previousScope, wasFiltered]) => {
  ctrl.value?.stopDrag()
  resizing.value = undefined
  const pendingScope = openingInline.value?.scope
  if (pendingScope && (pendingScope !== scope || filtered !== wasFiltered)) invalidateInlineOpening()
  if (previousScope !== scope) ctrl.value?.leaveScope()
  void ctrl.value?.resumeInline()
})
function acceptKey(event: KeyboardEvent) {
  if (ctrl.value) { ctrl.value.acceptKey(event); return }
  if (event.key === 'Tab' || event.key === 'Enter' || event.key === 'Escape' || event.key.startsWith('Arrow')) {
    if (!inline.value || event.key !== 'Enter' || !event.shiftKey) event.preventDefault()
  }
  void loadCtrl().then(c => c?.acceptKey(event))
}
const canFold = (node: MindNode) => Boolean(node.topic.children.length && (!node.topic.task || node.topic.key !== scene.value.root.topic.key))
const completedText = (count: number) => t('{count} 项已完成', { count })
const inspectLabel = computed(() => t('查看详情与备注'))
const moreTopicLabel = computed(() => t('更多主题操作'))
const topicTitle = (topic: Topic) => topic.key === workspaceKey ? t(topic.title) : topic.title
const statusLocked = (task: Task) => busy.value || props.changing || inheritsCompletion(task, props.index)
const statusTitle = (task: Task, label: string) => inheritsCompletion(task, props.index) ? t('随上级任务完成') : label
const checkLabel = (task: Task) => t('标为{status}', { status: t(statusLabels[toggledCompletion(task.status)]) })
const foldLabel = (node: MindNode) => t(node.children.length ? '折叠' : '展开') + ' ' + topicTitle(node.topic)
function onViewportPointerDown(event: PointerEvent) {
  if (event.shiftKey && event.button === 0) act('beginMarquee', event)
}
function onExtentClick(event: MouseEvent) {
  if (lodMode.value && !camera.wasDrag()) {
    const hit = camera.lodHitTest(event.clientX, event.clientY)
    if (hit) {
      event.stopPropagation()
      choose(hit.topic.key, false)
      void camera.setZoom(.8).then(() => camera.reveal(hit.topic.key, cardSelector(hit.topic.key), true))
      return
    }
  }
  act('blank', event)
}
const connectCanvas = (el: Element | ComponentPublicInstance | null) => { canvas.value = el instanceof HTMLCanvasElement ? el : undefined }
const stateFor = (node: MindNode) => node.topic.task ? taskState(node.topic.task, props.index) : undefined
const isLeafTopic = (node: MindNode) => Boolean(node.topic.task && !base.value.topics.get(node.topic.key)?.children.length)
function boxStyle(node: MindNode): CSSProperties {
  const p = camera.coordinates(node), box = camera.cardBox(node)
  const x = node.progress ? Math.max(p.x, viewportX.value+scene.value.margin) : p.x + box.x - node.x
  const opacity = faded.value?.get(node.topic.key)
  return {
    width: (node.progress ? Math.max(0, scene.value.width-scene.value.margin-x) : box.width)+'px',
    height: node.height+'px', transform: 'translate3d('+x+'px,'+p.y+'px,0)', opacity, pointerEvents: opacity === 0 ? 'none' : undefined,
  }
}
function description(node: MindNode) {
  if (!node.topic.task) return
  return t(statusLabels[stateFor(node)!])
}
function finishedTopic(id: number) {
  const task = topicKey(id), key = scene.value.foldedTasks?.get(task) ?? task
  if (active.value === task && key !== task) {
    if (props.inspecting) active.value = key
    else choose(key, true, false, true)
  }
  camera.celebrateTopic(key)
}
function showZoom(focus?: () => boolean) { invalidateInlineOpening(); zoomControlRequest.value = { focus } }
const zoomTo = (value: number) => (showZoom(), camera.setZoom(value))
const zoomBy = (step: number) => zoomTo(zoom.value + step)
const fit = () => (showZoom(), camera.fit())
const cardCoverURL = (task: Task) => task.coverImageId ? workspaceResourceURL(`/api/tasks/${task.id}/images/${task.coverImageId}?preview=1`) : ''
const notePreviewCache = new Map<string, string>()
function plainNotePreview(raw?: string): string {
  if (!raw) return ''
  const cached = notePreviewCache.get(raw)
  if (cached !== undefined) return cached
  const cleaned = raw
    .replace(/(^|\s)#{1,6}\s+/g, '$1')
    .replace(/(^|\s)[-*+]\s+\[[ xX]\]\s+/g, '$1')
    .replace(/(^|\s)[-*+]\s+/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim() || raw
  if (notePreviewCache.size >= 500) notePreviewCache.clear()
  notePreviewCache.set(raw, cleaned)
  return cleaned
}
defineExpose({
  beforeLeave: () => ctrl.value ? ctrl.value.beforeLeave() : true,
  inlineOpening: openingInline,
  deletionOpen: () => pendingDeletion.value !== undefined,
  focusTopic,
  focusNextResult: (id: number, next: typeof nextVisibleTask) => { const k = next(base.value, scene.value.nodes, topicKey(id)); k ? choose(k) : focusViewport() },
  activeProjectId: () => activeTopic.value?.project?.id,
  helpOpen: help, openHelp: () => { help.value = true }, closeHelp: () => act('closeHelp'),
  focusCanvas: focusViewport, fit, showZoom,
  firstResult: () => firstResultNode()?.topic.task?.id,
  zoomBy, zoomTo, overviewOpen, toggleOverview: () => act('toggleOverview'), finishedTopic,
  cloneBranch: () => act('cloneBranch'),
})
</script>

<template>
  <section class="mind-shell" :aria-label="t(diagramViewLabels.mind.region)">
    <div class="mind-stage" :data-background="background">
      <div ref="viewport" class="mind-scroll" :class="{ dragging }" data-testid="mind-scroll"
        data-layout="mind" :data-mind-layout="mindLayout || 'right'" :data-moving="!!poses" :data-pulsing="pulseStart !== undefined"
        :data-flowing="flowing || undefined" :data-lod="lodMode || undefined"
        :data-single-key-shortcuts="singleKeyShortcuts === false ? 'false' : undefined"
        :aria-busy="!!openingInline || undefined"
        :data-drag-preview="dragPoint ? (promoteState?.ready ? 'root' : drop ? 'target' : 'free') : undefined"
        tabindex="0" role="tree" aria-multiselectable="true" :aria-label="t(diagramViewLabels.mind.tree)"
        :aria-owns="cardSlots.treeOrder"
        @keydown="acceptKey" @beforepaste="ctrl?.pasteBranch($event)" @paste="ctrl ? ctrl.pasteBranch($event) : act('pasteBranch', $event)"
        @pointerdown="onViewportPointerDown"
        @click.self="onExtentClick"
        @dragover="act('handleBranchDrag', $event)" @dragleave="act('leaveCanvasDrag', $event)" @drop="act('handleBranchDrag', $event)">
        <div class="mind-extent" role="presentation" :style="{ width: extent.width+'px', height: extent.height+'px' }" @click="onExtentClick">
          <canvas :ref="connectCanvas" class="mind-ink" aria-hidden="true"></canvas>
          <div class="mind-plane" role="presentation" :style="{ width: scene.width+'px', height: scene.height+'px',
            transform: 'translate3d('+origin.x+'px,'+origin.y+'px,0) scale('+zoom+')' }">
            <component :is="camera.ghostLayer()" v-if="ghosts.length" :ghosts :index />
            <div v-for="{ node, id } in cardSlots.slots" :key="id" class="mind-mark" :style="boxStyle(node)"
              :class="{ 'mind-lane': node.progress, 'is-current': !node.completed && isSelected(node.topic.key),
                'is-dragged': !node.completed && (dragged?.source === node.topic.key || dragged?.keys.has(node.topic.key)) }"
              :data-color="node.topic.project?.color" :data-side="node.side" role="presentation"
              @pointerenter="$event.pointerType !== 'touch' && node.topic.task && (hoveredTopic = node.topic.key)"
              @pointerleave="hoveredTopic === node.topic.key && (hoveredTopic = undefined)">
              <component :is="InlineTopicForm" v-if="inline?.key === node.topic.key && ctrl?.getInlineEditor()" :editor="ctrl.getInlineEditor()" />
              <button v-else-if="node.completed" type="button" class="mind-completed-group" role="treeitem" tabindex="-1"
                :id="'canvas-' + node.topic.key" :data-mind-key="node.topic.key" :aria-level="node.layer" aria-expanded="false"
                :data-in-flow="tracedNodes.has(node.topic.key) || undefined"
                :data-drop="drop?.key === node.topic.key ? drop.intent : undefined"
                :aria-selected="isSelected(node.topic.key)" :aria-label="t('展开') + ' ' + completedText(node.completed.count)"
                @click.stop="act('showCompleted', node)">
                <Icon name="done" :size="14" /><span>{{ completedText(node.completed.count) }}</span><Icon name="chevron" :size="12" />
              </button>
              <div v-else class="mind-node" :class="{ current: isSelected(node.topic.key),
                  group: node.progress, context: node.topic.context,
                  'being-dragged': dragged?.source === node.topic.key || dragged?.keys.has(node.topic.key) }"
                :id="'canvas-' + node.topic.key" :data-state="stateFor(node)" :data-mind-key="node.topic.key" :data-task="node.topic.task?.id" data-testid="mind-node"
                :data-in-flow="tracedNodes.has(node.topic.key) || undefined"
                :data-drop="drop?.key === node.topic.key ? drop.intent : undefined"
                tabindex="-1" role="treeitem" :aria-level="node.layer" :aria-posinset="node.step" :aria-setsize="node.siblings"
                :aria-label="node.topic.task ? node.topic.title : undefined"
                :aria-description="description(node)"
                :aria-expanded="canFold(node) ? Boolean(node.children.length) : undefined"
                :aria-selected="isSelected(node.topic.key)" :draggable="!!node.topic.task && !busy && !changing && !inline"
                @click="act('selectNode', $event, node)"
                @dblclick.stop.prevent="node.topic.task && act('rename', node.topic.task)"
                @contextmenu.prevent.stop="act('openActions', node.topic.key, $event)"
                @dragstart="act('startDrag', $event, node)" @dragend="ctrl?.stopDrag()">
                <template v-if="node.topic.task">
                  <div class="mind-card-body" :class="{ 'has-sub': Boolean(node.topic.task.priority || (showOwner && node.topic.task.owner)) }">
                    <button type="button" class="mind-check" tabindex="-1"
                      :disabled="statusLocked(node.topic.task)"
                      :aria-label="checkLabel(node.topic.task) + ' ' + node.topic.title"
                      :title="statusTitle(node.topic.task, checkLabel(node.topic.task))"
                      @click.stop="act('toggleDone', node.topic.task)">
                      <Transition name="card-status">
                        <span :key="stateFor(node)" class="mind-check-icon" :data-state="stateFor(node)">
                          <Icon :name="stateFor(node) || 'todo'" :size="14" />
                        </span>
                      </Transition>
                    </button>
                    <span class="mind-meta" @dblclick.stop>
                      <button type="button" class="mind-complete mind-status-slot" tabindex="-1"
                        :disabled="statusLocked(node.topic.task)"
                        :aria-label="t('更改状态') + ' ' + node.topic.title"
                        :aria-expanded="!!menuAnchor?.statusOnly && active === node.topic.key"
                        :title="statusTitle(node.topic.task, t('更改任务状态'))"
                        @click.stop="act('openActions', node.topic.key, $event, true)">
                        <Transition name="card-status">
                          <span :key="stateFor(node)" class="mind-state" :data-state="stateFor(node)">
                            {{ t(statusLabels[stateFor(node)!]) }}<Icon class="mind-status-chevron" name="down" :size="10" />
                          </span>
                        </Transition>
                      </button>
                      <button v-if="node.topic.task.priority" type="button" class="mind-priority" tabindex="-1"
                        :data-priority="node.topic.task.priority" :disabled="locked"
                        @click.stop="act('openMarks', node.topic.key, $event)">{{ t(priorityLabels[node.topic.task.priority]) }}</button>
                      <span class="mind-meta-end">
                        <span v-if="node.topic.task.activeRun" class="agent-run-dot" data-testid="agent-run-dot"
                          :data-run-status="node.topic.task.activeRun.status"
                          :title="t('Agent 运行中：{name}', { name: node.topic.task.activeRun.agentName })">
                          <i aria-hidden="true"></i><span>{{ node.topic.task.activeRun.agentName }}</span>
                        </span>
                        <span v-if="node.rollup" class="node-rollup" :class="{ complete: node.rollup.done === node.rollup.total, blocked: node.rollup.blocked > 0 && node.rollup.done < node.rollup.total }"
                          :title="t('已完成 {done} / {total} 项子任务', { done: node.rollup.done, total: node.rollup.total })">{{ node.rollup.done }}/{{ node.rollup.total }}</span>
                        <span v-if="showOwner && node.topic.task.owner" class="node-owner">{{ node.topic.task.owner }}</span>
                        <template v-if="!inline && (hoveredTopic || active) === node.topic.key">
                          <button type="button" class="mind-inspect" tabindex="-1" :aria-label="inspectLabel" :title="inspectLabel + ' · I'" :disabled="busy"
                            @click.stop="act('inspectCard', node.topic.task.id)"><Icon name="panel" :size="13" /></button>
                          <button type="button" class="mind-inspect topic-more" tabindex="-1" :aria-label="moreTopicLabel"
                            :title="moreTopicLabel + ' · ' + shortcutLabel('Shift', 'F10')" :aria-expanded="active === node.topic.key && !!menuAnchor && !menuAnchor.statusOnly" :disabled="busy"
                            @click.stop="act('openActions', node.topic.key, $event)"><Icon name="more" :size="14" /></button>
                        </template>
                      </span>
                    </span>
                    <span class="mind-label">{{ topicTitle(node.topic) }}</span>
                  </div>
                  <span v-if="node.rollup" class="node-progress-bar" aria-hidden="true">
                    <i :class="{ complete: node.rollup.done === node.rollup.total }" :style="{ transform: 'scaleX(' + (node.rollup.done / node.rollup.total) + ')' }"></i>
                  </span>
                </template>
                <template v-else>
                  <span class="project-glyph"><Icon name="project" :size="14" /></span>
                  <span class="mind-label">{{ topicTitle(node.topic) }}</span>
                </template>
                <div v-if="node.topic.task?.markers?.length" class="mind-markers" role="group" :aria-label="t('表情标记')" @dblclick.stop>
                  <button v-for="emoji in node.topic.task.markers" :key="emoji" type="button" class="marker-chip" tabindex="-1"
                    :aria-label="t('管理表情标记') + ' ' + emoji" :title="t('管理表情标记')" :disabled="locked" @click.stop="act('openMarks', node.topic.key, $event)">{{ emoji }}</button>
                  <button v-if="node.topic.task.markers.length < 8" type="button" class="marker-add" tabindex="-1"
                    :aria-label="t('添加表情标记')" :disabled="locked"
                    @click.stop="act('openMarks', node.topic.key, $event)">+</button>
                </div>
                <span v-if="hasCardPreview(node.topic.task)" class="mind-preview"
                  :title="plainNotePreview(node.topic.task!.noteSnippet) || t('查看备注与图片')" @click.stop="emit('details', node.topic.task!.id)">
                  <img v-if="node.topic.task!.coverImageId" class="mind-preview-thumb" :src="cardCoverURL(node.topic.task!)" alt="" loading="lazy" decoding="async">
                  <span v-if="node.topic.task!.imageCount" class="mind-preview-count">{{ t('{count}图', { count: node.topic.task!.imageCount }) }}</span>
                  <span v-if="node.topic.task!.noteSnippet" class="mind-preview-note">{{ plainNotePreview(node.topic.task!.noteSnippet) }}</span>
                  <Icon v-if="node.topic.task!.hasLink" class="mind-preview-link" name="external" :size="11" />
                </span>
                <span v-if="node.progress?.count" class="lane-progress" :class="{ complete: !results && node.progress.done === node.progress.count }">
                  {{ results ? t('{count} 项', { count: node.progress.count }) : t('{done} / {count} 完成', { done: node.progress.done, count: node.progress.count }) }}
                </span>
              </div>
              <button v-if="!inline && !node.completed && isLeafTopic(node)" type="button" class="mind-quick-add" tabindex="-1"
                :aria-label="t('快捷添加子主题') + ' ' + node.topic.title" :title="t('添加子任务') + ' · Tab'"
                @click.stop="act('start', 'child', node.topic.key)"><Icon name="plus" :size="11" /></button>
              <button v-if="!inline && node.topic.task" class="mind-resize" type="button" tabindex="-1"
                :aria-label="t('统一调整导图卡片{axis}', { axis: t('宽度') })" :title="t('拖动调整全部卡片{axis}，双击恢复默认', { axis: t('宽度') })"
                @pointerdown.stop.prevent="act('beginResize', $event, node)"
                @dblclick.stop="act('resizeCard', 'x', node.topic.key, null)" />
              <span v-if="resizing && resizing.id === node.topic.task?.id"
                class="mind-width-preview" aria-hidden="true"
                :style="{ left: resizing.size+'px' }"><span>{{ resizing.size }} px</span></span>
              <button v-if="!inline && !display.filtered && canFold(node)"
                class="mind-fold" type="button" tabindex="-1" :class="{ closed: !node.children.length }"
                :aria-expanded="!!node.children.length"
                :aria-label="foldLabel(node)" :title="foldLabel(node)"
                @click.stop="act('toggle', node.topic.key)">
                <span class="mind-fold-mark">
                  <Icon name="chevron" :size="12" />
                  <span v-if="!node.children.length && !node.progress">{{ node.topic.children.length }}</span>
                </span>
              </button>
              <button v-if="!inline && completedCount(node.topic.key)" type="button" class="completed-collect"
                :aria-label="t('收起同级 {count} 项已完成', { count: completedCount(node.topic.key) })"
                @click.stop="act('foldCompleted', node.topic.key)">{{ t('收起 {count} 项已完成', { count: completedCount(node.topic.key) }) }}</button>
              <button v-if="node.topic.task && inline?.key === node.topic.key" type="button" class="mind-inspect inline-inspect"
                :aria-label="inspectLabel" :disabled="busy" @click.stop="act('inspectCard', node.topic.task.id)">
                <Icon name="panel" :size="13" />
              </button>
              <button v-if="!node.topic.task && !node.completed && !inline && active === node.topic.key" type="button" class="topic-more"
                :aria-label="moreTopicLabel" :title="moreTopicLabel + ' · ' + shortcutLabel('Shift', 'F10')" :aria-expanded="active === node.topic.key && !!menuAnchor && !menuAnchor.statusOnly"
                @click.stop="act('openActions', node.topic.key, $event)">
                <Icon name="more" :size="15" />
              </button>
              <button v-if="!inline && !results && node.progress?.count === 0"
                type="button" class="text-button mind-first-task" :disabled="changing || busy || !!openingInline"
                @click.stop="act('start', 'child', node.topic.key)">
                <Icon name="plus" :size="14" />{{ t('添加首个任务') }}
              </button>
              <span v-if="node.progress" class="lane-rule" aria-hidden="true"></span>
            </div>
          </div>
          <div v-if="marquee" class="mind-marquee" data-testid="mind-marquee" aria-hidden="true"
            :style="{ left: marquee.left + 'px', top: marquee.top + 'px', width: marquee.width + 'px', height: marquee.height + 'px' }"></div>
        </div>
      </div>

      <div v-if="ruler" class="flow-ruler" aria-hidden="true" :style="{ transform: 'translate3d(0,'+ruler.top+'px,0)', opacity: ruler.opacity }">
        <div v-for="column in ruler.items" :key="column.rank" class="flow-column"
          :style="{ transform: 'translateX(' + Math.round(origin.x + column.left * zoom - frame.left) + 'px)' }">
          <Icon v-if="column.rank === 0" name="branch" :size="14" />
          {{ column.rank === 0 ? t('主主题') : t('子主题 {n}', { n: column.rank }) }}
        </div>
      </div>

      <CanvasZoomControls :zoom :request="zoomControlRequest" :overview-open="overviewOpen"
        @step="zoomBy" @set="zoomTo" @fit="fit" @overview="act('toggleOverview')" @dismiss="focusViewport" />
      <div v-if="error && !chooser && !pendingDeletion" class="mind-error" role="alert">
        {{ error }}
        <button v-if="conflict" class="text-button" :disabled="busy" @click="ctrl?.getInlineEditor()?.keepDraft()">{{ t('保留草稿并读取最新版本') }}</button>
        <button v-else-if="!inline" class="icon-button" :aria-label="t('关闭提示')" @click="error = ''"><Icon name="close" :size="14" /></button>
      </div>
    </div>
    <span class="sr-only" role="status" aria-live="polite">{{ selectedKeys?.size ? t('已选 {count} 张卡片', { count: selectedKeys.size }) : notice }}</span>

    <Transition name="overview-panel" @before-leave="el => el.setAttribute('inert', '')">
      <CanvasOverview v-if="overviewOpen" :scene :frame :origin :zoom :extent :theme
        @pan="camera.panTo" @close="act('closeOverview')" />
    </Transition>
    <component :is="menuContent" v-if="menuAnchor && activeTopic && ctrl" :key="String(menuAnchor.statusOnly)"
      :anchor="menuAnchor" :topic="activeTopic" :graph="base" :focused-task="branch"
      :branches="ctrl.moveRoots().length" :changing="changing"
      :inherited="ctrl.inherited()" :can-fold-completed="ctrl.canFoldCompleted()"
      @details="ctrl.showDetails" @locate="(id: number) => ctrl!.menuEmit('locateInDiagram', id)"
      @move="ctrl.openMove" @status="ctrl.setStatus"
      @marks="ctrl.menuMarks" @fold-completed="ctrl.foldCompleted()" @add="ctrl.start" @rename="ctrl.rename()"
      @focus-branch="ctrl.focusBranch" @copy="ctrl.copyBranch" @copy-link="ctrl.copyDeepLink" @clone="ctrl.cloneBranch"
      @start-focus="(id: number) => ctrl!.menuEmit('startFocus', id)"
      @edit-project="(id: number) => ctrl!.menuEmit('editProject', id)" @close="ctrl.closeActions"
      @delete="(task: Task) => { pendingDeletion = task; error = ''; closeMenu() }" />
    <MindOverlays v-if="hasOverlays && ctrl" :ctrl />
  </section>
</template>
