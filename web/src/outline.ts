import { firstAtOrAfter } from './layout.ts'
import type { Box, Point } from './layout.ts'
import { getIndexChangedTasks } from './model.ts'
import type { Project, Task, TaskIndex } from './model.ts'
import { cardMarkersHeight, cardPreviewHeight, cardTitleHeight, defaultCardHeight, defaultCardWidth, hasCardMarkers, hasCardPreview } from './cardWidths.ts'
import type { CardSize, MindAlign, MindLayout } from './preferences.ts'
import type { FlexTreeInput } from './flextree.ts'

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
}
export interface Outline {
  root: string
  topics: Map<string, Topic>
  filtered: boolean
  projectTasks?: Task[]
  structureRev?: number
  geometryRev?: number
  contentRev?: number
}
export interface OutlineOptions {
  projectId?: number
  branch?: number | null
}
export type TopicAction = 'child' | 'before' | 'after' | 'outdent' | 'indent' | 'up' | 'down'

interface OutlineCacheMeta {
  projects: readonly Project[]
  projectId?: number
  branch?: number | null
  structureRev?: number
  geometryRev?: number
  contentRev?: number
  tasksRef?: readonly Task[]
  projectTaskIndices?: Map<number, number>
}

const outlineMeta = new WeakMap<Outline, OutlineCacheMeta>()

function sameProjectRefs(a: readonly Project[], b: readonly Project[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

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
  const projectTopics = new Map<number, Topic>()
  for (const project of projects) {
    const key = projectKey(project.id)
    const pTopic: Topic = { key, title: project.name, projectId: project.id, project, parentKey: home.key, children: [], context: false }
    topics.set(key, pTopic)
    projectTopics.set(project.id, pTopic)
    home.children.push(key)
  }
  const taskTopics = new Array<Topic>()
  const taskByKey = new Map<number, Topic>()
  for (const task of tasks) {
    const owner = projectTopics.get(task.projectId)
    if (!owner) continue
    const key = topicKey(task.id)
    const tTopic: Topic = { key, title: task.title, task, project: owner.project, projectId: task.projectId, children: [], context: false }
    topics.set(key, tTopic)
    taskByKey.set(task.id, tTopic)
    taskTopics.push(tTopic)
  }
  const childLists = new Map<Topic, Topic[]>()
  for (const topic of taskTopics) {
    const task = topic.task!
    const parent = task.parentId ? taskByKey.get(task.parentId) : undefined
    const owner = parent?.projectId === task.projectId ? parent : projectTopics.get(task.projectId)!
    topic.parentKey = owner.key
    let list = childLists.get(owner)
    if (!list) childLists.set(owner, list = [])
    list.push(topic)
  }
  for (const [owner, list] of childLists) {
    if (list.length > 1) {
      list.sort((a, b) => a.task!.position - b.task!.position || a.task!.id - b.task!.id)
    }
    const keys = new Array<string>(list.length)
    for (let i = 0; i < list.length; i++) keys[i] = list[i].key
    owner.children = keys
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

export function scopedOutline(
  projects: Project[],
  tasks: Task[],
  options: OutlineOptions,
  previous?: Outline,
  index?: TaskIndex,
): Outline {
  // Fast incremental reuse when caller supplies an incrementally maintained TaskIndex.
  if (index && previous && !previous.filtered && !previous.topics.has(draftKey)) {
    const meta = outlineMeta.get(previous)
    if (meta && meta.projectId === options.projectId && meta.branch === options.branch &&
        meta.structureRev !== undefined && meta.structureRev === index.structureRev &&
        sameProjectRefs(meta.projects, projects)) {
      if (meta.tasksRef === tasks) return previous
      const delta = getIndexChangedTasks(index)
      if (delta && delta.removed.length === 0) {
        let updated = false
        let updatedInProject: Task[] | undefined
        for (const task of delta.changed) {
          const tTopic = previous.topics.get(topicKey(task.id))
          if (!tTopic || tTopic.task === task) continue
          tTopic.task = task
          tTopic.title = task.title
          updated = true
          if (previous.projectTasks) (updatedInProject ??= []).push(task)
        }
        if (!updated) {
          meta.tasksRef = tasks
          meta.geometryRev = index.geometryRev
          meta.contentRev = index.contentRev
          return previous
        }
        let nextProjectTasks = previous.projectTasks
        if (previous.projectTasks && updatedInProject) {
          let indices = meta.projectTaskIndices
          if (!indices) {
            indices = new Map<number, number>()
            for (let i = 0; i < previous.projectTasks.length; i++) indices.set(previous.projectTasks[i].id, i)
            meta.projectTaskIndices = indices
          }
          nextProjectTasks = previous.projectTasks.slice()
          for (const task of updatedInProject) {
            const idx = indices.get(task.id)
            if (idx !== undefined) nextProjectTasks[idx] = task
          }
        }
        const nextOutline: Outline = {
          root: previous.root,
          topics: previous.topics,
          filtered: false,
          ...(nextProjectTasks ? { projectTasks: nextProjectTasks } : {}),
          structureRev: index.structureRev,
          geometryRev: index.geometryRev,
          contentRev: index.contentRev,
        }
        outlineMeta.set(nextOutline, {
          projects,
          projectId: options.projectId,
          branch: options.branch,
          structureRev: index.structureRev,
          geometryRev: index.geometryRev,
          contentRev: index.contentRev,
          tasksRef: tasks,
          projectTaskIndices: meta.projectTaskIndices,
        })
        return nextOutline
      }
    }
  }

  const branch = options.branch ? (index ? index.tasks.get(options.branch) : tasks.find(task => task.id === options.branch)) : undefined
  const projectId = branch?.projectId ?? options.projectId
  const project = projectId && projects.find(project => project.id === projectId)
  if (!project) {
    const result = outline(projects, tasks, options)
    if (index) {
      result.structureRev = index.structureRev
      result.geometryRev = index.geometryRev
      result.contentRev = index.contentRev
      outlineMeta.set(result, {
        projects, projectId: options.projectId, branch: options.branch,
        structureRev: index.structureRev, geometryRev: index.geometryRev, contentRev: index.contentRev, tasksRef: tasks,
      })
    }
    return result
  }
  const scoped = tasks.filter(task => task.projectId === projectId)
  const key = projectKey(project.id)
  const earlier = previous?.projectTasks
  // Workspace deltas preserve the objects of untouched tasks, in their snapshot order.
  if (earlier?.length === scoped.length && previous?.root === (branch ? topicKey(branch.id) : key) &&
      previous.topics.get(key)?.project === project && scoped.every((task, i) => task === earlier[i])) return previous
  const result: Outline = { ...outline([project], scoped, options), projectTasks: scoped }
  if (index) {
    result.structureRev = index.structureRev
    result.geometryRev = index.geometryRev
    result.contentRev = index.contentRev
    outlineMeta.set(result, {
      projects, projectId: options.projectId, branch: options.branch,
      structureRev: index.structureRev, geometryRev: index.geometryRev, contentRev: index.contentRev, tasksRef: tasks,
    })
  }
  return result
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

export interface TaskRollup {
  done: number
  total: number
  blocked: number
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
  side?: 'left' | 'right' | 'center' | 'down'
  done?: boolean
  rollup?: TaskRollup
  progress?: { done: number; count: number }
  completed?: { count: number; first: string; dropAfter: string }
}

interface MindColumn {
  rank: number
  left: number
  right: number
  nodes: MindNode[]
}

export type FlowLayout = 'mind'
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

function computeOutlineStatus(
  graph: Outline,
  index?: TaskIndex,
  completed?: Readonly<{ has(id: number): boolean }>,
) {
  const rootTopic = graph.topics.get(graph.root)!
  const totals = new Map<number, { done: number; count: number }>()
  const done = (task?: Task) => Boolean(task && (completed?.has(task.id) ?? task.status === 'done'))
  for (const { task, context } of graph.topics.values()) {
    if (!task || context) continue
    let stats = totals.get(task.projectId)
    if (!stats) totals.set(task.projectId, stats = { done: 0, count: 0 })
    stats.count++
    if (done(task)) stats.done++
  }
  const rollups = new Map<string, TaskRollup>()
  const order: Topic[] = []
  const walk = [rootTopic]
  while (walk.length) {
    const topic = walk.pop()!
    order.push(topic)
    for (const childKey of topic.children) {
      const child = graph.topics.get(childKey)
      if (child) walk.push(child)
    }
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const topic = order[i]
    if (!topic.task || !topic.children.length) continue
    let doneCount = 0, totalCount = 0, blockedCount = 0
    for (const childKey of topic.children) {
      const child = graph.topics.get(childKey)
      const childTask = child?.task
      if (childTask && !child.context) {
        const childDone = done(childTask)
        totalCount++
        if (childDone) doneCount++
        else if (index?.pending.has(childTask.id)) blockedCount++
      }
      const sub = rollups.get(childKey)
      if (sub) {
        doneCount += sub.done
        totalCount += sub.total
        blockedCount += sub.blocked
      }
    }
    if (totalCount > 0) rollups.set(topic.key, { done: doneCount, total: totalCount, blocked: blockedCount })
  }
  return { totals, rollups, done }
}

export function refreshOutlineStatus(
  scene: MindScene,
  graph: Outline,
  options: { index?: TaskIndex; completed?: ReadonlySet<number> } = {},
): MindScene {
  const completed = options.completed ?? options.index?.completed
  const { totals, rollups, done } = computeOutlineStatus(graph, options.index, completed)
  let changed = false
  for (const heading of scene.headings) {
    const next = totals.get(heading.topic.projectId) ?? { done: 0, count: 0 }
    if (heading.progress?.done !== next.done || heading.progress?.count !== next.count) {
      heading.progress = next
      changed = true
    }
  }
  for (const node of scene.nodes.values()) {
    if (node.rank < 0) continue
    const topic = graph.topics.get(node.topic.key) ?? node.topic
    node.topic = topic
    const nextDone = done(topic.task)
    const nextRollup = rollups.get(topic.key)
    if (node.done !== nextDone) {
      node.done = nextDone
      changed = true
    }
    if (node.rollup?.done !== nextRollup?.done || node.rollup?.total !== nextRollup?.total || node.rollup?.blocked !== nextRollup?.blocked) {
      node.rollup = nextRollup
      changed = true
    }
  }
  return changed ? { ...scene } : scene
}

export function layoutOutline(graph: Outline, collapsed: ReadonlySet<string>, options: {
  viewport?: number
  spacing?: OutlineSpacing
  layout?: FlowLayout
  mindAlign?: MindAlign
  mindLayout?: MindLayout
  flextree?: (roots: readonly FlexTreeInput[], rowGap: number, startY: number) => Map<string, number>
  extraLayout?: (scene: MindScene, mode: Exclude<MindLayout, 'right'>) => MindScene
  index?: TaskIndex
  completed?: ReadonlySet<number>
  cardSize?: CardSize
  cardWidth?: number | null
  cardHeight?: number | null
  cardFontSize?: number
  hideProjectHeading?: boolean
} = {}): MindScene {
  const { viewport = 1280, layout = 'mind', index, cardSize = 'compact', hideProjectHeading = false } = options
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
  const { totals, rollups, done } = computeOutlineStatus(graph, index, completed)

  const lanes = rootProjects.map((key, laneIndex) => {
    const anchor = graph.topics.get(key)!
    const progress = totals.get(anchor.projectId) ?? { done: 0, count: 0 }
    const anchorChildren = childrenOf(anchor)
    const omitHeading = hideProjectHeading && rootProjects.length === 1 && !anchor.task && progress.count > 0 && anchorChildren.length > 0
    const heading = anchor.task || omitHeading ? undefined : {
      topic: anchor, layer: graph.root === workspaceKey ? 2 : 1, parentKey: anchor.parentKey,
      step: laneIndex + 1, siblings: rootProjects.length, children: anchorChildren,
      x: margin, y: 0, width: 260, height: headingHeight, rank: -1, row: 0,
      progress,
    }
    const children = anchor.task ? [key] : anchorChildren
    const stack = children.map((key, i) => ({ key, depth: 0, step: i+1, siblings: children.length })).reverse()
    const byRank = new Map<number, MindNode[]>()
    while (stack.length) {
      const { key, depth, step, siblings } = stack.pop()!
      const topic = graph.topics.get(key)!
      const children = childrenOf(topic)
      for (let i = children.length-1; i >= 0; i--) {
        stack.push({ key: children[i], depth: depth+1, step: i+1, siblings: children.length })
      }
      const rank = depth
      const baseHeight = cardHeight + (hasCardPreview(topic.task) ? cardPreviewHeight : 0) +
        (hasCardMarkers(topic.task) ? cardMarkersHeight : 0)
      const rollup = rollups.get(key)
      const node = { topic, done: done(topic.task), rollup, layer: depth+(heading?.layer ?? 0)+1, step, siblings, children,
        parentKey: key === graph.root ? undefined : topic.parentKey,
        x: 0, y: 0, width: cardWidth, height: cardTitleHeight(topic.title, cardWidth, baseHeight, options.cardFontSize, 3), rank, row: 0 }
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
  const useExtraLayout = layout === 'mind' && Boolean(options.mindLayout && options.mindLayout !== 'right' && options.extraLayout)
  let y = 83
  for (const lane of lanes) {
    if (lane.heading) {
      lane.heading.y = y
      headings.push(lane.heading)
      nodes.set(lane.heading.topic.key, lane.heading)
      y += headingHeight+7
    }
    if (useExtraLayout) {
      for (const items of lane.byRank.values()) {
        for (const node of items) nodes.set(node.topic.key, node)
      }
      y += 16
      continue
    }
    const groups = [...lane.byRank].sort(([a], [b]) => a-b)
    if (options.mindAlign === 'compact' && options.flextree && groups.length) {
      const laneNodes = new Map<string, MindNode>()
      for (const [, items] of groups) for (const node of items) laneNodes.set(node.topic.key, node)
      const order: MindNode[] = []
      const stack: MindNode[] = []
      const roots = groups[0][1]
      for (let i = roots.length - 1; i >= 0; i--) stack.push(roots[i])
      while (stack.length) {
        const cur = stack.pop()!
        order.push(cur)
        const kids = cur.children
        for (let i = 0; i < kids.length; i++) {
          const child = laneNodes.get(kids[i])
          if (child) stack.push(child)
        }
      }
      const built = new Map<string, FlexTreeInput>()
      for (let i = order.length - 1; i >= 0; i--) {
        const node = order[i]
        const children: FlexTreeInput[] = []
        for (let j = 0; j < node.children.length; j++) {
          const childInput = built.get(node.children[j])
          if (childInput) children.push(childInput)
        }
        built.set(node.topic.key, { key: node.topic.key, height: node.height, children })
      }
      const placed = options.flextree(roots.map(r => built.get(r.topic.key)!), rowGap, y)
      let laneBottom = y
      for (const [rank, items] of groups) {
        const colIndex = columnByRank.get(rank)!, col = columns[colIndex]
        for (const node of items) {
          node.x = col.left; node.rank = colIndex
          node.y = placed.get(node.topic.key) ?? y
          laneBottom = Math.max(laneBottom, node.y + node.height + rowGap)
          col.nodes.push(node); nodes.set(node.topic.key, node)
        }
        col.nodes.sort((a, b) => a.y - b.y)
      }
      y = laneBottom
    } else {
      const span = new Map<string, number>()
      // Reserve each subtree's pixel height so tall parents don't stretch gaps between short children.
      for (let i = groups.length-1; i >= 0; i--) {
        for (const node of groups[i][1]) {
          let total = 0
          for (const child of node.children) total += (total ? rowGap : 0) + span.get(child)!
          span.set(node.topic.key, Math.max(node.height, total))
        }
      }
      const nextY = new Map<string, number>()
      let laneBottom = y
      for (const [rank, items] of groups) {
        const colIndex = columnByRank.get(rank)!, col = columns[colIndex]
        for (const node of items) {
          node.x = col.left; node.rank = colIndex
          const key = node.parentKey ?? '', parent = nodes.get(key)
          node.y = nextY.get(key) ?? (parent && parent.rank >= 0 ? parent.y : y)
          const bottom = node.y + span.get(node.topic.key)! + rowGap
          nextY.set(key, bottom); laneBottom = Math.max(laneBottom, bottom)
          col.nodes.push(node); nodes.set(node.topic.key, node)
        }
      }
      y = laneBottom
    }
    y += 16
  }

  const rootChildren = rootTopic.task || hideProjectHeading
    ? (useExtraLayout ? lanes.flatMap(l => l.byRank.get(0) ?? []).map(node => node.topic.key) : columns[0]?.nodes.map(node => node.topic.key) ?? [])
    : rootProjects
  const root: MindNode = nodes.get(graph.root) ?? {
    topic: rootTopic, layer: 1, step: 1, siblings: 1,
    children: rootChildren,
    x: margin, y: 66, width: 0, height: 0, rank: -1, row: 0,
  }
  nodes.set(root.topic.key, root)
  const incoming = new Map<string, FlowLink[]>(), outgoing = new Map<string, FlowLink[]>(), links: FlowLink[] = []
  if (!useExtraLayout) {
    const pushLink = (map: Map<string, FlowLink[]>, key: string, link: FlowLink) => { const b = map.get(key); b ? b.push(link) : map.set(key, [link]) }
    function addLink(from: MindNode, to: MindNode, style: LineStyle) {
      const link = { from, to, style, points: routeLink(from, to, to.rank-from.rank, gap, columns[from.rank].right) }
      pushLink(incoming, to.topic.key, link); pushLink(outgoing, from.topic.key, link); links.push(link)
    }
    for (const to of nodes.values()) {
      if (to.rank < 0) continue
      const from = nodes.get(to.parentKey ?? '')
      if (from && from.rank >= 0) addLink(from, to, 'hierarchy')
    }
  }

  const scene: MindScene = { root, nodes, columns, headings, links, incoming, outgoing, layout, cardWidth, margin, gap,
    width: Math.max(260+2*margin, (columns.at(-1)?.right ?? 0)+margin),
    height: y+12 }
  return options.mindLayout && options.mindLayout !== 'right' && options.extraLayout
    ? options.extraLayout(scene, options.mindLayout) : scene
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
