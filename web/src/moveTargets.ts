import { taskQuery } from './model.ts'
import { draftKey, workspaceKey } from './outline.ts'
import type { Outline, Topic } from './outline.ts'

export function findMoveTargets(graph: Outline, excluded: ReadonlySet<string>, input: string): Topic[] {
  const query = input.trim().toLowerCase()
  const projectKeys = graph.topics.get(workspaceKey)?.children ?? []
  if (!query) return projectKeys.flatMap(key => {
    const project = graph.topics.get(key)
    return project && !excluded.has(key) ? [project] : []
  })

  const idQuery = query.startsWith('#') ? query.replace(/^#0+(?=\d)/, '#') : undefined
  const matchesTask = taskQuery(query)
  const terms: readonly string[] = idQuery ? [] : query.split(/[\s›>]+/).filter(Boolean)
  const exact: Topic[] = [], matches: Topic[] = [], paths: Topic[] = []
  const pending: { key: string; terms: readonly string[] }[] = projectKeys.slice().reverse().map(key => ({ key, terms }))
  while (pending.length) {
    const entry = pending.pop()!
    const topic = graph.topics.get(entry.key)
    if (!topic || entry.key === draftKey || excluded.has(entry.key)) continue
    const task = topic.task, name = topic.title.toLowerCase()
    const remaining = entry.terms.some(term => name.includes(term)) ? entry.terms.filter(term => !name.includes(term)) : entry.terms
    if (idQuery) {
      if (task && '#' + task.id === idQuery) exact.push(topic)
      else if (task && matchesTask(task)) matches.push(topic)
    } else if (name === query) exact.push(topic)
    else if (name.includes(query) || (task && matchesTask(task))) matches.push(topic)
    else if (terms.length && !remaining.length) paths.push(topic)
    for (let i = topic.children.length - 1; i >= 0; i--) pending.push({ key: topic.children[i], terms: remaining })
  }
  return exact.concat(matches, paths)
}

export function duplicateMoveTargetTitles(topics: readonly Topic[]): Set<string> {
  const seen = new Set<string>(), duplicates = new Set<string>()
  for (const { title } of topics) seen.has(title) ? duplicates.add(title) : seen.add(title)
  return duplicates
}

export function moveTargetPath(graph: Outline, topic: Topic) {
  const names: string[] = [], keys: string[] = []
  for (let key = topic.parentKey; key && key !== workspaceKey;) {
    const parent = graph.topics.get(key)
    if (!parent) break
    names.push(parent.title)
    keys.push(key)
    key = parent.parentKey
  }
  names.reverse()
  return {
    key: keys.join('/'),
    full: names.join(' › '),
    label: (names.length > 3 ? [names[0], '…', ...names.slice(-2)] : names).join(' › '),
  }
}
