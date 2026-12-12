<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from 'vue'
import Icon from './Icon.vue'
import MindMap from './MindMap.vue'
import { mainWorkspaceViews } from './workspaceViews'
import type { MainWorkspaceView } from './workspaceViews'
import { launchWorkspace, recallWorkspace, rememberWorkspace } from './workspaceSession'
import { useWorkspacePreferences } from './useWorkspacePreferences'
import { useWorkspaceSync, workspaceChannel } from './useWorkspaceSync'
import { useMotionPreference, useMediaQuery } from './useMotionPreference'
import { useThemePreference } from './useThemePreference'
import { useCanvasFolds } from './useCanvasFolds'
import { createCanvasPositions } from './canvasPositions'
import type { HistoryCommand, HistoryStep, TaskDetails, TaskUndo, TaskWrite } from './taskUndo'
import type { createTaskHistoryReplay } from './taskHistoryReplay'
import type { CommitTask, TaskWriteModule } from './taskHistoryReplay'
import type { TaskDestination } from './taskCreation'
import type { TaskDraftSlot } from './taskDraftStorage'
import { isWorkspaceCommand, shortcutCommand } from './workspaceCommands'
import type { WorkspaceCommand } from './workspaceCommands'
import { readTextPaste } from './clipboardInput'
import { api, message, workspaceResourceURL } from './api'
import { inheritsCompletion } from './completion'
import { scopedOutline, taskAfterDeletion, topicsInScope } from './outline'
import type { Outline } from './outline'
import { shortcutLabel } from './shortcuts'
import { filterLabels, indexTasks, matches, matchesPriority, parseView, priorityLabels, taskQuery, viewQuery, workspaceCounts } from './model'
import type { Change, Project, Snapshot, Status, Task, TaskBatch, TopicMoveGroup, ViewState } from './model'
import type { AppActionHost } from './workspaceActions'

const WorkspaceSettingsDialog = defineAsyncComponent(() => import('./WorkspaceSettingsDialog.vue'))
const WorkspaceOptions = defineAsyncComponent(() => import('./WorkspaceOptions.vue'))
const WorkspaceNotice = defineAsyncComponent(() => import('./WorkspaceNotice.vue'))
const loadTaskEditor = () => import('./TaskEditor.vue')
const TaskEditor = defineAsyncComponent(loadTaskEditor)
const ProjectEditor = defineAsyncComponent(() => import('./ProjectEditor.vue'))
const ProjectMenu = defineAsyncComponent(() => import('./ProjectMenu.vue'))
const TaskBoard = defineAsyncComponent(() => import('./TaskBoard.vue'))
const TaskInspector = defineAsyncComponent(() => import('./TaskInspector.vue'))
const { preferences, updatePreferences } = useWorkspacePreferences()
const windowEvents = new AbortController()
const launch = launchWorkspace(location.search, preferences.value.startupView, localStorage)
const folds = useCanvasFolds(localStorage)
const state = reactive(launch?.state ?? parseView(location.search))
let routeRevision = 0
const terminals = shallowRef<typeof import('./terminalTopics')>()
async function loadTerminals() { terminals.value ??= await import('./terminalTopics') }
const outlineProjections = shallowRef<typeof import('./outlineProjections')>()
async function loadOutlineProjections() {
  outlineProjections.value ??= await import('./outlineProjections')
}
const lastView: Partial<Record<MainWorkspaceView, ViewState>> = {}
const savedReview = () => typeof history.state === 'string' ? history.state : undefined
let reviewFrom = savedReview()
const resumed = ref(launch?.resumed ?? false)
if (launch) history.replaceState(null, '', location.pathname + viewQuery(state))
const { motion, systemReduced } = useMotionPreference(preferences)
const { theme } = useThemePreference(preferences)
const error = ref('')
function readWorkspace(revision?: number) {
  const terminalLoad = state.view === 'leaves' && !terminals.value && loadTerminals()
  const projectionLoad = projectionPending.value && loadOutlineProjections()
  const snapshot = api.snapshot(revision)
  return folds.restoring || terminalLoad || projectionLoad
    ? Promise.all([snapshot, folds.restoring, terminalLoad, projectionLoad]).then(([data]) => data)
    : snapshot
}
const { snapshot, loading, refresh, receive, accept: applyWorkspaceChange, adoptSnapshot } =
  useWorkspaceSync(readWorkspace, text => { error.value = text })
let undoHistory: ReturnType<TaskWriteModule['createTaskUndoHistory']> | undefined
let historyCutBeforeLoad = -1
let replayHistory: { fn?: ReturnType<typeof createTaskHistoryReplay> } = {}
let taskWritesMod: TaskWriteModule | undefined
const loadTaskWrites = async () => taskWritesMod ??= await import('./taskWrites')
type TaskCommands = ReturnType<TaskWriteModule['createTaskCommands']>
let taskCommands: TaskCommands | undefined
const canvasPositions = createCanvasPositions(localStorage)
// Undefined is the unopened notice. Null lets a mounted notice finish leaving.
const toast = shallowRef<{ text: string; step?: HistoryStep } | null>()
const pendingTaskWrite = shallowRef<Promise<void>>()
const changing = computed(() => pendingTaskWrite.value !== undefined)
const navOpen = ref(false)
const canDockSidebar = useMediaQuery('(min-width: 820px)')
const sidebarDocked = computed(() => canDockSidebar.value && preferences.value.sidebarPinned)
const sidebarOverlay = computed(() => navOpen.value && !sidebarDocked.value)
const sidebarToggleLabel = computed(() => sidebarDocked.value ? '取消固定侧栏' : '关闭工作区导航')
watch(sidebarDocked, docked => { if (docked) navOpen.value = false })
const searchOpen = ref(false)
const workspaceOverlay = ref<HTMLElement>()
const workspaceActions = ref<HTMLElement>()
const optionsButton = ref<HTMLButtonElement>()
const searchButton = ref<HTMLButtonElement>()
const optionsOpen = ref(false)
const navButton = ref<HTMLButtonElement>()
const emptyAdd = ref<HTMLButtonElement>()
const search = ref<HTMLInputElement>()
const searchHasFocus = () => document.activeElement === search.value
const canvas = ref<InstanceType<typeof MindMap>>()
const board = ref<InstanceType<typeof TaskBoard>>()
let boardFocus: ((view: NonNullable<typeof board.value>) => void) | undefined
watch(board, view => {
  if (!view) return
  boardFocus?.(view)
  boardFocus = undefined
})
const leaveCanvas = () => mind.value?.beforeLeave() ?? true
const inspector = ref<InstanceType<typeof TaskInspector>>()
const detailsOpen = ref(false)
const relationsOpen = ref(false)
const imagesRevision = ref(0)
const settingsOpen = ref(false)
const quickLinks = [
  { filter: 'all', icon: 'overview' }, { filter: 'ready', icon: 'ready' }, { filter: 'blocked', icon: 'blocked' },
] as const
const projectDragType = 'application/x-weave-project'
let projectTools: typeof import('./projectOrder') | undefined
async function loadProjectTools() { return projectTools ??= await import('./projectOrder') }
type ProjectEditorRequest = { type: 'project'; project?: Project; remove?: boolean }
type TaskEditorRequest = { type: 'task'; task?: Task; status: Status; projectId?: number }
type EditorState = ProjectEditorRequest | (TaskEditorRequest & { destination?: TaskDestination; draft: TaskDraftSlot })
const editor = shallowRef<EditorState>()
const projectMenu = shallowRef<{ project: Project; e: MouseEvent | KeyboardEvent }>()
let openingEditor = false
let disposed = false
let dialogFocus: HTMLElement | 'navigation' | 'selection' | undefined
let channel: BroadcastChannel | undefined
let agentEvents: EventSource | undefined

const projects = computed(() => snapshot.value?.projects ?? [])
const allTasks = computed(() => snapshot.value?.tasks ?? [])
const projectIndex = computed(() => new Map(projects.value.map(project => [project.id, project])))
const project = computed(() => projectIndex.value.get(state.project ?? 0))
const index = computed(() => indexTasks(allTasks.value))
const counts = computed(() => workspaceCounts(allTasks.value, index.value))
const graph = computed<Outline>(previous =>
  scopedOutline(projects.value, allTasks.value, { projectId: project.value?.id, branch: state.branch }, previous))
const scope = computed(() => {
  const terminals = state.view === 'leaves'
  if (!state.branch && !terminals) return project.value ? graph.value.projectTasks! : allTasks.value
  const tasks: Task[] = []
  for (const topic of topicsInScope(graph.value)) {
    if (topic.task && (!terminals || !topic.children.length)) tasks.push(topic.task)
  }
  return tasks
})
const visible = computed<Task[]>(previous => {
  const { filter, priority, owner, query } = state
  const text = query.trim().toLowerCase()
  if (filter === 'all' && !priority && !text && !owner) return scope.value
  const matchesText = text && taskQuery(text)
  const indexed = index.value
  const result = scope.value.filter(task => (!owner || task.owner === owner) && (!matchesText || matchesText(task)) &&
    matches(task, filter, indexed) && matchesPriority(task, priority))
  return result.length === previous?.length && result.every((task, i) => task === previous[i]) ? previous : result
})
const selected = computed(() => index.value.tasks.get(state.task ?? 0))
const title = computed(() => project.value?.name ?? '任务总览')
const scopeLabel = computed(() => {
  const b = (state.view === 'leaves' || filtering.value) && index.value.tasks.get(state.branch ?? 0)
  const p = state.priority === 'any' ? '已设等级' : state.priority ? priorityLabels[state.priority] : ''
  const name = (b && b.title) || project.value?.name || state.owner || p || (state.filter !== 'all' ? filterLabels[state.filter] : '')
  return state.view !== 'leaves' ? name : name ? name + ' · 末端任务' : '末端任务'
})
const filtering = computed(() => state.filter !== 'all' || Boolean(state.priority || state.query || state.owner))
const projectionPending = computed(() => !outlineProjections.value &&
  (state.view === 'map' || state.view === 'mind' && filtering.value))
watch(projectionPending, needed => {
  if (needed && snapshot.value) void loadOutlineProjections().catch(e => {
    if (projectionPending.value) error.value = message(e)
  })
})
const emptyView = computed(() => projectionPending.value || !visible.value.length &&
  (!projects.value.length || state.view === 'board' || filtering.value && state.view !== 'leaves'))
const mind = computed(() => emptyView.value ? undefined : canvas.value)
watch(() => snapshot.value && state.view !== 'leaves' && !filtering.value ? viewQuery(state) : undefined, query => {
  if (query !== undefined) rememberWorkspace(localStorage, query, state.view === 'board' ? 'board' : 'mind')
}, { flush: 'post' })
const showInspector = computed(() => state.view === 'board' || detailsOpen.value ? selected.value : undefined)
const reviewingRelatedTask = (id: number) => id !== state.task && id === inspector.value?.taskId

function reviewOrigin() { return state.view === 'leaves' && reviewFrom ? parseView(reviewFrom) : undefined }
const previousView = (view: MainWorkspaceView) => lastView[view] ?? recallWorkspace(localStorage, view)

function rememberLeavingView(next: ViewState['view']) {
  const current = state.view
  if (next !== current && (next === 'board' || current === 'board')) {
    const view = current === 'board' ? 'board' : 'mind'
    lastView[view] = { ...(reviewOrigin() ?? state), view }
  }
}

function navigate(fields: Partial<ViewState>, replace = false) {
  inspector.value?.resetTrail()
  const next = { ...state, ...fields }
  rememberLeavingView(next.view)
  if (next.view !== 'leaves') reviewFrom = undefined
  else if (state.view !== 'leaves') reviewFrom = viewQuery(state)
  const url = location.pathname + viewQuery(next)
  if (url !== location.pathname + location.search) {
    routeRevision++
    resumed.value = false
    history[replace ? 'replaceState' : 'pushState'](reviewFrom, '', url)
  }
  Object.assign(state, next)
}
const loadActions = () => import('./workspaceActions')
type Actions = typeof import('./workspaceActions')
const act = <A extends unknown[]>(pick: (m: Actions) => (ctx: AppActionHost, ...a: A) => unknown) =>
  async (...args: A): Promise<void> => { await pick(await loadActions())(actionHost, ...args) }
const navigateScope = act(m => m.runNavigateScope)
const editProject = (project?: Project, remove = false) => { void openEditor({ type: 'project', project, remove }) }
const openProjectMenu = (project: Project, e: MouseEvent | KeyboardEvent) => { projectMenu.value = { project, e } }
function startProjectDrag(event: DragEvent, id: number) {
  if (!event.dataTransfer) return
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData(projectDragType, String(id))
  void loadProjectTools().catch(() => undefined)
}
function projectDrop(event: DragEvent, target: number) {
  if (!event.dataTransfer?.types.includes(projectDragType)) return
  event.preventDefault()
  projectTools?.handleProjectDrop(event, target, projectDragType, (id, dest, after) => { void moveProject(id, dest, after) })
}
const moveProject = (id: number, anchor: number | undefined, after: boolean) =>
  loadProjectTools().then(m => m.reorderProjects(projects, id, anchor, after, accept, refresh, notice), e => notice(message(e)))
function restore() {
  routeRevision++
  inspector.value?.resetTrail()
  void loadActions().then(m => { reviewFrom = m.runRestore(actionHost, savedReview()) })
}
const showSearch = act(m => m.runShowSearch)
const focusEl = (el?: HTMLElement | null) => el?.focus({ preventScroll: true })
const openDialog = () => document.querySelector('dialog[open]')
const closePopups = () => { projectMenu.value = undefined; closeNavigation(false); closeOptions() }
function closeSearch() {
  searchOpen.value = false
  if (state.query) navigate({ query: '', task: null }, true)
  void nextTick(() => focusEl(searchButton.value))
}
function closeOptions(focus = false) {
  if (!optionsOpen.value) return
  optionsOpen.value = false
  if (focus) void nextTick(() => focusEl(optionsButton.value))
}
const toggleOptions = () => act(m => m.runToggleOptions)(optionsOpen, () => focusEl(optionsButton.value))
function dismissOptions(event: PointerEvent) {
  if (optionsOpen.value && event.target instanceof Node && !workspaceActions.value?.contains(event.target)) closeOptions()
}
const toggleNavigation = act(m => m.runToggleNavigation)
function closeNavigation(focus = true) {
  navOpen.value = false
  if (focus) void nextTick(() => focusEl(navButton.value))
}
function checkRoute(before?: Snapshot) {
  const branch = state.branch && index.value.tasks.get(state.branch)
  const expectedProject = (branch || (resumed.value && selected.value)) || undefined
  if (state.project && expectedProject && expectedProject.projectId !== state.project) {
    navigate({ project: expectedProject.projectId }, true)
  } else if (state.project && !project.value) navigate({ project: null }, true)
  if (state.branch && !branch) navigate({ branch: null }, true)
  if (state.task && !selected.value) {
    const removed = before?.tasks.find(task => task.id === state.task)
    if (!before || !removed) { navigate({ task: null }, true); return }
    detailsOpen.value = false
    if (editor.value?.type === 'task' && editor.value.task && !index.value.tasks.has(editor.value.task.id)) dialogFocus = 'selection'
    const focused = document.activeElement?.closest('[data-task]')?.getAttribute('data-task') === String(removed.id)
    const closingCanvas = !visible.value.length && canvas.value?.deletionOpen()
    navigate({ task: taskAfterDeletion(graph.value, removed, visible.value, before.tasks) }, true)
    if (closingCanvas || (focused && !changing.value)) {
      const follow = captureViewFocus()
      void nextTick(() => { if (follow()) focusWorkspaceSelection() })
    }
  }
}
watch(snapshot, (_, before) => checkRoute(before), { flush: 'sync' })
const resetFilters = act(m => m.runResetFilters)
const clearMindFilters = () => navigate({ filter: 'all', priority: '', query: '', owner: '' }, true)
const runSwitch = act(m => m.runSwitchView)
async function switchView(view: MainWorkspaceView | 'leaves', terminalBranch?: number) {
  if (state.view === view) return closePopups()
  if (view === 'leaves' || state.view === 'leaves') return runSwitch(view, terminalBranch)
  if (!await leaveCanvas()) return
  const dest = previousView(view)
  detailsOpen.value = searchOpen.value = false
  navigate({ ...(dest ?? parseView('')), view })
  resumed.value = view === 'mind' && !!dest
  checkRoute(); closePopups()
}
const toggleTerminalView = () => { void runSwitch(state.view === 'leaves' ? 'mind' : 'leaves') }
const reviewBranchTerminals = (id: number) => { void runSwitch('leaves', id) }
const locateInDiagram = act(m => m.runLocateInDiagram)
function pickMindTask(id: number | null) {
  if (!id) detailsOpen.value = false
  const task = id ? index.value.tasks.get(id) : undefined
  navigate({ task: id, project: state.project && task ? task.projectId : state.project }, true)
}
function inspectMindTask(id: number, relations = false) {
  pickMindTask(id)
  relationsOpen.value = relations
  detailsOpen.value = true
  void nextTick(focusMindInspector)
}
const attachDroppedImages = act(m => m.runAttachDroppedImages)
let imageDropHandler: ((event: DragEvent) => void) | undefined
const runLazyDrop = act(m => m.runLazyImageDrop)
function imageDrop(event: DragEvent) {
  if (imageDropHandler) return imageDropHandler(event)
  if (event.type === 'dragleave' || !event.dataTransfer?.types.includes('Files')) return
  event.preventDefault(); event.stopPropagation()
  void runLazyDrop(event.type, event.target, event.type === 'drop' ? Array.from(event.dataTransfer.files) : [], h => { imageDropHandler = h })
}
function focusMindInspector() {
  if (state.view !== 'board' && detailsOpen.value) inspector.value?.focusClose()
}
const closeInspector = () => { void act(m => m.runCloseInspector)(() => focusEl(navButton.value)) }
const focusMindBranch = (branch: number | null) => navigate({ branch })
const returnToMap = act(m => m.runReturnToMap)
const runSearchConfirm = act(m => m.runSearchConfirm)
function searchConfirm(event: KeyboardEvent) {
  if (!event.isComposing && event.keyCode !== 229) void runSearchConfirm()
}
const scopeFilterChanged = act(m => m.runScopeFilterChanged)
const selectHidden = act(m => m.runSelectHiddenTask)
function selectTask(id: number | null, replace = false) {
  if (!id || visible.value.some(task => task.id === id)) navigate({ task: id }, replace)
  else void selectHidden(scope.value, id, replace)
}
function queryChanged(event: Event) {
  detailsOpen.value = false
  navigate({ query: (event.target as HTMLInputElement).value, task: null }, true)
}
function editingTarget(target: EventTarget | null) {
  return target instanceof Element && target.closest('input,textarea,select,[contenteditable]') !== null
}
function runCommand(command: WorkspaceCommand, target: EventTarget | null, repeat = false) {
  const modal = openDialog()
  const modalOpen = openingEditor || editor.value || settingsOpen.value || mind.value?.helpOpen || modal
  if (command === 'undo' || command === 'redo') {
    const action = undoHistory?.get(command)
    const imagePreview = action?.kind === 'images' && action.id === inspector.value?.taskId &&
      modal?.matches('.image-preview:not([aria-busy="true"])')
    if ((modalOpen && !imagePreview) || !action || editingTarget(target) || mind.value?.inlineOpening) return false
    if (!repeat) void replayTaskChange(command)
    return true
  }
  if (modalOpen || repeat) return true
  if (command === 'settings') void openSettings()
  else if (command === 'newTask') { if (snapshot.value) addTask() }
  else if (command === 'search') void showSearch()
  else if (command === 'fit') {
    if (mind.value) { mind.value.fit(); if (navOpen.value) closeNavigation(); closeOptions() }
  } else {
    if (!mind.value || editingTarget(target)) return false
    if (command === 'zoomActual') void mind.value.zoomTo(1)
    else void mind.value.zoomBy(command === 'zoomIn' ? .15 : -.15)
  }
  return true
}
function desktopCommand(event: Event) {
  const command = (event as CustomEvent<unknown>).detail
  if (isWorkspaceCommand(command) && runCommand(command, document.activeElement)) event.preventDefault()
}
function keyboard(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
  const command = shortcutCommand(event)
  if (command) {
    if (runCommand(command, event.target, event.repeat)) event.preventDefault()
    return
  }
  if (openingEditor || editor.value || openDialog()) return
  const key = event.key
  if (settingsOpen.value || mind.value?.helpOpen) {
    if (key === 'Escape') { event.preventDefault(); settingsOpen.value ? closeSettings() : mind.value?.closeHelp() }
    return
  }
  if ((key === '?' || key === 'F1') && mind.value && !editingTarget(event.target)) { event.preventDefault(); void openHelp() }
  else if (key === 'Escape') {
    if (projectMenu.value) projectMenu.value = undefined
    else if (navOpen.value) closeNavigation()
    else if (optionsOpen.value) closeOptions(true)
    else if (searchHasFocus() || searchOpen.value) closeSearch()
    else if (showInspector.value) closeInspector()
    else if (state.view === 'leaves') toggleTerminalView()
    else if (state.branch) void returnToMap()
    else if (selected.value) selectTask(null)
  }
}
function pendingPanelKey(event: KeyboardEvent) {
  if ((settingsOpen.value || mind.value?.helpOpen) && !openDialog()) {
    keyboard(event)
    event.stopPropagation()
  }
}
async function openSettings() {
  if (openingEditor || settingsOpen.value || !await leaveCanvas()) return
  const follow = captureViewFocus()
  const host = 'webkit' in window || '_wails' in window
    ? await import('./desktopHost').catch(() => undefined) : undefined
  if (!follow() || openingEditor || editor.value || settingsOpen.value) return
  rememberDialogFocus(); closePopups()
  if (!host?.openNativeSettings()) settingsOpen.value = true
}
const closeSettings = () => { settingsOpen.value = false; restoreDialogFocus() }
const closeEditor = () => { editor.value = undefined; restoreDialogFocus() }
const notice = (text: string, step?: HistoryStep) => { toast.value = { text, step } }
const openHelp = act(m => m.runOpenHelp)
const focusTaskResult = act(m => m.runFocusTaskResult)
function focusWorkspace() {
  if (mind.value) mind.value.focusCanvas()
  else focusEl(emptyAdd.value ?? navButton.value)
}
function focusWorkspaceSelection() {
  if (state.task) void focusTaskResult(state.task, true, true)
  else focusWorkspace()
}
function canRestoreFocus(focused: Element | null) {
  return document.activeElement === focused || document.activeElement === document.body
}
function captureViewFocus() {
  const revision = routeRevision
  const focused = document.activeElement
  return () => !disposed && revision === routeRevision && canRestoreFocus(focused)
}
const finishStatusChange = act(m => m.runFinishStatusChange)
watch(snapshot, () => {
  // Peer changes arrive while the old focused card is still mounted.
  const id = state.task
  if (!id || changing.value || !filtering.value) return
  const focused = document.activeElement
  if (focused?.closest('[data-task]')?.getAttribute('data-task') !== String(id)) return
  if (!visible.value.some(task => task.id === id) && scope.value.some(task => task.id === id)) {
    const route = location.search
    void nextTick(() => finishStatusChange(id, route, focused))
  }
})
const runReplay = act(m => m.runReplayTaskChange)
const replayTaskChange = (command: HistoryCommand) => { if (undoHistory && !changing.value) void runReplay(undoHistory, command, replayHistory) }

function cutHistory(revision: number) {
  if (undoHistory) undoHistory.cut(revision)
  else historyCutBeforeLoad = Math.max(historyCutBeforeLoad, revision)
  const step = toast.value?.step
  if (step && step.revision <= revision) toast.value = null
}
async function accept(change: Change, action?: TaskUndo, text?: string, replay?: HistoryStep, writes?: readonly Change[],
  published?: () => void) {
  const shouldPublish = action || replay || !change.replayed
  if (action && !undoHistory) {
    const actions = await loadTaskWrites()
    undoHistory ??= actions.createTaskUndoHistory(historyCutBeforeLoad)
  }
  const step = action && undoHistory?.record(change, action, replay)
  // Project metadata and order replies only contain updated project rows.
  if (shouldPublish && !action && !change.imageChange && (!change.projects || change.tasks || change.reload)) cutHistory(change.revision)
  const announcement = await applyWorkspaceChange(change, writes, published)
  if (shouldPublish && !disposed) channel?.postMessage(announcement)
  if (text) notice(text, step && undoHistory?.get(step.command) === step ? step : undefined)
}
const runAcceptImages = act(m => m.runAcceptImages)
const acceptImages = (change: Change, writes?: readonly Change[]) => runAcceptImages(() => pendingTaskWrite.value, change, writes)
async function runTaskAction(run: (commands: TaskCommands) => Promise<Change | undefined>) {
  if (changing.value) return
  let release!: () => void
  pendingTaskWrite.value = new Promise(resolve => { release = resolve })
  error.value = ''
  try {
    if (!taskCommands) {
      const actions = await loadTaskWrites()
      taskCommands = actions.createTaskCommands(actions,
        (change, action, text, replay, published) => accept(change, action, text, replay, undefined, published))
    }
    return await run(taskCommands)
  } finally {
    pendingTaskWrite.value = undefined
    release()
  }
}
const commitTask: CommitTask = (...args) => runTaskAction(commands => commands.commit(...args))
function writeTask(task: Task, mutation: TaskWrite, replay?: HistoryStep) {
  return runTaskAction(commands => commands.writeTask(task, mutation, replay))
}
function writeTopicGroups(moves: TopicMoveGroup[], id: number, replay?: HistoryStep) {
  return runTaskAction(commands => commands.writeTopicGroups(moves, id, replay))
}
async function changeStatus(task: Task, status: Status) {
  if (task.status === status || inheritsCompletion(task, index.value)) return
  const m = taskWritesMod ?? await loadTaskWrites()
  await m.runChangeStatus(() => writeTask(task, { kind: 'status', value: status }), async (route, focused) => {
    await nextTick()
    if (!visible.value.some(item => item.id === task.id)) await finishStatusChange(task.id, route, focused)
    if (status === 'done') mind.value?.finishedTopic(task.id)
  }, refresh, text => { error.value = text })
}
const changeMarks = act(m => m.runChangeMarks)

async function openEditor(request: ProjectEditorRequest | TaskEditorRequest) {
  if (openingEditor || editor.value || settingsOpen.value) return
  openingEditor = true
  try {
    if (!await leaveCanvas() || disposed || settingsOpen.value) return
    let value: EditorState
    if (request.type === 'task') {
      const { openTaskForm } = await loadTaskEditor()
      if (disposed || settingsOpen.value) return
      const pid = request.projectId
      const form = await openTaskForm(pid ?? state.project ?? mind.value?.activeProjectId() ?? null,
        pid ? undefined : index.value.tasks.get(state.branch ?? 0),
        pid ? undefined : selected.value, request.task?.id)
      if (disposed || settingsOpen.value) { form.draft.release(); return }
      value = { ...request, ...form }
    } else value = request
    rememberDialogFocus(); closePopups(); editor.value = value
  } catch (e) { error.value = message(e) }
  finally { openingEditor = false }
}
const addTask = (status: Status = 'todo') => { void openEditor({ type: 'task', status }) }
const editTask = (task: Task) => openEditor({ type: 'task', status: task.status, task })
function rememberDialogFocus() {
  const focused = document.activeElement
  dialogFocus = navOpen.value ? 'navigation' : optionsOpen.value && workspaceActions.value?.contains(focused)
    ? optionsButton.value : focused instanceof HTMLElement ? focused : undefined
}
function restoreDialogFocus() {
  const target = dialogFocus
  dialogFocus = undefined
  void nextTick(() => {
    if (target === 'navigation') focusEl(navButton.value)
    else if (target === 'selection') focusWorkspaceSelection()
    else if (target?.isConnected && target !== document.body) focusEl(target)
    else focusWorkspace()
  })
}
async function saveNewTasks(batch: TaskBatch, published?: () => void) {
  const change = await runTaskAction(commands => commands.addTasks(batch, published))
  if (change) return change
  throw (await loadTaskWrites()).busyTaskError()
}
const pastePlan = act(m => m.runPastePlan)
function pasteOverview(event: Event) {
  const target = event.target
  if ((target !== document.body && !(target instanceof Element && target.closest('.empty-view'))) ||
      event.defaultPrevented || !snapshot.value || changing.value || editor.value || openingEditor || settingsOpen.value ||
      sidebarOverlay.value || openDialog() || editingTarget(target) ||
      state.view === 'board' || state.view === 'leaves' || state.project || state.branch || state.task) return
  const text = readTextPaste(event)
  if (text) void pastePlan(text, 0).catch(e => { if (!disposed) error.value = message(e) })
}
function saveTaskDetails(task: Task, details: TaskDetails) {
  return writeTask(task, { kind: 'details', value: details })
}
const savedTask = (change: Change, feedback?: string) => act(m => m.runSavedTask)(change, feedback, undoHistory?.get('undo'))
const savedProject = act(m => m.runSavedProject)

const actionHost = {
  state, scope, visible, detailsOpen, relationsOpen, searchOpen, navOpen, resumed, sidebarDocked, canDockSidebar,
  error, changing, index, projectIndex, search, board, mind, inspector,
  isDisposed: () => disposed,
  leaveCanvas, captureViewFocus, canRestoreFocus,
  loadOutlineProjections, hasTerminals: () => Boolean(terminals.value), loadTerminals, reviewOrigin, rememberLeavingView, previousView, switchView, reviewingRelatedTask, navigate, navigateScope,
  checkRoute, closePopups, closeNavigation, closeOptions, closeEditor, updatePreferences,
  setBoardFocus: (fn: (view: { focusTask: (id: number) => Promise<boolean> | boolean }) => void) => { boardFocus = fn },
  focusWorkspace, focusWorkspaceSelection, selectTask, inspectMindTask, accept, acceptImages,
  commitTask, writeTask, writeTopicGroups, refresh, cutHistory, finishStatusChange, notice,
}
const receiveNotice = (data: unknown) => receive(data, cutHistory, task => { if (inspector.value?.taskId === task) imagesRevision.value++ })
const hideLeavingPanel = (el: Element) => el.setAttribute('aria-hidden', 'true')
onMounted(() => {
  const opt = { signal: windowEvents.signal }
  for (const [n, fn] of [
    ['popstate', restore], ['keydown', keyboard], ['beforepaste', pasteOverview], ['paste', pasteOverview],
    ['pointerdown', dismissOptions], ['parallel:command', desktopCommand], ['focus', () => snapshot.value && refresh()],
  ] as const) window.addEventListener(n, fn as EventListener, opt)
  if (typeof BroadcastChannel !== 'undefined') (channel = new BroadcastChannel(workspaceChannel)).onmessage = ({ data }) => { void receiveNotice(data) }
  ;(agentEvents = new EventSource(workspaceResourceURL('/api/agent/v1/revisions?changes=1'))).onmessage = ({ data }) => {
    try { void receiveNotice(JSON.parse(data)) } catch { void refresh() }
  }
  void refresh().then(() => nextTick(() => { if (snapshot.value) performance.mark('parallel-workspace-ready') }))
})
onBeforeUnmount(() => {
  disposed = true
  windowEvents.abort()
  channel?.close()
  agentEvents?.close()
})
onUnmounted(() => { if (editor.value?.type === 'task') editor.value.draft.release() })
</script>

<template>
  <div class="app-shell" :class="{ 'is-mind': state.view !== 'board', 'sidebar-docked': sidebarDocked }" :data-motion="motion"
    :style="{ '--ui-text-card': preferences.cardFontSize + 'px' }"
    @keydown.capture="pendingPanelKey" @dragover.capture="imageDrop" @dragleave.capture="imageDrop" @drop.capture="imageDrop">
    <Transition name="overlay-fade" @before-leave="hideLeavingPanel">
      <div v-if="sidebarOverlay" class="nav-scrim" aria-hidden="true" @click="closeNavigation()"></div>
    </Transition>
    <Transition name="sidebar-panel" @before-leave="hideLeavingPanel">
      <aside v-if="sidebarOverlay || sidebarDocked" class="sidebar" id="workspace-navigation" aria-label="工作区导航" :inert="settingsOpen || undefined">
      <div class="brand">
        <img src="/brand.svg" alt="" width="39" height="39">
        <strong>Weave</strong>
        <button ref="navButton" class="icon-button sidebar-toggle" type="button" data-sidebar-toggle
          :aria-label="sidebarToggleLabel" :title="sidebarToggleLabel"
          aria-expanded="true" aria-controls="workspace-navigation" @click="toggleNavigation">
          <Icon :name="sidebarDocked ? 'pin' : 'close'" :size="16" />
        </button>
      </div>
      <nav class="sidebar-scroll">
        <div class="menu-section view-switch" aria-label="视图">
          <button v-for="(label, view) in mainWorkspaceViews" :key="view" type="button" class="nav-item"
            :aria-pressed="view === 'board' ? state.view === 'board' : state.view !== 'board'" @click="switchView(view)">
            <Icon :name="view" :size="17" /><span>{{ label }}</span>
          </button>
        </div>
        <div class="nav-group">
          <h2>工作区</h2>
          <button v-for="item in quickLinks" :key="item.filter" class="nav-item" type="button"
            :aria-current="!project && !state.branch && state.filter === item.filter && !state.priority && !state.query && !state.owner ? 'page' : undefined"
            @click="navigateScope(item.filter, null)">
            <Icon :name="item.icon" :size="17" />
            <span>{{ filterLabels[item.filter] }}</span>
            <small v-if="snapshot">{{ counts[item.filter] }}</small>
          </button>
        </div>
        <div class="nav-group projects-group" @dragend="projectTools?.clearProjectHint()">
          <div class="nav-group-header">
            <h2>项目</h2>
            <button class="icon-button" aria-label="新建项目" title="新建项目" :disabled="!snapshot" @click="editProject()"><Icon name="plus" :size="17" /></button>
          </div>
          <button v-for="p in projects" :key="p.id" class="nav-item project-item" type="button" draggable="true"
            aria-keyshortcuts="F2 Shift+F10 Alt+ArrowUp Alt+ArrowDown" :title="p.name + ' · 拖动排序，右键菜单'"
            :aria-current="project?.id === p.id ? 'page' : undefined" @click="navigateScope('all', p.id)"
            @contextmenu.prevent="openProjectMenu(p, $event)" @keydown.shift.f10.stop.prevent="openProjectMenu(p, $event)" @keydown.f2.stop.prevent="editProject(p)"
            @keydown.alt.up.exact.prevent="moveProject(p.id, undefined, false)"
            @keydown.alt.down.exact.prevent="moveProject(p.id, undefined, true)"
            @dragstart="startProjectDrag($event, p.id)" @dragover="projectDrop($event, p.id)"
            @dragleave="projectTools?.clearProjectHint($event)" @drop="projectDrop($event, p.id)">
            <span class="project-glyph" :data-color="p.color"><Icon name="project" :size="13" /></span>
            <span :title="p.name">{{ p.name }}</span>
            <small>{{ counts.projects.get(p.id) ?? 0 }}</small>
          </button>
        </div>
      </nav>
      </aside>
    </Transition>

    <main class="main-workspace" :class="{ inspecting: showInspector }" :inert="sidebarOverlay || settingsOpen || undefined">
      <header class="workspace-overlay">
        <div ref="workspaceOverlay" class="workspace-context">
          <button v-if="!sidebarDocked && !sidebarOverlay" ref="navButton" class="document-trigger" type="button"
            data-sidebar-toggle aria-label="打开工作区导航" title="工作区导航" aria-expanded="false" @click="toggleNavigation">
            <img src="/brand.svg" width="22" height="22" alt="">
            <span>Weave</span>
            <Icon name="down" :size="13" />
          </button>
          <button v-if="project && !state.branch && state.view !== 'leaves' && state.view !== 'board'" type="button"
            class="document-scope document-project" :aria-label="'编辑项目 ' + project.name" aria-haspopup="dialog"
            :title="'编辑项目 · ' + project.name" @click="editProject(project)">
            <span>{{ project.name }}</span><Icon name="edit" :size="12" />
          </button>
          <span v-else-if="scopeLabel" class="document-scope" :title="scopeLabel">{{ scopeLabel }}</span>
          <button v-if="state.view === 'leaves' || state.branch" type="button" class="mind-back"
            @click="state.view === 'leaves' ? toggleTerminalView() : returnToMap()">
            <Icon name="back" :size="14" />{{ state.view === 'leaves' ? '返回导图' : '返回全图' }}
          </button>
        </div>
        <div ref="workspaceActions" class="workspace-tools" role="group" aria-label="工作区工具">
          <button ref="searchButton" type="button" class="icon-button" aria-label="打开任务搜索"
            :title="'搜索任务 · ' + shortcutLabel('CmdOrCtrl', 'F')" :aria-expanded="Boolean((searchOpen || state.query) && !optionsOpen)"
            @click="showSearch"><Icon name="search" :size="17" /></button>
          <button type="button" class="icon-button tool-add" aria-label="新建任务" :disabled="!snapshot"
            :title="'新建任务 · ' + shortcutLabel('CmdOrCtrl', 'N')" @click="addTask()"><Icon name="plus" :size="18" /></button>
          <button ref="optionsButton" type="button" class="icon-button" aria-label="工作区选项" title="筛选与画布选项"
            :aria-expanded="optionsOpen" :aria-controls="optionsOpen ? 'workspace-options' : undefined" :data-filtered="state.filter !== 'all' || !!state.priority || !!state.owner"
            @click="toggleOptions"><Icon name="controls" :size="17" /></button>
          <Transition name="task-menu" @before-leave="hideLeavingPanel">
            <form v-if="(searchOpen || state.query) && !optionsOpen" class="search-field document-search" role="search" @submit.prevent>
              <Icon name="search" :size="16" />
              <input ref="search" aria-label="搜索任务" type="search" :value="state.query" maxlength="140" placeholder="搜索任务"
                @input="queryChanged" @keydown.enter="searchConfirm">
              <button class="icon-button" type="button" aria-label="关闭搜索" @click="closeSearch"><Icon name="close" :size="15" /></button>
            </form>
          </Transition>
          <Transition name="task-menu" @before-leave="hideLeavingPanel">
            <WorkspaceOptions v-if="optionsOpen" :filter="state.filter" :priority="state.priority" :owner="state.owner" :tasks="scope"
              :filtered="filtering" :visible-count="visible.length"
              :can-export="!!snapshot" :overview-open="mind?.overviewOpen" :can-review-terminals="state.view !== 'leaves'"
              @filter="scopeFilterChanged" @reset="resetFilters"
              @overview="mind?.toggleOverview(); closeOptions()"
              @zoom="closeOptions(true); nextTick(() => mind?.showZoom(captureViewFocus()))"
              @help="openHelp" @settings="openSettings" @export="closeOptions(true)" @terminals="toggleTerminalView" />
          </Transition>
        </div>
      </header>

      <div class="workspace-body">
        <div v-if="state.view === 'board'" class="workspace-heading">
          <div class="heading-line">
            <h1 :title="title">{{ title }}</h1>
            <button v-if="project" class="icon-button" aria-label="编辑项目" @click="editProject(project)"><Icon name="edit" :size="16" /></button>
          </div>
        </div>

        <div v-if="error" class="workspace-error" role="alert">
          <Icon name="blocked" :size="17" /><span>{{ error }}</span>
          <button class="text-button" :disabled="loading" @click="refresh">刷新</button>
        </div>
        <div class="view-region" :class="{ 'has-inspector': showInspector }">
          <div v-if="emptyView" class="empty-view">
            <span class="empty-icon"><Icon :name="filtering ? 'search' : state.view === 'leaves' ? 'branch' : state.view" :size="28" /></span>
            <h2 v-if="!snapshot || projectionPending">{{ error ? '加载失败' : '正在加载…' }}</h2>
            <template v-else-if="filtering">
              <h2>没有匹配的任务</h2>
              <button class="button quiet" @click="resetFilters">重置筛选</button>
            </template>
            <template v-else>
              <h2>{{ projects.length ? '这里还没有任务' : '还没有任务' }}</h2>
              <button ref="emptyAdd" class="button primary" @click="addTask()"><Icon name="plus" :size="16" />新建任务</button>
            </template>
          </div>
          <MindMap v-if="state.view !== 'board' && (!emptyView || canvas && (projectionPending || searchHasFocus()))" ref="canvas" :hidden="emptyView"
            :layout="state.view" :background="preferences.background" :motion :theme :changing :tasks="allTasks" :projects :index :graph
            :terminals :outline-projections :load-outline-projections="loadOutlineProjections"
            :card-size="preferences.cardSize" :card-width="preferences.cardWidth" :card-height="preferences.cardHeight" :card-font-size="preferences.cardFontSize"
            :show-owner="preferences.showOwner" :show-levels="preferences.showLevels"
            :results="filtering ? visible : undefined" :project-id="project?.id" :branch="state.branch" :selected="state.task"
            :positions="canvasPositions" :folds :resume-position="resumed"
            :toolbar="workspaceOverlay" :tools="workspaceActions" :inspecting="Boolean(showInspector)"
            :create="saveNewTasks" :paste-plan="pastePlan" :write-task="writeTask" :write-topic-groups="writeTopicGroups"
            :capture-view-focus="captureViewFocus" :refresh
            @select="pickMindTask" @branch="focusMindBranch" @return-to-map="returnToMap" @details="inspectMindTask"
            @toggle-terminals="toggleTerminalView" @review-branch="reviewBranchTerminals" @locate-in-diagram="locateInDiagram"
            @dependencies="inspectMindTask($event, true)"
            @status="changeStatus" @marks="changeMarks" @create-task="addTask()" @clear-filters="clearMindFilters"
            @card-width="cardWidth => updatePreferences({ cardWidth })"
            @card-height="cardHeight => updatePreferences({ cardHeight })"
            @attach-images="attachDroppedImages"
            @edit-project="id => editProject(projectIndex.get(id))" />
          <TaskBoard v-else-if="!emptyView" ref="board" :key="project?.id ?? 0" :tasks="visible" :projects="projectIndex" :project-id="project?.id" :index :selected="state.task" :busy="changing"
            :card-font-size="preferences.cardFontSize"
            @select="selectTask" @move="changeStatus" @add="addTask" />
          <Transition name="overlay-fade" @before-leave="hideLeavingPanel">
            <button v-if="showInspector" class="inspector-scrim" aria-label="收起详情" @click="closeInspector"></button>
          </Transition>
          <Transition name="inspector-panel" @before-leave="hideLeavingPanel">
            <TaskInspector v-if="showInspector" ref="inspector" :anchor="showInspector" :projects="projectIndex" :index="index" :busy="changing" :apply="acceptImages" :images-revision="imagesRevision"
              :relations-only="state.view !== 'board' && relationsOpen" :locate-in-map="state.view === 'board' || state.view === 'leaves'"
              :save-details="saveTaskDetails"
              @close="closeInspector" @locate="locateInDiagram" @details="relationsOpen = false"
              @edit="editTask" @status="changeStatus" @marks="changeMarks" @ready="focusMindInspector" />
          </Transition>
        </div>
      </div>
      <WorkspaceNotice v-if="toast !== undefined" :feedback="toast" :changing @dismiss="toast = null" @replay="replayTaskChange" />
    </main>

    <WorkspaceSettingsDialog v-if="settingsOpen" :preferences :motion :system-reduced="systemReduced"
      @close="closeSettings" @change="updatePreferences" />
    <TaskEditor v-else-if="editor?.type === 'task'" :task="editor.task" :destination="editor.destination"
      :draft-slot="editor.draft" :default-status="editor.status" :projects :tasks="allTasks"
      :create="saveNewTasks" :update="saveTaskDetails" :refresh
      :remove-task="(task, descendants) => writeTask(task, { kind: 'delete', descendants })"
      @close="closeEditor" @saved="savedTask" />
    <ProjectEditor v-else-if="editor?.type === 'project'" :project="editor.project" :start-deleting="editor.remove"
      :task-count="counts.projects.get(editor.project?.id ?? 0) ?? 0" :refresh :adopt-snapshot="adoptSnapshot"
      @saved="savedProject" @close="closeEditor" />
    <ProjectMenu v-if="projectMenu" :menu="projectMenu" :projects @close="projectMenu = undefined"
      @edit="editProject" @add="projectId => openEditor({ type: 'task', status: 'todo', projectId })" @move="(id, down) => moveProject(id, undefined, down)" />
  </div>
</template>
