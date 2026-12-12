import type { CameraFrame } from './useMindCamera'
import type { Point } from './layout'
import { openInkSurface, releaseInkSurface } from './canvasInk.ts'

const pixelLimit = 5_000_000
const overlays = new WeakMap<HTMLCanvasElement, HTMLCanvasElement>()

export function releaseInkOverlay(base?: HTMLCanvasElement) {
  const layer = base && overlays.get(base)
  if (base && layer) {
    releaseInkSurface(layer)
    layer.remove()
    overlays.delete(base)
  }
}

export function selectInkOverlay(base: HTMLCanvasElement, view: CameraFrame, density: number, active: boolean) {
  if (!active || Math.round(view.width * density) * Math.round(view.height * density) > pixelLimit) {
    releaseInkOverlay(base)
    return
  }
  const existing = overlays.get(base)
  if (existing) return existing
  const layer = base.ownerDocument.createElement('canvas')
  layer.className = 'mind-ink-overlay'
  layer.setAttribute('aria-hidden', 'true')
  base.after(layer)
  overlays.set(base, layer)
  return layer
}

export function openInkOverlay(base: HTMLCanvasElement, view: CameraFrame, origin: Point, zoom: number, density: number,
  active: boolean) {
  const layer = selectInkOverlay(base, view, density, active)
  return layer && openInkSurface(layer, view, origin, zoom, density)
}
