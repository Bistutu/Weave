import type { Project, Task, TaskIndex } from './model.ts'
import type { Outline, Topic } from './outline.ts'

export interface OutlineRowRollup {
  done: number
  total: number
  blocked: number
}

export interface OutlineRow {
  key: string
  kind: 'project' | 'task'
  depth: number
  projectId: number
  parentKey?: string
  task?: Task
  project?: Project
  hasChildren: boolean
  collapsed: boolean
  foldLocked?: boolean
  childCount: number
  rollup?: OutlineRowRollup
}

function computeRollups(graph: Outline, index: TaskIndex): Map<string, OutlineRowRollup> {
  const rollups = new Map<string, OutlineRowRollup>()
  const visit = (key: string): OutlineRowRollup => {
    const existing = rollups.get(key)
    if (existing) return existing
    const topic = graph.topics.get(key)
    const totals: OutlineRowRollup = { done: 0, total: 0, blocked: 0 }
    if (!topic) return totals
    for (const childKey of topic.children) {
      const child = graph.topics.get(childKey)
      if (!child) continue
      const sub = visit(childKey)
      totals.done += sub.done
      totals.total += sub.total
      totals.blocked += sub.blocked
      if (child.task) {
        totals.total += 1
        if (index.completed.has(child.task.id)) totals.done += 1
        else if (index.pending.has(child.task.id)) totals.blocked += 1
      }
    }
    if (totals.total > 0) rollups.set(key, totals)
    return totals
  }
  visit(graph.root)
  return rollups
}

function matchingAncestorKeys(graph: Outline, visibleIds: ReadonlySet<number>): Set<string> {
  const keep = new Set<string>()
  for (const topic of graph.topics.values()) {
    if (!topic.task || !visibleIds.has(topic.task.id)) continue
    let cursor: Topic | undefined = topic
    while (cursor && !keep.has(cursor.key)) {
      keep.add(cursor.key)
      cursor = cursor.parentKey ? graph.topics.get(cursor.parentKey) : undefined
    }
  }
  return keep
}

export function flattenOutlineRows(
  graph: Outline,
  index: TaskIndex,
  collapsed: ReadonlySet<string>,
  visibleIds?: ReadonlySet<number>,
): OutlineRow[] {
  const root = graph.topics.get(graph.root)
  if (!root) return []
  const rollups = computeRollups(graph, index)
  const allowed = visibleIds ? matchingAncestorKeys(graph, visibleIds) : undefined
  const rows: OutlineRow[] = []

  const walk = (key: string, depth: number) => {
    const topic = graph.topics.get(key)
    if (!topic) return
    if (allowed && !allowed.has(key)) return
    const visibleChildren = allowed
      ? topic.children.filter(childKey => allowed.has(childKey))
      : topic.children
    const hasChildren = visibleChildren.length > 0
    const foldLocked = hasChildren && Boolean(allowed)
    const isCollapsed = hasChildren && !allowed && collapsed.has(key)

    if (topic.task || topic.project) {
      rows.push({
        key: topic.key,
        kind: topic.task ? 'task' : 'project',
        depth,
        projectId: topic.projectId,
        parentKey: topic.parentKey,
        task: topic.task,
        project: topic.project,
        hasChildren,
        collapsed: isCollapsed,
        ...(foldLocked ? { foldLocked: true } : {}),
        childCount: visibleChildren.length,
        rollup: rollups.get(topic.key),
      })
    }
    if (!isCollapsed) {
      const nextDepth = topic.task || topic.project ? depth + 1 : depth
      for (const childKey of visibleChildren) walk(childKey, nextDepth)
    }
  }

  walk(root.key, 0)
  return rows
}

export function toggleOutlineCollapsed(collapsed: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(collapsed)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}

export function nextOutlineKey(
  rows: readonly OutlineRow[],
  currentKey: string,
  key: 'ArrowUp' | 'ArrowDown' | 'Home' | 'End' | 'ArrowLeft' | 'ArrowRight',
): { focusKey?: string; toggleKey?: string } {
  if (!rows.length) return {}
  if (key === 'Home') return { focusKey: rows[0].key }
  if (key === 'End') return { focusKey: rows[rows.length - 1].key }
  const idx = rows.findIndex(row => row.key === currentKey)
  if (idx < 0) return { focusKey: rows[0].key }
  const current = rows[idx]
  if (key === 'ArrowDown') return { focusKey: rows[Math.min(rows.length - 1, idx + 1)].key }
  if (key === 'ArrowUp') return { focusKey: rows[Math.max(0, idx - 1)].key }
  if (key === 'ArrowLeft') {
    if (current.hasChildren && !current.collapsed && !current.foldLocked) return { toggleKey: current.key }
    if (current.parentKey && rows.some(r => r.key === current.parentKey)) return { focusKey: current.parentKey }
    return {}
  }
  // ArrowRight
  if (current.hasChildren && current.collapsed && !current.foldLocked) return { toggleKey: current.key }
  if (current.hasChildren && idx + 1 < rows.length) return { focusKey: rows[idx + 1].key }
  return {}
}
