import { ApiError, message, writeReplyUncertain } from './api.ts'
import { tText as t } from './localeText.ts'
import { nextTick } from 'vue'
import type { Change, Project, Task, TaskVersion, TopicMoveGroup } from './model.ts'
import type { CreationUndo, createTaskUndoHistory, HistoryCommand, HistoryStep, SingleTaskUndo, TaskUndo, TaskWrite } from './taskUndo.ts'

export function undoForRestore(step: TaskVersion & { descendants?: TaskVersion[] }, change: Change): SingleTaskUndo | undefined {
  const restored = change.tasks?.[0]
  if (restored?.id === step.id && restored.version === step.version + 1) {
    const root = { kind: 'delete' as const, id: restored.id, version: restored.version }
    if (!step.descendants?.length) return root
    const children = change.tasks!.slice(1).map(({ id, version }) => ({ id, version }))
    const versions = new Map(children.map(({ id, version }) => [id, version]))
    if (children.length === step.descendants.length && step.descendants.every(task => versions.get(task.id) === task.version + 1)) {
      return { ...root, descendants: children }
    }
  }
}

export function undoForCreationReplay(step: CreationUndo, sent: TaskVersion[], change: Change): CreationUndo | undefined {
  const { id, parentId, requestId } = step
  const tasks = sent.map(task => ({ id: task.id, version: task.version + 1 }))
  if (step.kind === 'remove-creation') {
    const removed = change.removedTasks
    if (removed?.length === tasks.length && tasks.every((task, i) => removed[i] === task.id)) {
      return { kind: 'restore-creation', id, parentId, requestId, tasks }
    }
  } else {
    const restored = change.tasks
    if (restored?.length === tasks.length && tasks.every((task, i) =>
      restored[i].id === task.id && restored[i].version === task.version)) {
      return { kind: 'remove-creation', id, parentId: restored[0].parentId, requestId, tasks }
    }
  }
}

export type TaskWriteModule = typeof import('./taskWrites.ts')
export type CommitTask = (request: (writes: TaskWriteModule['taskWrites']) => Promise<Change>,
  inverse: (change: Change, actions: TaskWriteModule) => TaskUndo | undefined,
  feedback?: string | ((actions: TaskWriteModule, change: Change) => string), replay?: HistoryStep,
  published?: () => void) => Promise<Change | undefined>
type TaskHistory = ReturnType<typeof createTaskUndoHistory>

interface ReplayEffects {
  tasks: () => ReadonlyMap<number, Task>
  projects: () => ReadonlyMap<number, Project>
  commitTask: CommitTask
  writeTask: (task: Task, mutation: TaskWrite, replay: HistoryStep) => Promise<Change | undefined>
  writeTopicGroups: (moves: TopicMoveGroup[], id: number, replay: HistoryStep) => Promise<Change | undefined>
  refresh: () => Promise<void>
  notice: (text: string, step?: HistoryStep) => void
  reportError: (text: string) => void
  changing: () => boolean
  leaveCanvas: () => boolean | Promise<boolean>
  finishStatusChange: (id: number, route: string, focused: Element | null, replay: boolean) => Promise<void>
  canRestoreFocus: (focused: Element | null) => boolean
  focusWorkspaceSelection: () => void
  focusWorkspace: () => void
  focusProject: (id: number) => void
  focusTopic: (id: number) => boolean | undefined
  focusTaskResult: (id: number, replace: boolean) => Promise<void>
  reviewingRelatedTask: (id: number) => boolean
  currentBranch: () => number | null
}

export function createTaskHistoryReplay({
  tasks, projects, commitTask, writeTask, writeTopicGroups, refresh, notice, reportError, changing, leaveCanvas,
  finishStatusChange, canRestoreFocus, focusWorkspaceSelection, focusWorkspace, focusProject,
  focusTopic, focusTaskResult, reviewingRelatedTask, currentBranch,
}: ReplayEffects) {
  let pendingCreationReplay: { step: HistoryStep; tasks: TaskVersion[] } | undefined
  let pendingArchiveReplay: { step: HistoryStep; task?: Task; descendants?: TaskVersion[] } | undefined

  async function apply(taskHistory: TaskHistory, command: HistoryCommand, action: HistoryStep) {
    const archiveRetry = pendingArchiveReplay?.step === action ? pendingArchiveReplay : undefined
    const task = archiveRetry?.task ?? tasks().get(action.id)
    const reject = (text = t(command === 'undo' ? '数据已更新，无法撤销' : '数据已更新，无法重做')) => {
      if (!taskHistory.discard(action)) return
      notice(text)
    }
    let changed = false
    try {
      if (action.kind === 'restore-project') {
        if (projects().has(action.id) && !archiveRetry) reject()
        else {
          const { projectWrites } = await import('./projectWrites.ts')
          if (taskHistory.get(command) !== action) return
          pendingArchiveReplay = { step: action }
          changed = Boolean(await commitTask(() => projectWrites.restore(action.id, action.version),
            () => ({ kind: 'archive-project', id: action.id, version: action.version + 1, taskCount: action.taskCount }),
            (_, change) => t(change.missingDependencies ? '已恢复项目，部分跨项目依赖已移除' : '已恢复项目'), action))
        }
      } else if (action.kind === 'archive-project') {
        const project = projects().get(action.id)
        let count = 0
        for (const item of tasks().values()) if (item.projectId === action.id) count++
        if (!archiveRetry && (!project || project.version !== action.version || count !== action.taskCount)) reject()
        else {
          const { projectWrites } = await import('./projectWrites.ts')
          if (taskHistory.get(command) !== action) return
          pendingArchiveReplay = { step: action }
          changed = Boolean(await commitTask(() => projectWrites.archive(action.id, action.version, action.taskCount),
            () => ({ kind: 'restore-project', id: action.id, version: action.version + 1, taskCount: action.taskCount }),
            t('项目已移到回收站'), action))
        }
      } else if (action.kind === 'restore') {
        if (task && !archiveRetry) reject()
        else {
          pendingArchiveReplay = { step: action }
          changed = Boolean(await commitTask(writes => writes.restoreTask(action.id, action.version),
            change => undoForRestore(action, change), t(action.descendants?.length ? '已恢复分支' : '已恢复任务'), action))
        }
      } else if (action.kind === 'group-placement') {
        const moves = taskHistory.replayMoves(action, tasks())
        if (moves) changed = Boolean(await writeTopicGroups(moves, action.id, action))
        else reject()
      } else if (taskHistory.isCreationUndo(action)) {
        const versions = pendingCreationReplay?.step === action ? pendingCreationReplay.tasks :
          taskHistory.replayCreation(action, tasks())
        if (versions) {
          const removing = action.kind === 'remove-creation'
          pendingCreationReplay = { step: action, tasks: versions }
          changed = Boolean(await commitTask(
            writes => (removing ? writes.undoCreation : writes.redoCreation)(action.requestId, versions),
            change => undoForCreationReplay(action, versions, change),
            t(removing ? '已撤销新建' : '已恢复新建'), action,
          ))
          pendingCreationReplay = undefined
        } else reject()
      } else if (action.kind === 'images') {
        const images = await import('./taskAttachments.ts')
        if (taskHistory.get(command) !== action) return
        const change = await commitTask(() => images.replayImages(action).then(c => images.withImagePreview(c, tasks())), images.undoForImages,
          images.imageFeedback({ taskId: action.id, imageIds: action.imageIds, attached: action.attach }, true), action)
        changed = Boolean(change)
        if (changed) images.notifyImagesChanged(action.id)
      } else if (task && (archiveRetry || taskHistory.matches(action, task))) {
        if (action.kind === 'delete') {
          const descendants = archiveRetry?.descendants ?? taskHistory.replayDeletion(action.descendants ?? [], tasks())
          if (!descendants) reject()
          else {
            pendingArchiveReplay = { step: action, task, descendants }
            changed = Boolean(await writeTask(task, { kind: 'delete', descendants }, action))
          }
        } else if (action.kind === 'marks') {
          const { marksFeedback, undoForMarks } = await import('./taskMarks.ts')
          if (taskHistory.get(command) !== action) return
          changed = Boolean(await commitTask(w => w.mutateTask(task, action), c => undoForMarks(task, c), marksFeedback(action.value, command), action))
        } else changed = Boolean(await writeTask(task, action, action))
      } else reject()
      if (pendingArchiveReplay?.step === action) pendingArchiveReplay = undefined
    } catch (e) {
      if (pendingArchiveReplay?.step === action && !writeReplyUncertain(e)) pendingArchiveReplay = undefined
      if (e instanceof ApiError && [404, 409, 422].includes(e.status)) {
        if (pendingCreationReplay?.step === action) pendingCreationReplay = undefined
        if ((action.kind === 'restore' || action.kind === 'archive-project' || action.kind === 'images' || taskHistory.isCreationUndo(action)) && e.status === 422) {
          if (taskHistory.get(command) === action) notice(e.message, action)
        } else {
          if (e.status !== 422) await refresh()
          const expired = e.status === 404 && (action.kind === 'restore' || action.kind === 'restore-project' || action.kind === 'restore-creation' || action.kind === 'images')
          reject(expired ? t('这次操作的恢复记录已不可用') : undefined)
        }
      } else reportError(message(e))
    }
    return changed
  }

  async function afterReplay(action: HistoryStep, changed: boolean, route: string, focused: Element | null) {
    if (changed && action.kind === 'status') return finishStatusChange(action.id, route, focused, true)
    if (!canRestoreFocus(focused)) return
    if (changed && action.kind === 'restore-project') focusProject(action.id)
    else if (changed && action.kind === 'archive-project') focusWorkspace()
    else if (changed && (action.kind === 'delete' || action.kind === 'remove-creation')) {
      if (action.kind === 'delete') focusWorkspaceSelection()
      else if (!action.parentId || !await focusTopic(action.parentId)) focusWorkspace()
    } else if (changed && action.kind !== 'images' && !reviewingRelatedTask(action.id) &&
      (location.search === route || currentBranch() === action.id)) {
      await focusTaskResult(action.id, true)
    } else if (focused?.closest('.toast') && document.activeElement === document.body) {
      focusWorkspace()
    }
  }

  return async function replay(taskHistory: TaskHistory, command: HistoryCommand) {
    const action = taskHistory.get(command)
    if (!action || changing()) return
    const focused = document.activeElement
    const route = location.search
    if (!await leaveCanvas() || taskHistory.get(command) !== action || changing()) return
    const changed = await apply(taskHistory, command, action)
    if (changed === undefined) return
    if (!changed || action.kind !== 'status') await nextTick()
    await afterReplay(action, changed, route, focused)
  }
}
