import type { Placement } from './model.ts'
import type { Outline, TopicAction } from './outline.ts'

export function placement(graph: Outline, key: string, action: TopicAction): Placement | undefined {
  const topic = graph.topics.get(key)
  if (!topic || !topic.projectId || key === 'draft') return
  if (action === 'child') return { projectId: topic.projectId, parentId: topic.task?.id ?? 0 }
  const task = topic.task
  const parent = topic.parentKey ? graph.topics.get(topic.parentKey) : undefined
  if (!task || !parent) return
  const target: Placement = { projectId: task.projectId, parentId: task.parentId }
  if (action === 'after') return { ...target, afterId: task.id }
  if (action === 'before') return { ...target, beforeId: task.id }
  if (action === 'outdent') {
    if (parent.task) return { projectId: task.projectId, parentId: parent.task.parentId, afterId: parent.task.id }
    return
  }
  const previous = action === 'up' || action === 'indent'
  const sibling = graph.topics.get(parent.children[parent.children.indexOf(key) + (previous ? -1 : 1)])?.task
  if (!sibling) return
  if (action === 'indent') return { projectId: task.projectId, parentId: sibling.id }
  return previous ? { ...target, beforeId: sibling.id } : { ...target, afterId: sibling.id }
}
