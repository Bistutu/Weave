import { draftKey, orderChildren, projectKey, topicKey, workspaceKey } from './outline.ts'
import type { LineStyle, MindNode, MindScene, Outline, Topic } from './outline.ts'
import type { Placement, TaskIndex } from './model.ts'

const indexedRanks = new WeakMap<TaskIndex['dependents'], { depsRev: number; ranks: Map<number, number> }>()

export function dependencyRanks(index: TaskIndex) {
  const depsRev = index.depsRev ?? 0
  const cached = indexedRanks.get(index.dependents)
  if (cached && cached.depsRev === depsRev) return cached.ranks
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
  indexedRanks.set(index.dependents, { depsRev, ranks })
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
  place(
    groups: [number, MindNode[]][],
    columnByRank: ReadonlyMap<number, number>,
    columns: MindScene['columns'],
    nodes: Map<string, MindNode>,
    y: number,
    rowGap: number,
  ) {
    const heights: number[] = []
    for (const [rank, items] of groups) {
      const colIndex = columnByRank.get(rank)!, col = columns[colIndex]
      const group = rank && items.length > 1 ? dependencyLayout.align(items, nodes) : items
      group.forEach((node, row) => {
        node.x = col.left; node.rank = colIndex; node.row = row
        heights[row] = Math.max(heights[row] ?? 0, node.height)
        col.nodes.push(node); nodes.set(node.topic.key, node)
      })
    }
    const positions = heights.map(height => { const top = y; y += height + rowGap; return top })
    for (const [, items] of groups) for (const node of items) node.y = positions[node.row]
    return y
  },
  connect(to: MindNode, nodes: ReadonlyMap<string, MindNode>, addLink: (from: MindNode, to: MindNode, style: LineStyle) => void) {
    for (const id of to.topic.task?.dependsOn ?? []) {
      const from = nodes.get(topicKey(id))
      if (from && from.rank < to.rank) addLink(from, to, from.done ? 'resolved' : 'pending')
    }
  },
}

export function moveInMap(scene: MindScene, key: string, direction: string): string | undefined {
  const current = scene.nodes.get(key)
  if (!current) return
  const shown = (id: string) => scene.foldedTasks?.get(id) ?? id
  const parent = current.parentKey ? scene.nodes.get(shown(current.parentKey)) : undefined
  if (direction === 'ArrowRight' || direction === 'ArrowLeft') {
    const forward = direction === 'ArrowRight'
    if (!forward && current.rank < 0 && parent?.width) return parent.topic.key
    if (current.rank < 0) return forward ? current.children.map(shown).find(child => scene.nodes.has(child)) : undefined
    const linked = ((forward ? scene.outgoing : scene.incoming).get(key) ?? []).map(link => forward ? link.to : link.from)
    const candidates = linked.length ? linked : (scene.columns[current.rank + (forward ? 1 : -1)]?.nodes ?? []).filter(node => node.topic.projectId === current.topic.projectId)
    const closest = candidates.reduce<MindNode | undefined>((best, node) =>
      !best || Math.abs(node.y - current.y) < Math.abs(best.y - current.y) ? node : best, undefined)
    return closest?.topic.key ?? (!forward && parent?.width ? parent.topic.key : undefined)
  }
  const candidates = current.width === 0 ? current.children
    : current.rank >= 0 ? scene.columns[current.rank].nodes.map(node => node.topic.key)
    : scene.headings.length > 1 ? scene.headings.map(node => node.topic.key) : parent?.children ?? current.children
  const group = scene.foldedTasks ? [...new Set(candidates.map(shown))] : candidates
  if (direction === 'Home') return group[0]
  if (direction === 'End') return group.at(-1)
  const ordinal = group.indexOf(key)
  if (ordinal < 0) return direction === 'ArrowUp' ? group.at(-1) : group[0]
  return group[ordinal + (direction === 'ArrowUp' ? -1 : 1)] ?? (direction === 'ArrowUp' ? parent?.topic.key : undefined)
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

class DraftTopicOverlay implements Map<string, Topic> {
  readonly #base: Map<string, Topic>
  readonly #parentKey: string
  readonly #parent: Topic
  readonly #draft: Topic
  readonly #hasExistingDraft: boolean

  constructor(base: Map<string, Topic>, parent: Topic, draft: Topic) {
    this.#base = base
    this.#parentKey = parent.key
    this.#parent = parent
    this.#draft = draft
    this.#hasExistingDraft = base.has(draftKey)
  }

  get size(): number {
    return this.#base.size + (this.#hasExistingDraft ? 0 : 1)
  }

  get [Symbol.toStringTag](): string {
    return 'Map'
  }

  has(key: string): boolean {
    return key === draftKey || key === this.#parentKey || this.#base.has(key)
  }

  get(key: string): Topic | undefined {
    if (key === draftKey) return this.#draft
    if (key === this.#parentKey) return this.#parent
    return this.#base.get(key)
  }

  set(): this {
    throw new TypeError('DraftTopicOverlay is read-only')
  }

  delete(): boolean {
    throw new TypeError('DraftTopicOverlay is read-only')
  }

  clear(): void {
    throw new TypeError('DraftTopicOverlay is read-only')
  }

  *entries(): MapIterator<[string, Topic]> {
    for (const [key, value] of this.#base) {
      if (key === this.#parentKey) yield [key, this.#parent]
      else if (key === draftKey) yield [key, this.#draft]
      else yield [key, value]
    }
    if (!this.#hasExistingDraft) yield [draftKey, this.#draft]
  }

  *keys(): MapIterator<string> {
    for (const key of this.#base.keys()) yield key
    if (!this.#hasExistingDraft) yield draftKey
  }

  *values(): MapIterator<Topic> {
    for (const [key, value] of this.#base) {
      if (key === this.#parentKey) yield this.#parent
      else if (key === draftKey) yield this.#draft
      else yield value
    }
    if (!this.#hasExistingDraft) yield this.#draft
  }

  [Symbol.iterator](): MapIterator<[string, Topic]> {
    return this.entries()
  }

  forEach(callbackfn: (value: Topic, key: string, map: Map<string, Topic>) => void, thisArg?: unknown): void {
    for (const [key, value] of this.entries()) {
      callbackfn.call(thisArg, value, key, this)
    }
  }
}

export function withOutlineDraft(graph: Outline, draft: Placement): Outline {
  const parent = graph.topics.get(draft.parentId ? topicKey(draft.parentId) : projectKey(draft.projectId))
  if (!parent) return graph
  const children = parent.children.slice()
  const anchor = children.indexOf(topicKey(draft.beforeId || draft.afterId || 0))
  children.splice(anchor < 0 ? children.length : anchor + Number(!!draft.afterId), 0, draftKey)
  const updatedParent: Topic = { ...parent, children }
  const draftTopic: Topic = {
    key: draftKey, title: '', projectId: parent.projectId, parentKey: parent.key,
    project: parent.project, children: [], context: false,
  }
  const topics = new DraftTopicOverlay(graph.topics, updatedParent, draftTopic)
  return { root: graph.root, filtered: graph.filtered, topics }
}
