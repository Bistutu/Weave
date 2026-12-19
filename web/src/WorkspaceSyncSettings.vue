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

async function submitConfig() {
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
    formNotice.value = props.t('同步配置已保存到本机 0600 凭证文件')
  } catch (error) {
    formError.value = message(error)
  } finally {
    saving.value = false
  }
}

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
  <p class="sync-intro">{{ t('采用增量 Op-Log 与 SHA-256 图片去重块安全同步，绝不直接同步活跃 workspace.db。') }}</p>

  <template v-if="status">
    <form class="sync-form" data-testid="sync-config-form" @submit.prevent="submitConfig">
      <label class="settings-field">
        <span>{{ t('启用同步') }}</span>
        <input v-model="form.enabled" type="checkbox" role="switch" :disabled="busy">
      </label>

      <div class="settings-field">
        <label for="sync-provider">{{ t('同步方式') }}</label>
        <select id="sync-provider" v-model="form.provider" :disabled="busy">
          <option v-for="item in syncProviders" :key="item.id" :value="item.id">{{ t(item.label) }}</option>
        </select>
      </div>

      <template v-if="form.provider === 'local'">
        <label class="sync-input-field">
          <span>{{ t('本地同步目录') }}</span>
          <input v-model="form.localDir" type="text" :disabled="busy"
            :placeholder="t('例如 ~/Library/Mobile Documents/com~apple~CloudDocs/WeaveSync')">
        </label>
      </template>

      <template v-else-if="form.provider === 'webdav'">
        <label class="sync-input-field">
          <span>{{ t('WebDAV 地址') }}</span>
          <input v-model="form.webdavUrl" type="url" :disabled="busy" placeholder="https://dav.example.com/weave">
        </label>
        <div class="sync-grid-2">
          <label class="sync-input-field">
            <span>{{ t('用户名') }}</span>
            <input v-model="form.webdavUsername" type="text" :disabled="busy" autocomplete="off">
          </label>
          <label class="sync-input-field">
            <span>{{ t('密码') }}</span>
            <input v-model="form.webdavPassword" type="password" :disabled="busy" autocomplete="new-password"
              :placeholder="status.config?.hasPassword ? t('已保存，留空保持不变') : ''">
          </label>
        </div>
        <label class="sync-input-field">
          <span>{{ t('Bearer 令牌（可选）') }}</span>
          <input v-model="form.webdavToken" type="password" :disabled="busy" autocomplete="new-password"
            :placeholder="status.config?.hasToken ? t('已保存，留空保持不变') : ''">
        </label>
      </template>

      <template v-else>
        <div class="sync-grid-2">
          <label class="sync-input-field">
            <span>{{ t('S3 Endpoint') }}</span>
            <input v-model="form.s3Endpoint" type="url" :disabled="busy" placeholder="https://s3.example.com">
          </label>
          <label class="sync-input-field">
            <span>{{ t('区域 (Region)') }}</span>
            <input v-model="form.s3Region" type="text" :disabled="busy" placeholder="us-east-1">
          </label>
        </div>
        <div class="sync-grid-2">
          <label class="sync-input-field">
            <span>{{ t('存储桶 (Bucket)') }}</span>
            <input v-model="form.s3Bucket" type="text" :disabled="busy">
          </label>
          <label class="sync-input-field">
            <span>{{ t('路径前缀（可选）') }}</span>
            <input v-model="form.s3Prefix" type="text" :disabled="busy" placeholder="weave/">
          </label>
        </div>
        <div class="sync-grid-2">
          <label class="sync-input-field">
            <span>{{ t('Access Key') }}</span>
            <input v-model="form.s3AccessKey" type="text" :disabled="busy" autocomplete="off">
          </label>
          <label class="sync-input-field">
            <span>{{ t('Secret Key') }}</span>
            <input v-model="form.s3SecretKey" type="password" :disabled="busy" autocomplete="new-password"
              :placeholder="status.config?.hasSecretKey ? t('已保存，留空保持不变') : ''">
          </label>
        </div>
        <label class="settings-field">
          <span>{{ t('使用 Path-Style 访问') }}</span>
          <input v-model="form.s3PathStyle" type="checkbox" role="switch" :disabled="busy">
        </label>
      </template>

      <label class="settings-field">
        <span>{{ t('AES-256-GCM 端到端加密') }}</span>
        <input v-model="form.encrypted" type="checkbox" role="switch" :disabled="busy">
      </label>

      <label v-if="form.encrypted" class="sync-input-field">
        <span>{{ t('加密口令') }}</span>
        <input v-model="form.passphrase" type="password" :disabled="busy" autocomplete="new-password"
          :placeholder="status.config?.hasPassphrase ? t('已保存，留空保持不变') : t('输入用于派生成对称密钥的口令')">
      </label>

      <p class="settings-note sync-security-note">
        {{ t('同步凭证与加密口令仅保存在本机 0600 独立文件中，绝不写入 workspace.db 或 .parallel 备份文件。') }}
      </p>

      <div class="sync-actions">
        <button type="submit" class="button primary" :disabled="busy">
          {{ t(saving ? '正在保存…' : '保存同步配置') }}
        </button>
        <button type="button" class="button quiet" :disabled="!canSyncNow" @click="runSyncNow">
          {{ t(syncing ? '正在同步…' : '立即同步') }}
        </button>
        <button v-if="status.configured" type="button" class="settings-data-button sync-danger-btn" :disabled="busy"
          @click="clearConfig">
          {{ t(clearing ? '正在清除…' : '清除配置') }}
        </button>
      </div>

      <p v-if="formNotice" class="sync-status-msg" role="status">{{ formNotice }}</p>
      <p v-if="formError" class="settings-data-error" role="alert">{{ formError }}</p>
    </form>

    <section class="sync-metrics-box" data-testid="sync-metrics" :aria-label="t('同步状态指标')">
      <div class="sync-metrics-head">
        <h3>{{ t('同步状态') }}</h3>
        <code class="sync-client-id" :title="status.clientId">{{ status.clientId }}</code>
      </div>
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
          <span>{{ t('已防成环') }}</span>
          <strong data-testid="sync-metric-cycles">{{ lastResult?.cyclesPrevented ?? 0 }}</strong>
        </div>
        <div class="sync-metric">
          <span>{{ t('图片块') }}</span>
          <strong data-testid="sync-metric-blobs">{{ blobMetric }}</strong>
        </div>
      </div>
      <p v-if="status.lastSyncError" class="settings-data-error sync-last-err" role="alert">{{ status.lastSyncError }}</p>
    </section>

    <section class="sync-jsonl-box" data-testid="sync-jsonl-section" :aria-label="t('Git 友好 JSONL 投影')">
      <h3>{{ t('Git 友好 JSONL 同步') }}</h3>
      <p class="settings-note sync-jsonl-desc">{{ t('按确定性顺序导出或导入 projects / tasks / dependencies.jsonl，适合 Git 版本管理。') }}</p>
      <label class="sync-input-field">
        <span>{{ t('JSONL 目录路径（可选）') }}</span>
        <input v-model="jsonlDir" type="text" :disabled="!!jsonlBusy"
          :placeholder="t('留空导出内存快照，或填入本机 Git 仓库目录')">
      </label>
      <div class="sync-actions">
        <button type="button" class="settings-data-button" :disabled="!!jsonlBusy" @click="runJsonlExport">
          {{ t(jsonlBusy === 'export' ? '正在导出…' : '导出 JSONL') }}
        </button>
        <button type="button" class="settings-data-button" :disabled="!!jsonlBusy" @click="runJsonlImport">
          {{ t(jsonlBusy === 'import' ? '正在导入…' : '导入 JSONL') }}
        </button>
        <button type="button" class="text-button" @click="showInlineJsonl = !showInlineJsonl">
          {{ t(showInlineJsonl ? '收起内联粘贴' : '内联 JSONL 粘贴') }}
        </button>
      </div>
      <div v-if="lastJsonlExport && !lastJsonlExport.directory" class="sync-jsonl-downloads">
        <button type="button" class="settings-data-button" @click="downloadJsonlFile('projects.jsonl', lastJsonlExport.projectsJsonl)">projects.jsonl</button>
        <button type="button" class="settings-data-button" @click="downloadJsonlFile('tasks.jsonl', lastJsonlExport.tasksJsonl)">tasks.jsonl</button>
        <button type="button" class="settings-data-button" @click="downloadJsonlFile('dependencies.jsonl', lastJsonlExport.dependenciesJsonl)">dependencies.jsonl</button>
      </div>
      <div v-if="showInlineJsonl" class="sync-inline-jsonl">
        <label class="sync-input-field">
          <span>projects.jsonl</span>
          <textarea v-model="inlineProjectsJsonl" rows="2" :disabled="!!jsonlBusy"></textarea>
        </label>
        <label class="sync-input-field">
          <span>tasks.jsonl</span>
          <textarea v-model="inlineTasksJsonl" rows="3" :disabled="!!jsonlBusy"></textarea>
        </label>
        <label class="sync-input-field">
          <span>dependencies.jsonl</span>
          <textarea v-model="inlineDependenciesJsonl" rows="2" :disabled="!!jsonlBusy"></textarea>
        </label>
      </div>
      <p v-if="jsonlNotice" class="sync-status-msg" role="status">{{ jsonlNotice }}</p>
      <p v-if="jsonlError" class="settings-data-error" role="alert">{{ jsonlError }}</p>
    </section>
  </template>

  <div v-else-if="loadError" class="settings-note">
    <p class="settings-data-error" role="alert">{{ loadError }}</p>
    <button type="button" class="settings-data-button sync-retry" @click="retry++">{{ t('重试') }}</button>
  </div>
  <p v-else class="settings-note" role="status">{{ t('正在读取同步状态…') }}</p>
</template>

<style scoped>
.sync-intro { margin: 0 0 12px; font-size: 13px; line-height: 1.6; color: var(--ui-muted); }
.sync-form { display: flex; flex-direction: column; gap: 6px; }
.sync-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.sync-input-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-block: 4px;
  font-size: 12px;
  color: var(--ui-muted);
}
.sync-input-field input,
.sync-input-field textarea {
  width: 100%;
  padding: 6px 9px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-control);
  background: var(--ui-surface-subtle);
  color: var(--ui-ink);
  font-size: 12.5px;
  font-family: inherit;
}
.sync-input-field textarea {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  resize: vertical;
}
.sync-security-note { margin: 4px 0 6px; font-size: 11.5px; line-height: 1.5; }
.sync-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 6px; }
.sync-danger-btn { color: var(--ui-danger); }
.sync-status-msg { margin: 6px 0 0; font-size: 12px; color: var(--ui-done); }
.sync-metrics-box,
.sync-jsonl-box {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--ui-line-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sync-metrics-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.sync-metrics-box h3,
.sync-jsonl-box h3 { margin: 0; font-size: 13px; font-weight: 650; }
.sync-client-id {
  max-width: 190px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 6px;
  border-radius: var(--ui-radius-xs);
  background: var(--ui-control);
  color: var(--ui-muted);
  font-size: 11px;
}
.sync-metrics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(112px, 1fr));
  gap: 8px;
}
.sync-metric {
  padding: 8px 10px;
  border: 1px solid var(--ui-line-subtle);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface-subtle);
}
.sync-metric span { display: block; font-size: 11px; color: var(--ui-muted); }
.sync-metric strong { display: block; margin-top: 2px; font-size: 13px; font-variant-numeric: tabular-nums; color: var(--ui-ink); }
.sync-last-err { margin: 4px 0 0; font-size: 12px; }
.sync-jsonl-desc { margin: 0; }
.sync-jsonl-downloads { display: flex; flex-wrap: wrap; gap: 6px; }
.sync-inline-jsonl { display: flex; flex-direction: column; gap: 6px; }
.sync-retry { margin-top: 8px; }
@media (max-width: 540px) {
  .sync-grid-2 { grid-template-columns: 1fr; }
}
</style>
