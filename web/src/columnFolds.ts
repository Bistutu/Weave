import { foldCompletedColumns } from './completedColumns.ts'
import { completedColumnKey, focusedCompletion } from './completedGroups.ts'
import type { groupCompletedNodes } from './completedGroups.ts'
import { createFoldChoices } from './foldChoices.ts'
import type { FoldStorage } from './foldChoices.ts'
import type { MindScene } from './outline.ts'

export function createColumnFolds(storage: FoldStorage, storageKey: string) {
  const choices = createFoldChoices(storage, storageKey, '')
  return {
    key: completedColumnKey,
    project(scene: MindScene, revealed: ReadonlySet<string>, groups?: ReturnType<typeof groupCompletedNodes>) {
      const columns = choices.current
      if (!columns.size && !focusedCompletion(scene)) return scene
      return foldCompletedColumns(scene, columns, revealed, groups)
    },
    set: choices.set,
  }
}
