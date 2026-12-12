import type { Placement, Project, Task } from './model.ts'

export type TaskDestination = Pick<Placement, 'projectId' | 'parentId'>

export const inboxProjectName = '收集箱'

export function initialTaskDestination(projectId: number | null, branch?: Task, selected?: Task): TaskDestination {
  return {
    projectId: branch?.projectId ?? projectId ?? selected?.projectId ?? 0,
    parentId: branch?.id ?? 0,
  }
}

// A project and a topic can have the same ID. Negative choices refer to the branch.
export function taskDestination(choice: number, projects: Project[], branch?: Task, allowInbox = false): TaskDestination | undefined {
  if (choice === 0 && allowInbox) return { projectId: 0, parentId: 0 }
  if (choice < 0) return branch?.id === -choice ? { projectId: branch.projectId, parentId: branch.id } : undefined
  if (projects.some(project => project.id === choice)) return { projectId: choice, parentId: 0 }
}
