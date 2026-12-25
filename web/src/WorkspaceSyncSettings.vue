<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { message } from './api'
import { triggerBlobDownload } from './canvasExport'
import {
  buildSyncConfigPayload,
  defaultSyncForm,
  deleteSyncConfig,
  exportSyncJsonl,
  fetchSyncStatus,
  formatSyncTimestamp,
  importSyncJsonl,
  saveSyncConfig,
  syncProviders,
  triggerSyncNow,
  validateSyncForm,
} from './syncApi'
import type { JsonlExportResult, SyncFormDraft, SyncStatus } from './syncApi'
import { announceWorkspaceImport } from './useWorkspaceBackup'

const props = defineProps<{ t: (text: string, vars?: Record<string, string | number>) => string }>()

const status = shallowRef<SyncStatus>()
const form = ref<SyncFormDraft>(defaultSyncForm())
const retry = ref(0)
const loadError = ref('')
const saving = ref(false)
const syncing = ref(false)
const clearing = ref(false)
const formError = ref('')
const formNotice = ref('')

// Git-Friendly JSONL controls
const jsonlDir = ref('')
const jsonlBusy = ref<'export' | 'import' | ''>('')
const jsonlNotice = ref('')
const jsonlError = ref('')
const lastJsonlExport = shallowRef<JsonlExportResult>()
const showInlineJsonl = ref(false)
const inlineProjectsJsonl = ref('')
const inlineTasksJsonl = ref('')
const inlineDependenciesJsonl = ref('')

const busy = computed(() => saving.value || syncing.value || clearing.value)
const canSyncNow = computed(() => Boolean(status.value?.configured && status.value?.enabled && !busy.value))
const lastResult = computed(() => status.value?.lastResult)
const blobMetric = computed(() => {
  const res = lastResult.value
  if (!res) return '0 / 0'
  return `↑${res.uploadedBlobs} / ↓${res.downloadedBlobs}`
})
const syncBadge = computed(() => {
  if (!status.value?.configured) return { label: '未配置', tone: 'muted' }
  if (status.value.lastSyncError) return { label: '同步异常', tone: 'danger' }
  if (!status.value.enabled) return { label: '已停用', tone: 'muted' }
  return { label: '已启用', tone: 'active' }
})

function applyStatus(next: SyncStatus) {
  status.value = next
  form.value = defaultSyncForm(next.config)
}

watch(retry, async (_, __, onCleanup) => {
  let active = true
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 12_000)
  onCleanup(() => {
    active = false
    controller.abort()
  })
  loadError.value = ''
  try {
    const data = await fetchSyncStatus(controller.signal)
    if (active) applyStatus(data)
  } catch (error) {
    if (active) loadError.value = message(error)
  } finally {
    window.clearTimeout(timeout)
  }
}, { immediate: true })

async function submitConfig(event: Event) {
  event.preventDefault()
  if (busy.value) return
  formError.value = ''
  formNotice.value = ''
  const invalid = validateSyncForm(form.value, status.value?.config)
  if (invalid) {
    formError.value = props.t(invalid)
    return
  }
  saving.value = true
  try {
    const next = await saveSyncConfig(buildSyncConfigPayload(form.value))
    applyStatus(next)
    formNotice.value = props.t('同步配置已安全保存到本机')
  } catch (error) {
    formError.value = message(error)
  } finally {
    saving.value = false
  }
}

const setText = <K extends 'localDir' | 'webdavUrl' | 'webdavUsername' | 'webdavPassword' | 'webdavToken' | 's3Endpoint' | 's3Region' | 's3Bucket' | 's3Prefix' | 's3AccessKey' | 's3SecretKey' | 'passphrase'>(key: K, event: Event) => {
  form.value[key] = (event.target as HTMLInputElement).value
}
const setBool = <K extends 'enabled' | 's3PathStyle' | 'encrypted'>(key: K, event: Event) => {
  form.value[key] = (event.target as HTMLInputElement).checked
}
const setProvider = (event: Event) => {
  form.value.provider = (event.target as HTMLSelectElement).value as SyncFormDraft['provider']
}
const inputValue = (event: Event) => (event.target as HTMLInputElement | HTMLTextAreaElement).value

async function runSyncNow() {
  if (!canSyncNow.value) return
  syncing.value = true
  formError.value = ''
  formNotice.value = ''
  try {
    const res = await triggerSyncNow()
    applyStatus(res.status)
    if (res.result.appliedProjects > 0 || res.result.appliedTasks > 0 || res.result.deletedTasks > 0 || res.result.downloadedBlobs > 0) {
      announceWorkspaceImport(res.result.revision)
    }
    formNotice.value = props.t('同步完成：推送 {pushed} 条，拉取 {pulled} 条', {
      pushed: res.result.pushedOps,
      pulled: res.result.pulledOps,
    })
  } catch (error) {
    formError.value = message(error)
    retry.value++
  } finally {
    syncing.value = false
  }
}

async function clearConfig() {
  if (busy.value || !status.value?.configured) return
  clearing.value = true
  formError.value = ''
  formNotice.value = ''
  try {
    const next = await deleteSyncConfig()
    applyStatus(next)
    formNotice.value = props.t('已清除本地同步配置')
  } catch (error) {
    formError.value = message(error)
  } finally {
    clearing.value = false
  }
}

async function runJsonlExport() {
  if (jsonlBusy.value) return
  jsonlBusy.value = 'export'
  jsonlError.value = ''
  jsonlNotice.value = ''
  try {
    const res = await exportSyncJsonl(jsonlDir.value)
    lastJsonlExport.value = res
    jsonlNotice.value = res.directory
      ? props.t('已导出 JSONL 到目录：{projects} 项目 · {tasks} 任务 · {deps} 依赖', {
          projects: res.projects,
          tasks: res.tasks,
          deps: res.dependencies,
        })
      : props.t('已生成 JSONL 快照：{projects} 项目 · {tasks} 任务 · {deps} 依赖', {
          projects: res.projects,
          tasks: res.tasks,
          deps: res.dependencies,
        })
  } catch (error) {
    jsonlError.value = message(error)
  } finally {
    jsonlBusy.value = ''
  }
}

function downloadJsonlFile(filename: string, content: string) {
  triggerBlobDownload(new Blob([content], { type: 'application/x-ndjson;charset=utf-8' }), filename)
}

async function runJsonlImport() {
  if (jsonlBusy.value) return
  const dir = jsonlDir.value.trim()
  const hasInline = Boolean(inlineProjectsJsonl.value.trim() || inlineTasksJsonl.value.trim() || inlineDependenciesJsonl.value.trim())
  if (!dir && !hasInline) {
    jsonlError.value = props.t('请填写 JSONL 目录路径，或展开并粘贴 JSONL 内容。')
    return
  }
  jsonlBusy.value = 'import'
  jsonlError.value = ''
  jsonlNotice.value = ''
  try {
    const res = await importSyncJsonl(
      dir
        ? { directory: dir }
        : {
            projectsJsonl: inlineProjectsJsonl.value,
            tasksJsonl: inlineTasksJsonl.value,
            dependenciesJsonl: inlineDependenciesJsonl.value,
          },
    )
    announceWorkspaceImport(res.revision)
    jsonlNotice.value = props.t('已导入 JSONL：{projects} 项目 · {tasks} 任务 · {deps} 依赖', {
      projects: res.projects,
      tasks: res.tasks,
      deps: res.dependencies,
    })
  } catch (error) {
    jsonlError.value = message(error)
  } finally {
    jsonlBusy.value = ''
  }
}
</script>

<template>
  <p class="settings-intro">{{ t('在多台设备间安全同步任务与图片，支持本地目录、WebDAV 与 S3 兼容存储。') }}</p>

  <template v-if="status">
    <div class="settings-section-group">
      <div class="sync-group-head">
        <h3 class="settings-group-title">{{ t('同步配置') }}</h3>
        <span class="settings-pill" :data-tone="syncBadge.tone">{{ t(syncBadge.label) }}</span>
      </div>

      <form class="settings-card sync-form" data-testid="sync-config-form" @submit="submitConfig">
        <label class="settings-field settings-row">
          <span class="settings-row-copy">
            <span class="settings-row-title">{{ t('启用同步') }}</span>
            <span class="settings-row-desc">{{ t('开启后可推送与拉取本地增量变更。') }}</span>
          </span>
          <input :checked="form.enabled" type="checkbox" role="switch" :disabled="busy" @change="setBool('enabled', $event)">
        </label>

        <div class="settings-field settings-row">
          <div class="settings-row-copy">
            <label for="sync-provider">{{ t('同步方式') }}</label>
            <p>{{ t('选择用于存放同步数据的本地文件夹或远端存储。') }}</p>
          </div>
          <select id="sync-provider" :value="form.provider" :disabled="busy" @change="setProvider">
            <option v-for="item in syncProviders" :key="item.id" :value="item.id">{{ t(item.label) }}</option>
          </select>
        </div>

        <div class="sync-provider-fields">
          <template v-if="form.provider === 'local'">
            <label class="sync-input-field">
              <span>{{ t('本地同步目录') }}</span>
              <input :value="form.localDir" type="text" :disabled="busy"
                :placeholder="t('例如 ~/iCloud/WeaveSync 或任意云盘同步文件夹')"
                @input="setText('localDir', $event)">
            </label>
          </template>

          <template v-else-if="form.provider === 'webdav'">
            <label class="sync-input-field">
              <span>{{ t('WebDAV 地址') }}</span>
              <input :value="form.webdavUrl" type="url" :disabled="busy" placeholder="https://dav.example.com/weave"
                @input="setText('webdavUrl', $event)">
            </label>
            <div class="sync-grid-2">
              <label class="sync-input-field">
                <span>{{ t('用户名') }}</span>
                <input :value="form.webdavUsername" type="text" :disabled="busy" autocomplete="off"
                  @input="setText('webdavUsername', $event)">
              </label>
              <label class="sync-input-field">
                <span>{{ t('密码') }}</span>
                <input :value="form.webdavPassword" type="password" :disabled="busy" autocomplete="new-password"
                  :placeholder="status.config?.hasPassword ? t('已保存，留空保持不变') : ''"
                  @input="setText('webdavPassword', $event)">
              </label>
            </div>
            <label class="sync-input-field">
              <span>{{ t('访问令牌（可选）') }}</span>
              <input :value="form.webdavToken" type="password" :disabled="busy" autocomplete="new-password"
                :placeholder="status.config?.hasToken ? t('已保存，留空保持不变') : ''"
                @input="setText('webdavToken', $event)">
            </label>
          </template>

          <template v-else>
            <div class="sync-grid-2">
              <label class="sync-input-field">
                <span>{{ t('S3 Endpoint') }}</span>
                <input :value="form.s3Endpoint" type="url" :disabled="busy" placeholder="https://s3.example.com"
                  @input="setText('s3Endpoint', $event)">
              </label>
              <label class="sync-input-field">
                <span>{{ t('区域 (Region)') }}</span>
                <input :value="form.s3Region" type="text" :disabled="busy" placeholder="us-east-1"
                  @input="setText('s3Region', $event)">
              </label>
            </div>
            <div class="sync-grid-2">
              <label class="sync-input-field">
                <span>{{ t('存储桶 (Bucket)') }}</span>
                <input :value="form.s3Bucket" type="text" :disabled="busy" @input="setText('s3Bucket', $event)">
              </label>
              <label class="sync-input-field">
                <span>{{ t('路径前缀（可选）') }}</span>
                <input :value="form.s3Prefix" type="text" :disabled="busy" placeholder="weave/"
                  @input="setText('s3Prefix', $event)">
              </label>
            </div>
            <div class="sync-grid-2">
              <label class="sync-input-field">
                <span>{{ t('Access Key') }}</span>
                <input :value="form.s3AccessKey" type="text" :disabled="busy" autocomplete="off"
                  @input="setText('s3AccessKey', $event)">
              </label>
              <label class="sync-input-field">
                <span>{{ t('Secret Key') }}</span>
                <input :value="form.s3SecretKey" type="password" :disabled="busy" autocomplete="new-password"
                  :placeholder="status.config?.hasSecretKey ? t('已保存，留空保持不变') : ''"
                  @input="setText('s3SecretKey', $event)">
              </label>
            </div>
            <label class="settings-field settings-row sync-subrow">
              <span class="settings-row-copy">
                <span class="settings-row-title">{{ t('路径模式访问（MinIO / 自建对象存储通常需开启）') }}</span>
              </span>
              <input :checked="form.s3PathStyle" type="checkbox" role="switch" :disabled="busy"
                @change="setBool('s3PathStyle', $event)">
            </label>
          </template>
        </div>

        <label class="settings-field settings-row">
          <span class="settings-row-copy">
            <span class="settings-row-title">{{ t('端到端加密') }}</span>
            <span class="settings-row-desc">{{ t('在本地使用口令加密后再同步，云端无法读取内容。') }}</span>
          </span>
          <input :checked="form.encrypted" type="checkbox" role="switch" :disabled="busy"
            @change="setBool('encrypted', $event)">
        </label>

        <div v-if="form.encrypted" class="sync-provider-fields">
          <label class="sync-input-field">
            <span>{{ t('加密口令') }}</span>
            <input :value="form.passphrase" type="password" :disabled="busy" autocomplete="new-password"
              :placeholder="status.config?.hasPassphrase ? t('已保存，留空保持不变') : t('输入加密口令（请妥善保管，忘记将无法解密）')"
              @input="setText('passphrase', $event)">
          </label>
        </div>

        <div class="sync-card-footer">
          <div class="sync-actions">
            <button type="submit" class="button primary settings-btn" :disabled="busy">
              {{ t(saving ? '正在保存…' : '保存同步配置') }}
            </button>
            <button type="button" class="button quiet settings-btn" :disabled="!canSyncNow" @click="runSyncNow">
              {{ t(syncing ? '正在同步…' : '立即同步') }}
            </button>
            <button v-if="status.configured" type="button" class="button ghost danger-text settings-btn sync-clear-btn"
              :disabled="busy" @click="clearConfig">
              {{ t(clearing ? '正在清除…' : '清除配置') }}
            </button>
          </div>
          <p v-if="formNotice" class="sync-status-msg" role="status">{{ formNotice }}</p>
          <p v-if="formError" class="settings-data-error sync-msg" role="alert">{{ formError }}</p>
          <p class="sync-security-caption">
            {{ t('同步凭证与口令仅保存在本机私密配置中，绝不写入工作区数据或备份文件。') }}
          </p>
        </div>
      </form>
    </div>

    <div class="settings-section-group">
      <div class="sync-group-head">
        <h3 class="settings-group-title">{{ t('同步状态') }}</h3>
        <code v-if="status.configured" class="sync-client-id" :title="t('设备标识') + ': ' + status.clientId">{{ status.clientId }}</code>
      </div>
      <section class="settings-card sync-metrics-card" data-testid="sync-metrics" :aria-label="t('同步状态指标')">
        <template v-if="status.configured || status.lastSyncAt || status.lastSyncError">
          <div class="sync-metrics-grid">
            <div class="sync-metric">
              <span>{{ t('上次同步') }}</span>
              <strong data-testid="sync-metric-last">{{ formatSyncTimestamp(status.lastSyncAt) }}</strong>
            </div>
            <div class="sync-metric">
              <span>{{ t('待同步变更') }}</span>
              <strong data-testid="sync-metric-pending">{{ status.pendingOps }}</strong>
            </div>
            <div class="sync-metric">
              <span>{{ t('已解冲突') }}</span>
              <strong data-testid="sync-metric-conflicts">{{ lastResult?.resolvedConflicts ?? 0 }}</strong>
            </div>
            <div class="sync-metric">
              <span>{{ t('图片附件') }}</span>
              <strong data-testid="sync-metric-blobs">{{ blobMetric }}</strong>
            </div>
          </div>
          <div class="sync-diag-row">
            <span>{{ t('已防循环依赖') }}：<strong data-testid="sync-metric-cycles">{{ lastResult?.cyclesPrevented ?? 0 }}</strong></span>
          </div>
          <p v-if="status.lastSyncError" class="settings-data-error sync-last-err" role="alert">{{ status.lastSyncError }}</p>
        </template>
        <p v-else class="sync-empty-status">{{ t('尚未配置同步方式。完成上方配置并保存后即可查看同步状态。') }}</p>
      </section>
    </div>

    <div class="settings-section-group">
      <details class="settings-card settings-disclosure" data-testid="sync-jsonl-section" :aria-label="t('高级：Git 文本同步 (JSONL)')">
        <summary class="settings-disclosure-summary">
          <div class="settings-row-copy">
            <span class="settings-row-title">{{ t('高级：Git 文本同步 (JSONL)') }}</span>
            <p>{{ t('将项目、任务和依赖导出为纯文本文件，便于用 Git 管理变更历史。') }}</p>
          </div>
        </summary>
        <div class="settings-disclosure-body">
          <label class="sync-input-field">
            <span>{{ t('JSONL 目录路径（可选）') }}</span>
            <input :value="jsonlDir" type="text" :disabled="!!jsonlBusy"
              :placeholder="t('留空直接下载文件，或填写本地 Git 仓库目录')"
              @input="jsonlDir = inputValue($event)">
          </label>
          <div class="sync-actions">
            <button type="button" class="button quiet settings-btn" :disabled="!!jsonlBusy" @click="runJsonlExport">
              {{ t(jsonlBusy === 'export' ? '正在导出…' : '导出 JSONL') }}
            </button>
            <button type="button" class="button quiet settings-btn" :disabled="!!jsonlBusy" @click="runJsonlImport">
              {{ t(jsonlBusy === 'import' ? '正在导入…' : '导入 JSONL') }}
            </button>
            <button type="button" class="text-button" @click="showInlineJsonl = !showInlineJsonl">
              {{ t(showInlineJsonl ? '收起直接粘贴' : '直接粘贴文本导入') }}
            </button>
          </div>
          <div v-if="lastJsonlExport && !lastJsonlExport.directory" class="sync-jsonl-downloads">
            <button type="button" class="button quiet settings-btn" @click="downloadJsonlFile('projects.jsonl', lastJsonlExport.projectsJsonl)">projects.jsonl</button>
            <button type="button" class="button quiet settings-btn" @click="downloadJsonlFile('tasks.jsonl', lastJsonlExport.tasksJsonl)">tasks.jsonl</button>
            <button type="button" class="button quiet settings-btn" @click="downloadJsonlFile('dependencies.jsonl', lastJsonlExport.dependenciesJsonl)">dependencies.jsonl</button>
          </div>
          <div v-if="showInlineJsonl" class="sync-inline-jsonl">
            <label class="sync-input-field">
              <span>projects.jsonl</span>
              <textarea :value="inlineProjectsJsonl" rows="2" :disabled="!!jsonlBusy"
                @input="inlineProjectsJsonl = inputValue($event)"></textarea>
            </label>
            <label class="sync-input-field">
              <span>tasks.jsonl</span>
              <textarea :value="inlineTasksJsonl" rows="3" :disabled="!!jsonlBusy"
                @input="inlineTasksJsonl = inputValue($event)"></textarea>
            </label>
            <label class="sync-input-field">
              <span>dependencies.jsonl</span>
              <textarea :value="inlineDependenciesJsonl" rows="2" :disabled="!!jsonlBusy"
                @input="inlineDependenciesJsonl = inputValue($event)"></textarea>
            </label>
          </div>
          <p v-if="jsonlNotice" class="sync-status-msg" role="status">{{ jsonlNotice }}</p>
          <p v-if="jsonlError" class="settings-data-error sync-msg" role="alert">{{ jsonlError }}</p>
        </div>
      </details>
    </div>
  </template>

  <div v-else-if="loadError" class="settings-note">
    <p class="settings-data-error" role="alert">{{ loadError }}</p>
    <button type="button" class="button quiet settings-btn sync-retry" @click="retry++">{{ t('重试') }}</button>
  </div>
  <p v-else class="settings-note" role="status">{{ t('正在读取同步状态…') }}</p>
</template>

<style scoped>
.sync-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.sync-group-head .settings-group-title { margin: 0; }
.sync-provider-fields {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-top: 1px solid var(--ui-line-subtle);
  background: color-mix(in srgb, var(--ui-control) 42%, var(--ui-surface-subtle));
}
.sync-subrow {
  padding: 6px 0 0;
  min-height: 36px;
}
.sync-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.sync-input-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-ink-secondary);
}
.sync-input-field input,
.sync-input-field textarea {
  width: 100%;
  padding: 6px 10px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-sm);
  background-color: var(--ui-paper);
  color: var(--ui-ink);
  font-size: 12.5px;
  font-weight: 400;
  font-family: inherit;
  transition: border-color var(--micro-time) var(--motion-ease), box-shadow var(--micro-time) var(--motion-ease);
}
.sync-input-field :is(input, textarea):focus {
  outline: 2px solid transparent;
  border-color: var(--ui-focus);
  box-shadow: var(--ui-focus-ring);
}
.sync-input-field input { height: 32px; }
.sync-input-field textarea {
  font-family: var(--ui-font-mono);
  font-size: 11.5px;
  resize: vertical;
}
.sync-card-footer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-top: 1px solid var(--ui-line-subtle);
}
.sync-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.sync-clear-btn { margin-inline-start: auto; }
.sync-status-msg { margin: 0; font-size: 12px; color: var(--ui-done); }
.sync-msg { margin: 0; font-size: 12px; }
.sync-security-caption { margin: 0; font-size: 11.5px; line-height: 1.5; color: var(--ui-muted); text-wrap: pretty; }
.sync-client-id {
  max-width: 190px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 7px;
  border-radius: var(--ui-radius-xs);
  background: var(--ui-control);
  color: var(--ui-muted);
  font-family: var(--ui-font-mono);
  font-size: 11px;
}
.sync-metrics-card { padding: 0; }
.sync-metrics-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
.sync-metric {
  min-width: 0;
  padding: 12px 14px;
}
.sync-metric + .sync-metric {
  border-inline-start: 1px solid var(--ui-line-subtle);
}
.sync-metric span { display: block; font-size: 11px; color: var(--ui-muted); }
.sync-metric strong {
  display: block;
  margin-top: 3px;
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--ui-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sync-diag-row {
  padding: 9px 14px;
  border-top: 1px solid var(--ui-line-subtle);
  font-size: 11.5px;
  color: var(--ui-muted);
}
.sync-diag-row strong { color: var(--ui-ink-secondary); font-weight: 600; font-variant-numeric: tabular-nums; }
.sync-last-err {
  margin: 0;
  padding: 9px 14px;
  border-top: 1px solid var(--ui-line-subtle);
  font-size: 12px;
}
.sync-empty-status {
  margin: 0;
  padding: 12px 14px;
  font-size: 12.5px;
  color: var(--ui-muted);
  line-height: 1.5;
  text-wrap: pretty;
}
.sync-jsonl-downloads { display: flex; flex-wrap: wrap; gap: 6px; }
.sync-inline-jsonl { display: flex; flex-direction: column; gap: 8px; }
.sync-retry { margin-top: 8px; }
@media (max-width: 540px) {
  .sync-grid-2 { grid-template-columns: 1fr; }
  .sync-clear-btn { margin-inline-start: 0; }
  .sync-metrics-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .sync-metric:nth-child(odd) { border-inline-start: 0; }
  .sync-metric:nth-child(n + 3) { border-top: 1px solid var(--ui-line-subtle); }
}
</style>
