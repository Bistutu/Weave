import { nextTick } from 'vue'
import type { Ref } from 'vue'
import type { Box } from './layout.ts'
import type { MindScene } from './outline.ts'

type Size = Pick<Box, 'width' | 'height'>

export function fitDiagram(scene: Size, viewport: Size) {
  const minimum = .55
  const gutter = 12
  const widthScale = Math.min(1, (viewport.width-gutter)/scene.width)
  const wholeScale = Math.min(widthScale, (viewport.height-gutter)/scene.height)
  const overview = wholeScale >= minimum
  return {
    zoom: Math.max(minimum, Math.floor((overview ? wholeScale : widthScale)*100)/100),
    overview,
  }
}

export function restoreFitFocus(viewport: HTMLElement, key: string) {
  if (viewport.ownerDocument.activeElement === viewport.ownerDocument.body) {
    viewport.querySelector<HTMLElement>('[data-mind-key="' + key + '"]')?.focus({ preventScroll: true })
  }
}

interface FitCamera {
  scene: Readonly<Ref<MindScene>>
  selected: Readonly<Ref<string>>
  editor: Readonly<Ref<string | undefined>>
  zoom: Ref<number>
  setZoom: (value: number) => Promise<unknown>
  reveal: (key: string) => Promise<unknown>
  readCamera: () => void
  scrolled: () => void
}

export async function fitViewport(el: HTMLElement, camera: FitCamera, focused?: string) {
  if (!el.clientWidth || !el.clientHeight) return
  const { scene, selected, editor, zoom, setZoom, reveal, readCamera, scrolled } = camera
  const diagram = scene.value
  const sameDiagram = () => scene.value.root.topic.key === diagram.root.topic.key && scene.value.layout === diagram.layout
  const target = fitDiagram(diagram, { width: el.clientWidth, height: el.clientHeight })
  readCamera()
  if (target.overview) {
    zoom.value = target.zoom
    await nextTick()
    if (!sameDiagram()) return
    el.scrollTo((el.scrollWidth - el.clientWidth)/2, 0)
    readCamera()
    scrolled()
  } else {
    await setZoom(target.zoom)
    if (!sameDiagram()) return
    const key = editor.value ?? selected.value
    if (key === editor.value || scene.value.nodes.get(key)?.topic.task) await reveal(key)
  }
  if (focused === selected.value) {
    await nextTick()
    if (sameDiagram() && focused === selected.value) restoreFitFocus(el, focused)
  }
}
