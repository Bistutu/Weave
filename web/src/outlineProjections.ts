import { draftKey, orderChildren, projectKey, topicKey, workspaceKey } from './outline.ts'
import type { LineStyle, MindNode, Outline, Topic } from './outline.ts'
import type { Placement, TaskIndex } from './model.ts'

const indexedRanks = new WeakMap<TaskIndex, Map<number, number>>()

export function dependencyRanks(index: TaskIndex) {
  const cached = indexedRanks.get(index)
  if (cached) return cached
  const indegree = new Map<number, number>()
  for (const children of index.dependents.values()) {
    for (const { id } of children) indegree.set(id, (indegree.get(id) ?? 0) + 1)
  }
  const ranks = new Map<number, number>()
  const queue: number[] = []
  for (const id of index.tasks.keys()) {
    if (!indegree.has(id)) {
      queue.push(id)
      ranks.set(id, 0)
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    const rank = (ranks.get(id) ?? 0) + 1
    for (const next of index.dependents.get(id) ?? []) {
      ranks.set(next.id, Math.max(rank, ranks.get(next.id) ?? 0))
      const remaining = (indegree.get(next.id) ?? 1) - 1
      indegree.set(next.id, remaining)
      if (remaining === 0) queue.push(next.id)
    }
  }
  indexedRanks.set(index, ranks)
  return ranks
}

export const dependencyLayout = {
  ranks: dependencyRanks,
  align(items: MindNode[], nodes: ReadonlyMap<string, MindNode>) {
    const anchors = items.map(node => {
      let row = Infinity
      for (const id of node.topic.task?.dependsOn ?? []) {
        const source = nodes.get(topicKey(id))
        if (source?.topic.projectId === node.topic.projectId) row = Math.min(row, source.row)
      }
      return { node, row }
    })
    anchors.sort((a, b) => a.row - b.row)
    return anchors.map(anchor => anchor.node)
  },
  connect(to: MindNode, nodes: ReadonlyMap<string, MindNode>, addLink: (from: MindNode, to: MindNode, style: LineStyle) => void) {
    for (const id of to.topic.task?.dependsOn ?? []) {
      const from = nodes.get(topicKey(id))
      if (from && from.rank < to.rank) addLink(from, to, from.done ? 'resolved' : 'pending')
    }
  },
}

export function filterOutline(graph: Outline, matches: ReadonlySet<number>, projectId?: number): Outline {
  const original = graph.topics
  const workspace = original.get(workspaceKey)!
  const home: Topic = { ...workspace, children: [] }
  const topics = new Map([[workspaceKey, home]])
  const byParent = new Map<string, string[]>()
  for (const key of workspace.children) topics.set(key, original.get(key)!)
  // Walk each matching path once. A narrow search never visits unrelated task branches.
  for (const id of matches) {
    let source = original.get(topicKey(id))
    while (source?.task && !topics.has(source.key)) {
      topics.set(source.key, source)
      const parent = source.parentKey!
      const children = byParent.get(parent)
      if (children) children.push(source.key)
      else byParent.set(parent, [source.key])
      source = original.get(parent)
    }
  }
  for (const [key, topic] of topics) {
    if (topic === home) continue
    const kept = byParent.get(key)
    // Keep the source node and its ordered children whenever their visible contents match.
    const children = (kept?.length ?? 0) === topic.children.length ? topic.children : orderChildren(kept ?? [], topics)
    const context = topic.task ? !matches.has(topic.task.id) : topic.context
    if (children !== topic.children || context !== topic.context) {
      topics.set(key, { ...topic, children, context })
    }
  }
  home.children = workspace.children.filter(key => byParent.has(key))
  const project = projectId ? projectKey(projectId) : ''
  const root = topics.has(graph.root) ? graph.root : topics.has(project) ? project : workspaceKey
  return { root, topics, filtered: true }
}

export function withOutlineDraft(graph: Outline, draft: Placement): Outline {
  const parent = graph.topics.get(draft.parentId ? topicKey(draft.parentId) : projectKey(draft.projectId))
  if (!parent) return graph
  const children = parent.children.slice()
  const anchor = children.indexOf(topicKey(draft.beforeId || draft.afterId || 0))
  children.splice(anchor < 0 ? children.length : anchor + Number(!!draft.afterId), 0, draftKey)
  const topics = new Map(graph.topics)
  topics.set(parent.key, { ...parent, children })
  topics.set(draftKey, { key: draftKey, title: '', projectId: parent.projectId, parentKey: parent.key,
    project: parent.project, children: [], context: false })
  return { root: graph.root, filtered: graph.filtered, topics }
}
