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

interface RollupCacheEntry {
  root: string
  completed: TaskIndex['completed']
  pending: TaskIndex['pending']
  completionRev: number
  depsRev: number
  structureRev: number
  rollups: Map<string, OutlineRowRollup>
}

const rollupCache = new WeakMap<Outline['topics'], RollupCacheEntry>()

export function getOutlineRollups(graph: Outline, index: TaskIndex): Map<string, OutlineRowRollup> {
  const completionRev = index.completionRev ?? 0
  const depsRev = index.depsRev ?? 0
  const structureRev = index.structureRev ?? 0
  const cached = rollupCache.get(graph.topics)
  if (cached && cached.root === graph.root && cached.completed === index.completed && cached.pending === index.pending &&
      cached.completionRev === completionRev && cached.depsRev === depsRev && cached.structureRev === structureRev) {
    return cached.rollups
  }
  const rollups = computeRollups(graph, index)
  rollupCache.set(graph.topics, {
    root: graph.root, completed: index.completed, pending: index.pending,
    completionRev, depsRev, structureRev, rollups,
  })
  return rollups
}

function computeRollups(graph: Outline, index: TaskIndex): Map<string, OutlineRowRollup> {
  const rollups = new Map<string, OutlineRowRollup>()
  const order: Topic[] = []
  const stack: string[] = [graph.root]
  while (stack.length) {
    const topic = graph.topics.get(stack.pop()!)
    if (!topic) continue
    order.push(topic)
    for (let i = topic.children.length - 1; i >= 0; i--) stack.push(topic.children[i])
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const topic = order[i]
    if (!topic.children.length) continue
    let done = 0, total = 0, blocked = 0
    for (const childKey of topic.children) {
      const child = graph.topics.get(childKey)
      if (!child) continue
      const sub = rollups.get(childKey)
      if (sub) {
        done += sub.done
        total += sub.total
        blocked += sub.blocked
      }
      if (child.task) {
        total += 1
        if (index.completed.has(child.task.id)) done += 1
        else if (index.pending.has(child.task.id)) blocked += 1
      }
    }
    if (total > 0) rollups.set(topic.key, { done, total, blocked })
  }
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
  const rollups = getOutlineRollups(graph, index)
  const allowed = visibleIds ? matchingAncestorKeys(graph, visibleIds) : undefined
  const rows: OutlineRow[] = []

  const stackKeys: string[] = [root.key]
  const stackDepths: number[] = [0]
  while (stackKeys.length) {
    const key = stackKeys.pop()!
    const depth = stackDepths.pop()!
    const topic = graph.topics.get(key)
    if (!topic) continue
    if (allowed && !allowed.has(key)) continue
    const children = topic.children
    let childCount = children.length
    if (allowed && childCount) {
      childCount = 0
      for (let i = 0; i < children.length; i++) if (allowed.has(children[i])) childCount++
    }
    const hasChildren = childCount > 0
    const foldLocked = hasChildren && Boolean(allowed)
    const isCollapsed = hasChildren && !allowed && collapsed.has(key)

    const isVisibleRow = Boolean(topic.task || topic.project)
    if (isVisibleRow) {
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
        childCount,
        rollup: rollups.get(topic.key),
      })
    }
    if (!isCollapsed && hasChildren) {
      const nextDepth = isVisibleRow ? depth + 1 : depth
      for (let i = children.length - 1; i >= 0; i--) {
        const childKey = children[i]
        if (!allowed || allowed.has(childKey)) {
          stackKeys.push(childKey)
          stackDepths.push(nextDepth)
        }
      }
    }
  }
  return rows
}

export function buildOutlineRowIndex(rows: readonly OutlineRow[]): Map<string, number> {
  const index = new Map<string, number>()
  for (let i = 0; i < rows.length; i++) index.set(rows[i].key, i)
  return index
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
  rowIndex?: ReadonlyMap<string, number>,
): { focusKey?: string; toggleKey?: string } {
  if (!rows.length) return {}
  if (key === 'Home') return { focusKey: rows[0].key }
  if (key === 'End') return { focusKey: rows[rows.length - 1].key }
  const idx = rowIndex ? (rowIndex.get(currentKey) ?? -1) : rows.findIndex(row => row.key === currentKey)
  if (idx < 0) return { focusKey: rows[0].key }
  const current = rows[idx]
  if (key === 'ArrowDown') return { focusKey: rows[Math.min(rows.length - 1, idx + 1)].key }
  if (key === 'ArrowUp') return { focusKey: rows[Math.max(0, idx - 1)].key }
  if (key === 'ArrowLeft') {
    if (current.hasChildren && !current.collapsed && !current.foldLocked) return { toggleKey: current.key }
    if (current.parentKey && (rowIndex ? rowIndex.has(current.parentKey) : rows.some(r => r.key === current.parentKey))) {
      return { focusKey: current.parentKey }
    }
    return {}
  }
  // ArrowRight
  if (current.hasChildren && current.collapsed && !current.foldLocked) return { toggleKey: current.key }
  if (current.hasChildren && idx + 1 < rows.length) return { focusKey: rows[idx + 1].key }
  return {}
}
