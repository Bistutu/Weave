import type { Outline } from './outline.ts'
import { createFoldChoices } from './foldChoices.ts'
import type { FoldStorage } from './foldChoices.ts'

export function branchFoldsInView(graph: Outline, saved: ReadonlySet<string>, selected: string, editing?: string,
  preview?: ReadonlySet<string>, previous?: ReadonlySet<string>): ReadonlySet<string> {
  if (!saved.size) return previous?.size === 0 ? previous : saved
  if (graph.filtered) return saved
  let remaining: Set<string> | undefined
  function reveal(key: string) {
    if (saved.has(key)) (remaining ??= new Set(saved)).delete(key)
  }
  for (const target of [selected, editing]) {
    if (!target || target === graph.root) continue
    for (let parent = graph.topics.get(target)?.parentKey; parent; parent = graph.topics.get(parent)?.parentKey) {
      reveal(parent)
      if (parent === graph.root) break
    }
  }
  if (preview) for (const key of preview) reveal(key)
  // Reusing an equivalent set keeps navigation, reloads, and lazy fold initialization from rebuilding the layout.
  const next = remaining ?? saved
  if (previous?.size === next.size && [...next].every(key => previous.has(key))) return previous
  return next
}

export function createBranchFolds(storage: FoldStorage, key: string) {
  const choices = createFoldChoices(storage, key)
  return {
    inView(graph: Outline, selected: string, editing?: string, preview?: ReadonlySet<string>, previous?: ReadonlySet<string>) {
      return branchFoldsInView(graph, choices.current, selected, editing, preview, previous)
    },
    reload: choices.reload,
    set: choices.set,
  }
}
