import { onBeforeUnmount, onMounted, shallowRef, triggerRef } from 'vue'
import type { createBranchFolds } from './branchFolds'
import type { createColumnFolds } from './columnFolds'
import type { FoldStorage } from './foldChoices'

const branchKey = 'parallel.outline.folded'
const columnKey = 'parallel.canvas.completedColumns'

export function useCanvasFolds(storage: FoldStorage) {
  const branches = shallowRef<ReturnType<typeof createBranchFolds>>()
  const columns = shallowRef<ReturnType<typeof createColumnFolds>>()
  async function loadBranches() {
    if (!branches.value) {
      const { createBranchFolds } = await import('./branchFolds.ts')
      branches.value ??= createBranchFolds(storage, branchKey)
    }
    return branches.value
  }
  async function loadColumns() {
    if (!columns.value) {
      const { createColumnFolds } = await import('./columnFolds.ts')
      columns.value ??= createColumnFolds(storage, columnKey)
    }
    return columns.value
  }
  function hasSaved(key: string) {
    try {
      const saved = storage.getItem(key)
      return saved && saved !== '[]'
    } catch { return false }
  }
  const pending = []
  if (hasSaved(branchKey)) pending.push(loadBranches())
  if (hasSaved(columnKey)) pending.push(loadColumns())
  function syncBranches(event: StorageEvent) {
    if (event.key && event.key !== branchKey) return
    if (branches.value) { branches.value.reload(); triggerRef(branches) }
    else if (hasSaved(branchKey)) void loadBranches().catch(() => undefined)
  }
  onMounted(() => window.addEventListener('storage', syncBranches))
  onBeforeUnmount(() => window.removeEventListener('storage', syncBranches))
  return {
    branches, columns, loadBranches, loadColumns,
    restoring: pending.length ? Promise.allSettled(pending) : undefined,
    setBranch(key: string, folded: boolean) {
      branches.value?.set(key, folded)
      triggerRef(branches)
    },
    setColumn(key: string, folded: boolean) {
      columns.value?.set(key, folded)
      triggerRef(columns)
    },
  }
}

export type CanvasFolds = ReturnType<typeof useCanvasFolds>
