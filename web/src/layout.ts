export interface Box {
  x: number
  y: number
  width: number
  height: number
}
export interface Point { x: number; y: number }

export function canvasTopInset(card: Pick<Box, 'x' | 'width'>, toolbar: Box | undefined, padding: number, viewportTop = 0) {
  if (!toolbar || card.x >= toolbar.x+toolbar.width || card.x+card.width <= toolbar.x) return padding
  return Math.max(padding, toolbar.y+toolbar.height-viewportTop+8)
}

export function intersects(a: Box, b: Box) {
  return a.x <= b.x + b.width && a.x + a.width >= b.x &&
    a.y <= b.y + b.height && a.y + a.height >= b.y
}

export function firstAtOrAfter<T>(items: readonly T[], target: number, coordinate: (item: T) => number) {
  let start = 0
  let end = items.length
  while (start < end) {
    const middle = (start + end) >>> 1
    if (coordinate(items[middle]) < target) start = middle + 1
    else end = middle
  }
  return start
}
