import { send } from './api.ts'

export type SyncProvider = 'local' | 'webdav' | 's3'

export interface SyncPublicConfig {
  enabled: boolean
  provider: SyncProvider
  localDir?: string
  webdavUrl?: string
  webdavUsername?: string
  hasPassword?: boolean
  hasToken?: boolean
  s3Endpoint?: string
  s3Region?: string
  s3Bucket?: string
  s3Prefix?: string
  s3AccessKey?: string
  hasSecretKey?: boolean
  s3PathStyle: boolean
  encrypted: boolean
  hasPassphrase?: boolean
  updatedAt?: string
}

export interface SyncConfigInput {
  enabled: boolean
  provider: SyncProvider
  localDir?: string
  webdavUrl?: string
  webdavUsername?: string
  webdavPassword?: string
  webdavToken?: string
  s3Endpoint?: string
  s3Region?: string
  s3Bucket?: string
  s3Prefix?: string
  s3AccessKey?: string
  s3SecretKey?: string
  s3PathStyle?: boolean
  encrypted?: boolean
  passphrase?: string
}

export interface SyncResult {
  pushedOps: number
  pulledOps: number
  appliedProjects: number
  appliedTasks: number
  deletedTasks: number
  resolvedConflicts: number
  cyclesPrevented: number
  uploadedBlobs: number
  downloadedBlobs: number
  revision: number
  syncedAt: string
}

export interface SyncStatus {
  configured: boolean
  enabled: boolean
  clientId: string
  provider?: SyncProvider
  encrypted: boolean
  config?: SyncPublicConfig
  vclock: Record<string, number>
  pendingOps: number
  totalOps: number
  lastSyncAt?: string
  lastSyncError?: string
  lastResult?: SyncResult
}

export interface SyncNowResponse {
  ok: boolean
  result: SyncResult
  status: SyncStatus
}

export interface JsonlExportResult {
  directory?: string
  projects: number
  tasks: number
  dependencies: number
  projectsJsonl: string
  tasksJsonl: string
  dependenciesJsonl: string
}

export interface JsonlImportInput {
  directory?: string
  projectsJsonl?: string
  tasksJsonl?: string
  dependenciesJsonl?: string
}

export interface JsonlImportResult {
  revision: number
  projects: number
  tasks: number
  dependencies: number
}

export interface SyncFormDraft {
  enabled: boolean
  provider: SyncProvider
  localDir: string
  webdavUrl: string
  webdavUsername: string
  webdavPassword: string
  webdavToken: string
  s3Endpoint: string
  s3Region: string
  s3Bucket: string
  s3Prefix: string
  s3AccessKey: string
  s3SecretKey: string
  s3PathStyle: boolean
  encrypted: boolean
  passphrase: string
}

export const syncProviders: readonly { id: SyncProvider; label: string }[] = [
  { id: 'local', label: '本地文件夹（iCloud / Syncthing / Dropbox）' },
  { id: 'webdav', label: 'WebDAV' },
  { id: 's3', label: 'S3 兼容存储' },
]

export function defaultSyncForm(config?: SyncPublicConfig): SyncFormDraft {
  return {
    enabled: config?.enabled ?? true,
    provider: config?.provider ?? 'local',
    localDir: config?.localDir ?? '',
    webdavUrl: config?.webdavUrl ?? '',
    webdavUsername: config?.webdavUsername ?? '',
    webdavPassword: '',
    webdavToken: '',
    s3Endpoint: config?.s3Endpoint ?? '',
    s3Region: config?.s3Region ?? 'us-east-1',
    s3Bucket: config?.s3Bucket ?? '',
    s3Prefix: config?.s3Prefix ?? '',
    s3AccessKey: config?.s3AccessKey ?? '',
    s3SecretKey: '',
    s3PathStyle: config?.s3PathStyle ?? true,
    encrypted: config?.encrypted ?? false,
    passphrase: '',
  }
}

export function validateSyncForm(form: SyncFormDraft, existing?: SyncPublicConfig): string | undefined {
  if (form.provider === 'local' && !form.localDir.trim()) return '请填写本地同步文件夹路径。'
  if (form.provider === 'webdav' && !form.webdavUrl.trim()) return '请填写 WebDAV 服务地址。'
  if (form.provider === 's3') {
    if (!form.s3Endpoint.trim()) return '请填写 S3 Endpoint 地址。'
    if (!form.s3Bucket.trim()) return '请填写 S3 Bucket 名称。'
    if (!form.s3AccessKey.trim()) return '请填写 S3 Access Key。'
    if (!form.s3SecretKey.trim() && !(existing?.provider === 's3' && existing.hasSecretKey)) {
      return '请填写 S3 Secret Key。'
    }
  }
  if (form.encrypted && !form.passphrase && !existing?.hasPassphrase) {
    return '启用端到端加密时请设置加密口令。'
  }
  return undefined
}

export function buildSyncConfigPayload(form: SyncFormDraft): SyncConfigInput {
  const payload: SyncConfigInput = {
    enabled: form.enabled,
    provider: form.provider,
    encrypted: form.encrypted,
  }
  if (form.encrypted && form.passphrase) payload.passphrase = form.passphrase
  if (form.provider === 'local') {
    payload.localDir = form.localDir.trim()
  } else if (form.provider === 'webdav') {
    payload.webdavUrl = form.webdavUrl.trim()
    if (form.webdavUsername.trim()) payload.webdavUsername = form.webdavUsername.trim()
    if (form.webdavPassword) payload.webdavPassword = form.webdavPassword
    if (form.webdavToken.trim()) payload.webdavToken = form.webdavToken.trim()
  } else {
    payload.s3Endpoint = form.s3Endpoint.trim()
    payload.s3Region = form.s3Region.trim() || 'us-east-1'
    payload.s3Bucket = form.s3Bucket.trim()
    if (form.s3Prefix.trim()) payload.s3Prefix = form.s3Prefix.trim()
    payload.s3AccessKey = form.s3AccessKey.trim()
    if (form.s3SecretKey) payload.s3SecretKey = form.s3SecretKey
    payload.s3PathStyle = form.s3PathStyle
  }
  return payload
}

export function formatSyncTimestamp(iso?: string): string {
  if (!iso) return '—'
  return iso.replace('T', ' ').replace(/\.\d+Z$/, 'Z').slice(0, 19)
}

export function fetchSyncStatus(signal?: AbortSignal): Promise<SyncStatus> {
  return send<SyncStatus>('v1/sync/status', 'GET', undefined, signal)
}

export function saveSyncConfig(input: SyncConfigInput): Promise<SyncStatus> {
  return send<SyncStatus>('v1/sync/config', 'PUT', input)
}

export function deleteSyncConfig(): Promise<SyncStatus> {
  return send<SyncStatus>('v1/sync/config', 'DELETE')
}

export function triggerSyncNow(): Promise<SyncNowResponse> {
  return send<SyncNowResponse>('v1/sync/now', 'POST')
}

export function exportSyncJsonl(directory?: string): Promise<JsonlExportResult> {
  const trimmed = directory?.trim()
  return send<JsonlExportResult>('v1/sync/jsonl/export', 'POST', trimmed ? { directory: trimmed } : {})
}

export function importSyncJsonl(input: JsonlImportInput): Promise<JsonlImportResult> {
  return send<JsonlImportResult>('v1/sync/jsonl/import', 'POST', input)
}
