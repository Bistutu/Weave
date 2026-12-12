import { ApiError, message, send, writeReplyUncertain } from './api.ts'
import { tText as t } from './localeText.ts'
import { confirmedWrite } from './taskWriteReceipt.ts'
import { statusLabels } from './model.ts'
import type { Change, Task, TaskBatch, TaskVersion, TopicMoveGroup } from './model.ts'
import type { HistoryCommand, TaskMutation, TaskWrite } from './taskUndo.ts'

export { undoForCreation, undoForGroupPlacement, undoForMutation } from './taskUndoActions.ts'
export { createTaskUndoHistory } from './taskUndo.ts'
export { createTaskCommands } from './taskCommands.ts'

export const busyTaskError = () => new ApiError(409, t('正在保存另一项任务，请稍后重试。'))
export async function runChangeStatus(
  write: () => Promise<Change | undefined>,
  afterWrite: (route: string, focused: Element | null) => Promise<void>,
  refresh: () => Promise<void>,
  onError: (text: string) => void,
) {
  const route = location.search, focused = document.activeElement
  try {
    if (await write()) await afterWrite(route, focused)
  } catch (e) {
    if (e instanceof ApiError && (e.status === 409 || e.status === 404)) await refresh()
    onError(message(e))
  }
}

export function taskFeedback(task: Task, m: TaskWrite, replay?: HistoryCommand) {
  const { kind } = m
  if (kind === 'status' && !replay && m.value !== 'done' && task.status !== 'done') {
    return t('改为{status}', { status: t(statusLabels[m.value]) })
  }
  return t(
    kind === 'delete' ? (m.descendants?.length ? '已删除分支' : '已删除任务')
    : kind === 'placement' ? (replay === 'undo' ? '已恢复原位置' : replay ? '已重做移动' : '已移动主题')
    : replay ? (replay === 'undo' ? '已撤销' : '已重做') + (kind === 'status' ? '状态变更' : '任务修改')
    : kind !== 'status' ? '已保存'
    : m.value === 'done' ? '已标记完成' : '已重新打开',
  )
}

function sendTaskChange(path: string, method: 'PATCH' | 'PUT', fields: object) {
  const requestId = crypto.randomUUID()
  return confirmedWrite(requestId, () => send<Change>(path, method, { ...fields, requestId }))
}

let archiveClientId: string | undefined
async function archiveTask(id: number, version: number, restoring: boolean, descendants?: TaskVersion[]) {
  const write = () => send<Change>('tasks/' + id + (restoring ? '/restore' : ''), restoring ? 'POST' : 'DELETE', {
    version, clientId: archiveClientId ??= crypto.randomUUID(), ...(descendants && { descendants }),
  })
  return write().catch(e => { if (writeReplyUncertain(e)) return write(); throw e })
}

const creationWrite = (id: string, tasks: TaskVersion[], redo = false) =>
  send<Change>('task-creations/' + id + (redo ? '/restore' : ''), redo ? 'POST' : 'DELETE', { tasks })

export const taskWrites = {
  addTasks: (data: TaskBatch) => send<Change>('tasks', 'POST', data.projectId === 0 ? { ...data, inbox: true } : data),
  undoCreation: (id: string, tasks: TaskVersion[]) => creationWrite(id, tasks),
  redoCreation: (id: string, tasks: TaskVersion[]) => creationWrite(id, tasks, true),
  moveTopicGroups: (moves: TopicMoveGroup[]) => sendTaskChange('tasks/placement', 'PATCH', { moves }),
  mutateTask: (task: TaskVersion, { kind, value }: TaskMutation) =>
    sendTaskChange('tasks/' + task.id + (kind === 'details' ? '' : '/' + kind), kind === 'details' ? 'PUT' : 'PATCH',
      { ...(typeof value === 'string' ? { [kind]: value } : value), version: task.version }),
  deleteTask: (id: number, version: number, descendants?: TaskVersion[]) => archiveTask(id, version, false, descendants),
  restoreTask: (id: number, version: number) => archiveTask(id, version, true),
}
