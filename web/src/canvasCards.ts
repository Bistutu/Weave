import type { State } from './model.ts'
import type { MindNode, MindScene } from './outline.ts'

export type CardAppearance = State | `${State}:traced`

interface CardSlot {
  node: MindNode
  id: symbol
  appearance?: CardAppearance
}

export interface CanvasCards {
  scene: MindScene
  slots: CardSlot[]
  treeOrder: string
}

export function reuseCanvasCards(scene: MindScene, nodes: MindNode[], previous: CanvasCards | undefined,
  appearanceFor?: (node: MindNode) => CardAppearance | undefined, editor?: string): CanvasCards {
  const waiting = new Map<string, MindNode>()
  const treeOrder: string[] = []
  for (const node of nodes) {
    const key = node.topic.key
    waiting.set(key, node)
    if (key !== editor) treeOrder.push('canvas-' + key)
  }
  const available = new Map<CardAppearance, { id: CardSlot['id']; index: number }[]>()
  const sameScene = previous?.scene === scene
  const slots = previous?.slots.map((slot, index): CardSlot | undefined => {
    const key = slot.node.topic.key
    const node = waiting.get(key)
    if (node) {
      waiting.delete(key)
      return { node, id: slot.id, appearance: appearanceFor?.(node) }
    }
    if (sameScene && slot.appearance && appearanceFor?.(slot.node) === slot.appearance) {
      const list = available.get(slot.appearance) ?? []
      if (!list.length) available.set(slot.appearance, list)
      list.push({ id: slot.id, index })
    }
  }) ?? []
  for (const node of waiting.values()) {
    const appearance = appearanceFor?.(node)
    // Only recycle matching status surfaces, so scrolling cannot replay a status transition.
    const vacancy = appearance && available.get(appearance)?.pop()
    const slot = { node, appearance, id: vacancy ? vacancy.id : Symbol() }
    if (vacancy) slots[vacancy.index] = slot
    else slots.push(slot)
  }
  return { scene, slots: slots.filter(slot => slot !== undefined), treeOrder: treeOrder.join(' ') }
}
