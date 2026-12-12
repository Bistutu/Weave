import { maximumCanvasZoom, minimumCanvasZoom } from './canvasZoom.ts'

export interface CanvasPosition {
  left: number
  top: number
  zoom: number
}

export const canvasPositionsKey = 'parallel.canvasPositions'
const limit = 64
type PositionStorage = Pick<Storage, 'getItem' | 'setItem'>

function readPositions(storage?: PositionStorage) {
  const positions = new Map<string, CanvasPosition>()
  try {
    const entries = JSON.parse(storage?.getItem(canvasPositionsKey) ?? 'null')
    if (Array.isArray(entries)) {
      for (const entry of entries.slice(-limit)) {
        if (!Array.isArray(entry)) continue
        const [scope, position] = entry
        if (typeof scope === 'string' && position && Number.isFinite(position.left) && position.left >= 0 &&
            Number.isFinite(position.top) && position.top >= 0 && position.zoom >= minimumCanvasZoom && position.zoom <= maximumCanvasZoom &&
            typeof position.zoom === 'number') positions.set(scope, position)
      }
    }
  } catch { /* Corrupt or unavailable storage leaves an empty cache. */ }
  return positions
}

function put(positions: Map<string, CanvasPosition>, scope: string, position: CanvasPosition) {
  positions.delete(scope)
  positions.set(scope, position)
  if (positions.size > limit) positions.delete(positions.keys().next().value!)
}

export function createCanvasPositions(storage?: PositionStorage) {
  const positions = readPositions(storage)
  return {
    get(scope: string | null) {
      return scope === null ? undefined : positions.get(scope) ?? readPositions(storage).get(scope)
    },
    remember(scope: string | null, position: CanvasPosition) {
      if (scope === null) return
      put(positions, scope, position)
      if (!storage) return
      const saved = readPositions(storage)
      const previous = saved.get(scope)
      if (previous?.left === position.left && previous.top === position.top && previous.zoom === position.zoom) return
      put(saved, scope, position)
      try { storage.setItem(canvasPositionsKey, JSON.stringify([...saved])) }
      catch { /* Continue to remember positions while this window is open. */ }
    },
  }
}

export type CanvasPositions = ReturnType<typeof createCanvasPositions>

