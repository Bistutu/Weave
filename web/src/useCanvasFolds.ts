import { onBeforeUnmount, onMounted, shallowRef, triggerRef } from 'vue'
import type { createBranchFolds } from './branchFolds'
import type { createColumnFolds } from './columnFolds'
import type { FoldStorage } from './foldChoices'

const branchKey = 'parallel.outline.folded'
const columnKey = 'parallel.canvas.completedColumns'

export function useCanvasFolds(storage: FoldStorage) {
  const branches = shallowRef<ReturnType<typeof createBranchFolds>>()
  const columns = shallowRef<ReturnType<typeof createColumnFolds>>()
  const loadBranches = async () => branches.value ??= (await import('./branchFolds.ts')).createBranchFolds(storage, branchKey)
  const loadColumns = async () => columns.value ??= (await import('./columnFolds.ts')).createColumnFolds(storage, columnKey)
  const hasSaved = (key: string) => { try { const s = storage.getItem(key); return Boolean(s && s !== '[]') } catch { return false } }
  const pending = [...(hasSaved(branchKey) ? [loadBranches()] : []), ...(hasSaved(columnKey) ? [loadColumns()] : [])]
  function syncBranches(event: StorageEvent) {
    if (event.key && event.key !== branchKey) return
    if (branches.value) { branches.value.reload(); triggerRef(branches) }
    else if (hasSaved(branchKey)) void loadBranches().catch(() => undefined)
  }
  onMounted(() => window.addEventListener('storage', syncBranches))
  onBeforeUnmount(() => window.removeEventListener('storage', syncBranches))
  const set = (target: typeof branches | typeof columns, key: string, folded: boolean) => { target.value?.set(key, folded); triggerRef(target) }
  return {
    branches, columns, loadBranches, loadColumns,
    restoring: pending.length ? Promise.allSettled(pending) : undefined,
    setBranch: (key: string, folded: boolean) => set(branches, key, folded),
    setColumn: (key: string, folded: boolean) => set(columns, key, folded),
  }
}

export type CanvasFolds = ReturnType<typeof useCanvasFolds>
