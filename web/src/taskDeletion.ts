import type { Task, TaskVersion } from './model.ts'
import { topicKey } from './outline.ts'
import type { Topic } from './outline.ts'

export function deletionDescendants(
  tasks: readonly Task[],
  root: number,
  topics?: ReadonlyMap<string, Topic>,
): TaskVersion[] {
  if (topics) {
    const start = topics.get(topicKey(root))
    if (!start?.children.length) return []
    const descendants: TaskVersion[] = []
    const pending = [...start.children]
    while (pending.length) {
      const node = topics.get(pending.pop()!)
      if (!node?.task) continue
      descendants.push({ id: node.task.id, version: node.task.version })
      for (const childKey of node.children) pending.push(childKey)
    }
    return descendants
  }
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
