import { routeLink, rowGap } from './outline.ts'
import type { FlowLink, MindNode, MindScene } from './outline.ts'
import { focusedCompletion, groupCompletedNodes } from './completedGroups.ts'
import { tText } from './localeText.ts'

export { completedColumnKey } from './completedGroups.ts'

function summary(first: MindNode, key: string, count: number, scene: MindScene, folded: ReadonlyMap<string, string>): MindNode {
  const siblings = scene.nodes.get(first.parentKey ?? '')?.children
  let dropAfter = first.topic.key
  if (siblings && siblings[first.step - 1] === dropAfter) {
    // Keep the drop in the visible gap if a working sibling separates the completed cards.
    for (let index = first.step; index < siblings.length && folded.get(siblings[index]) === key; index++) {
      dropAfter = siblings[index]
    }
  }
  return {
    ...first, width: Math.min(156, first.width), height: 36,
    topic: {
      key, title: tText('{count} 项已完成', { count }), projectId: first.topic.projectId,
      project: first.topic.project, context: false, children: [],
    },
    children: [], completed: { count, first: first.topic.key, dropAfter },
  }
}

export function foldCompletedColumns(scene: MindScene, folded: ReadonlySet<string>, revealed?: ReadonlySet<string>,
  groups = groupCompletedNodes(scene)): MindScene {
  const focused = focusedCompletion(scene)
  const foldedTasks = new Map<string, string>()
  type Row = { before: number; after: number; offset: number; shown: Map<number, number> }
  const rowsByProject = new Map<number, Map<number, Row>>()
  for (const { key, members, roots } of groups.byKey.values()) {
    if (revealed?.has(key) || !focused && (roots < 2 || !folded.has(key))) continue
    const project = members[0].topic.projectId
    if (!rowsByProject.has(project)) rowsByProject.set(project, new Map())
    for (const node of members) foldedTasks.set(node.topic.key, key)
  }
  if (!foldedTasks.size) return scene

  const nodes = new Map<string, MindNode>()
  const columns = scene.columns.map(column => {
    const result: MindNode[] = []
    for (const node of column.nodes) {
      const groupKey = foldedTasks.get(node.topic.key)
      const shown = !groupKey ? { ...node }
        : nodes.has(groupKey) ? undefined : summary(node, groupKey, groups.byKey.get(groupKey)!.members.length, scene, foldedTasks)
      const rows = rowsByProject.get(node.topic.projectId)
      if (rows) {
        let row = rows.get(node.y)
        if (!row) {
          row = { before: 0, after: 0, offset: 0, shown: new Map() }
          rows.set(node.y, row)
        }
        row.before = Math.max(row.before, node.height)
        if (shown) {
          row.after = Math.max(row.after, shown.height)
          row.shown.set(shown.rank, Math.max(row.shown.get(shown.rank) ?? 0, shown.height))
        }
      }
      if (shown) {
        nodes.set(shown.topic.key, shown)
        result.push(shown)
      }
    }
    return { ...column, nodes: result }
  })

  // Keep surviving parents and children aligned while never shifting a card above a taller surviving node in its column.
  const savedByProject = new Map<number, number>()
  for (const [project, rows] of rowsByProject) {
    let saved = 0, laneBottom = 0, maxFloor = 0
    const floors = new Map<number, number>()
    for (const y of [...rows.keys()].sort((a, b) => a - b)) {
      const row = rows.get(y)!
      laneBottom = Math.max(laneBottom, y + row.before)
      if (row.after > 0) {
        for (const rank of row.shown.keys()) {
          const floor = floors.get(rank)
          if (floor !== undefined) saved = Math.min(saved, y - (floor + rowGap))
        }
        saved = Math.max(0, saved)
        row.offset = saved
        for (const [rank, height] of row.shown) {
          const bottom = y - saved + height
          floors.set(rank, Math.max(floors.get(rank) ?? 0, bottom))
          maxFloor = Math.max(maxFloor, bottom)
        }
      } else {
        row.offset = saved
      }
      saved += row.before - row.after + (row.after === 0 ? rowGap : 0)
    }
    if (maxFloor) saved = Math.max(0, Math.min(saved, laneBottom - maxFloor))
    savedByProject.set(project, saved)
  }
  let saved = 0
  const offsets = new Map<number, number>()
  const headings = scene.headings.map(heading => {
    const project = heading.topic.projectId
    offsets.set(project, saved)
    const moved = { ...heading, y: heading.y - saved }
    saved += savedByProject.get(project) ?? 0
    nodes.set(moved.topic.key, moved)
    return moved
  })
  const nodeOffsets = new Map<string, number>()
  for (const column of columns) {
    for (const node of column.nodes) {
      const { projectId } = node.topic
      const delta = (offsets.get(projectId) ?? 0) + (rowsByProject.get(projectId)?.get(node.y)?.offset ?? 0)
      if (delta) {
        node.y -= delta
        nodeOffsets.set(node.topic.key, delta)
      }
    }
  }
  if (scene.root.topic.task) {
    const project = scene.root.topic.projectId
    saved = savedByProject.get(project) ?? 0
  }
  const root = nodes.get(scene.root.topic.key) ?? scene.root
  nodes.set(root.topic.key, root)

  const links: FlowLink[] = []
  const incoming = new Map<string, FlowLink[]>()
  const outgoing = new Map<string, FlowLink[]>()
  const pairs = new Map<string, Set<string>>()
  function append<K>(map: Map<K, FlowLink[]>, key: K, link: FlowLink) {
    const existing = map.get(key)
    if (existing) existing.push(link)
    else map.set(key, [link])
  }
  for (const link of scene.links) {
    const origFrom = link.from.topic.key
    const origTo = link.to.topic.key
    const fromKey = foldedTasks.get(origFrom) ?? origFrom
    const toKey = foldedTasks.get(origTo) ?? origTo
    const from = nodes.get(fromKey), to = nodes.get(toKey)
    if (!from || !to || from === to) continue
    let targets = pairs.get(fromKey)
    if (targets?.has(toKey)) continue
    if (!targets) pairs.set(fromKey, targets = new Set())
    targets.add(toKey)
    const unchanged = fromKey === origFrom && toKey === origTo && !nodeOffsets.has(fromKey) && !nodeOffsets.has(toKey)
    const moved = unchanged ? link : { ...link, from, to, points: routeLink(from, to, to.rank - from.rank, scene.gap, columns[from.rank].right) }
    links.push(moved)
    append(incoming, toKey, moved)
    append(outgoing, fromKey, moved)
  }
  return { ...scene, height: scene.height - saved, root, nodes, columns, headings, links, incoming, outgoing, foldedTasks }
}
