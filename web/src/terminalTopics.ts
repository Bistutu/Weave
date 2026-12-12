import type { CanvasPosition } from './canvasPositions.ts'
import { firstAtOrAfter } from './layout.ts'
import { cardMarkersHeight, cardTitleHeight, hasCardMarkers } from './cardWidths.ts'
import type { TaskIndex } from './model.ts'
import type { MindNode, MindScene, Outline, Topic } from './outline.ts'
import { projectKey, topicsInScope, workspaceKey } from './outline.ts'
import { terminalGridForViewport } from './terminalGrid.ts'
import type { TerminalGrid } from './terminalGrid.ts'

export { terminalGridForViewport } from './terminalGrid.ts'

export function terminalsByProject(graph: Outline, matches?: ReadonlySet<number>): Map<string, Topic[]> {
  const groups = new Map<string, Topic[]>()
  const labels = new Map<string, NonNullable<Topic['origin']>>()
  for (const topic of topicsInScope(graph)) {
    if (!topic.task || topic.children.length || matches && !matches.has(topic.task.id)) continue
    const group = projectKey(topic.projectId)
    const origin = parentPath(graph, topic.parentKey, labels)
    const leaf = { ...topic, parentKey: group, origin }
    const cards = groups.get(group)
    if (cards) cards.push(leaf)
    else groups.set(group, [leaf])
  }
  return groups
}

function parentPath(graph: Outline, key: string | undefined, labels: Map<string, NonNullable<Topic['origin']>>) {
  if (!key) return
  const existing = labels.get(key)
  if (existing) return existing
  let parent = graph.topics.get(key)
  if (!parent?.task) return
  const title = parent.title
  const parts: string[] = []
  while (parent?.task && parts.length < 4) {
    parts.push(parent.title)
    parent = graph.topics.get(parent.parentKey ?? '')
  }
  if (parent?.task) parts.push('…')
  const origin = { parent: title, path: parts.reverse().join(' › ') }
  labels.set(key, origin)
  return origin
}

export function layoutTerminals(graph: Outline, viewport: number | TerminalGrid, matches?: ReadonlySet<number>, index?: TaskIndex, cardFontSize?: number): MindScene {
  const groups = terminalsByProject(graph, matches)
  const originalRoot = graph.topics.get(graph.root)!
  const scoped = originalRoot.projectId !== 0
  const rootKey = scoped ? projectKey(originalRoot.projectId) : workspaceKey
  const { margin, gap, width, maximum } = typeof viewport === 'number' ? terminalGridForViewport(viewport) : viewport
  let count = 0
  for (const cards of groups.values()) count = Math.min(maximum, Math.max(count, cards.length))
  const columns: MindScene['columns'] = Array.from({ length: count }, (_, rank) => {
    const left = margin + rank * (width + gap)
    return { rank, left, right: left + width, nodes: [] }
  })
  const nodes = new Map<string, MindNode>()
  const headings: MindNode[] = []
  let y = 83
  for (const [key, cards] of groups) {
    const anchor = graph.topics.get(key)!
    const children = cards.map(card => card.key)
    const heading: MindNode = {
      topic: anchor, children, x: margin, y, width: width + 50, height: 29,
      rank: -1, row: 0, step: headings.length + 1, siblings: groups.size, layer: scoped ? 1 : 2,
      progress: { count: cards.length, done: cards.filter(({ task }) =>
        task && (index?.completed.has(task.id) ?? task.status === 'done')).length },
    }
    nodes.set(key, heading)
    headings.push(heading)
    y += 38
    let rowHeight = 0
    cards.forEach((topic, i) => {
      const rank = i % count
      const row = Math.floor(i / count)
      if (rank === 0 && i) {
        y += rowHeight + 12
        rowHeight = 0
      }
      const fontSize = cardFontSize ?? 14
      const minimum = (topic.origin ? 66 : 48) + fontSize + (hasCardMarkers(topic.task) ? cardMarkersHeight : 0)
      const height = cardTitleHeight(topic.title, width, minimum, fontSize)
      rowHeight = Math.max(rowHeight, height)
      const node: MindNode = {
        topic, rank, row, width, height, x: columns[rank].left, y, children: [],
        parentKey: key, layer: scoped ? 2 : 3, step: i + 1, siblings: cards.length,
      }
      nodes.set(topic.key, node)
      columns[rank].nodes.push(node)
    })
    y += rowHeight + 30
  }
  const root = nodes.get(rootKey) ?? {
    topic: graph.topics.get(rootKey)!, children: headings.map(heading => heading.topic.key), x: margin,
    y: 66, width: 0, height: 0, rank: -1, row: 0, step: 1, siblings: 1, layer: 1,
  }
  nodes.set(rootKey, root)
  return {
    root, nodes, headings, columns, links: [], incoming: new Map(), outgoing: new Map(),
    layout: 'leaves', margin, gap, width: (columns.at(-1)?.right ?? width + margin) + margin, height: y + 12,
  }
}

export function moveInTerminals(scene: MindScene, key: string, direction: string): string | undefined {
  const current = scene.nodes.get(key)
  if (!current) return
  const group = current.parentKey ? scene.nodes.get(current.parentKey)?.children : current.children
  if (direction === 'Home') return group?.[0]
  if (direction === 'End') return group?.at(-1)
  if (current.rank < 0) return direction === 'ArrowUp' ? group?.at(-1) : group?.[0]
  if (direction === 'ArrowUp' || direction === 'ArrowDown') {
    const rows = scene.columns[0].nodes
    const position = firstAtOrAfter(rows, current.y, node => node.y)
    const edge = rows[position + (direction === 'ArrowUp' ? -1 : 1)]
    if (!edge) return
    const siblings = scene.nodes.get(edge.parentKey!)!.children
    return siblings[Math.min(edge.step + current.rank, siblings.length) - 1]
  }
  const offset = direction === 'ArrowLeft' ? -1 : 1
  const nodes = scene.columns[current.rank + offset]?.nodes ?? []
  const position = firstAtOrAfter(nodes, current.y, node => node.y)
  if (nodes[position]?.y === current.y) return nodes[position].topic.key
}

export function syncLeavesPosition(
  layout: string, previous: string, root: string, wasFiltered: boolean, isFiltered: boolean, diagramKey: string,
  saved: { key: string; position: CanvasPosition } | undefined,
  camera: { capturePosition: () => CanvasPosition | undefined; restorePosition: (p: CanvasPosition) => void },
) {
  if (layout === 'leaves') {
    const position = wasFiltered && camera.capturePosition()
    return position ? { key: previous + ':' + root, position } : undefined
  }
  if (previous === 'leaves' && isFiltered && saved?.key === diagramKey) camera.restorePosition(saved.position)
  return saved
}

export async function syncLeavesRoute(
  cur: readonly [number | null, number | null, number | undefined, string],
  prev: readonly [number | null, number | null, number | undefined, string],
  rememberedPos: boolean, isFiltered: boolean, diagramKey: string,
  saved: { key: string; position: CanvasPosition } | undefined,
  clearSaved: () => void,
  alreadyRevealing: boolean,
  sweepRoute: (reveal: boolean) => void,
  camera: { setZoom: (v: number) => Promise<unknown>; reveal: (key: string, sel?: string, center?: boolean) => Promise<unknown> },
  layout: () => string, active: () => string,
) {
  const enter = cur[3] === 'leaves' && prev[3] !== 'leaves', leave = cur[3] !== 'leaves' && prev[3] === 'leaves'
  const remembered = (enter || leave) && (rememberedPos || leave && isFiltered && saved?.key === diagramKey)
  if (leave) clearSaved()
  sweepRoute(!remembered && !alreadyRevealing)
  if (enter && !remembered) {
    await camera.setZoom(1)
    if (layout() === cur[3]) await camera.reveal(active(), undefined, true)
  }
}
