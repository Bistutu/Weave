import type { Project, Task, TaskIndex } from './model.ts'
import { parseView } from './model.ts'

export function taskLocation(task: Task, index: TaskIndex, project: Project | undefined, currentProject?: number) {
  const parent = index.tasks.get(task.parentId)?.title
  const name = currentProject === task.projectId ? undefined : project?.name
  return name && parent ? name + ' › ' + parent : name || parent || ''
}

export function diagramDestination(index: TaskIndex, id: number, branch: number | null = null) {
  const task = index.tasks.get(id)
  if (!task) return
  let ancestor: Task | undefined = task
  while (branch && ancestor && ancestor.id !== branch) ancestor = index.tasks.get(ancestor.parentId)
  return { ...parseView(''), project: task.projectId, branch: ancestor?.id === branch ? branch : null, task: id }
}
