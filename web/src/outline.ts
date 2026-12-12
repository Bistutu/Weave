import { firstAtOrAfter } from './layout.ts'
import type { Box, Point } from './layout.ts'
import type { Project, Task, TaskIndex } from './model.ts'
import { cardMarkersHeight, cardPreviewHeight, cardTitleHeight, defaultCardHeight, defaultCardWidth, hasCardMarkers, hasCardPreview } from './cardWidths.ts'
import type { CardSize } from './preferences.ts'

export const workspaceKey = 'workspace'
export const draftKey = 'draft'
export const inlineTopicWidth = 232
export const projectKey = (id: number) => 'p' + id
export const topicKey = (id: number) => 't' + id

export interface Topic {
  key: string
  title: string
  projectId: number
  parentKey?: string
  task?: Task
  project?: Project
  children: string[]
  context: boolean
  origin?: { parent: string; path: string }
}
export interface Outline {
  root: string
  topics: Map<string, Topic>
  filtered: boolean
  projectTasks?: Task[]
}
export interface OutlineOptions {
  projectId?: number
  branch?: number | null
}
export type TopicAction = 'child' | 'before' | 'after' | 'outdent' | 'indent' | 'up' | 'down'

export function* topicsInScope(graph: Outline, stopAt?: ReadonlySet<string>) {
  const visit = [graph.root]
  while (visit.length) {
    const topic = graph.topics.get(visit.pop()!)
    if (!topic) continue
    yield topic
    if (topic.task && stopAt?.has(topic.key)) continue
    for (let i = topic.children.length - 1; i >= 0; i--) visit.push(topic.children[i])
  }
}

export function outline(projects: Project[], tasks: Task[], options: OutlineOptions = {}): Outline {
  const topics = new Map<string, Topic>()
  const home: Topic = { key: workspaceKey, title: '工作总览', projectId: 0, children: [], context: false }
  topics.set(home.key, home)
  for (const project of projects) {
    const key = projectKey(project.id)
    topics.set(key, { key, title: project.name, projectId: project.id, project, parentKey: home.key, children: [], context: false })
    home.children.push(key)
  }
  for (const task of tasks) {
    const owner = topics.get(projectKey(task.projectId))
    if (!owner) continue
    const key = topicKey(task.id)
    topics.set(key, { key, title: task.title, task, project: owner.project, projectId: task.projectId, children: [], context: false })
  }
  for (const topic of topics.values()) {
    const task = topic.task
    if (!task) continue
    const parent = task.parentId ? topics.get(topicKey(task.parentId)) : undefined
    const owner = parent?.projectId === task.projectId ? parent : topics.get(projectKey(task.projectId))!
    topic.parentKey = owner.key
    owner.children.push(topic.key)
  }
  for (const topic of topics.values()) {
    if (topic.children.length > 1 && topic !== home) orderChildren(topic.children, topics)
  }
  const branch = options.branch ? topicKey(options.branch) : ''
  const project = options.projectId ? projectKey(options.projectId) : ''
  const root = topics.has(branch) ? branch : topics.has(project) ? project : workspaceKey
  return { root, topics, filtered: false }
}

export function orderChildren(children: string[], topics: ReadonlyMap<string, Topic>) {
  return children.sort((a, b) => {
    const first = topics.get(a)!.task!
    const next = topics.get(b)!.task!
    return first.position - next.position || first.id - next.id
  })
}

export function taskAfterDeletion(graph: Outline, removed: Task, results: readonly Task[], before: readonly Task[]) {
  const parentOf = (task: Task) => graph.topics.get(task.parentId ? topicKey(task.parentId) : projectKey(task.projectId))
  let parent = parentOf(removed)
  if (!parent && removed.parentId) {
    // A peer may have deleted the whole branch containing the selected task.
    const oldTasks = new Map(before.map(task => [task.id, task]))
    while (!parent && removed.parentId) {
      const ancestor = oldTasks.get(removed.parentId)
      if (ancestor?.projectId !== removed.projectId) return null
      removed = ancestor
      parent = parentOf(removed)
    }
  }
  if (!parent) return null
  const visible = new Set(results.map(task => task.id))
  let previous: number | undefined
  for (const key of parent.children) {
    const task = graph.topics.get(key)?.task
    if (!task || !visible.has(task.id)) continue
    if (task.position > removed.position || (task.position === removed.position && task.id > removed.id)) return task.id
    previous = task.id
  }
  return previous ?? (visible.has(removed.parentId) ? removed.parentId : null)
}

export function scopedOutline(projects: Project[], tasks: Task[], options: OutlineOptions, previous?: Outline): Outline {
  const branch = options.branch ? tasks.find(task => task.id === options.branch) : undefined
  const projectId = branch?.projectId ?? options.projectId
  const project = projectId && projects.find(project => project.id === projectId)
  if (!project) return outline(projects, tasks, options)
  const scoped = tasks.filter(task => task.projectId === projectId)
  const key = projectKey(project.id)
  const earlier = previous?.projectTasks
  // Workspace deltas preserve the objects of untouched tasks, in their snapshot order.
  if (earlier?.length === scoped.length && previous?.root === (branch ? topicKey(branch.id) : key) &&
      previous.topics.get(key)?.project === project && scoped.every((task, i) => task === earlier[i])) return previous
  return { ...outline([project], scoped, options), projectTasks: scoped }
}

export function outlineCompletion(graph: Outline, completed: TaskIndex['completed'], previous?: ReadonlySet<number>): ReadonlySet<number> {
  const ids: number[] = []
  for (const id of completed.keys()) if (graph.topics.has(topicKey(id))) ids.push(id)
  return previous?.size === ids.length && ids.every(id => previous.has(id)) ? previous : new Set(ids)
}

export function wouldNestInItself(graph: Outline, source: string, destination: string | undefined) {
  for (let key = destination; key; key = graph.topics.get(key)?.parentKey) if (key === source) return true
  return false
}

export interface MindNode extends Box {
  topic: Topic
  layer: number
  parentKey?: string
  step: number
  siblings: number
  children: string[]
  rank: number
  row: number
  done?: boolean
  progress?: { done: number; count: number }
  completed?: { count: number; first: string; dropAfter: string }
}

interface MindColumn {
  rank: number
  left: number
  right: number
  nodes: MindNode[]
}

export type FlowLayout = 'map' | 'mind' | 'leaves'
export type LineStyle = 'resolved' | 'pending' | 'hierarchy'
export interface FlowLink {
  from: MindNode
  to: MindNode
  style: LineStyle
  points: Point[]
}
export interface MindScene {
  width: number
  height: number
  root: MindNode
  nodes: Map<string, MindNode>
  columns: MindColumn[]
  headings: MindNode[]
  links: FlowLink[]
  incoming: Map<string, FlowLink[]>
  outgoing: Map<string, FlowLink[]>
  layout: FlowLayout
  cardWidth?: number
  margin: number
  gap: number
  foldedTasks?: ReadonlyMap<string, string>
}

export const rowGap = 12
const headingHeight = 29

type OutlineSpacing = Readonly<{ margin: number; gap: number }>
const compactSpacing: OutlineSpacing = { margin: 24, gap: 48 }
const regularSpacing: OutlineSpacing = { margin: 36, gap: 58 }

export function outlineSpacing(viewport: number): OutlineSpacing {
  return viewport <= 600 ? compactSpacing : regularSpacing
}

export function layoutOutline(graph: Outline, collapsed: ReadonlySet<string>, options: {
  viewport?: number
  spacing?: OutlineSpacing
  layout?: FlowLayout
  dependencies?: typeof import('./outlineProjections.ts')['dependencyLayout']
  index?: TaskIndex
  completed?: ReadonlySet<number>
  cardSize?: CardSize
  cardWidth?: number | null
  cardHeight?: number | null
  cardFontSize?: number
} = {}): MindScene {
  const { viewport = 1280, layout = 'mind', index, cardSize = 'compact' } = options
  const dependencies = layout === 'map' ? options.dependencies : undefined
  const dependencyDepth = index && dependencies?.ranks(index)
  const completed = options.completed ?? index?.completed
  const cardWidth = options.cardWidth ?? defaultCardWidth(cardSize)
  const cardHeight = options.cardHeight ?? defaultCardHeight(options.cardFontSize ?? 14)
  const { margin, gap } = options.spacing ?? outlineSpacing(viewport)
  const rootTopic = graph.topics.get(graph.root)!
  const nodes = new Map<string, MindNode>()
  const headings: MindNode[] = []
  const expanded = (key: string) => graph.filtered || !collapsed.has(key) || (key === graph.root && !!rootTopic.task)
  const childrenOf = (topic: Topic) => expanded(topic.key) ? topic.children : []
  const rootProjects = graph.root === workspaceKey ? childrenOf(rootTopic) : [graph.root]
  const ranks = new Set<number>()
  const totals = new Map<number, { done: number; count: number }>()
  const done = (task?: Task) => task && (completed?.has(task.id) ?? task.status === 'done')
  for (const { task, context } of graph.topics.values()) {
    if (!task || context) continue
    let stats = totals.get(task.projectId)
    if (!stats) totals.set(task.projectId, stats = { done: 0, count: 0 })
    stats.count++
    if (done(task)) stats.done++
  }

  const lanes = rootProjects.map((key, laneIndex) => {
    const anchor = graph.topics.get(key)!
    const heading = anchor.task ? undefined : {
      topic: anchor, layer: graph.root === workspaceKey ? 2 : 1, parentKey: anchor.parentKey,
      step: laneIndex + 1, siblings: rootProjects.length, children: childrenOf(anchor),
      x: margin, y: 0, width: 260, height: headingHeight, rank: -1, row: 0,
      progress: totals.get(anchor.projectId) ?? { done: 0, count: 0 },
    }
    const children = heading ? heading.children : [key]
    const stack = children.map((key, i) => ({ key, depth: 0, step: i+1, siblings: children.length })).reverse()
    const byRank = new Map<number, MindNode[]>()
    while (stack.length) {
      const { key, depth, step, siblings } = stack.pop()!
      const topic = graph.topics.get(key)!
      const children = childrenOf(topic)
      for (let i = children.length-1; i >= 0; i--) {
        stack.push({ key: children[i], depth: depth+1, step: i+1, siblings: children.length })
      }
      if (layout === 'map' && topic.context) continue
      const rank = layout === 'map' ? dependencyDepth?.get(topic.task?.id ?? 0) ?? 0 : depth
      const baseHeight = cardHeight + (hasCardPreview(topic.task) ? cardPreviewHeight : 0) +
        (hasCardMarkers(topic.task) ? cardMarkersHeight : 0)
      const node = { topic, done: done(topic.task), layer: depth+(heading?.layer ?? 0)+1, step, siblings, children,
        parentKey: key === graph.root ? undefined : topic.parentKey,
        x: 0, y: 0, width: cardWidth, height: cardTitleHeight(topic.title, cardWidth, baseHeight, options.cardFontSize), rank, row: 0 }
      const group = byRank.get(rank)
      if (group) group.push(node)
      else { byRank.set(rank, [node]); ranks.add(rank) }
    }
    return { heading, byRank }
  })
  let left = margin
  const columns = [...ranks].sort((a, b) => a-b).map(rank => {
    const column = { rank, left, right: left+cardWidth, nodes: [] as MindNode[] }
    left = column.right+gap
    return column
  })
  const columnByRank = new Map(columns.map((col, i) => [col.rank, i]))
  let y = 83
  for (const lane of lanes) {
    if (lane.heading) {
      lane.heading.y = y
      headings.push(lane.heading)
      nodes.set(lane.heading.topic.key, lane.heading)
      y += headingHeight+7
    }
    const groups = [...lane.byRank].sort(([a], [b]) => a-b)
    const span = layout === 'mind' ? new Map<string, number>() : undefined
    if (span) {
      // Reserve each subtree's pixel height so tall parents don't stretch gaps between short children.
      for (let i = groups.length-1; i >= 0; i--) {
        for (const node of groups[i][1]) {
          let total = 0
          for (const child of node.children) total += (total ? rowGap : 0) + span.get(child)!
          span.set(node.topic.key, Math.max(node.height, total))
        }
      }
    }
    const nextY = new Map<string, number>()
    const heights: number[] = []
    let laneBottom = y
    for (const [rank, items] of groups) {
      const colIndex = columnByRank.get(rank)!
      const col = columns[colIndex]
      const group = dependencies && rank && items.length > 1 ? dependencies.align(items, nodes) : items
      let row = 0
      for (const node of group) {
        node.x = col.left
        node.rank = colIndex
        if (span) {
          const key = node.parentKey ?? ''
          const parent = nodes.get(key)
          node.y = nextY.get(key) ?? (parent && parent.rank >= 0 ? parent.y : y)
          const bottom = node.y + span.get(node.topic.key)! + rowGap
          nextY.set(key, bottom)
          laneBottom = Math.max(laneBottom, bottom)
        } else {
          node.row = row
          heights[row] = Math.max(heights[row] ?? 0, node.height)
          row++
        }
        col.nodes.push(node)
        nodes.set(node.topic.key, node)
      }
    }
    if (span) y = laneBottom
    else {
      const positions = heights.map(height => {
        const top = y
        y += height + rowGap
        return top
      })
      for (const [, items] of groups) for (const node of items) node.y = positions[node.row]
    }
    y += 16
  }

  const root: MindNode = nodes.get(graph.root) ?? {
    topic: rootTopic, layer: 1, step: 1, siblings: 1,
    children: rootTopic.task ? columns[0]?.nodes.map(node => node.topic.key) ?? [] : rootProjects,
    x: margin, y: 66, width: 0, height: 0, rank: -1, row: 0,
  }
  nodes.set(root.topic.key, root)
  const incoming = new Map<string, FlowLink[]>()
  const outgoing = new Map<string, FlowLink[]>()
  const links: FlowLink[] = []
  function addToGroup<K>(map: Map<K, FlowLink[]>, key: K, link: FlowLink) {
    const bucket = map.get(key)
    if (bucket) bucket.push(link)
    else map.set(key, [link])
  }
  function addLink(from: MindNode, to: MindNode, style: LineStyle) {
    const link = { from, to, style, points: routeLink(from, to, to.rank-from.rank, gap, columns[from.rank].right) }
    addToGroup(incoming, to.topic.key, link)
    addToGroup(outgoing, from.topic.key, link)
    links.push(link)
  }
  for (const to of nodes.values()) {
    if (to.rank < 0) continue
    if (layout === 'mind') {
      const from = nodes.get(to.parentKey ?? '')
      if (from && from.rank >= 0) addLink(from, to, 'hierarchy')
    } else dependencies?.connect(to, nodes, addLink)
  }

  return { root, nodes, columns, headings, links, incoming, outgoing, layout, cardWidth, margin, gap,
    width: Math.max(260+2*margin, (columns.at(-1)?.right ?? 0)+margin),
    height: y+12 }
}

export function visibleTopics(scene: MindScene, box: Box): MindNode[] {
  const found: MindNode[] = []
  const headingStart = firstAtOrAfter(scene.headings, box.y-headingHeight, node => node.y)
  for (let i = headingStart; i < scene.headings.length && scene.headings[i].y <= box.y+box.height; i++) {
    found.push(scene.headings[i])
  }
  const start = firstAtOrAfter(scene.columns, box.x, col => col.right)
  for (let x = start; x < scene.columns.length && scene.columns[x].left <= box.x+box.width; x++) {
    const { nodes } = scene.columns[x]
    const top = firstAtOrAfter(nodes, box.y, node => node.y+node.height)
    for (let i = top; i < nodes.length && nodes[i].y <= box.y+box.height; i++) {
      if (nodes[i].x+nodes[i].width >= box.x) found.push(nodes[i])
    }
  }
  return found
}

export function routeLink(source: Box, target: Box, steps: number, gap: number, columnRight = source.x+source.width): Point[] {
  const from = { x: source.x+source.width+2, y: source.y+source.height/2 }
  const to = { x: target.x-2, y: target.y+target.height/2 }
  if (steps <= 1 || to.x-from.x < gap) {
    if (Math.abs(from.y-to.y) < .1) return [from, to]
    const mid = Math.min(to.x-5, Math.max((from.x+to.x)/2, columnRight+gap*.36))
    return [from, { x: mid, y: from.y }, { x: mid, y: to.y }, to]
  }
  const rail = source.y+source.height+rowGap/2
  const out = columnRight+gap*.33
  const into = to.x-gap*.33
  return [from, { x: out, y: from.y }, { x: out, y: rail }, { x: into, y: rail }, { x: into, y: to.y }, to]
}

export function moveInOutline(scene: MindScene, key: string, direction: string): string | undefined {
  const current = scene.nodes.get(key)
  if (!current) return
  const shown = (id: string) => scene.foldedTasks?.get(id) ?? id
  const parent = current.parentKey ? scene.nodes.get(shown(current.parentKey)) : undefined
  if (direction === 'ArrowRight' || direction === 'ArrowLeft') {
    if (direction === 'ArrowLeft' && current.rank < 0 && parent?.width) return parent.topic.key
    if (current.rank < 0) {
      if (direction === 'ArrowRight') return current.children.map(shown).find(child => scene.nodes.has(child))
      return
    }
    if (scene.layout === 'mind') {
      if (direction === 'ArrowLeft') return parent?.topic.key
      if (current.completed) return scene.outgoing.get(key)?.[0]?.to.topic.key
      return current.children[0] && shown(current.children[0])
    }
    const forward = direction === 'ArrowRight'
    const links = forward ? scene.outgoing.get(key) : scene.incoming.get(key)
    const linked = (links ?? []).map(link => forward ? link.to : link.from)
    const adjacent = scene.columns[current.rank+(forward ? 1 : -1)]?.nodes ?? []
    const candidates = linked.length ? linked : adjacent.filter(node => node.topic.projectId === current.topic.projectId)
    const closest = candidates.reduce<MindNode | undefined>((best, node) =>
      !best || Math.abs(node.y-current.y) < Math.abs(best.y-current.y) ? node : best, undefined)
    return closest?.topic.key ?? (!forward && parent?.width ? parent.topic.key : undefined)
  }

  const candidates = current.width === 0 ? current.children
    : scene.layout === 'map' && current.rank >= 0
      ? scene.columns[current.rank].nodes.map(node => node.topic.key)
      : current.rank < 0 && scene.headings.length > 1
        ? scene.headings.map(node => node.topic.key)
        : parent?.children ?? current.children
  const group = scene.foldedTasks ? [...new Set(candidates.map(shown))] : candidates
  if (direction === 'Home') return group[0]
  if (direction === 'End') return group.at(-1)
  const ordinal = group.indexOf(key)
  if (ordinal < 0) return direction === 'ArrowUp' ? group.at(-1) : group[0]
  return group[ordinal+(direction === 'ArrowUp' ? -1 : 1)] ??
    (scene.layout === 'map' && direction === 'ArrowUp' ? parent?.topic.key : undefined)
}
