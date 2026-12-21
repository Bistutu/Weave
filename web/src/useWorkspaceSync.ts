import { ref, shallowRef, watch } from 'vue'
import type { Change, Snapshot, Task } from './model.ts'
import { message } from './api.ts'

export const workspaceChannel = 'parallel-workspace'

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function useWorkspaceSync(load: (knownRevision?: number) => Promise<Snapshot | undefined>, reportError: (error: string) => void) {
  const snapshot = shallowRef<Snapshot>()
  const lastDelta = shallowRef<{
    fromRevision: number
    revision: number
    changedTasks: readonly Task[]
    removedTaskIds: readonly number[]
    patch?: typeof import('./modelIncremental.ts')['indexTasksIncremental']
  }>()
  const loading = ref(false)
  let pendingRevision = -1
  let refreshRequest: Promise<void> | undefined
  let changesModule: typeof import('./workspaceChanges.ts') | undefined
  let incrementalPatch: typeof import('./modelIncremental.ts')['indexTasksIncremental'] | undefined
  let loadingIncremental = false
  const loadChanges = () => {
    if (!loadingIncremental && (snapshot.value?.tasks.length ?? 0) >= 256) {
      loadingIncremental = true
      void import('./modelIncremental.ts').then(m => { incrementalPatch = m.indexTasksIncremental }, () => { loadingIncremental = false })
    }
    return import('./workspaceChanges.ts').catch(() => undefined)
  }

  function adoptSnapshot(data: Snapshot) {
    const current = snapshot.value
    if (current && current.revision >= data.revision) return current
    lastDelta.value = undefined
    snapshot.value = data
    return data
  }

  function refresh() {
    if (refreshRequest) return refreshRequest
    refreshRequest = Promise.resolve().then(async () => {
      try {
        for (;;) {
          const revisionBeforeRead = pendingRevision
          const data = await load(snapshot.value?.revision)
          const current = data ? adoptSnapshot(data) : snapshot.value
          // A notification can arrive after the server has taken the snapshot.
          if (pendingRevision <= Math.max(revisionBeforeRead, current?.revision ?? -1)) break
        }
        reportError('')
      } catch (error) {
        reportError(message(error))
      } finally {
        pendingRevision = -1
        refreshRequest = undefined
        loading.value = false
      }
    })
    loading.value = true
    return refreshRequest
  }

  function observeRevision(revision: unknown) {
    if (!isRevision(revision) || revision <= (snapshot.value?.revision ?? -1)) return
    pendingRevision = Math.max(pendingRevision, revision)
    return refresh()
  }

  function applyChanges(changes: readonly Change[]) {
    const before = snapshot.value
    if (!before || !changesModule) return
    const result = changesModule.applyChangesBatchDetailed(before, changes)
    if (!result) return
    lastDelta.value = {
      fromRevision: before.revision,
      revision: result.snapshot.revision,
      changedTasks: result.delta.changedTasks,
      removedTaskIds: result.delta.removedTaskIds,
      patch: incrementalPatch,
    }
    snapshot.value = result.snapshot
    return before.revision
  }

  async function accept(change: Change, writes: readonly Change[] = [change], published?: () => void) {
    // Close the local draft in the same render as the accepted revision, including after a refresh.
    const stop = published && watch(() => (snapshot.value?.revision ?? -1) >= change.revision,
      ready => { if (ready) published() }, { flush: 'sync', immediate: true })
    try {
      const codec = changesModule ??= await loadChanges()
      if (applyChanges(writes) === undefined) await observeRevision(change.revision)
      return codec?.workspaceNotice(change, writes) ?? change.revision
    } finally {
      stop?.()
    }
  }

  async function receive(data: unknown, onImport: (revision: number) => void, onImagesChanged: (task: number) => void) {
    const notice = data as { importedRevision?: unknown; revision?: unknown } | null
    if (isRevision(notice?.importedRevision)) {
      onImport(notice.importedRevision)
      return observeRevision(notice.importedRevision)
    }
    const revision = notice?.revision
    if (!isRevision(revision)) return observeRevision(data)
    if (!snapshot.value) return observeRevision(revision)
    if (revision <= snapshot.value.revision) return

    const peer = import('./workspacePeerChanges.ts').catch(() => undefined)
    changesModule ??= await loadChanges()
    if (!changesModule || !(await peer)?.applyPeerChanges(data, revision, applyChanges, onImagesChanged)) {
      return observeRevision(revision)
    }
  }

  return { snapshot, lastDelta, loading, refresh, observeRevision, accept, adoptSnapshot, receive }
}
