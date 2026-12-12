import type { State, Status, Task, TaskIndex } from './model.ts'

export function taskState(task: Task, index: Pick<TaskIndex, 'pending' | 'completed'>): State {
  return index.completed.has(task.id) ? 'done' : index.pending.has(task.id) ? 'blocked' : task.status
}

export function inheritsCompletion(task: Task, index: Pick<TaskIndex, 'completed'>) {
  return index.completed.has(task.parentId)
}

export function toggledCompletion(status: Status): Status {
  return status === 'done' ? 'todo' : 'done'
}
