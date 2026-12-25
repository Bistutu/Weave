<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue'
import { api, message, workspaceResourceURL } from './api'
import { formatSnapshotBytes } from './dailyViews'
import { detectInteropFormat, exportFormatURL, importInteropFile } from './interopApi'
import type { InteropFormat } from './interopApi'
import type { Project } from './model'
import { announceWorkspaceImport, useWorkspaceBackup } from './useWorkspaceBackup'

const props = defineProps<{
  active: boolean
  t: (text: string, vars?: Record<string, string | number>) => string
}>()
const { input, selectedFile, pending, notice, error, retry, snapshots, snapshotsLoading, chooseFile, transferBackup, recoverImport, loadSnapshots, createSnapshot } =
  useWorkspaceBackup()

const projects = shallowRef<Project[]>([])
const exportProjectId = ref<number>(0)
const interopInput = ref<HTMLInputElement>()
const interopBusy = ref(false)
const interopNotice = ref('')
const interopError = ref('')

async function loadProjects() {
  try {
    const snap = await api.snapshot()
    projects.value = snap.projects
    if (!exportProjectId.value || !snap.projects.some(p => p.id === exportProjectId.value)) {
      exportProjectId.value = snap.projects.find(p => !p.archived)?.id ?? snap.projects[0]?.id ?? 0
    }
  } catch { /* ignore */ }
}

async function onImportInterop(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file || interopBusy.value) return
  const format: InteropFormat = detectInteropFormat(file.name) ?? 'markdown'
  interopBusy.value = true
  interopNotice.value = ''
  interopError.value = ''
  try {
    const res = await importInteropFile(format, file)
    announceWorkspaceImport(res.revision)
    interopNotice.value = props.t('已导入 {count} 项任务到「{project}」', { count: res.taskCount, project: res.project.name })
    await loadProjects()
  } catch (e) {
    interopError.value = message(e)
  } finally {
    interopBusy.value = false
    if (interopInput.value) interopInput.value.value = ''
  }
}

watch(() => props.active, active => {
  if (active) {
    void recoverImport()
    void loadSnapshots()
    void loadProjects()
  }
}, { immediate: true })
</script>

<template>
  <section v-show="active" id="settings-pane-data" class="settings-pane"
    role="tabpanel" aria-labelledby="settings-tab-data" :inert="!active">
    <div class="settings-section-group">
      <h3 class="settings-group-title">{{ t('工作区备份与恢复') }}</h3>
      <div class="settings-card">
        <div class="settings-field settings-row">
          <div class="settings-row-copy">
            <span class="settings-row-title">{{ t('工作区备份') }}</span>
            <p>{{ t('保存项目、任务、关系和原图。') }}</p>
          </div>
          <button type="button" class="button quiet settings-btn" :disabled="!!pending"
            @click="transferBackup('save')">{{ t('保存备份…') }}</button>
        </div>
        <div class="settings-field settings-row">
          <div class="settings-row-copy">
            <span class="settings-row-title">{{ t('从备份导入') }}</span>
            <p>{{ t('在当前工作区创建项目副本。') }}</p>
          </div>
          <button type="button" class="button quiet settings-btn" :disabled="!!pending" @click="input?.click()">
            {{ t('选择文件…') }}
          </button>
        </div>
        <input ref="input" type="file" accept=".parallel" :aria-label="t('备份文件')" hidden @change="chooseFile">
        <div v-if="selectedFile" class="settings-data-file">
          <span :title="selectedFile.name">{{ selectedFile.name }}</span>
          <button type="button" class="button primary settings-btn" :disabled="!!pending" @click="transferBackup('import')">
            {{ t(retry ? '重试导入' : '导入副本') }}
          </button>
        </div>
        <div class="settings-field settings-row">
          <div class="settings-row-copy">
            <span class="settings-row-title">{{ t('导出 JSON 数据') }}</span>
            <p>{{ t('导出不含图片的轻量文本快照。') }}</p>
          </div>
          <a :href="workspaceResourceURL('/api/export')" class="button quiet settings-btn">{{ t('导出数据') }}</a>
        </div>
      </div>
      <p v-if="pending || notice" class="settings-note" role="status">
        {{ pending === 'save' ? t('正在生成备份…') : pending === 'import' ? t('正在导入…') : pending === 'snapshot' ? t('正在创建快照…') : notice }}
      </p>
      <p v-if="error" class="settings-note settings-data-error" role="alert">{{ error }}</p>
    </div>

    <div class="settings-section-group">
      <h3 class="settings-group-title">{{ t('文档导入与导出') }}</h3>
      <div class="settings-card">
        <div class="settings-field settings-row">
          <div class="settings-row-copy">
            <span class="settings-row-title">{{ t('开放格式导入') }}</span>
            <p>{{ t('支持 Markdown / XMind / OPML / Mermaid 文档。') }}</p>
          </div>
          <button type="button" class="button quiet settings-btn" :disabled="interopBusy" @click="interopInput?.click()">
            {{ t(interopBusy ? '正在导入…' : '导入文档…') }}
          </button>
          <input ref="interopInput" type="file" accept=".md,.markdown,.xmind,.opml,.xml,.mmd,.mermaid"
            :aria-label="t('开放格式文件')" hidden @change="onImportInterop">
        </div>
        <div v-if="projects.length" class="settings-interop-export">
          <div class="settings-interop-select-row">
            <label for="data-export-project" class="settings-row-title">{{ t('按项目导出开放格式') }}</label>
            <select id="data-export-project" :value="exportProjectId" :aria-label="t('选择导出项目')"
              @change="exportProjectId = Number(($event.target as HTMLSelectElement).value)">
              <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </div>
          <div v-if="exportProjectId" class="settings-interop-links">
            <a :href="exportFormatURL('markdown', exportProjectId)" class="button quiet settings-btn" download>Markdown</a>
            <a :href="exportFormatURL('xmind', exportProjectId)" class="button quiet settings-btn" download>XMind</a>
            <a :href="exportFormatURL('opml', exportProjectId)" class="button quiet settings-btn" download>OPML</a>
            <a :href="exportFormatURL('mermaid', exportProjectId, 'mindmap')" class="button quiet settings-btn" download>Mermaid</a>
          </div>
        </div>
      </div>
      <p v-if="interopNotice" class="settings-note" role="status">{{ interopNotice }}</p>
      <p v-if="interopError" class="settings-note settings-data-error" role="alert">{{ interopError }}</p>
    </div>

    <div class="settings-section-group">
      <h3 class="settings-group-title">{{ t('本地安全快照') }}</h3>
      <div class="settings-card">
        <div class="settings-field settings-row">
          <div class="settings-row-copy">
            <span class="settings-row-title">{{ t('本地安全快照') }}</span>
            <p>{{ t('在本机快速留存一份当前数据快照，自动保留最近版本。') }}</p>
          </div>
          <button type="button" class="button quiet settings-btn" :disabled="!!pending"
            @click="createSnapshot">{{ t('创建本地快照') }}</button>
        </div>
        <div v-if="snapshots.length || snapshotsLoading" class="settings-snapshots" :aria-label="t('本地快照历史')">
          <p v-if="snapshotsLoading && !snapshots.length" class="settings-snapshot-loading" aria-live="polite">{{ t('正在读取快照…') }}</p>
          <div v-for="snap in snapshots" :key="snap.name" class="settings-snapshot-row">
            <span class="settings-snapshot-name" :title="snap.name">{{ snap.name }}</span>
            <small>{{ formatSnapshotBytes(snap.sizeBytes) }} · {{ snap.createdAt.slice(0, 16).replace('T', ' ') }}</small>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.settings-data-file {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 14px;
  border-top: 1px solid var(--ui-line-subtle);
  background: var(--ui-control);
  font-size: 12px;
}
.settings-data-file span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ui-ink-secondary);
}
.settings-interop-export {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 11px 14px;
  border-top: 1px solid var(--ui-line-subtle);
}
.settings-interop-select-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.settings-interop-select-row select {
  min-width: 152px;
  max-width: 56%;
  height: 32px;
  padding: 4px 28px 4px 10px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-sm);
  background-color: var(--ui-paper);
  color: var(--ui-ink);
  font-size: 12.5px;
  cursor: pointer;
  transition: border-color var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease), box-shadow var(--micro-time) var(--motion-ease);
}
.settings-interop-select-row select:hover:not(:disabled) {
  background-color: var(--ui-hover);
  border-color: var(--ui-focus);
}
.settings-interop-select-row select:focus {
  outline: 2px solid transparent;
  border-color: var(--ui-focus);
  box-shadow: var(--ui-focus-ring);
}
.settings-interop-links {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.settings-snapshots {
  display: grid;
  gap: 5px;
  padding: 10px 14px;
  border-top: 1px solid var(--ui-line-subtle);
  background: var(--ui-surface-inset);
  background: color-mix(in srgb, var(--ui-control) 42%, var(--ui-surface-subtle));
  max-height: 156px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.settings-snapshot-loading {
  margin: 0;
  font-size: 12px;
  color: var(--ui-muted);
}
.settings-snapshot-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 11.5px;
  color: var(--ui-ink-secondary);
}
.settings-snapshot-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--ui-font-mono);
}
.settings-snapshot-row small {
  flex: none;
  color: var(--ui-muted);
  font-variant-numeric: tabular-nums;
}
</style>
