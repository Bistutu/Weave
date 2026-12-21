import { draftKey, orderChildren, projectKey, topicKey, workspaceKey } from './outline.ts'
import type { Outline, Topic } from './outline.ts'
import type { Placement } from './model.ts'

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
