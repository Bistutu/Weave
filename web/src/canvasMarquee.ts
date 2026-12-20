import { intersects } from './layout.ts'
import type { Box, Point } from './layout.ts'
import { visibleTopics } from './outline.ts'
import type { MindScene } from './outline.ts'

export function normalizeMarqueeRect(start: Point, current: Point): Box {
  const x = Math.min(start.x, current.x)
  const y = Math.min(start.y, current.y)
  return {
    x,
    y,
    width: Math.abs(current.x - start.x),
    height: Math.abs(current.y - start.y),
  }
}

export function clientRectToSceneBox(
  rect: Box,
  viewportOrigin: Point,
  scroll: { left: number; top: number },
  origin: Point,
  zoom: number,
): Box {
  const scale = zoom > 0 ? zoom : 1
  return {
    x: (rect.x - viewportOrigin.x + scroll.left - origin.x) / scale,
    y: (rect.y - viewportOrigin.y + scroll.top - origin.y) / scale,
    width: rect.width / scale,
    height: rect.height / scale,
  }
}

export function findNodesInMarquee(scene: MindScene, box: Box): string[] {
  if (box.width <= 0 && box.height <= 0) return []
  const keys: string[] = []
  for (const node of visibleTopics(scene, box)) {
    if (!node.topic.task || node.progress || node.completed || !node.width || !node.height) continue
    if (intersects(node, box)) keys.push(node.topic.key)
  }
  return keys
}
