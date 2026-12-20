import type { FlowLink, MindScene } from './outline.ts'

export type DropIntent = 'before' | 'child' | 'after'
export interface BranchDrop { key: string; intent: DropIntent }
export const pendingLinkDash = [4, 4]

const maxTracedLinks = 1500

export function traceLinks(scene: Pick<MindScene, 'incoming' | 'outgoing'>, key: string) {
  const nodes = new Set<string>()
  const links = new Set<FlowLink>()
  for (const direction of ['incoming', 'outgoing'] as const) {
    const queue = [key]
    const visited = new Set(queue)
    for (let qi = 0; qi < queue.length && links.size < maxTracedLinks; qi++) {
      const outgoing = scene[direction].get(queue[qi])
      if (!outgoing) continue
      for (let i = 0; i < outgoing.length && links.size < maxTracedLinks; i++) {
        const link = outgoing[i]
        links.add(link)
        nodes.add(link.from.topic.key)
        nodes.add(link.to.topic.key)
        const next = (direction === 'incoming' ? link.from : link.to).topic.key
        if (visited.has(next)) continue
        visited.add(next)
        queue.push(next)
      }
    }
  }
  return { nodes, links: [...links] }
}
