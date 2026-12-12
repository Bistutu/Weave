import type { Task, TaskVersion } from './model.ts'

export function deletionDescendants(tasks: readonly Task[], root: number): TaskVersion[] {
  const children = new Map<number, Task[]>()
  for (const task of tasks) {
    if (!task.parentId) continue
    const siblings = children.get(task.parentId)
    if (siblings) siblings.push(task)
    else children.set(task.parentId, [task])
  }
  const descendants: TaskVersion[] = []
  const pending = [root]
  while (pending.length) {
    for (const task of children.get(pending.pop()!) ?? []) {
      descendants.push({ id: task.id, version: task.version })
      pending.push(task.id)
    }
  }
  return descendants
}
