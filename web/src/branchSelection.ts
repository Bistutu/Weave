import type { Task } from './model.ts'
import { topicsInScope } from './outline.ts'
import type { Outline } from './outline.ts'

export function selectedBranches(graph: Outline, selected: ReadonlySet<string>): Task[] {
  const branches: Task[] = []
  for (const topic of topicsInScope(graph, selected)) {
    if (topic.task && selected.has(topic.key)) branches.push(topic.task)
  }
  return branches
}

export function inSelectedBranch(graph: Outline, roots: ReadonlySet<string>, destination: string) {
  for (let key: string | undefined = destination; key; key = graph.topics.get(key)?.parentKey) {
    if (roots.has(key)) return true
  }
  return false
}
