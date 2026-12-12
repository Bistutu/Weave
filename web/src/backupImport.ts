import { ApiError, writeReplyUncertain, message, readJSON, request, send } from './api.ts'
import { tText as t } from './localeText.ts'

export interface BackupImport {
  revision: number
  projects: number
  tasks: number
  images: number
}

interface Checkpoint {
  id: string
  name: string
  size: number
  modified: number
}

const prefix = 'parallel.backupImport.'
const operationID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const retryResult = () => ({ retry: true, error: t('导入结果尚未确认。点「重试导入」继续这次操作。') })
const importPath = (id: string) => 'backup/import/' + id
type Outcome = { receipt: BackupImport } | { retry: boolean; error: string }
type CheckpointStorage = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function readCheckpoints(storage?: CheckpointStorage) {
  const entries: Checkpoint[] = []
  if (!storage) return entries
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index)
    if (!key?.startsWith(prefix)) continue
    const id = key.slice(prefix.length)
    if (!operationID.test(id)) continue
    try {
      const value = JSON.parse(storage.getItem(key) ?? 'null') as Partial<Checkpoint> | null
      if (value && typeof value.name === 'string' && nonnegativeInteger(value.size) && Number.isSafeInteger(value.modified)) {
        entries.push({ id, name: value.name, size: value.size, modified: value.modified! })
      }
    } catch { /* Ignore an unreadable checkpoint. */ }
  }
  return entries
}

function verifiedReceipt(receipt: BackupImport): BackupImport {
  if (!receipt || ![receipt.revision, receipt.projects, receipt.tasks, receipt.images]
    .every(nonnegativeInteger)) throw new Error('Invalid backup receipt')
  return receipt
}

export function createBackupImporter(storage?: CheckpointStorage, onReceipt?: (revision: number) => void) {
  let active: { file: File; checkpoint: Checkpoint } | undefined
  function pending() {
    try { return readCheckpoints(storage) } catch { return [] }
  }
  function forget(id: string) {
    if (active?.checkpoint.id === id) active = undefined
    try { storage?.removeItem(prefix + id) } catch { /* The receipt can still be checked later. */ }
  }
  function reported(id: string, receipt: BackupImport) {
    forget(id)
    if (receipt.projects) {
      try { onReceipt?.(receipt.revision) } catch { /* The workspace refreshes when opened. */ }
    }
    return receipt
  }
  async function check(id: string, signal: AbortSignal) {
    const response = await request(importPath(id), 'GET', undefined, signal)
    if (response.status !== 204) return verifiedReceipt(await readJSON<BackupImport>(response))
  }

  async function importFile(file: File, signal: AbortSignal): Promise<Outcome> {
    if (signal.aborted) throw signal.reason
    const sameFile = active?.file === file
    const existing = sameFile ? active?.checkpoint : pending().find(entry =>
      entry.name === file.name && entry.size === file.size && entry.modified === file.lastModified)
    const checkpoint = existing ?? { id: crypto.randomUUID(), name: file.name, size: file.size, modified: file.lastModified }
    const { id } = checkpoint
    active = { file, checkpoint }
    try { storage?.setItem(prefix + id, JSON.stringify(checkpoint)) } catch { /* The open window can still retry. */ }
    if (sameFile) {
      try {
        const receipt = await check(id, signal)
        if (receipt) return { receipt: reported(id, receipt) }
      } catch (error) {
        if (signal.aborted) throw error
        return retryResult()
      }
    }
    try {
      const receipt = await send<BackupImport>(importPath(id), 'POST', file, signal)
      return { receipt: reported(id, verifiedReceipt(receipt)) }
    } catch (error) {
      if (signal.aborted) throw error
      if (writeReplyUncertain(error) || error instanceof ApiError && error.status === 409 && !error.code) {
        const receipt = await check(id, signal).catch(() => undefined)
        if (receipt) return { receipt: reported(id, receipt) }
        return retryResult()
      }
      if (!existing || error instanceof ApiError && error.code === 'backup_import_conflict') forget(id)
      return { retry: false, error: message(error) }
    }
  }

  async function recover(signal: AbortSignal) {
    let mostRecent: BackupImport | undefined
    let unresolved = false
    for (const { id } of pending()) {
      if (signal.aborted) return
      const receipt = await check(id, signal).catch(() => undefined)
      if (!receipt) { unresolved = true; continue }
      reported(id, receipt)
      if (!mostRecent || receipt.revision >= mostRecent.revision) mostRecent = receipt
    }
    return { receipt: mostRecent, unresolved }
  }
  return { importFile, recover }
}
