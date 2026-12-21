import type { TaskIndex } from './model.ts'
import { topicKey } from './outline.ts'
import type { LineStyle, MindNode, MindScene } from './outline.ts'

interface AcyclicGraph {
  edges: Map<number, number[]>
  reverse: Map<number, number[]>
}

const cachedRanksByDependents = new WeakMap<TaskIndex['dependents'], { depsRev: number; ranks: Map<number, number> }>()

/**
 * Stage 1: Break cycles via iterative DFS back-edge reversal so cyclic inputs still produce a valid DAG
 * without stack overflows on deep chains or O(deg^2) Array.includes scans on high fan-out hubs.
 */
export function breakDependencyCycles(index: TaskIndex): AcyclicGraph {
  const edges = new Map<number, number[]>()
  const reverse = new Map<number, number[]>()
  const edgeSeen = new Map<number, Set<number>>()
  const state = new Map<number, 1 | 2>() // 1 = active stack, 2 = finished
  const addEdge = (from: number, to: number) => {
    if (from === to) return
    let seen = edgeSeen.get(from)
    if (!seen) {
      seen = new Set<number>()
      edgeSeen.set(from, seen)
    } else if (seen.has(to)) {
      return
    }
    seen.add(to)
    const out = edges.get(from)
    if (out) out.push(to)
    else edges.set(from, [to])
    const inc = reverse.get(to)
    if (inc) inc.push(from)
    else reverse.set(to, [from])
  }

  const stack: { id: number; idx: number; deps: readonly { id: number }[] }[] = []
  for (const startId of index.tasks.keys()) {
    if (state.has(startId)) continue
    state.set(startId, 1)
    stack.push({ id: startId, idx: 0, deps: index.dependents.get(startId) ?? [] })
    while (stack.length) {
      const frame = stack[stack.length - 1]
      if (frame.idx >= frame.deps.length) {
        state.set(frame.id, 2)
        stack.pop()
        continue
      }
      const nextId = frame.deps[frame.idx++].id
      const nextState = state.get(nextId)
      if (nextState === 1) {
        // Back-edge: reverse orientation to keep graph acyclic
        addEdge(nextId, frame.id)
      } else {
        addEdge(frame.id, nextId)
        if (!nextState) {
          state.set(nextId, 1)
          stack.push({ id: nextId, idx: 0, deps: index.dependents.get(nextId) ?? [] })
        }
      }
    }
  }
  return { edges, reverse }
}

/**
 * Stage 2: Longest-path topological ranking on the acyclic dependency graph.
 * Keyed on index.dependents + depsRev so non-structural edits (title/notes/status/position) reuse ranks.
 */
export function sugiyamaRanks(index: TaskIndex): Map<number, number> {
  const depsRev = index.depsRev ?? 0
  const hit = cachedRanksByDependents.get(index.dependents)
  if (hit && hit.depsRev === depsRev) return hit.ranks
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
      const prev = ranks.get(to) ?? 0
      if (nextRank > prev) ranks.set(to, nextRank)
      const left = (indegree.get(to) ?? 1) - 1
      indegree.set(to, left)
      if (left === 0) queue.push(to)
    }
  }
  cachedRanksByDependents.set(index.dependents, { depsRev, ranks })
  return ranks
}

function countInversionsFenwick(targets: readonly number[], maxVal: number, bitBuf: Int32Array): number {
  const n = maxVal
  if (n <= 1 || targets.length <= 1) return 0
  bitBuf.fill(0, 0, n + 1)
  let crossings = 0
  for (let i = targets.length - 1; i >= 0; i--) {
    const v = targets[i]
    // Query count of values strictly smaller than targets[i] seen to the right
    for (let j = v; j > 0; j -= j & -j) crossings += bitBuf[j]
    // Update Fenwick tree at 1-based index v + 1
    for (let j = v + 1; j <= n; j += j & -j) bitBuf[j] += 1
  }
  return crossings
}

function countLayerCrossings(
  left: readonly MindNode[],
  right: readonly MindNode[],
  adjacency: ReadonlyMap<string, readonly string[]>,
  rightPos: Map<string, number>,
  bitBuf: Int32Array,
): number {
  rightPos.clear()
  for (let i = 0; i < right.length; i++) rightPos.set(right[i].topic.key, i)
  const targets: number[] = []
  const indices: number[] = []
  for (let i = 0; i < left.length; i++) {
    const connected = adjacency.get(left[i].topic.key)
    if (!connected?.length) continue
    indices.length = 0
    for (let k = 0; k < connected.length; k++) {
      const pos = rightPos.get(connected[k])
      if (pos !== undefined) indices.push(pos)
    }
    if (indices.length > 1) indices.sort((a, b) => a - b)
    for (let k = 0; k < indices.length; k++) targets.push(indices[k])
  }
  return countInversionsFenwick(targets, right.length, bitBuf)
}

function totalCrossings(
  layers: readonly MindNode[][],
  forwardAdj: ReadonlyMap<string, readonly string[]>,
  posMap: Map<string, number>,
  bitBuf: Int32Array,
): number {
  let sum = 0
  for (let i = 0; i < layers.length - 1; i++) {
    sum += countLayerCrossings(layers[i], layers[i + 1], forwardAdj, posMap, bitBuf)
  }
  return sum
}

/**
 * Stage 3: Multi-pass barycenter crossing reduction (forward & backward sweeps)
 * with O((V + E) log V) Fenwick-tree inversion counting.
 */
export function reduceLayerCrossings(
  layers: MindNode[][],
  forwardAdj: ReadonlyMap<string, readonly string[]>,
  backwardAdj: ReadonlyMap<string, readonly string[]>,
  passes = 4,
): MindNode[][] {
  if (layers.length < 2) return layers.map(layer => layer.slice())
  let maxRightLen = 0
  for (let i = 1; i < layers.length; i++) {
    if (layers[i].length > maxRightLen) maxRightLen = layers[i].length
  }
  const bitBuf = new Int32Array(maxRightLen + 1)
  const posMap = new Map<string, number>()

  const current = layers.map(layer => layer.slice())
  let best = current.map(layer => layer.slice())
  let bestCount = totalCrossings(best, forwardAdj, posMap, bitBuf)

  const orderByNeighbors = (layer: MindNode[], reference: readonly MindNode[], adj: ReadonlyMap<string, readonly string[]>) => {
    posMap.clear()
    for (let i = 0; i < reference.length; i++) posMap.set(reference[i].topic.key, i)
    const len = layer.length
    const scored = new Array<{ node: MindNode; weight: number; index: number }>(len)
    for (let index = 0; index < len; index++) {
      const node = layer[index]
      const neighbors = adj.get(node.topic.key)
      let sum = 0
      let count = 0
      if (neighbors) {
        for (let k = 0; k < neighbors.length; k++) {
          const p = posMap.get(neighbors[k])
          if (p !== undefined) { sum += p; count++ }
        }
      }
      scored[index] = { node, weight: count ? sum / count : index, index }
    }
    scored.sort((a, b) => a.weight - b.weight || a.index - b.index)
    let changed = false
    const next = new Array<MindNode>(len)
    for (let i = 0; i < len; i++) {
      const node = scored[i].node
      if (node !== layer[i]) changed = true
      next[i] = node
    }
    return changed ? next : layer
  }

  for (let pass = 0; pass < passes && bestCount > 0; pass++) {
    let anyChanged = false
    if (pass % 2 === 0) {
      for (let i = 1; i < current.length; i++) {
        const next = orderByNeighbors(current[i], current[i - 1], backwardAdj)
        if (next !== current[i]) { current[i] = next; anyChanged = true }
      }
    } else {
      for (let i = current.length - 2; i >= 0; i--) {
        const next = orderByNeighbors(current[i], current[i + 1], forwardAdj)
        if (next !== current[i]) { current[i] = next; anyChanged = true }
      }
    }
    if (!anyChanged) break
    const count = totalCrossings(current, forwardAdj, posMap, bitBuf)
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
