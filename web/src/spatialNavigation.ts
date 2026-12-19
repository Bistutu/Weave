import type { MindNode, MindScene } from './outline.ts'

export type SpatialDirection = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'

interface Rect {
  left: number
  top: number
  right: number
  bottom: number
  cx: number
  cy: number
}

function nodeRect(node: MindNode): Rect {
  const left = node.x
  const top = node.y
  const right = node.x + node.width
  const bottom = node.y + node.height
  return { left, top, right, bottom, cx: (left + right) / 2, cy: (top + bottom) / 2 }
}

function centerDistanceSq(a: Rect, b: Rect): number {
  const dx = a.cx - b.cx
  const dy = a.cy - b.cy
  return dx * dx + dy * dy
}

function matchesShadow(cur: Rect, cand: Rect, dir: SpatialDirection): boolean {
  if (dir === 'ArrowLeft') return cand.left < cur.left && cand.top < cur.bottom && cand.bottom > cur.top
  if (dir === 'ArrowRight') return cand.right > cur.right && cand.top < cur.bottom && cand.bottom > cur.top
  if (dir === 'ArrowUp') return cand.top < cur.top && cand.left < cur.right && cand.right > cur.left
  return cand.bottom > cur.bottom && cand.left < cur.right && cand.right > cur.left
}

function matchesCone(cur: Rect, cand: Rect, dir: SpatialDirection): boolean {
  const dx = cand.cx - cur.cx
  const dy = cand.cy - cur.cy
  if (dx === 0 && dy === 0) return false
  if (dir === 'ArrowLeft') return dx < 0 && Math.abs(dy) <= -dx
  if (dir === 'ArrowRight') return dx > 0 && Math.abs(dy) <= dx
  if (dir === 'ArrowUp') return dy < 0 && Math.abs(dx) <= -dy
  return dy > 0 && Math.abs(dx) <= dy
}

function matchesHalfPlane(cur: Rect, cand: Rect, dir: SpatialDirection): boolean {
  if (dir === 'ArrowLeft') return cand.right <= cur.left
  if (dir === 'ArrowRight') return cand.left >= cur.right
  if (dir === 'ArrowUp') return cand.bottom <= cur.top
  return cand.top >= cur.bottom
}

const tiers = [matchesShadow, matchesCone, matchesHalfPlane] as const

/**
 * 3-tier spatial neighbor search across visible task nodes:
 * Tier 1: perpendicular shadow overlap in the requested direction
 * Tier 2: 90-degree directional cone from card center
 * Tier 3: strict half-plane fallback
 */
export function findSpatialNeighbor(
  scene: MindScene,
  currentKey: string,
  direction: SpatialDirection,
): string | undefined {
  const current = scene.nodes.get(currentKey)
  if (!current || !current.width || !current.height) return undefined
  const curRect = nodeRect(current)
  const candidates: { key: string; rect: Rect }[] = []
  for (const node of scene.nodes.values()) {
    if (node.topic.key === currentKey || !node.width || !node.height || !node.topic.task || node.progress) continue
    candidates.push({ key: node.topic.key, rect: nodeRect(node) })
  }
  if (!candidates.length) return undefined

  for (const test of tiers) {
    let bestKey: string | undefined
    let bestDist = Infinity
    for (const candidate of candidates) {
      if (!test(curRect, candidate.rect, direction)) continue
      const dist = centerDistanceSq(curRect, candidate.rect)
      if (dist < bestDist) {
        bestDist = dist
        bestKey = candidate.key
      }
    }
    if (bestKey) return bestKey
  }
  return undefined
}
