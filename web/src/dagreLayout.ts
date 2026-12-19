import type { TaskIndex } from './model.ts'
import { topicKey } from './outline.ts'
import type { LineStyle, MindNode, MindScene } from './outline.ts'

interface AcyclicGraph {
  edges: Map<number, number[]>
  reverse: Map<number, number[]>
}

const cachedRanks = new WeakMap<TaskIndex, Map<number, number>>()

/**
 * Stage 1: Break cycles via DFS back-edge reversal so cyclic inputs still produce a valid DAG.
 */
export function breakDependencyCycles(index: TaskIndex): AcyclicGraph {
  const edges = new Map<number, number[]>()
  const reverse = new Map<number, number[]>()
  const state = new Map<number, 1 | 2>() // 1 = active stack, 2 = finished
  const addEdge = (from: number, to: number) => {
    if (from === to) return
    const out = edges.get(from)
    if (out) { if (!out.includes(to)) out.push(to) } else edges.set(from, [to])
    const inc = reverse.get(to)
    if (inc) { if (!inc.includes(from)) inc.push(from) } else reverse.set(to, [from])
  }

  function visit(id: number) {
    state.set(id, 1)
    for (const next of index.dependents.get(id) ?? []) {
      const nextState = state.get(next.id)
      if (nextState === 1) {
        // Back-edge: reverse orientation to keep graph acyclic
        addEdge(next.id, id)
      } else {
        addEdge(id, next.id)
        if (!nextState) visit(next.id)
      }
    }
    state.set(id, 2)
  }

  for (const id of index.tasks.keys()) {
    if (!state.has(id)) visit(id)
  }
  return { edges, reverse }
}

/**
 * Stage 2: Longest-path topological ranking on the acyclic dependency graph.
 */
export function sugiyamaRanks(index: TaskIndex): Map<number, number> {
  const hit = cachedRanks.get(index)
  if (hit) return hit
  const { edges } = breakDependencyCycles(index)
  const indegree = new Map<number, number>()
  for (const targets of edges.values()) {
    for (const to of targets) indegree.set(to, (indegree.get(to) ?? 0) + 1)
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
    const nextRank = (ranks.get(id) ?? 0) + 1
    for (const to of edges.get(id) ?? []) {
      ranks.set(to, Math.max(nextRank, ranks.get(to) ?? 0))
      const left = (indegree.get(to) ?? 1) - 1
      indegree.set(to, left)
      if (left === 0) queue.push(to)
    }
  }
  cachedRanks.set(index, ranks)
  return ranks
}

function countLayerCrossings(
  left: readonly MindNode[],
  right: readonly MindNode[],
  adjacency: ReadonlyMap<string, readonly string[]>,
): number {
  const rightPos = new Map<string, number>()
  right.forEach((node, i) => rightPos.set(node.topic.key, i))
  const targets: number[] = []
  for (const node of left) {
    const connected = adjacency.get(node.topic.key)
    if (!connected?.length) continue
    const indices = connected
      .map(key => rightPos.get(key))
      .filter((pos): pos is number => pos !== undefined)
      .sort((a, b) => a - b)
    for (const pos of indices) targets.push(pos)
  }
  let crossings = 0
  for (let i = 0; i < targets.length; i++) {
    for (let j = i + 1; j < targets.length; j++) {
      if (targets[i] > targets[j]) crossings++
    }
  }
  return crossings
}

function totalCrossings(layers: readonly MindNode[][], forwardAdj: ReadonlyMap<string, readonly string[]>): number {
  let sum = 0
  for (let i = 0; i < layers.length - 1; i++) {
    sum += countLayerCrossings(layers[i], layers[i + 1], forwardAdj)
  }
  return sum
}

/**
 * Stage 3: Multi-pass barycenter crossing reduction (forward & backward sweeps).
 */
export function reduceLayerCrossings(
  layers: MindNode[][],
  forwardAdj: ReadonlyMap<string, readonly string[]>,
  backwardAdj: ReadonlyMap<string, readonly string[]>,
  passes = 4,
): MindNode[][] {
  if (layers.length < 2) return layers.map(layer => layer.slice())
  let current = layers.map(layer => layer.slice())
  let best = current.map(layer => layer.slice())
  let bestCount = totalCrossings(best, forwardAdj)

  const orderByNeighbors = (layer: MindNode[], reference: readonly MindNode[], adj: ReadonlyMap<string, readonly string[]>) => {
    const pos = new Map<string, number>()
    reference.forEach((node, i) => pos.set(node.topic.key, i))
    const scored = layer.map((node, index) => {
      const neighbors = adj.get(node.topic.key) ?? []
      let sum = 0
      let count = 0
      for (const key of neighbors) {
        const p = pos.get(key)
        if (p !== undefined) { sum += p; count++ }
      }
      return { node, weight: count ? sum / count : index, index }
    })
    scored.sort((a, b) => a.weight - b.weight || a.index - b.index)
    return scored.map(item => item.node)
  }

  for (let pass = 0; pass < passes && bestCount > 0; pass++) {
    if (pass % 2 === 0) {
      for (let i = 1; i < current.length; i++) {
        current[i] = orderByNeighbors(current[i], current[i - 1], backwardAdj)
      }
    } else {
      for (let i = current.length - 2; i >= 0; i--) {
        current[i] = orderByNeighbors(current[i], current[i + 1], forwardAdj)
      }
    }
    const count = totalCrossings(current, forwardAdj)
    if (count < bestCount) {
      bestCount = count
      best = current.map(layer => layer.slice())
    }
  }
  return best
}

/**
 * Stage 4: Balanced vertical coordinate assignment aligning connected nodes while eliminating overlaps.
 */
function placeBalanced(
  orderedLayers: MindNode[][],
  forwardAdj: ReadonlyMap<string, readonly string[]>,
  backwardAdj: ReadonlyMap<string, readonly string[]>,
  startY: number,
  rowGap: number,
): number {
  const packLayer = (layer: MindNode[], targets: ReadonlyMap<string, number>, floorY: number) => {
    let cursor = floorY
    for (const node of layer) {
      const desired = targets.get(node.topic.key)
      node.y = desired !== undefined ? Math.max(cursor, desired) : cursor
      cursor = node.y + node.height + rowGap
    }
  }

  const centerTarget = (node: MindNode, adj: ReadonlyMap<string, readonly string[]>, lookup: ReadonlyMap<string, MindNode>) => {
    const keys = adj.get(node.topic.key)
    if (!keys?.length) return undefined
    let sum = 0
    let count = 0
    let minY = Infinity
    let maxY = -Infinity
    for (const key of keys) {
      const other = lookup.get(key)
      if (!other) continue
      const mid = other.y + other.height / 2
      sum += mid
      if (other.y < minY) minY = other.y
      if (other.y + other.height > maxY) maxY = other.y + other.height
      count++
    }
    if (!count) return undefined
    return maxY - minY > 480 ? Math.round(minY) : Math.round(sum / count - node.height / 2)
  }

  const lookup = new Map<string, MindNode>()
  for (const layer of orderedLayers) for (const node of layer) lookup.set(node.topic.key, node)

  // Initial left-to-right pass
  for (let i = 0; i < orderedLayers.length; i++) {
    const targets = new Map<string, number>()
    if (i > 0) {
      for (const node of orderedLayers[i]) {
        const t = centerTarget(node, backwardAdj, lookup)
        if (t !== undefined) targets.set(node.topic.key, t)
      }
    }
    packLayer(orderedLayers[i], targets, startY)
  }

  // Right-to-left centering pass so upstream parents center on their fan-out children
  for (let i = orderedLayers.length - 2; i >= 0; i--) {
    const targets = new Map<string, number>()
    for (const node of orderedLayers[i]) {
      const t = centerTarget(node, forwardAdj, lookup)
      if (t !== undefined) targets.set(node.topic.key, t)
    }
    packLayer(orderedLayers[i], targets, startY)
  }

  // Normalize top to startY and compute lane bottom
  let minY = Infinity
  for (const layer of orderedLayers) for (const node of layer) if (node.y < minY) minY = node.y
  const shift = minY < Infinity ? startY - minY : 0
  let bottom = startY
  for (const layer of orderedLayers) {
    for (const node of layer) {
      node.y = Math.round(node.y + shift)
      bottom = Math.max(bottom, node.y + node.height + rowGap)
    }
  }
  return bottom
}

export const dagreDependencyLayout = {
  ranks: sugiyamaRanks,
  place(
    groups: [number, MindNode[]][],
    columnByRank: ReadonlyMap<number, number>,
    columns: MindScene['columns'],
    nodes: Map<string, MindNode>,
    y: number,
    rowGap: number,
  ) {
    if (!groups.length) return y
    const laneNodes = new Map<string, MindNode>()
    const rankList = groups.map(([rank]) => rank)
    const layers = groups.map(([, items]) => items)
    for (const layer of layers) for (const node of layer) laneNodes.set(node.topic.key, node)

    const forwardAdj = new Map<string, string[]>()
    const backwardAdj = new Map<string, string[]>()
    const pushAdj = (map: Map<string, string[]>, k: string, v: string) => {
      const arr = map.get(k)
      if (arr) arr.push(v)
      else map.set(k, [v])
    }
    for (const node of laneNodes.values()) {
      for (const depId of node.topic.task?.dependsOn ?? []) {
        const depKey = topicKey(depId)
        const source = laneNodes.get(depKey)
        if (!source || source.rank >= node.rank) continue
        pushAdj(forwardAdj, depKey, node.topic.key)
        pushAdj(backwardAdj, node.topic.key, depKey)
      }
    }

    const ordered = reduceLayerCrossings(layers, forwardAdj, backwardAdj)
    for (let i = 0; i < ordered.length; i++) {
      const colIndex = columnByRank.get(rankList[i])!
      const col = columns[colIndex]
      ordered[i].forEach((node, row) => {
        node.x = col.left
        node.rank = colIndex
        node.row = row
        col.nodes.push(node)
        nodes.set(node.topic.key, node)
      })
    }
    const bottom = placeBalanced(ordered, forwardAdj, backwardAdj, y, rowGap)
    for (const rank of rankList) {
      columns[columnByRank.get(rank)!].nodes.sort((a, b) => a.y - b.y)
    }
    return bottom
  },
  connect(to: MindNode, nodes: ReadonlyMap<string, MindNode>, addLink: (from: MindNode, to: MindNode, style: LineStyle) => void) {
    for (const id of to.topic.task?.dependsOn ?? []) {
      const from = nodes.get(topicKey(id))
      if (from && from.rank < to.rank) addLink(from, to, from.done ? 'resolved' : 'pending')
    }
  },
}
