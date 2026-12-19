import { ref, shallowRef, watch } from 'vue'
import type { Change, Snapshot } from './model.ts'
import { message } from './api.ts'

export const workspaceChannel = 'parallel-workspace'

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function workspaceRevisionsURL(sinceRevision?: number): string {
  const base = '/api/agent/v1/revisions?changes=1&ids=1'
  return isRevision(sinceRevision) ? `${base}&sinceRevision=${sinceRevision}` : base
}

export interface EventStreamLike {
  onmessage: ((event: { data: string }) => void) | null
  onerror: ((event: unknown) => void) | null
  onopen: ((event: unknown) => void) | null
  close(): void
}

export interface WorkspaceEventStreamOptions {
  resolveURL: (path: string) => string
  getRevision: () => number | undefined
  onNotice: (data: unknown) => void
  onFallback: () => void
  createSource?: (url: string) => EventStreamLike
  delays?: readonly number[]
}

export function connectWorkspaceEvents(options: WorkspaceEventStreamOptions) {
  const createSource = options.createSource ?? ((url: string) => new EventSource(url) as unknown as EventStreamLike)
  const delays = options.delays ?? [600, 1500, 3000]
  let source: EventStreamLike | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let attempt = 0

  function open() {
    if (closed) return
    const url = options.resolveURL(workspaceRevisionsURL(options.getRevision()))
    const current = source = createSource(url)
    current.onopen = () => {
      if (source === current) attempt = 0
    }
    current.onmessage = ({ data }: { data: string }) => {
      if (source !== current || closed) return
      try { options.onNotice(JSON.parse(data)) }
      catch { options.onFallback() }
    }
    current.onerror = () => {
      if (source !== current || closed) return
      current.close()
      source = undefined
      const delay = delays[Math.min(attempt++, delays.length - 1)]
      timer = setTimeout(open, delay)
    }
  }

  open()
  return {
    close() {
      closed = true
      clearTimeout(timer)
      source?.close()
      source = undefined
    },
  }
}

export function useWorkspaceSync(load: (knownRevision?: number) => Promise<Snapshot | undefined>, reportError: (error: string) => void) {
  const snapshot = shallowRef<Snapshot>()
  const loading = ref(false)
  let pendingRevision = -1
  let refreshRequest: Promise<void> | undefined
  let changesModule: typeof import('./workspaceChanges.ts') | undefined
  const loadChanges = () => import('./workspaceChanges.ts').catch(() => undefined)

  function adoptSnapshot(data: Snapshot) {
    const current = snapshot.value
    if (current && current.revision >= data.revision) return current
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
    let next = before
    for (const change of changes) {
      const updated = changesModule.applyChange(next, change)
      if (!updated) return
      next = updated
    }
    snapshot.value = next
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

  return { snapshot, loading, refresh, observeRevision, accept, adoptSnapshot, receive }
}
