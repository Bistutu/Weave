import { ApiError } from './api.ts'
import { tText as t } from './localeText.ts'
import type { Priority, Status, Task } from './model.ts'
import { topicKey } from './outline.ts'
import type { Outline } from './outline.ts'

export type PlanFormat = 'markdown' | 'json'
export interface CopiedTopic {
  key: string
  title: string
  parent?: string
  status?: Status
  priority?: Priority
  markers?: string[]
  owner?: string
  notes?: string
  link?: string
  dependsOnKeys?: string[]
}
export interface ClipboardPlan {
  projectId: number
  parentId: number
  items: CopiedTopic[]
}

export function prepareClipboardPlan(text: string, projectId: number, parentId = 0): ClipboardPlan {
  if (projectId < 0 || parentId < 0 || (!projectId && parentId)) throw new ApiError(422, t('粘贴位置无效。'))
  return { projectId, parentId, items: readPlan(text) }
}

function bounded(items: CopiedTopic[]) {
  if (!items.length || items.length > 200) throw new ApiError(422, t('一次可复制或粘贴 1 到 200 项任务。'))
  return items
}

export function writePlanClipboard(graph: Outline, roots: readonly Task[], format: PlanFormat) {
  const text = copyPlan(graph, roots, format)
  return typeof ClipboardItem === 'function' && navigator.clipboard?.write
    ? navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }) })])
    : navigator.clipboard.writeText(text)
}

export function copyPlan(graph: Outline, roots: readonly Task[], format: PlanFormat) {
  const items: CopiedTopic[] = []
  const selected = new Set(roots.map(task => topicKey(task.id)))
  const stack = [...selected].reverse()
  const seen = new Set<string>()
  while (stack.length) {
    const key = stack.pop()!
    const topic = graph.topics.get(key)
    if (!topic?.task || seen.has(key)) continue
    const { title, status, priority, markers, owner, notes, link } = topic.task
    items.push({
      key, title, status,
      ...(priority ? { priority } : {}),
      ...(markers?.length ? { markers } : {}),
      owner, notes, link, parent: selected.has(key) ? undefined : topic.parentKey,
    })
    seen.add(key)
    if (items.length > 200) bounded(items)
    for (let i = topic.children.length - 1; i >= 0; i--) stack.push(topic.children[i])
  }
  bounded(items)
  if (format === 'json') {
    for (const item of items) {
      const dependencies = graph.topics.get(item.key)!.task!.dependsOn.map(topicKey).filter(key => seen.has(key))
      if (dependencies.length) item.dependsOnKeys = dependencies
    }
    return JSON.stringify({ format: 'weave-plan', version: 1, items }, null, 2)
  }
  const depths = new Map<string, number>()
  return items.map(({ key, title, status, parent }) => {
    const depth = parent ? (depths.get(parent) ?? -1) + 1 : 0
    depths.set(key, depth)
    return '  '.repeat(depth) + (status === 'done' ? '- [x] ' : '- [ ] ') + title
  }).join('\n')
}

export function readPlan(text: string) {
  if (text.length > 256 * 1024) throw new ApiError(422, t('剪贴板内容过大。'))
  if (text.trimStart().startsWith('{')) {
    try {
      const plan = JSON.parse(text)
      if (plan.format === 'weave-plan' && plan.version === 1 && Array.isArray(plan.items) &&
          plan.items.every((item: CopiedTopic) => item && typeof item.key === 'string' && typeof item.title === 'string')) {
        return bounded(plan.items)
      }
    } catch (error) { if (error instanceof ApiError) throw error }
    throw new ApiError(422, t('请粘贴 Weave 任务 JSON 或缩进列表。'))
  }
  const items: CopiedTopic[] = []
  const parents: { indent: number; key: string }[] = []
  for (const source of text.split(/\r\n?|\n|\u2028|\u2029/)) {
    if (!source.trim()) continue
    const [, space, checked, title] = /^(\s*)(?:(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?)?(.*?)\s*$/.exec(source)!
    const indent = space.replace(/\t/g, '    ').length
    while (parents.length && parents.at(-1)!.indent >= indent) parents.pop()
    const key = 't' + (items.length + 1)
    items.push({ key, title, parent: parents.at(-1)?.key, status: checked?.toLowerCase() === 'x' ? 'done' : 'todo' })
    parents.push({ indent, key })
  }
  return bounded(items)
}
