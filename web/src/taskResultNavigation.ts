import type { MindNode, Outline } from './outline.ts'

export function nextVisibleTask(graph: Outline, nodes: ReadonlyMap<string, MindNode>, from: string) {
  const stack = [graph.root]
  let passed = false
  let earlier: string | undefined
  while (stack.length) {
    const key = stack.pop()!
    const children = graph.topics.get(key)!.children
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i])
    if (key === from) { passed = true; continue }
    const topic = nodes.get(key)?.topic
    if (!topic?.task || topic.context) continue
    if (passed) return key
    earlier = key
  }
  if (passed) return earlier
}
