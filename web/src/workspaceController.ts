import { nextTick, ref } from 'vue'
import type { ComputedRef, Ref, ShallowRef } from 'vue'
import { message } from './api.ts'
import { readTextPaste } from './clipboardInput.ts'
import { parseView } from './model.ts'
import type { Change, Filter, Project, Snapshot, Status, Task, TaskBatch, TaskIndex, TaskVersion, TopicMoveGroup, ViewState } from './model.ts'
import type { Outline } from './outline.ts'
import type { MotionStyle, MindLayout, Preferences } from './preferences.ts'
import type { DeepLinkDetail, QuickCapturePreset, QuickCaptureResult } from './deepLinks.ts'
import { isComposing, isEditingTarget } from './shortcuts.ts'
import type { CommitTask, createTaskHistoryReplay, TaskWriteModule } from './taskHistoryReplay.ts'
import type { HistoryCommand, HistoryStep, TaskDetails, TaskMarks, TaskUndo, TaskWrite } from './taskUndo.ts'
import type { AppActionHost, EditorState, TaskCommands, WorkspaceWriteState } from './workspaceActions.ts'
import { handleDesktopCommand, handleWorkspaceKey, runWorkspaceCommand } from './workspaceKeyboard.ts'
import type { WorkspaceCommand } from './workspaceCommands.ts'
import type { MainWorkspaceView, WorkspaceView } from './workspaceViews.ts'

export interface WorkspaceAppRefs {
  state: ViewState
  preferences: Ref<Preferences>
  motion: ComputedRef<MotionStyle>
  theme: ComputedRef<'light' | 'dark'>
  systemReduced: Ref<boolean>
  snapshot: ShallowRef<Snapshot | undefined>
  projects: ComputedRef<Project[]>
  allTasks: ComputedRef<Task[]>
  projectIndex: ComputedRef<Map<number, Project>>
  project: ComputedRef<Project | undefined>
  index: ComputedRef<TaskIndex>
  counts: ComputedRef<{ all: number; ready: number; blocked: number; projects: Map<number, number> }>
  graph: ComputedRef<Outline>
  scope: ComputedRef<Task[]>
  visible: ComputedRef<Task[]>
  selected: ComputedRef<Task | undefined>
  filtering: ComputedRef<boolean>
  resumed: Ref<boolean>
  error: Ref<string>
  changing: ComputedRef<boolean>
  navOpen: Ref<boolean>
  sidebarFocusPending?: Ref<boolean>
  canDockSidebar: Ref<boolean>
  sidebarDocked: ComputedRef<boolean>
  sidebarOverlay: ComputedRef<boolean>
  searchOpen: Ref<boolean>
  optionsOpen: Ref<boolean>
  detailsOpen: Ref<boolean>
  settingsOpen: Ref<boolean>
  shortcutsOpen?: Ref<boolean>
  paletteOpen: Ref<boolean>
  cockpitOpen: Ref<boolean>
  focusTaskId: Ref<number | null>
  interopDialog: ShallowRef<{ projectId?: number; tab?: 'export' | 'import' } | undefined>
  quickCaptureDialog: ShallowRef<QuickCapturePreset | undefined>
  editor: ShallowRef<EditorState | undefined>
  projectMenu: ShallowRef<{ project: Project; e: MouseEvent | KeyboardEvent } | undefined>
  toast: ShallowRef<{ text: string; step?: HistoryStep } | null | undefined>
  showInspector: ComputedRef<Task | undefined>
  workspaceActions: Ref<HTMLElement | undefined>
  optionsButton: Ref<HTMLButtonElement | undefined>
  searchButton: Ref<HTMLButtonElement | undefined>
  navButton: Ref<HTMLButtonElement | undefined>
  emptyAdd: Ref<HTMLButtonElement | undefined>
  search: Ref<HTMLInputElement | undefined>
  canvas: Ref<{
    beforeLeave: () => Promise<boolean> | boolean
    inlineOpening?: unknown
    deletionOpen: () => boolean
    focusNextResult: (id: number, next: typeof import('./taskResultNavigation.ts').nextVisibleTask) => void
    focusCanvas: () => void
    focusTopic: (id: number) => boolean
    firstResult: () => number | undefined
    activeProjectId: () => number | undefined
    helpOpen?: boolean
    openHelp: () => void
    closeHelp: () => void
    fit: () => void
    zoomTo: (value: number) => Promise<unknown>
    zoomBy: (step: number) => Promise<unknown>
    finishedTopic: (id: number) => void
    cloneBranch?: () => void
  } | undefined>
  mind: ComputedRef<WorkspaceAppRefs['canvas']['value']>
  board: Ref<{ focusTask: (id: number) => Promise<boolean> | boolean } | undefined>
  outline: Ref<{ focusTask: (id: number) => boolean } | undefined>
  timeline?: Ref<{ focusTask: (id: number) => boolean } | undefined>
  inspector: Ref<{ taskId: number; resetTrail: () => void; focusClose: () => void; destinationInDiagram: (branch?: number | null) => Partial<ViewState> | undefined } | undefined>
  writeState: WorkspaceWriteState
  isDisposed: () => boolean
  getRouteRevision: () => number
  bumpRouteRevision: () => void
  lastFilterableView: () => WorkspaceView
  rememberLeavingView: (next: ViewState['view']) => void
  previousView: (view: MainWorkspaceView) => ViewState | undefined
  navigate: (fields: Partial<ViewState>, replace?: boolean) => void
  updatePreferences: (patch: Partial<Preferences>) => void
  refresh: () => Promise<void>
  adoptSnapshot: (data: Snapshot) => Snapshot
  loadOutlineProjections: () => Promise<void>
  setBoardFocus: (fn: (view: { focusTask: (id: number) => Promise<boolean> | boolean }) => void) => void
}

const projectDragType = 'application/x-weave-project'
const focusEl = (el?: HTMLElement | null) => el?.focus({ preventScroll: true })
const openDialog = () => document.querySelector('dialog[open]')
const openModal = () => document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')
const canRestoreFocus = (focused: Element | null) => document.activeElement === focused || document.activeElement === document.body

export function createWorkspaceController(app: WorkspaceAppRefs) {
  let actionsMod: typeof import('./workspaceActions.ts') | undefined
  let taskWritesMod: TaskWriteModule | undefined
  let projectTools: typeof import('./projectOrder.ts') | undefined
  let imageDropHandler: ((event: DragEvent) => void) | undefined
  let dialogFocus: HTMLElement | 'navigation' | 'selection' | undefined
  const openingEditor = { value: false }
  const replayHistory: { fn?: ReturnType<typeof createTaskHistoryReplay> } = {}

  const loadActions = () => actionsMod ? Promise.resolve(actionsMod) : import('./workspaceActions.ts').then(m => actionsMod = m)
  void loadActions()
  const loadTaskWrites = async () => taskWritesMod ??= await import('./taskWrites.ts')
  const loadTaskEditor = () => import('./TaskEditor.vue')
  const loadProjectTools = async () => projectTools ??= await import('./projectOrder.ts')
  const searchHasFocus = () => document.activeElement === app.search.value
  const leaveCanvas = () => app.mind.value?.beforeLeave() ?? true
  const reviewingRelatedTask = (id: number) => id !== app.state.task && id === app.inspector.value?.taskId
  const notice = (text: string, step?: HistoryStep) => { app.toast.value = { text, step } }

  type Actions = typeof import('./workspaceActions.ts')
  type ActionKey = { [K in keyof Actions]: Actions[K] extends (ctx: AppActionHost, ...a: never[]) => unknown ? K : never }[keyof Actions]
  const run = <K extends ActionKey>(name: K, ...args: Parameters<Actions[K]> extends [AppActionHost, ...infer A] ? A : never): Promise<void> => {
    const call = (m: Actions) => (m[name] as (ctx: AppActionHost, ...a: unknown[]) => unknown)(actionHost, ...args)
    return (actionsMod ? Promise.resolve(call(actionsMod)) : loadActions().then(call)).then(() => undefined)
  }

  function captureViewFocus() {
    const revision = app.getRouteRevision(), focused = document.activeElement
    return () => !app.isDisposed() && revision === app.getRouteRevision() && canRestoreFocus(focused)
  }
  function focusWorkspace() { app.mind.value ? app.mind.value.focusCanvas() : focusEl(app.emptyAdd.value ?? app.navButton.value) }
  function focusWorkspaceSelection() { app.state.task ? void run('runFocusTaskResult', app.state.task, true, true) : focusWorkspace() }
  function closeNavigation(focus = true) {
    app.navOpen.value = false
    if (app.sidebarFocusPending) app.sidebarFocusPending.value = false
    if (focus) void nextTick(() => focusEl(app.navButton.value))
  }
  function closeOptions(focus = false) { if (!app.optionsOpen.value) return; app.optionsOpen.value = false; if (focus) void nextTick(() => focusEl(app.optionsButton.value)) }
  const closePopups = () => { app.projectMenu.value = undefined; closeNavigation(false); closeOptions() }
  function closeSearch() {
    app.searchOpen.value = false
    if (app.state.query) app.navigate({ query: '', task: null }, true)
    void nextTick(() => focusEl(app.searchButton.value))
  }
  function rememberDialogFocus() {
    const f = document.activeElement
    dialogFocus = app.navOpen.value ? 'navigation' : app.optionsOpen.value && app.workspaceActions.value?.contains(f) ? app.optionsButton.value : f instanceof HTMLElement ? f : undefined
  }
  function restoreDialogFocus() {
    const target = dialogFocus; dialogFocus = undefined
    void nextTick(() => target === 'navigation' ? focusEl(app.navButton.value) : target === 'selection' ? focusWorkspaceSelection() : target?.isConnected && target !== document.body ? focusEl(target) : focusWorkspace())
  }
  const shortcutsOpen = app.shortcutsOpen ?? ref(false)
  const closeSettings = () => { app.settingsOpen.value = false; restoreDialogFocus() }
  const closeShortcuts = () => { shortcutsOpen.value = false; restoreDialogFocus() }
  const toggleShortcuts = () => { if (shortcutsOpen.value) closeShortcuts(); else void run('runOpenHelp') }
  const closePalette = () => { app.paletteOpen.value = false; restoreDialogFocus() }
  const closeInterop = () => { app.interopDialog.value = undefined; restoreDialogFocus() }
  const closeQuickCapture = () => { app.quickCaptureDialog.value = undefined; restoreDialogFocus() }
  const closeCockpit = () => { app.cockpitOpen.value = false; restoreDialogFocus() }
  const openCockpit = () => {
    if (app.settingsOpen.value || shortcutsOpen.value || app.interopDialog.value || app.quickCaptureDialog.value || app.editor.value || openingEditor.value) return
    app.paletteOpen.value = false
    rememberDialogFocus()
    closePopups()
    app.cockpitOpen.value = true
  }
  const startFocus = (taskId?: number) => {
    const targetId = taskId ?? app.state.task
    if (!targetId || !app.index.value.tasks.has(targetId)) return
    app.focusTaskId.value = targetId
  }
  const closeFocus = () => { app.focusTaskId.value = null }
  const openQuickCapture = (preset: QuickCapturePreset = {}) => {
    if (app.settingsOpen.value || shortcutsOpen.value || app.interopDialog.value || app.cockpitOpen.value || app.editor.value || openingEditor.value) return
    app.paletteOpen.value = false
    rememberDialogFocus()
    closePopups()
    app.quickCaptureDialog.value = preset
  }
  const openInterop = (projectId?: number, tab: 'export' | 'import' = 'export') => {
    if (app.settingsOpen.value || shortcutsOpen.value || app.quickCaptureDialog.value || app.cockpitOpen.value || app.editor.value || openingEditor.value) return
    rememberDialogFocus()
    closePopups()
    app.interopDialog.value = { projectId, tab }
  }
  const openPalette = () => {
    if (app.settingsOpen.value || shortcutsOpen.value || app.interopDialog.value || app.quickCaptureDialog.value || app.cockpitOpen.value || app.editor.value || openingEditor.value) return
    rememberDialogFocus()
    closePopups()
    app.paletteOpen.value = true
  }
  const closeEditor = () => { app.editor.value = undefined; restoreDialogFocus() }
  function cutHistory(revision: number) {
    if (app.writeState.undoHistory) app.writeState.undoHistory.cut(revision)
    else app.writeState.historyCutBeforeLoad = Math.max(app.writeState.historyCutBeforeLoad, revision)
    const step = app.toast.value?.step
    if (step && step.revision <= revision) app.toast.value = null
  }
  const replayTaskChange = (command: HistoryCommand) => {
    if (app.writeState.undoHistory && !app.changing.value) void run('runReplayTaskChange', app.writeState.undoHistory, command, replayHistory)
  }

  const runTaskAction = (exec: (commands: TaskCommands) => Promise<Change | undefined>): Promise<Change | undefined> =>
    actionsMod ? actionsMod.runTaskWrite(actionHost, exec) : loadActions().then(m => m.runTaskWrite(actionHost, exec))
  const commitTask: CommitTask = (...args) => runTaskAction(c => c.commit(...args))
  const writeTask = (task: Task, mutation: TaskWrite, replay?: HistoryStep) => runTaskAction(c => c.writeTask(task, mutation, replay))
  const writeTopicGroups = (moves: TopicMoveGroup[], id: number, replay?: HistoryStep) => runTaskAction(c => c.writeTopicGroups(moves, id, replay))
  const saveTaskDetails = (task: Task, details: TaskDetails) => writeTask(task, { kind: 'details', value: details })
  async function saveNewTasks(batch: TaskBatch, published?: () => void) {
    return await runTaskAction(c => c.addTasks(batch, published)) ?? Promise.reject((await loadTaskWrites()).busyTaskError())
  }

  const accept = (change: Change, action?: TaskUndo, text?: string, replay?: HistoryStep, writes?: readonly Change[]) =>
    run('runAccept', change, action, text, replay, writes)
  const acceptImages = (change: Change, writes?: readonly Change[]) => run('runAcceptImages', () => app.writeState.pendingTaskWrite.value, change, writes)
  const navigateScope = (filter: Filter, projectId: number | null, follow?: () => boolean) => run('runNavigateScope', filter, projectId, follow)
  const switchView = (view: WorkspaceView) => run('runSwitchView', view)
  const openEditor = (req: Parameters<Actions['runOpenEditor']>[1]) => run('runOpenEditor', req)
  const editProject = (project?: Project, remove = false) => { void openEditor({ type: 'project', project, remove }) }
  const addTask = (status: Status = 'todo') => { void openEditor({ type: 'task', status }) }
  const editTask = (task: Task) => openEditor({ type: 'task', status: task.status, task })
  const closeInspector = () => { void run('runCloseInspector', () => focusEl(app.navButton.value)) }
  const returnToMap = () => run('runReturnToMap')
  const finishStatusChange = (id: number, route: string, focused: Element | null, replay?: boolean) => run('runFinishStatusChange', id, route, focused, replay)
  const pastePlan = (text: string, projectId: number, parentId?: number) => run('runPastePlan', text, projectId, parentId)
  const changeStatus = (task: Task, status: Status) => run('runChangeTaskStatus', task, status)
  const changeMarks = (task: Task, marks: TaskMarks) => run('runChangeMarks', task, marks)

  function pickMindTask(id: number | null) {
    if (!id) app.detailsOpen.value = false
    const task = id ? app.index.value.tasks.get(id) : undefined
    app.navigate({ task: id, project: app.state.project && task ? task.projectId : app.state.project }, true)
  }
  function focusMindInspector() { if (app.state.view !== 'board' && app.detailsOpen.value) app.inspector.value?.focusClose() }
  function inspectMindTask(id: number) { pickMindTask(id); app.detailsOpen.value = true; void nextTick(focusMindInspector) }
  function toggleMindDetails(id: number) { if (app.detailsOpen.value && app.state.task === id) closeInspector(); else inspectMindTask(id) }
  function selectTask(id: number | null, replace = false) {
    if (!id || app.visible.value.some(task => task.id === id)) app.navigate({ task: id }, replace)
    else void run('runSelectHiddenTask', app.scope.value, id, replace)
  }

  function checkRoute(before?: Snapshot) {
    const branch = app.state.branch && app.index.value.tasks.get(app.state.branch)
    const expectedProject = (branch || (app.resumed.value && app.selected.value)) || undefined
    if (app.state.project && expectedProject && expectedProject.projectId !== app.state.project) app.navigate({ project: expectedProject.projectId }, true)
    else if (app.state.project && !app.project.value) app.navigate({ project: null }, true)
    if (app.state.branch && !branch) app.navigate({ branch: null }, true)
    if (app.state.task && !app.selected.value) {
      const removed = before?.tasks.find(task => task.id === app.state.task)
      if (!before || !removed) { app.navigate({ task: null }, true); return }
      app.detailsOpen.value = false
      const editingRemoved = Boolean(app.editor.value?.type === 'task' && app.editor.value.task && !app.index.value.tasks.has(app.editor.value.task.id))
      if (editingRemoved) dialogFocus = 'selection'
      const activeEl = document.activeElement, deleting = Boolean(app.canvas.value?.deletionOpen() || editingRemoved)
      void run('runTaskRemoved', removed, before.tasks, deleting || (activeEl?.closest('[data-task]')?.getAttribute('data-task') === String(removed.id) && !app.changing.value), deleting, activeEl)
    }
  }

  async function archiveProject(project: Project) {
    try {
      const { projectWrites } = await import('./projectWrites.ts')
      const nextArchived = !project.archived
      const change = await projectWrites.toggleArchive(project.id, project.version, nextArchived)
      await accept(change, undefined, nextArchived ? '项目已归档' : '已取消归档')
      if (nextArchived && app.state.project === project.id) app.navigate({ project: null, task: null })
    } catch (e) {
      notice(message(e))
    }
  }
  async function handleTaskReviewed(res: import('./taskRuns.ts').ReviewDecisionResponse) {
    const unblocked = res.unblockedTaskIds?.length ?? 0
    const feedback = res.action === 'approve'
      ? (unblocked > 0 ? `已通过验收，并解锁 ${unblocked} 项后续任务` : '已通过验收')
      : '已打回修改'
    await accept(res, undefined, feedback)
    if (res.action === 'approve' && res.tasks?.[0]) app.mind.value?.finishedTopic(res.tasks[0].id)
  }
  async function handleRunReleased(res: import('./agentCockpit.ts').ReleaseRunResponse) {
    await accept(res, undefined, '已释放 Agent 租约')
  }
  async function handleFocusLogged(res: import('./focusTimer.ts').FocusSessionResponse) {
    app.focusTaskId.value = null
    await accept({ revision: res.revision, tasks: [res.task] }, undefined, '已记录专注时长')
  }
  function handleInteropImported(res: import('./interopApi.ts').InteropImportResult) {
    closeInterop()
    void navigateScope('all', res.project.id)
    notice(`已导入 ${res.taskCount} 项任务`)
  }
  async function cloneSelectedBranch() {
    if (app.mind.value?.cloneBranch) {
      app.mind.value.cloneBranch()
      return
    }
    const current = app.selected.value
    if (!current || app.changing.value) return
    try {
      const { buildBranchClonePlan } = await import('./branchClone.ts')
      const cloned = buildBranchClonePlan(app.graph.value, [current])
      await pastePlan(cloned.planJson, cloned.projectId, cloned.parentId)
    } catch (e) {
      notice(message(e))
    }
  }
  async function createLocalSnapshot() {
    try {
      const { dailyApi } = await import('./dailyViews.ts')
      const reply = await dailyApi.createSnapshot()
      notice(`已创建本地快照 ${reply.snapshot.name}`)
    } catch (e) {
      notice(message(e))
    }
  }
  function cycleTheme() {
    const order = ['system', 'light', 'dark'] as const
    const next = order[(order.indexOf(app.preferences.value.theme) + 1) % order.length]
    app.updatePreferences({ theme: next })
  }
  function toggleMindAlign() {
    const next = app.preferences.value.mindAlign === 'compact' ? 'top' : 'compact'
    app.updatePreferences({ mindAlign: next })
  }
  function setMindLayout(mindLayout: MindLayout) {
    app.updatePreferences({ mindLayout })
    if (app.state.view !== 'mind') void switchView('mind')
  }
  async function exportRoadmapHtml(projectId?: number) {
    try {
      const targetId = projectId ?? app.project.value?.id ?? app.projects.value.find(p => !p.archived)?.id ?? app.projects.value[0]?.id
      const targetProject = targetId ? app.projectIndex.value.get(targetId) : undefined
      const [{ layoutOutline, scopedOutline }, { readExportPalette, triggerBlobDownload }, { exportRoadmapHtmlBlob }] = await Promise.all([
        import('./outline.ts'),
        import('./canvasExport.ts'),
        import('./roadmapShareExport.ts'),
      ])
      const projectList = targetProject ? [targetProject] : [...app.projects.value]
      const scopedTasks = targetProject ? app.allTasks.value.filter(task => task.projectId === targetProject.id) : app.allTasks.value
      const graph = scopedOutline(projectList, [...app.allTasks.value], { projectId: targetProject?.id })
      const mindLayout = app.preferences.value.mindLayout
      const extraLayout = mindLayout !== 'right' ? (await import('./extraLayouts.ts')).layoutExtraMindScene : undefined
      const scene = layoutOutline(graph, new Set(), {
        layout: 'mind',
        mindLayout,
        extraLayout,
        index: app.index.value,
        cardFontSize: app.preferences.value.cardFontSize,
      })
      const palette = readExportPalette(document.documentElement)
      const title = targetProject?.name || 'Weave Roadmap'
      const blob = exportRoadmapHtmlBlob({
        title,
        project: targetProject,
        tasks: scopedTasks,
        graph,
        scene,
        index: app.index.value,
        palette,
        theme: app.theme.value,
        fontSize: app.preferences.value.cardFontSize,
        locale: app.preferences.value.locale,
      })
      const baseName = title.replace(/[\\/:*?"<>|]/g, '_')
      triggerBlobDownload(blob, `${baseName}-roadmap.html`)
      notice('已导出只读 HTML 路线图网页')
    } catch (e) {
      notice(message(e))
    }
  }
  async function handleQuickCaptured(res: QuickCaptureResult) {
    closeQuickCapture()
    await accept({ revision: res.revision, projects: res.projects, tasks: res.tasks }, undefined, `已速记到「${res.project.name}」`)
  }
  async function applyDeepLinkTarget(target: DeepLinkDetail) {
    if (!app.snapshot.value) await app.refresh()
    if (app.isDisposed()) return
    if (target.kind === 'capture') {
      openQuickCapture({
        title: target.title,
        notes: target.notes,
        projectId: target.projectId,
        dueAt: target.dueAt,
        tags: target.tags,
        priority: target.priority,
      })
      return
    }
    if (target.kind === 'project') {
      const targetProject = app.projectIndex.value.get(target.id)
      if (!targetProject) {
        notice(`未找到项目 #${target.id}`)
        return
      }
      await navigateScope('all', targetProject.id)
      return
    }
    const targetTask = app.index.value.tasks.get(target.id)
    if (!targetTask) {
      notice(`未找到任务 #${target.id}`)
      return
    }
    const nextView = app.state.view === 'today' || app.state.view === 'review' || app.state.view === 'timeline' ? 'mind' : app.state.view
    app.navigate({
      view: nextView,
      project: targetTask.projectId,
      branch: null,
      filter: 'all',
      priority: '',
      owner: '',
      query: '',
      task: targetTask.id,
    })
    await nextTick()
    if (nextView === 'mind') {
      app.canvas.value?.focusTopic(targetTask.id)
    } else if (nextView === 'outline') {
      app.outline.value?.focusTask(targetTask.id)
    } else if (nextView === 'board') {
      void app.board.value?.focusTask(targetTask.id)
    }
  }
  async function handleDeepLink(detail: unknown) {
    const mod = await import('./deepLinks.ts')
    const parsed = mod.parseDeepLinkEventDetail(detail)
    if (parsed) await applyDeepLinkTarget(parsed)
  }
  async function handleStartupDeepLink(search: string) {
    const mod = await import('./deepLinks.ts')
    const parsed = mod.parseStartupDeepLink(search)
    if (!parsed) return
    const cleaned = mod.stripDeepLinkQuery(location.search)
    if (cleaned !== location.search) history.replaceState(history.state, '', location.pathname + cleaned)
    await applyDeepLinkTarget(parsed)
  }
  async function jumpToTask(id: number) {
    const task = app.index.value.tasks.get(id)
    if (!task) return
    if (app.state.view === 'today' || app.state.view === 'review' || app.state.view === 'timeline') {
      app.navigate({ task: id })
      return
    }
    await run('runFocusTaskResult', id)
  }
  const moveProject = (id: number, anchor: number | undefined, after: boolean) =>
    loadProjectTools().then(m => m.reorderProjects(app.projects, id, anchor, after, accept, app.refresh, notice), e => notice(message(e)))
  function startProjectDrag(event: DragEvent, id: number) {
    if (!event.dataTransfer) return
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData(projectDragType, String(id))
    void loadProjectTools().catch(() => undefined)
  }
  const projectDrop = (e: DragEvent, target: number) =>
    projectTools?.handleProjectDrop(e, target, projectDragType, (id, dest, after) => { void moveProject(id, dest, after) })
  const clearProjectHint = (event?: DragEvent) => projectTools?.clearProjectHint(event)
  function projectKey(event: KeyboardEvent, project: Project) {
    if (event.shiftKey && event.key === 'F10') { event.stopPropagation(); event.preventDefault(); app.projectMenu.value = { project, e: event } }
    else if (event.key === 'F2') { event.stopPropagation(); event.preventDefault(); editProject(project) }
    else if (event.altKey && !event.shiftKey && !event.metaKey && !event.ctrlKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.stopPropagation(); event.preventDefault(); void moveProject(project.id, undefined, event.key === 'ArrowDown')
    }
  }

  function restore() {
    app.bumpRouteRevision()
    app.inspector.value?.resetTrail()
    void loadActions().then(m => { m.runRestore(actionHost) })
  }
  function imageDrop(event: DragEvent) {
    if (imageDropHandler) return imageDropHandler(event)
    if (event.type === 'dragleave' || !event.dataTransfer?.types.includes('Files')) return
    event.preventDefault(); event.stopPropagation()
    void run('runLazyImageDrop', event.type, event.target, event.type === 'drop' ? Array.from(event.dataTransfer.files) : [], h => { imageDropHandler = h })
  }
  function pasteOverview(event: Event) {
    const target = event.target
    if ((target !== document.body && !(target instanceof Element && target.closest('.empty-view'))) ||
        event.defaultPrevented || !app.snapshot.value || app.changing.value || app.editor.value || openingEditor.value || app.settingsOpen.value ||
        app.sidebarOverlay.value || openDialog() || isEditingTarget(target) ||
        app.state.view === 'board' || app.state.project || app.state.branch || app.state.task) return
    const text = readTextPaste(event)
    if (text) void pastePlan(text, 0).catch(e => { if (!app.isDisposed()) app.error.value = message(e) })
  }
  function searchConfirm(event: KeyboardEvent) { if (!isComposing(event)) void run('runSearchConfirm') }
  function dismissOptions(event: PointerEvent) {
    if (!(event.target instanceof Node) || app.workspaceActions.value?.contains(event.target)) return
    if (app.optionsOpen.value) closeOptions()
    if (app.searchOpen.value && !app.state.query.trim()) app.searchOpen.value = false
  }

  const actionHost: AppActionHost = {
    state: app.state, graph: app.graph, scope: app.scope, visible: app.visible, detailsOpen: app.detailsOpen,
    searchOpen: app.searchOpen, navOpen: app.navOpen, sidebarFocusPending: app.sidebarFocusPending, resumed: app.resumed, sidebarDocked: app.sidebarDocked,
    canDockSidebar: app.canDockSidebar, error: app.error, changing: app.changing, index: app.index,
    projectIndex: app.projectIndex, search: app.search, board: app.board, outline: app.outline, timeline: app.timeline, mind: app.mind, inspector: app.inspector,
    selected: app.selected, settingsOpen: app.settingsOpen, shortcutsOpen, editor: app.editor, openingEditor,
    rememberDialogFocus, loadTaskEditor, loadTaskWrites, writeState: app.writeState,
    isDisposed: app.isDisposed, leaveCanvas, captureViewFocus, canRestoreFocus,
    loadOutlineProjections: app.loadOutlineProjections, lastFilterableView: app.lastFilterableView,
    rememberLeavingView: app.rememberLeavingView, previousView: app.previousView,
    switchView, reviewingRelatedTask, navigate: app.navigate, navigateScope,
    checkRoute, closePopups, closeNavigation, closeOptions, closeEditor, updatePreferences: app.updatePreferences,
    setBoardFocus: app.setBoardFocus, focusWorkspace, focusWorkspaceSelection, selectTask, inspectMindTask,
    accept, acceptImages, commitTask, writeTask, writeTopicGroups, refresh: app.refresh, cutHistory, finishStatusChange, notice,
  }

  const keyHost = {
    openDialog, modalOpen: () => Boolean(openingEditor.value || app.editor.value || app.settingsOpen.value || shortcutsOpen.value || app.paletteOpen.value || app.interopDialog.value || app.quickCaptureDialog.value || app.cockpitOpen.value || app.mind.value?.helpOpen),
    getUndoAction: (command: HistoryCommand) => app.writeState.undoHistory?.get(command),
    inspectorTaskId: () => app.inspector.value?.taskId, mind: () => app.mind.value,
    hasSnapshot: () => Boolean(app.snapshot.value), settingsOpen: () => app.settingsOpen.value,
    shortcutsOpen: () => shortcutsOpen.value,
    paletteOpen: () => app.paletteOpen.value,
    interopOpen: () => Boolean(app.interopDialog.value),
    quickCaptureOpen: () => Boolean(app.quickCaptureDialog.value),
    cockpitOpen: () => app.cockpitOpen.value,
    singleKeyShortcuts: () => app.preferences.value.singleKeyShortcuts,
    navOpen: () => app.navOpen.value, optionsOpen: () => app.optionsOpen.value,
    projectMenuOpen: () => Boolean(app.projectMenu.value),
    searchHasFocus,
    searchActive: () => searchHasFocus() || app.searchOpen.value || Boolean(app.state.query),
    showInspector: () => Boolean(app.showInspector.value),
    hasBranch: () => Boolean(app.state.branch), hasSelected: () => Boolean(app.selected.value),
    replayTaskChange, openSettings: () => { void run('runOpenSettings') }, openPalette, openQuickCapture: () => openQuickCapture(),
    toggleSidebar: () => { void run('runToggleNavigation') },
    switchView: (view: 'mind' | 'outline' | 'board' | 'timeline' | 'today') => { void switchView(view) },
    startFocus: () => startFocus(), addTask: () => addTask(),
    showSearch: () => { void run('runShowSearch') }, openHelp: () => { void run('runOpenHelp') },
    closeSettings, closeShortcuts, closePalette, closeInterop, closeQuickCapture, closeCockpit, closeProjectMenu: () => { app.projectMenu.value = undefined }, closeNavigation, closeOptions,
    closeSearch, closeInspector, returnToMap: () => { void returnToMap() },
    clearSelection: () => selectTask(null),
  }

  return {
    app, run, shortcutsOpen,
    parseView,
    cutHistory, checkRoute, captureViewFocus, closeNavigation, closeOptions, closeSearch, closeSettings, closeShortcuts, toggleShortcuts, closePalette, openPalette, closeInterop, openInterop, openQuickCapture, closeQuickCapture, openCockpit, closeCockpit, startFocus, closeFocus, handleFocusLogged, handleRunReleased, handleQuickCaptured, handleDeepLink, handleStartupDeepLink, closeEditor,
    closeInspector, dismissOptions, restore, imageDrop, pasteOverview, searchConfirm, focusMindInspector,
    navigateScope, switchView, pickMindTask, inspectMindTask, toggleMindDetails,
    selectTask, editProject, archiveProject, handleTaskReviewed, handleInteropImported, cloneSelectedBranch, createLocalSnapshot, cycleTheme, toggleMindAlign, setMindLayout, exportRoadmapHtml, jumpToTask, addTask, editTask, returnToMap, acceptImages, saveNewTasks, saveTaskDetails,
    writeTask, writeTopicGroups, changeStatus, changeMarks, pastePlan, replayTaskChange,
    openSettings: () => run('runOpenSettings'),
    toggleOptions: () => run('runToggleOptions', app.optionsOpen),
    resetFilters: () => run('runResetFilters'),
    startProjectDrag, projectDrop, clearProjectHint, projectKey, moveProject,
    removeTask: (task: Task, descendants: TaskVersion[]) => writeTask(task, { kind: 'delete', descendants }),
    savedTask: (c: Change, f?: string) => { void run('runSavedTask', c, f, app.writeState.undoHistory?.get('undo')) },
    savedProject: (c: Change, f: string, u?: TaskUndo) => { void run('runSavedProject', c, f, u) },
    addProjectTask: (projectId: number) => { void openEditor({ type: 'task', status: 'todo', projectId }) },
    projectTaskCount: () => app.counts.value.projects.get(app.editor.value?.type === 'project' ? app.editor.value.project?.id ?? 0 : 0) ?? 0,
    desktopCommand(event: Event) {
      if (handleDesktopCommand((event as CustomEvent<unknown>).detail, document.activeElement, keyHost)) event.preventDefault()
    },
    runShortcut(command: WorkspaceCommand, target: EventTarget | null, repeat = false) {
      runWorkspaceCommand(command, target, keyHost, repeat)
    },
    keyboard(event: KeyboardEvent) { handleWorkspaceKey(event, keyHost) },
    pendingPanelKey(event: KeyboardEvent) {
      if ((app.settingsOpen.value || shortcutsOpen.value || app.paletteOpen.value || app.cockpitOpen.value ||
          app.quickCaptureDialog.value || app.interopDialog.value || app.mind.value?.helpOpen) && !openModal()) {
        handleWorkspaceKey(event, keyHost)
        event.stopPropagation()
      }
    },
  }
}

export type WorkspaceController = ReturnType<typeof createWorkspaceController>
