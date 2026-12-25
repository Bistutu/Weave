import { nextTick } from 'vue'
import type { ComputedRef, Ref, ShallowRef } from 'vue'
import { ApiError, message } from './api.ts'
import { inheritsCompletion } from './completion.ts'
import { parseView } from './model.ts'
import type { Change, Filter, Project, Status, Task, TaskIndex, TopicMoveGroup, ViewState } from './model.ts'
import { projectKey, topicKey } from './outline.ts'
import type { Outline } from './outline.ts'
import { isDailyWorkspaceView } from './workspaceViews.ts'
import type { MainWorkspaceView, WorkspaceView } from './workspaceViews.ts'
import type { HistoryCommand, HistoryStep, TaskMarks, TaskUndo, TaskWrite } from './taskUndo.ts'
import type { CommitTask, createTaskHistoryReplay, TaskWriteModule } from './taskHistoryReplay.ts'
import type { TaskDestination } from './taskCreation.ts'
import type { TaskDraftSlot } from './taskDraftStorage.ts'

export type ProjectEditorRequest = { type: 'project'; project?: Project; remove?: boolean }
export type TaskEditorRequest = { type: 'task'; task?: Task; status: Status; projectId?: number }
export type EditorState = ProjectEditorRequest | (TaskEditorRequest & { destination?: TaskDestination; draft: TaskDraftSlot })
export type OpenTaskFormFn = (projectId: number | null, branch: Task | undefined, selected: Task | undefined, taskId: number | undefined) => Promise<{ destination?: TaskDestination; draft: TaskDraftSlot }>
export type TaskCommands = ReturnType<TaskWriteModule['createTaskCommands']>
export interface WorkspaceWriteState {
  undoHistory?: ReturnType<TaskWriteModule['createTaskUndoHistory']>
  historyCutBeforeLoad: number
  taskCommands?: TaskCommands
  pendingTaskWrite: ShallowRef<Promise<void> | undefined>
  applyWorkspaceChange: (change: Change, writes?: readonly Change[], published?: () => void) => Promise<unknown>
  broadcast: (announcement: unknown) => void
}

export interface AppActionHost {
  state: ViewState
  graph: ComputedRef<Outline>
  scope: ComputedRef<Task[]>
  visible: ComputedRef<Task[]>
  detailsOpen: Ref<boolean>
  searchOpen: Ref<boolean>
  navOpen: Ref<boolean>
  resumed: Ref<boolean>
  sidebarDocked: ComputedRef<boolean>
  canDockSidebar: Ref<boolean>
  error: Ref<string>
  changing: ComputedRef<boolean>
  index: ComputedRef<TaskIndex>
  projectIndex: ComputedRef<Map<number, Project>>
  search: Ref<HTMLInputElement | undefined>
  board: Ref<{ focusTask: (id: number) => Promise<boolean> | boolean } | undefined>
  outline?: Ref<{ focusTask: (id: number) => boolean } | undefined>
  timeline?: Ref<{ focusTask: (id: number) => boolean } | undefined>
  sidebarFocusPending?: Ref<boolean>
  mind: ComputedRef<{
    beforeLeave: () => Promise<boolean> | boolean
    focusNextResult: (id: number, next: typeof import('./taskResultNavigation.ts').nextVisibleTask) => void
    focusCanvas: () => void
    focusTopic: (id: number) => boolean
    firstResult: () => number | undefined
    openHelp: () => void
    activeProjectId?: () => number | undefined
    finishedTopic?: (id: number) => void
  } | undefined>
  inspector: Ref<{ taskId: number; destinationInDiagram: (branch?: number | null) => Partial<ViewState> | undefined } | undefined>
  selected?: ComputedRef<Task | undefined>
  settingsOpen?: Ref<boolean>
  shortcutsOpen?: Ref<boolean>
  editor?: ShallowRef<EditorState | undefined>
  openingEditor?: { value: boolean }
  rememberDialogFocus?: () => void
  loadTaskEditor?: () => Promise<{ openTaskForm: OpenTaskFormFn }>
  loadTaskWrites?: () => Promise<TaskWriteModule>
  writeState?: WorkspaceWriteState
  isDisposed: () => boolean
  leaveCanvas: () => Promise<boolean> | boolean
  captureViewFocus: () => () => boolean
  canRestoreFocus: (focused: Element | null) => boolean
  loadOutlineProjections: () => Promise<void>
  lastFilterableView?: () => WorkspaceView
  rememberLeavingView: (next: ViewState['view']) => void
  previousView: (view: MainWorkspaceView) => ViewState | undefined
  switchView: (view: WorkspaceView) => Promise<void>
  reviewingRelatedTask: (id: number) => boolean
  navigate: (fields: Partial<ViewState>, replace?: boolean) => void
  navigateScope: (filter: Filter, projectId: number | null, follow?: () => boolean) => Promise<void>
  checkRoute: () => void
  closePopups: () => void
  closeNavigation: (focus?: boolean) => void
  closeOptions: (focus?: boolean) => void
  closeEditor: () => void
  updatePreferences: (patch: { sidebarPinned: boolean }) => void
  setBoardFocus: (fn: (view: { focusTask: (id: number) => Promise<boolean> | boolean }) => void) => void
  focusWorkspace: () => void
  focusWorkspaceSelection: () => void
  selectTask: (id: number | null, replace?: boolean) => void
  inspectMindTask: (id: number, relations?: boolean) => void
  accept: (change: Change, action?: TaskUndo, text?: string, replay?: HistoryStep, writes?: readonly Change[]) => Promise<void>
  acceptImages: (change: Change, writes?: readonly Change[]) => Promise<void>
  commitTask: CommitTask
  writeTask: (task: Task, mutation: TaskWrite, replay?: HistoryStep) => Promise<Change | undefined>
  writeTopicGroups: (moves: TopicMoveGroup[], id: number, replay?: HistoryStep) => Promise<Change | undefined>
  refresh: () => Promise<void>
  cutHistory: (revision: number) => void
  finishStatusChange: (id: number, route: string, focused: Element | null, replay?: boolean) => Promise<void>
  notice: (text: string, step?: HistoryStep) => void
}

export async function runShowSearch(ctx: AppActionHost) {
  if (!await ctx.leaveCanvas()) return
  if (ctx.state.view !== 'board') void ctx.loadOutlineProjections().catch(() => undefined)
  ctx.closePopups()
  ctx.searchOpen.value = true
  await nextTick()
  ctx.search.value?.focus()
  ctx.search.value?.select()
}

export async function runToggleNavigation(ctx: AppActionHost) {
  if (ctx.navOpen.value) { ctx.closeNavigation(); return }
  if (ctx.sidebarDocked.value) {
    ctx.updatePreferences({ sidebarPinned: false })
    ctx.closeNavigation()
    return
  }
  if (!await ctx.leaveCanvas()) return
  ctx.closeOptions()
  if (ctx.sidebarFocusPending) ctx.sidebarFocusPending.value = true
  if (ctx.canDockSidebar.value) ctx.updatePreferences({ sidebarPinned: true })
  else ctx.navOpen.value = true
}

export async function runFocusTaskResult(ctx: AppActionHost, id: number, replace = false, keepScope = false) {
  await nextTick()
  const diagram = ctx.mind.value
  if (diagram && (await diagram.focusTopic(id) || keepScope)) return
  if (!id || ctx.visible.value.some(task => task.id === id)) ctx.navigate({ task: id }, replace)
  else runSelectHiddenTask(ctx, ctx.scope.value, id, replace)
  await nextTick()
  if (ctx.mind.value) await ctx.mind.value.focusTopic(id)
  else if (ctx.state.view === 'outline' && ctx.outline?.value) ctx.outline.value.focusTask(id)
  else if (ctx.state.view === 'timeline' && ctx.timeline?.value) ctx.timeline.value.focusTask(id)
  else if (ctx.board.value) await ctx.board.value.focusTask(id)
  else if (ctx.state.view === 'board') {
    const ready = ctx.captureViewFocus()
    ctx.setBoardFocus(view => { if (ready()) void view.focusTask(id) })
  }
}

export async function runNavigateScope(ctx: AppActionHost, filter: Filter, projectId: number | null, follow?: () => boolean) {
  if (!await ctx.leaveCanvas() || follow && !follow()) return
  ctx.detailsOpen.value = false
  const nextView = projectId === null && isDailyWorkspaceView(ctx.state.view) ? (ctx.lastFilterableView?.() ?? 'mind') : undefined
  ctx.navigate({ ...(nextView ? { view: nextView } : {}), filter, priority: '', project: projectId, branch: null, owner: '', query: '', task: null })
  ctx.closePopups()
  if (follow) {
    const ready = ctx.captureViewFocus()
    await nextTick()
    if (ready()) ctx.focusWorkspace()
  }
}

export async function runResetFilters(ctx: AppActionHost) {
  if (!await ctx.leaveCanvas()) return
  ctx.navigate({ filter: 'all', priority: '', query: '', owner: '', task: null })
}

export async function runReturnToMap(ctx: AppActionHost) {
  const diagram = ctx.mind.value
  const { branch, view } = ctx.state
  if (!branch || (diagram && !await diagram.beforeLeave()) || ctx.state.branch !== branch || ctx.state.view !== view) return
  ctx.navigate({ branch: null })
  await nextTick()
  if (ctx.state.task && await ctx.mind.value?.focusTopic(ctx.state.task)) return
  ctx.focusWorkspace()
}

export async function runScopeFilterChanged(ctx: AppActionHost, event: Event, field: 'filter' | 'priority' | 'owner') {
  const select = event.target as HTMLSelectElement
  const value = select.value
  if (!await ctx.leaveCanvas()) { select.value = ctx.state[field]; return }
  ctx.detailsOpen.value = false
  ctx.navigate({ [field]: value, task: null })
}

export function runCheckPeerFilter(ctx: AppActionHost, id: number, focused: Element | null, route: string) {
  if (ctx.state.task !== id || ctx.changing.value) return
  if (focused?.closest('[data-task]')?.getAttribute('data-task') !== String(id)) return
  if (!ctx.visible.value.some(task => task.id === id) && ctx.scope.value.some(task => task.id === id)) {
    void nextTick(() => runFinishStatusChange(ctx, id, route, focused))
  }
}

export async function runFinishStatusChange(ctx: AppActionHost, id: number, route: string, focused: Element | null, replay = false) {
  await nextTick()
  if (route !== location.search || ctx.reviewingRelatedTask(id)) return
  if (ctx.visible.value.some(item => item.id === id)) {
    if (replay && ctx.canRestoreFocus(focused)) await runFocusTaskResult(ctx, id, true, true)
    return
  }
  if (ctx.state.task !== id) return
  const active = document.activeElement
  const canAdvance = ctx.canRestoreFocus(focused) || active?.matches('.mind-scroll') || active?.closest(`[data-task="${id}"]`)
  ctx.detailsOpen.value = false
  ctx.navigate({ task: null }, true)
  if (!canAdvance) return
  const follow = ctx.captureViewFocus()
  await nextTick()
  if (!follow()) return
  if (ctx.mind.value) {
    const navigation = await import('./taskResultNavigation.ts').catch(() => undefined)
    if (!follow()) return
    if (navigation) ctx.mind.value?.focusNextResult(id, navigation.nextVisibleTask); else ctx.focusWorkspace()
  } else {
    const next = ctx.visible.value.find(item => item.id > id) ?? ctx.visible.value.at(-1)
    if (next && (ctx.state.view === 'board' || ctx.state.view === 'outline' || ctx.state.view === 'timeline')) {
      await runFocusTaskResult(ctx, next.id, true)
    } else ctx.focusWorkspace()
  }
}

export async function runPastePlan(ctx: AppActionHost, text: string, projectId: number, parentId = 0) {
  const canFollow = ctx.captureViewFocus()
  const { commitClipboardPlan } = await import('./clipboardSubmission.ts')
  if (ctx.isDisposed()) return
  const change = await commitClipboardPlan(text, { projectId, parentId }, ctx.commitTask)
  const task = change.tasks?.[0]
  if (task && canFollow()) await runFocusTaskResult(ctx, task.id, false, change.replayed)
}

export async function runLocateInDiagram(ctx: AppActionHost, id: number) {
  if (ctx.state.view === 'board' || ctx.state.view === 'outline' || ctx.state.view === 'today' || ctx.state.view === 'review' || ctx.state.view === 'timeline') {
    const destination = ctx.inspector.value?.destinationInDiagram(ctx.previousView('mind')?.branch)
    if (destination) {
      ctx.searchOpen.value = false
      ctx.navigate(destination)
    } else {
      const task = ctx.index.value.tasks.get(id)
      ctx.searchOpen.value = false
      ctx.navigate({ view: 'mind', project: task?.projectId ?? ctx.state.project, branch: null, task: id })
    }
  } else if (!await ctx.leaveCanvas()) return
  ctx.detailsOpen.value = false
  await runFocusTaskResult(ctx, id)
}

export async function runAttachDroppedImages(ctx: AppActionHost, id: number, files: File[]) {
  if (!await ctx.leaveCanvas() || ctx.isDisposed() || !ctx.index.value.tasks.has(id)) return
  if (ctx.inspector.value?.taskId !== id) {
    if (ctx.state.view === 'board') ctx.selectTask(id)
    else ctx.inspectMindTask(id)
  }
  const mod = await import('./taskImageDrop.ts')
  await mod.uploadDroppedTaskImages(id, files, ctx.acceptImages, ctx.isDisposed, ctx.notice)
}

export async function runSavedProject(ctx: AppActionHost, change: Change, feedback: string, undo?: TaskUndo) {
  ctx.closeEditor()
  await nextTick()
  const follow = ctx.captureViewFocus()
  if (undo) ctx.cutHistory(change.revision - 1)
  await ctx.accept(change, undo, feedback)
  const id = change.projects?.[0]?.id
  if (id && follow()) void ctx.navigateScope('all', id, follow)
}

export async function runSavedTask(ctx: AppActionHost, change: Change, feedback: string | undefined, step?: HistoryStep) {
  ctx.closeEditor()
  const task = change.tasks?.[0]
  if (task && !ctx.reviewingRelatedTask(task.id)) await runFocusTaskResult(ctx, task.id)
  if (!feedback) return
  ctx.notice(feedback, !change.replayed && step && step.revision === change.revision ? step : undefined)
}

export async function runReplayTaskChange(
  ctx: AppActionHost,
  history: Parameters<ReturnType<typeof createTaskHistoryReplay>>[0],
  command: HistoryCommand,
  cached: { fn?: ReturnType<typeof createTaskHistoryReplay> },
) {
  const action = history.get(command)
  if (!action || ctx.changing.value) return
  if (!cached.fn) {
    const follow = ctx.captureViewFocus()
    try {
      const { createTaskHistoryReplay } = await import('./taskHistoryReplay.ts')
      if (!follow() || history.get(command) !== action || ctx.changing.value) return
      cached.fn ??= createTaskHistoryReplay({
        tasks: () => ctx.index.value.tasks, projects: () => ctx.projectIndex.value, commitTask: ctx.commitTask,
        writeTask: ctx.writeTask, writeTopicGroups: ctx.writeTopicGroups, refresh: ctx.refresh, notice: ctx.notice,
        reportError: text => { ctx.error.value = text }, changing: () => ctx.changing.value,
        leaveCanvas: ctx.leaveCanvas, finishStatusChange: ctx.finishStatusChange, canRestoreFocus: ctx.canRestoreFocus,
        focusWorkspaceSelection: ctx.focusWorkspaceSelection, focusWorkspace: ctx.focusWorkspace,
        focusProject: id => { void ctx.navigateScope('all', id) }, focusTaskResult: (id, replace) => runFocusTaskResult(ctx, id, replace),
        reviewingRelatedTask: ctx.reviewingRelatedTask, focusTopic: id => ctx.mind.value?.focusTopic(id),
        currentBranch: () => ctx.state.branch,
      })
    } catch (e) {
      if (follow()) ctx.error.value = message(e)
      return
    }
  }
  await cached.fn(history, command)
}

export async function runSwitchView(ctx: AppActionHost, view: WorkspaceView) {
  if (ctx.state.view === view) { ctx.closePopups(); return }
  if (!await ctx.leaveCanvas()) return
  const from = ctx.state.view
  ctx.detailsOpen.value = false
  if (view === 'today' || view === 'review') {
    ctx.searchOpen.value = false
    ctx.navigate({ view, branch: null, task: null })
  } else if (view === 'outline' || view === 'timeline') {
    ctx.navigate({ view })
  } else if (view === 'board' || from === 'board') {
    const destination = ctx.previousView(view)
    ctx.searchOpen.value = false
    ctx.navigate({ ...(destination ?? parseView('')), view })
    ctx.resumed.value = view !== 'board' && Boolean(destination)
  } else {
    ctx.navigate({ view })
  }
  ctx.checkRoute()
  ctx.closePopups()
}

export async function runChangeMarks(ctx: AppActionHost, task: Task, marks: TaskMarks) {
  try {
    const { marksFeedback, undoForMarks } = await import('./taskMarks.ts')
    await ctx.commitTask(w => w.mutateTask(task, { kind: 'marks', value: marks }), c => undoForMarks(task, c), marksFeedback(marks))
  } catch (e) {
    if (e instanceof ApiError && (e.status === 409 || e.status === 404)) await ctx.refresh()
    ctx.error.value = message(e)
  }
}

export async function runAcceptImages(
  ctx: AppActionHost,
  pendingWrite: () => Promise<void> | undefined,
  change: Change,
  writes?: readonly Change[],
) {
  const images = await import('./taskAttachments.ts')
  while (pendingWrite()) await pendingWrite()
  if (ctx.isDisposed()) return
  const tasks = ctx.index.value.tasks
  await ctx.accept(images.withImagePreview(change, tasks), images.undoForImages(change),
    change.imageChange && images.imageFeedback(change.imageChange), undefined, writes?.map(w => images.withImagePreview(w, tasks)))
}

export function runCloseInspector(ctx: AppActionHost, focusNav: () => void) {
  if (ctx.state.view === 'board' || ctx.state.view === 'today' || ctx.state.view === 'review' || ctx.state.view === 'timeline') {
    const task = ctx.state.task
    ctx.selectTask(null)
    const canRestore = ctx.captureViewFocus()
    void nextTick(async () => {
      if (!canRestore()) return
      if (task && ctx.state.view === 'board' && await ctx.board.value?.focusTask(task)) return
      if (task && ctx.state.view === 'timeline' && ctx.timeline?.value?.focusTask(task)) return
      if (canRestore()) focusNav()
    })
  } else if (ctx.state.view === 'outline') {
    ctx.detailsOpen.value = false
    if (ctx.state.task) ctx.outline?.value?.focusTask(ctx.state.task)
  } else {
    ctx.detailsOpen.value = false
    if (ctx.state.task) void ctx.mind.value?.focusTopic(ctx.state.task)
  }
}

export async function runSearchConfirm(ctx: AppActionHost, id?: number) {
  if (!id && ctx.state.view === 'mind') {
    if (!ctx.mind.value) await ctx.loadOutlineProjections().catch(() => undefined)
    await nextTick()
  }
  id ??= ctx.state.view === 'mind' ? ctx.mind.value?.firstResult() : ctx.visible.value[0]?.id
  if (!id) return
  if (ctx.state.view === 'mind') {
    ctx.navigate({ task: id })
    void nextTick(() => ctx.mind.value?.focusTopic(id))
  } else if (ctx.state.view === 'outline') {
    ctx.navigate({ task: id })
    void nextTick(() => ctx.outline?.value?.focusTask(id))
  } else if (ctx.state.view === 'timeline') {
    ctx.selectTask(id)
    void nextTick(() => ctx.timeline?.value?.focusTask(id))
  } else ctx.selectTask(id)
}

export function runRestore(ctx: AppActionHost) {
  ctx.closeOptions()
  ctx.resumed.value = false
  const target = parseView(location.search)
  ctx.rememberLeavingView(target.view)
  if (target.view !== ctx.state.view) ctx.detailsOpen.value = false
  Object.assign(ctx.state, target)
  ctx.checkRoute()
}

export async function runToggleOptions(ctx: AppActionHost, optionsOpen: Ref<boolean>, _focusButton?: () => void) {
  if (optionsOpen.value) { ctx.closeOptions(true); return }
  if (!await ctx.leaveCanvas()) return
  ctx.closeNavigation(false)
  optionsOpen.value = true
}

export async function runOpenHelp(ctx: AppActionHost) {
  if (ctx.openingEditor?.value || ctx.settingsOpen?.value) return
  if (ctx.shortcutsOpen) {
    if (ctx.shortcutsOpen.value) { ctx.shortcutsOpen.value = false; return }
    if (!await ctx.leaveCanvas()) return
    ctx.rememberDialogFocus?.()
    ctx.closePopups()
    ctx.shortcutsOpen.value = true
    return
  }
  const diagram = ctx.mind.value
  if (!diagram || !await diagram.beforeLeave()) return
  ctx.closePopups()
  diagram.openHelp()
}

export function taskAfterDeletion(graph: Outline, removed: Task, results: readonly Task[], before: readonly Task[]) {
  const parentOf = (task: Task) => graph.topics.get(task.parentId ? topicKey(task.parentId) : projectKey(task.projectId))
  let parent = parentOf(removed)
  if (!parent && removed.parentId) {
    // A peer may have deleted the whole branch containing the selected task.
    const oldTasks = new Map(before.map(task => [task.id, task]))
    while (!parent && removed.parentId) {
      const ancestor = oldTasks.get(removed.parentId)
      if (ancestor?.projectId !== removed.projectId) return null
      removed = ancestor
      parent = parentOf(removed)
    }
  }
  if (!parent) return null
  const visible = new Set(results.map(task => task.id))
  let previous: number | undefined
  for (const key of parent.children) {
    const task = graph.topics.get(key)?.task
    if (!task || !visible.has(task.id)) continue
    if (task.position > removed.position || (task.position === removed.position && task.id > removed.id)) return task.id
    previous = task.id
  }
  return previous ?? (visible.has(removed.parentId) ? removed.parentId : null)
}

export function runTaskRemoved(ctx: AppActionHost, removed: Task, beforeTasks: readonly Task[], shouldFocus: boolean, deleting: boolean, focused: Element | null) {
  if (ctx.state.task !== removed.id || ctx.index.value.tasks.has(removed.id)) return
  ctx.navigate({ task: taskAfterDeletion(ctx.graph.value, removed, ctx.visible.value, beforeTasks) }, true)
  if (!shouldFocus) return
  const follow = ctx.captureViewFocus()
  void nextTick(() => {
    const active = document.activeElement
    if (ctx.canRestoreFocus(focused) && follow() || (deleting && (!active || active === document.body || active.matches('.mind-scroll,[data-sidebar-toggle]')))) {
      ctx.focusWorkspaceSelection()
    }
  })
}

export function runSelectHiddenTask(ctx: AppActionHost, scope: readonly Task[], id: number, replace: boolean) {
  const task = ctx.index.value.tasks.get(id)
  if (!task) return
  const branch = ctx.state.branch && scope.some(item => item.id === id) ? ctx.state.branch : null
  const project = !branch && (ctx.state.branch || ctx.state.project) ? task.projectId : ctx.state.project
  ctx.navigate({ task: id, project, filter: 'all', priority: '', query: '', owner: '', branch }, replace)
}

let loadingImageDrop: Promise<((event: DragEvent) => void) | void> | undefined
export async function runLazyImageDrop(
  ctx: AppActionHost,
  type: string,
  target: EventTarget | null,
  files: File[],
  setHandler: (h: (event: DragEvent) => void) => void,
) {
  loadingImageDrop ??= import('./taskImageDrop.ts').then(m => {
    const h = m.createTaskImageDrop((id, list) => runAttachDroppedImages(ctx, id, list))
    setHandler(h)
    return h
  }, () => { loadingImageDrop = undefined })
  const h = await loadingImageDrop
  if (h && !ctx.isDisposed()) {
    h({ type, target, preventDefault() {}, stopPropagation() {}, dataTransfer: { types: ['Files'], files, dropEffect: 'copy' } } as unknown as DragEvent)
  }
}

export async function runOpenSettings(ctx: AppActionHost) {
  if (ctx.openingEditor?.value || ctx.settingsOpen?.value || ctx.shortcutsOpen?.value || !await ctx.leaveCanvas()) return
  const follow = ctx.captureViewFocus()
  const host = typeof window !== 'undefined' && ('webkit' in window || '_wails' in window)
    ? await import('./desktopHost.ts').catch(() => undefined) : undefined
  if (!follow() || ctx.openingEditor?.value || ctx.editor?.value || ctx.settingsOpen?.value || ctx.shortcutsOpen?.value) return
  ctx.rememberDialogFocus?.(); ctx.closePopups()
  if (!host?.openNativeSettings() && ctx.settingsOpen) ctx.settingsOpen.value = true
}

export async function runOpenEditor(ctx: AppActionHost, request: ProjectEditorRequest | TaskEditorRequest) {
  if (ctx.openingEditor?.value || ctx.editor?.value || ctx.settingsOpen?.value || ctx.shortcutsOpen?.value) return
  if (ctx.openingEditor) ctx.openingEditor.value = true
  try {
    if (!await ctx.leaveCanvas() || ctx.isDisposed() || ctx.settingsOpen?.value || ctx.shortcutsOpen?.value) return
    let value: EditorState
    if (request.type === 'task') {
      const { openTaskForm } = await ctx.loadTaskEditor!()
      if (ctx.isDisposed() || ctx.settingsOpen?.value || ctx.shortcutsOpen?.value) return
      const pid = request.projectId
      const form = await openTaskForm(pid ?? ctx.state.project ?? ctx.mind.value?.activeProjectId?.() ?? null,
        pid ? undefined : ctx.index.value.tasks.get(ctx.state.branch ?? 0),
        pid ? undefined : ctx.selected?.value, request.task?.id)
      if (ctx.isDisposed() || ctx.settingsOpen?.value || ctx.shortcutsOpen?.value) { form.draft.release(); return }
      value = { ...request, ...form }
    } else value = request
    ctx.rememberDialogFocus?.(); ctx.closePopups(); if (ctx.editor) ctx.editor.value = value
  } catch (e) { ctx.error.value = message(e) }
  finally { if (ctx.openingEditor) ctx.openingEditor.value = false }
}

export async function runChangeTaskStatus(ctx: AppActionHost, task: Task, status: Status) {
  if (task.status === status || inheritsCompletion(task, ctx.index.value)) return
  const m = await ctx.loadTaskWrites!()
  await m.runChangeStatus(() => ctx.writeTask(task, { kind: 'status', value: status }), async (route, focused) => {
    await nextTick()
    if (!ctx.visible.value.some(item => item.id === task.id)) await ctx.finishStatusChange(task.id, route, focused)
    if (status === 'done') ctx.mind.value?.finishedTopic?.(task.id)
  }, ctx.refresh, text => { ctx.error.value = text })
}

export async function runAccept(
  ctx: AppActionHost,
  change: Change,
  action?: TaskUndo,
  text?: string,
  replay?: HistoryStep,
  writes?: readonly Change[],
  published?: () => void,
) {
  const ws = ctx.writeState!
  const shouldPublish = action || replay || !change.replayed
  if (action && !ws.undoHistory) {
    const actions = await ctx.loadTaskWrites!()
    ws.undoHistory ??= actions.createTaskUndoHistory(ws.historyCutBeforeLoad)
  }
  const step = action && ws.undoHistory?.record(change, action, replay)
  // Project metadata and order replies only contain updated project rows.
  if (shouldPublish && !action && !change.imageChange && (!change.projects || change.tasks || change.reload)) ctx.cutHistory(change.revision)
  const announcement = await ws.applyWorkspaceChange(change, writes, published)
  if (shouldPublish && !ctx.isDisposed()) ws.broadcast(announcement)
  if (text) ctx.notice(text, step && ws.undoHistory?.get(step.command) === step ? step : undefined)
}

export async function runTaskWrite(
  ctx: AppActionHost,
  exec: (commands: TaskCommands) => Promise<Change | undefined>,
): Promise<Change | undefined> {
  if (ctx.changing.value) return
  const ws = ctx.writeState!
  let release!: () => void
  ws.pendingTaskWrite.value = new Promise(resolve => { release = resolve })
  ctx.error.value = ''
  try {
    if (!ws.taskCommands) {
      const actions = await ctx.loadTaskWrites!()
      ws.taskCommands = actions.createTaskCommands(actions,
        (change, action, text, replay, published) => runAccept(ctx, change, action, text, replay, undefined, published))
    }
    return await exec(ws.taskCommands)
  } finally {
    ws.pendingTaskWrite.value = undefined
    release()
  }
}
