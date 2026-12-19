import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { message, send, workspaceResourceURL } from './api.ts'
import { tText as t } from './localeText.ts'
import { createBackupImporter } from './backupImport.ts'
import type { BackupImport } from './backupImport.ts'
import { dailyApi } from './dailyViews.ts'
import type { LocalSnapshotInfo } from './dailyViews.ts'
import { workspaceChannel } from './useWorkspaceSync.ts'

export function announceWorkspaceImport(revision: number) {
  if (typeof BroadcastChannel === 'undefined') return
  const channel = new BroadcastChannel(workspaceChannel)
  try { channel.postMessage({ importedRevision: revision }) }
  finally { channel.close() }
}

function downloadBackup(url: string) {
  const link = document.createElement('a')
  link.href = workspaceResourceURL(url)
  link.download = ''
  document.body.append(link)
  try { link.click() }
  finally { link.remove() }
}

export function createWorkspaceBackup(storage?: Parameters<typeof createBackupImporter>[0], download = downloadBackup) {
  const input = ref<HTMLInputElement>()
  const selectedFile = shallowRef<File>()
  const pending = ref<'save' | 'import' | 'snapshot'>()
  const notice = ref('')
  const error = ref('')
  const retry = ref(false)
  const snapshots = shallowRef<LocalSnapshotInfo[]>([])
  const snapshotsLoading = ref(false)
  let transfer: AbortController | undefined
  let recovery: AbortController | undefined
  let disposed = false
  const importer = createBackupImporter(storage, announceWorkspaceImport)

  function completed(receipt: BackupImport) {
    notice.value = receipt.projects
      ? t('已导入 {projects} 个项目、{tasks} 项任务和 {images} 张图片。', { ...receipt })
      : t('这份备份中没有可导入的项目。')
  }
  async function recoverImport() {
    if (disposed || (recovery && !recovery.signal.aborted) || pending.value) return
    const controller = new AbortController()
    recovery = controller
    try {
      const previous = await importer.recover(controller.signal)
      if (!previous || controller.signal.aborted || pending.value || selectedFile.value) return
      if (previous.receipt) completed(previous.receipt)
      else if (previous.unresolved) notice.value = t('有一次导入尚未确认。重新选择原备份可继续。')
    } catch { /* Saving and choosing a file remain available. */ }
    finally { if (recovery === controller) recovery = undefined }
  }
  function chooseFile(event: Event) {
    const field = event.target as HTMLInputElement
    const file = field.files?.[0]
    field.value = ''
    if (disposed || pending.value) return
    recovery?.abort()
    selectedFile.value = file
    notice.value = ''
    error.value = ''
    retry.value = false
  }

  async function transferBackup(action: 'save' | 'import') {
    const file = selectedFile.value
    if (disposed || pending.value || (action === 'import' && !file)) return
    recovery?.abort()
    transfer = new AbortController()
    const { signal } = transfer
    pending.value = action
    notice.value = ''
    error.value = ''
    try {
      if (action === 'import' && file) {
        const result = await importer.importFile(file, signal)
        if (signal.aborted) return
        if ('receipt' in result) {
          selectedFile.value = undefined
          retry.value = false
          completed(result.receipt)
        } else {
          retry.value = result.retry
          error.value = result.error
        }
      } else {
        const ready = await send<{ url?: unknown }>('backup', 'POST', undefined, signal)
        if (signal.aborted) return
        if (typeof ready.url !== 'string' || !/^\/api\/backup\/[a-f0-9]{32}$/.test(ready.url)) {
          error.value = t('备份下载地址无效，请重新保存。')
          return
        }
        download(ready.url)
        notice.value = t('备份已生成。')
      }
    } catch (e) {
      if (!signal.aborted) error.value = message(e)
    } finally {
      pending.value = undefined
      transfer = undefined
    }
  }

  async function loadSnapshots() {
    if (disposed || snapshotsLoading.value) return
    snapshotsLoading.value = true
    try {
      const list = await dailyApi.listSnapshots()
      if (!disposed) snapshots.value = list
    } catch { /* Keep backup actions available even if listing fails. */ }
    finally { snapshotsLoading.value = false }
  }

  async function createSnapshot() {
    if (disposed || pending.value) return
    pending.value = 'snapshot'
    notice.value = ''
    error.value = ''
    try {
      const reply = await dailyApi.createSnapshot()
      if (disposed) return
      notice.value = t('已创建本地快照 {name}。', { name: reply.snapshot.name })
      await loadSnapshots()
    } catch (e) {
      if (!disposed) error.value = message(e)
    } finally {
      pending.value = undefined
    }
  }

  function dispose() {
    disposed = true
    transfer?.abort()
    recovery?.abort()
  }
  return { input, selectedFile, pending, notice, error, retry, snapshots, snapshotsLoading, chooseFile, transferBackup, recoverImport, loadSnapshots, createSnapshot, dispose }
}

export function useWorkspaceBackup() {
  let storage: Storage | undefined
  try { storage = localStorage } catch { /* Imports still work for this window. */ }
  const backup = createWorkspaceBackup(storage)
  onBeforeUnmount(backup.dispose)
  return backup
}
