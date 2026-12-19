import { copyPlan } from './branchClipboard.ts'
import type { CopiedTopic } from './branchClipboard.ts'
import { tText } from './localeText.ts'
import type { Task } from './model.ts'
import type { Outline } from './outline.ts'

export interface ClonedBranchPlan {
  projectId: number
  parentId: number
  planJson: string
  count: number
}

/**
 * Builds a Weave JSON plan representing a deep clone of the selected root task(s)
 * and all their descendants (preserving priority, markers, owner, notes, link, and internal dependencies),
 * placed as a sibling under the primary root's parent.
 */
export function buildBranchClonePlan(
  graph: Outline,
  roots: readonly Task[],
  translate: (text: string, vars?: Record<string, string | number>) => string = tText,
): ClonedBranchPlan {
  const primary = roots[0]
  if (!primary) throw new Error('No root task selected to clone.')
  const raw = copyPlan(graph, roots, 'json')
  const parsed = JSON.parse(raw) as { format: string; version: number; items: CopiedTopic[] }
  const items = parsed.items.map(item => (
    item.parent
      ? item
      : { ...item, title: translate('{title}（副本）', { title: item.title }) }
  ))
  return {
    projectId: primary.projectId,
    parentId: primary.parentId,
    planJson: JSON.stringify({ format: 'weave-plan', version: 1, items }),
    count: items.length,
  }
}
