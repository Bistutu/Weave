import { firstAtOrAfter } from './layout.ts'
import type { MindNode, MindScene } from './outline.ts'

export type SpatialDirection = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'

export function findSpatialNeighbor(
  scene: MindScene,
  currentKey: string,
  direction: SpatialDirection,
): string | undefined {
  const current = scene.nodes.get(currentKey)
  if (!current || !current.width || !current.height) return undefined
  const cLeft = current.x
  const cTop = current.y
  const cRight = cLeft + current.width
  const cBottom = cTop + current.height
  const cCx = (cLeft + cRight) / 2
  const cCy = (cTop + cBottom) / 2

  let bestShadowKey: string | undefined
  let bestShadowDist = Infinity
  let bestConeKey: string | undefined
  let bestConeDist = Infinity
  let bestHalfKey: string | undefined
  let bestHalfDist = Infinity

  const consider = (node: MindNode) => {
    if (node.topic.key === currentKey || !node.width || !node.height || !node.topic.task || node.progress) return
    const left = node.x
    const top = node.y
    const right = left + node.width
    const bottom = top + node.height
    const cx = (left + right) / 2
    const cy = (top + bottom) / 2
    const dx = cx - cCx
    const dy = cy - cCy
    const dist = dx * dx + dy * dy

    let inShadow = false
    let inCone = false
    let inHalf = false
    if (direction === 'ArrowLeft') {
      inShadow = left < cLeft && top < cBottom && bottom > cTop
      inCone = dx < 0 && Math.abs(dy) <= -dx
      inHalf = right <= cLeft
    } else if (direction === 'ArrowRight') {
      inShadow = right > cRight && top < cBottom && bottom > cTop
      inCone = dx > 0 && Math.abs(dy) <= dx
      inHalf = left >= cRight
    } else if (direction === 'ArrowUp') {
      inShadow = top < cTop && left < cRight && right > cLeft
      inCone = dy < 0 && Math.abs(dx) <= -dy
      inHalf = bottom <= cTop
    } else {
      inShadow = bottom > cBottom && left < cRight && right > cLeft
      inCone = dy > 0 && Math.abs(dx) <= dy
      inHalf = top >= cBottom
    }
    if (inShadow && dist < bestShadowDist) {
      bestShadowDist = dist
      bestShadowKey = node.topic.key
    } else if (!bestShadowKey) {
      if (inCone && dist < bestConeDist) {
        bestConeDist = dist
        bestConeKey = node.topic.key
      } else if (!bestConeKey && inHalf && dist < bestHalfDist) {
        bestHalfDist = dist
        bestHalfKey = node.topic.key
      }
    }
  }

  const cols = scene.columns
  if (cols.length) {
    const startRank = current.rank >= 0 && current.rank < cols.length
      ? current.rank
      : Math.min(cols.length - 1, Math.max(0, firstAtOrAfter(cols, cLeft, col => col.right)))
    const scanCol = (ci: number) => {
      const nodes = cols[ci].nodes
      if (!nodes.length) return
      const midIdx = Math.min(nodes.length - 1, firstAtOrAfter(nodes, cCy, n => n.y + n.height))
      for (let i = midIdx; i >= 0; i--) {
        const n = nodes[i]
        const dy = cCy - (n.y + n.height / 2)
        if (dy * dy >= (bestShadowKey ? bestShadowDist : bestConeKey ? bestConeDist : bestHalfDist)) {
          if (direction === 'ArrowUp' && n.y + n.height <= cTop && dy * dy >= bestHalfDist) break
          if (direction !== 'ArrowUp' && n.y + n.height < cTop && dy * dy >= (bestShadowKey ? bestShadowDist : bestConeDist)) break
        }
        consider(n)
      }
      for (let i = midIdx + 1; i < nodes.length; i++) {
        const n = nodes[i]
        const dy = n.y + n.height / 2 - cCy
        if (dy * dy >= (bestShadowKey ? bestShadowDist : bestConeKey ? bestConeDist : bestHalfDist)) {
          if (direction === 'ArrowDown' && n.y >= cBottom && dy * dy >= bestHalfDist) break
          if (direction !== 'ArrowDown' && n.y > cBottom && dy * dy >= (bestShadowKey ? bestShadowDist : bestConeDist)) break
        }
        consider(n)
      }
    }
    const maxOffset = Math.max(startRank, cols.length - 1 - startRank)
    for (let d = 0; d <= maxOffset; d++) {
      if (d === 0) {
        scanCol(startRank)
      } else {
        const leftIdx = startRank - d
        const rightIdx = startRank + d
        if (leftIdx >= 0 && direction !== 'ArrowRight') scanCol(leftIdx)
        if (rightIdx < cols.length && direction !== 'ArrowLeft') scanCol(rightIdx)
        const bestDist = bestShadowKey ? bestShadowDist : bestConeKey ? bestConeDist : bestHalfDist
        if (bestDist < Infinity) {
          const leftMinDx = leftIdx >= 0 ? Math.max(0, cCx - cols[leftIdx].right) : Infinity
          const rightMinDx = rightIdx < cols.length ? Math.max(0, cols[rightIdx].left - cCx) : Infinity
          const minDx = direction === 'ArrowLeft' ? leftMinDx
            : direction === 'ArrowRight' ? rightMinDx
            : Math.min(leftMinDx, rightMinDx)
          if (minDx * minDx > bestDist && bestShadowKey) break
        }
      }
    }
  } else {
    for (const node of scene.nodes.values()) consider(node)
  }
  for (const heading of scene.headings) consider(heading)
  return bestShadowKey ?? bestConeKey ?? bestHalfKey
}
