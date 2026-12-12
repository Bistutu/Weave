import type { FlowLink, MindScene } from './outline.ts'

export type DropIntent = 'before' | 'child' | 'after'
export interface BranchDrop { key: string; intent: DropIntent }
export const pendingLinkDash = [4, 4]

export function traceLinks(scene: Pick<MindScene, 'incoming' | 'outgoing'>, key: string) {
  const nodes = new Set<string>()
  const links = new Set<FlowLink>()
  for (const direction of ['incoming', 'outgoing'] as const) {
    const pending = [key]
    const visited = new Set(pending)
    while (pending.length) {
      for (const link of scene[direction].get(pending.pop()!) ?? []) {
        links.add(link)
        nodes.add(link.from.topic.key)
        nodes.add(link.to.topic.key)
        const next = (direction === 'incoming' ? link.from : link.to).topic.key
        if (visited.has(next)) continue
        visited.add(next)
        pending.push(next)
      }
    }
  }
  return { nodes, links: [...links] }
}
