import type { Point } from './layout.ts'
import { rowGap } from './outline.ts'
import type { FlowLink, LineStyle, MindNode, MindScene } from './outline.ts'
import type { MindLayout } from './preferences.ts'

export type ExtraMindLayout = Exclude<MindLayout, 'right'>

const orgHorizontalGap = 24
const orgVerticalGap = 44
const headingBottomGap = 14
const laneGap = 28

function pushLink(map: Map<string, FlowLink[]>, key: string, link: FlowLink) {
  const bucket = map.get(key)
  if (bucket) bucket.push(link)
  else map.set(key, [link])
}

function collectTaskNodes(scene: MindScene): MindNode[] {
  const list: MindNode[] = []
  for (const node of scene.nodes.values()) {
    if (node.rank >= 0 && node.width > 0) list.push(node)
  }
  return list
}

function laneGroups(scene: MindScene): { heading?: MindNode; roots: MindNode[] }[] {
  const all = collectTaskNodes(scene)
  const taskSet = new Set(all.map(n => n.topic.key))
  if (scene.headings.length) {
    return scene.headings.map(heading => ({
      heading,
      roots: heading.children
        .map(key => scene.nodes.get(key))
        .filter((n): n is MindNode => Boolean(n && taskSet.has(n.topic.key))),
    }))
  }
  const roots = all.filter(node => !node.parentKey || !taskSet.has(node.parentKey))
  return roots.length ? [{ roots }] : []
}

function routeHorizontalLink(from: MindNode, to: MindNode, gap: number): Point[] {
  const leftToRight = to.x >= from.x
  const start: Point = {
    x: leftToRight ? from.x + from.width + 2 : from.x - 2,
    y: from.y + from.height / 2,
  }
  const end: Point = {
    x: leftToRight ? to.x - 2 : to.x + to.width + 2,
    y: to.y + to.height / 2,
  }
  if (Math.abs(start.y - end.y) < 0.1) return [start, end]
  const offset = gap * 0.36
  const midX = leftToRight
    ? Math.min(end.x - 5, Math.max((start.x + end.x) / 2, from.x + from.width + offset))
    : Math.max(end.x + 5, Math.min((start.x + end.x) / 2, from.x - offset))
  return [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end]
}

function routeOrgLink(from: MindNode, to: MindNode): Point[] {
  const start: Point = { x: from.x + from.width / 2, y: from.y + from.height + 2 }
  const end: Point = { x: to.x + to.width / 2, y: to.y - 2 }
  if (Math.abs(start.x - end.x) < 0.5) return [start, end]
  const midY = start.y + (end.y - start.y) / 2
  return [start, { x: start.x, y: midY }, { x: end.x, y: midY }, end]
}

function rebuildColumnsByX(placedNodes: MindNode[]): MindScene['columns'] {
  const byX = new Map<number, MindNode[]>()
  for (const node of placedNodes) {
    const key = Math.round(node.x)
    const bucket = byX.get(key)
    if (bucket) bucket.push(node)
    else byX.set(key, [node])
  }
  const xs = [...byX.keys()].sort((a, b) => a - b)
  return xs.map((left, colIndex) => {
    const nodes = byX.get(left)!
    nodes.sort((a, b) => a.y - b.y)
    let right = left
    for (const node of nodes) {
      node.rank = colIndex
      if (node.x + node.width > right) right = node.x + node.width
    }
    return { rank: colIndex, left, right, nodes }
  })
}

function layoutTwoSided(scene: MindScene): MindScene {
  const cardWidth = scene.cardWidth ?? 204
  const stepX = cardWidth + scene.gap
  const lanes = laneGroups(scene)
  const placed: MindNode[] = []
  const relCols = new Map<string, number>()

  const subtreeSpan = new Map<string, number>()
  function computeSpan(node: MindNode): number {
    const cached = subtreeSpan.get(node.topic.key)
    if (cached !== undefined) return cached
    let childrenTotal = 0
    for (const childKey of node.children) {
      const child = scene.nodes.get(childKey)
      if (!child || child.rank < 0) continue
      childrenTotal += (childrenTotal ? rowGap : 0) + computeSpan(child)
    }
    const span = Math.max(node.height, childrenTotal)
    subtreeSpan.set(node.topic.key, span)
    return span
  }

  function placeSubtree(node: MindNode, relCol: number, dir: 1 | -1, topY: number) {
    const span = computeSpan(node)
    relCols.set(node.topic.key, relCol)
    node.side = dir === 1 ? 'right' : 'left'
    const childNodes = node.children
      .map(key => scene.nodes.get(key))
      .filter((c): c is MindNode => Boolean(c && c.rank >= 0))
    if (!childNodes.length) {
      node.y = Math.round(topY + (span - node.height) / 2)
      placed.push(node)
      return
    }
    let childrenTotal = 0
    for (const child of childNodes) childrenTotal += (childrenTotal ? rowGap : 0) + computeSpan(child)
    let cursor = topY + Math.max(0, (span - childrenTotal) / 2)
    for (const child of childNodes) {
      placeSubtree(child, relCol + dir, dir, cursor)
      cursor += computeSpan(child) + rowGap
    }
    const first = childNodes[0]
    const last = childNodes[childNodes.length - 1]
    const mid = (first.y + last.y + last.height) / 2
    node.y = Math.round(mid - node.height / 2)
    placed.push(node)
  }

  function placeSideGroup(roots: MindNode[], relCol: number, dir: 1 | -1, topY: number): number {
    let cursor = topY
    for (const root of roots) {
      placeSubtree(root, relCol, dir, cursor)
      cursor += computeSpan(root) + rowGap
    }
    return roots.length ? cursor - rowGap : topY
  }

  let cursorY = 83
  for (const lane of lanes) {
    if (lane.heading) {
      lane.heading.y = cursorY
      lane.heading.x = scene.margin
      cursorY += lane.heading.height + headingBottomGap
    }
    if (!lane.roots.length) {
      cursorY += laneGap
      continue
    }

    if (lane.roots.length === 1) {
      const center = lane.roots[0]
      const children = center.children
        .map(key => scene.nodes.get(key))
        .filter((c): c is MindNode => Boolean(c && c.rank >= 0))
      const rightList: MindNode[] = []
      const leftList: MindNode[] = []
      let rightWeight = 0
      let leftWeight = 0
      for (const child of children) {
        const w = computeSpan(child)
        if (rightWeight <= leftWeight) {
          rightList.push(child)
          rightWeight += w + rowGap
        } else {
          leftList.push(child)
          leftWeight += w + rowGap
        }
      }
      const rightSpan = rightList.length ? rightWeight - rowGap : 0
      const leftSpan = leftList.length ? leftWeight - rowGap : 0
      const maxSpan = Math.max(center.height, rightSpan, leftSpan)
      const rightStart = cursorY + Math.max(0, (maxSpan - rightSpan) / 2)
      const leftStart = cursorY + Math.max(0, (maxSpan - leftSpan) / 2)
      placeSideGroup(rightList, 1, 1, rightStart)
      placeSideGroup(leftList, -1, -1, leftStart)
      relCols.set(center.topic.key, 0)
      center.side = 'center'
      center.y = Math.round(cursorY + (maxSpan - center.height) / 2)
      placed.push(center)
      cursorY += maxSpan + laneGap
    } else {
      const rightRoots: MindNode[] = []
      const leftRoots: MindNode[] = []
      let rightWeight = 0
      let leftWeight = 0
      for (const root of lane.roots) {
        const w = computeSpan(root)
        if (rightWeight <= leftWeight) {
          rightRoots.push(root)
          rightWeight += w + rowGap
        } else {
          leftRoots.push(root)
          leftWeight += w + rowGap
        }
      }
      const rightSpan = rightRoots.length ? rightWeight - rowGap : 0
      const leftSpan = leftRoots.length ? leftWeight - rowGap : 0
      const maxSpan = Math.max(rightSpan, leftSpan)
      placeSideGroup(rightRoots, 1, 1, cursorY + Math.max(0, (maxSpan - rightSpan) / 2))
      placeSideGroup(leftRoots, -1, -1, cursorY + Math.max(0, (maxSpan - leftSpan) / 2))
      cursorY += maxSpan + laneGap
    }
  }

  let minCol = 0
  for (const col of relCols.values()) if (col < minCol) minCol = col
  for (const node of placed) {
    const col = relCols.get(node.topic.key) ?? 0
    node.x = scene.margin + (col - minCol) * stepX
  }

  const columns = rebuildColumnsByX(placed)
  const incoming = new Map<string, FlowLink[]>()
  const outgoing = new Map<string, FlowLink[]>()
  const links: FlowLink[] = []
  for (const to of placed) {
    const from = scene.nodes.get(to.parentKey ?? '')
    if (!from || from.rank < 0) continue
    const link: FlowLink = { from, to, style: 'hierarchy' as LineStyle, points: routeHorizontalLink(from, to, scene.gap) }
    pushLink(incoming, to.topic.key, link)
    pushLink(outgoing, from.topic.key, link)
    links.push(link)
  }

  const maxRight = columns.at(-1)?.right ?? 260 + scene.margin
  return {
    ...scene,
    columns,
    links,
    incoming,
    outgoing,
    width: Math.max(260 + 2 * scene.margin, maxRight + scene.margin),
    height: Math.max(cursorY + 12, scene.height),
  }
}

function layoutOrgChart(scene: MindScene): MindScene {
  const lanes = laneGroups(scene)
  const placed: MindNode[] = []
  const subtreeWidth = new Map<string, number>()

  function computeWidth(node: MindNode): number {
    const cached = subtreeWidth.get(node.topic.key)
    if (cached !== undefined) return cached
    let total = 0
    for (const childKey of node.children) {
      const child = scene.nodes.get(childKey)
      if (!child || child.rank < 0) continue
      total += (total ? orgHorizontalGap : 0) + computeWidth(child)
    }
    const width = Math.max(node.width, total)
    subtreeWidth.set(node.topic.key, width)
    return width
  }

  let cursorY = 83
  let maxRight = 260 + scene.margin

  for (const lane of lanes) {
    if (lane.heading) {
      lane.heading.x = scene.margin
      lane.heading.y = cursorY
      cursorY += lane.heading.height + headingBottomGap
    }
    if (!lane.roots.length) {
      cursorY += laneGap
      continue
    }

    const rowHeight = new Map<number, number>()
    function measureDepths(node: MindNode, depth: number) {
      rowHeight.set(depth, Math.max(rowHeight.get(depth) ?? 0, node.height))
      for (const childKey of node.children) {
        const child = scene.nodes.get(childKey)
        if (child && child.rank >= 0) measureDepths(child, depth + 1)
      }
    }
    for (const root of lane.roots) {
      computeWidth(root)
      measureDepths(root, 0)
    }

    const maxDepth = Math.max(...rowHeight.keys())
    const rowY = new Map<number, number>()
    let yAcc = cursorY
    for (let d = 0; d <= maxDepth; d++) {
      rowY.set(d, yAcc)
      yAcc += (rowHeight.get(d) ?? 0) + orgVerticalGap
    }

    function placeOrg(node: MindNode, depth: number, leftX: number) {
      const span = computeWidth(node)
      node.x = Math.round(leftX + (span - node.width) / 2)
      node.y = rowY.get(depth) ?? cursorY
      node.side = 'down'
      if (node.x + node.width > maxRight) maxRight = node.x + node.width
      placed.push(node)

      const children = node.children
        .map(key => scene.nodes.get(key))
        .filter((c): c is MindNode => Boolean(c && c.rank >= 0))
      if (!children.length) return
      let total = 0
      for (const child of children) total += (total ? orgHorizontalGap : 0) + computeWidth(child)
      let childX = leftX + Math.max(0, (span - total) / 2)
      for (const child of children) {
        placeOrg(child, depth + 1, childX)
        childX += computeWidth(child) + orgHorizontalGap
      }
    }

    let rootX = scene.margin
    for (const root of lane.roots) {
      placeOrg(root, 0, rootX)
      rootX += computeWidth(root) + orgHorizontalGap * 1.5
    }
    cursorY = yAcc - orgVerticalGap + laneGap
  }

  const columns = rebuildColumnsByX(placed)
  const incoming = new Map<string, FlowLink[]>()
  const outgoing = new Map<string, FlowLink[]>()
  const links: FlowLink[] = []
  for (const to of placed) {
    const from = scene.nodes.get(to.parentKey ?? '')
    if (!from || from.rank < 0) continue
    const link: FlowLink = { from, to, style: 'hierarchy' as LineStyle, points: routeOrgLink(from, to) }
    pushLink(incoming, to.topic.key, link)
    pushLink(outgoing, from.topic.key, link)
    links.push(link)
  }

  return {
    ...scene,
    columns,
    links,
    incoming,
    outgoing,
    width: Math.max(260 + 2 * scene.margin, maxRight + scene.margin),
    height: Math.max(cursorY + 24, 240),
  }
}

export function layoutExtraMindScene(scene: MindScene, mode: ExtraMindLayout): MindScene {
  return mode === 'org-chart' ? layoutOrgChart(scene) : layoutTwoSided(scene)
}
