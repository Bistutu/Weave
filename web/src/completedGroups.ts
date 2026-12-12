import type { MindNode, MindScene } from './outline.ts'

export interface CompletedGroup {
  key: string
  members: MindNode[]
  roots: number
}

export function focusedCompletion(scene: MindScene) {
  return scene.layout === 'mind' && !!scene.root.topic.task
}

export function completedColumnKey(scene: MindScene, node: MindNode) {
  if (focusedCompletion(scene)) return 'done-' + scene.root.topic.key + '-' + node.parentKey
  if (scene.layout === 'mind' && node.parentKey?.startsWith('t')) return 'done-siblings-' + node.parentKey
  return ['done', scene.layout, scene.root.topic.task ? scene.root.topic.key : '', node.topic.projectId,
    scene.columns[node.rank]?.rank].join('-')
}

export function completedCollectKey(
  group: CompletedGroup,
  activeKey?: string,
  hoveredKey?: string,
  visibleKeys?: ReadonlySet<string>,
) {
  if (hoveredKey && group.members.some(member => member.topic.key === hoveredKey)) return hoveredKey
  if (activeKey && group.members.some(member => member.topic.key === activeKey)) return activeKey
  if (visibleKeys) {
    const visible = group.members.find(member => visibleKeys.has(member.topic.key))
    if (visible) return visible.topic.key
  }
  return group.members[0]?.topic.key
}

export function groupCompletedNodes(scene: MindScene) {
  const byKey = new Map<string, CompletedGroup>()
  const byTask = new Map<string, CompletedGroup>()
  for (const column of scene.columns) {
    for (const node of column.nodes) {
      const { key } = node.topic
      if (!node.done || key === scene.root.topic.key) continue
      // Inherited completion stays with the completed ancestor group so collapsing hides descendants too.
      const parent = node.parentKey ? byTask.get(node.parentKey) : undefined
      const groupKey = parent?.key ?? completedColumnKey(scene, node)
      let group = parent ?? byKey.get(groupKey)
      if (!group) {
        group = { key: groupKey, members: [], roots: 0 }
        byKey.set(groupKey, group)
      }
      if (!parent) group.roots++
      group.members.push(node)
      byTask.set(key, group)
    }
  }
  return { byKey, byTask }
}
