import { send } from './api.ts'
import type { Change, Project } from './model.ts'

export const projectWrites = {
  save(project: Project) {
    const { id, name, color, version } = project
    const fields = { name, color, version }
    return id ? send<Change>('projects/' + id, 'PUT', fields) : send<Change>('projects', 'POST', fields)
  },
  archive: (id: number, version: number, taskCount: number) =>
    send<Change>('projects/' + id + '/trash', 'POST', { version, taskCount }),
  restore: (id: number, version: number) =>
    send<Change>('trash/projects/' + id + '/restore', 'POST', { version }),
  toggleArchive: (id: number, version: number, archived: boolean) =>
    send<Change>('v1/projects/' + id + '/archive', 'POST', { archived, version }),
}
