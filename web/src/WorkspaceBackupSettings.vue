<script setup lang="ts">
import { watch } from 'vue'
import { workspaceResourceURL } from './api'
import { formatSnapshotBytes } from './dailyViews'
import { useWorkspaceBackup } from './useWorkspaceBackup'

const props = defineProps<{ active: boolean; t: (text: string) => string }>()
const { input, selectedFile, pending, notice, error, retry, snapshots, snapshotsLoading, chooseFile, transferBackup, recoverImport, loadSnapshots, createSnapshot } =
  useWorkspaceBackup()
watch(() => props.active, active => { if (active) { void recoverImport(); void loadSnapshots() } }, { immediate: true })
</script>

<template>
  <Transition name="settings-pane" appear>
    <section v-show="active" id="settings-pane-data" class="settings-pane"
      role="tabpanel" aria-labelledby="settings-tab-data" :inert="!active">
      <h2>{{ t('数据') }}</h2>
      <div class="settings-field settings-data-row">
        <div><h3>{{ t('工作区备份') }}</h3><p>{{ t('保存项目、任务、关系和原图。') }}</p></div>
        <button type="button" class="settings-data-button" :disabled="!!pending"
          @click="transferBackup('save')">{{ t('保存备份…') }}</button>
      </div>
      <div class="settings-field settings-data-row">
        <div><h3>{{ t('导出 JSON 数据') }}</h3><p>{{ t('导出不含图片的轻量文本快照。') }}</p></div>
        <a :href="workspaceResourceURL('/api/export')" class="settings-data-button settings-data-link">{{ t('导出数据') }}</a>
      </div>
      <div class="settings-field settings-data-row">
        <div><h3>{{ t('从备份导入') }}</h3><p>{{ t('在当前工作区创建项目副本。') }}</p></div>
        <button type="button" class="settings-data-button" :disabled="!!pending" @click="input?.click()">{{ t('选择文件…') }}</button>
      </div>
      <input ref="input" type="file" accept=".parallel" :aria-label="t('备份文件')" hidden @change="chooseFile">
      <div v-if="selectedFile" class="settings-data-file">
        <span :title="selectedFile.name">{{ selectedFile.name }}</span>
        <button type="button" class="settings-data-button" :disabled="!!pending" @click="transferBackup('import')">
          {{ t(retry ? '重试导入' : '导入副本') }}
        </button>
      </div>
      <div class="settings-field settings-data-row">
        <div><h3>{{ t('本地安全快照') }}</h3><p>{{ t('在本地数据目录生成原子快照，自动保留最近版本。') }}</p></div>
        <button type="button" class="settings-data-button" :disabled="!!pending"
          @click="createSnapshot">{{ t('创建本地快照') }}</button>
      </div>
      <div v-if="snapshots.length || snapshotsLoading" class="settings-snapshots" :aria-label="t('本地快照历史')">
        <div v-for="snap in snapshots" :key="snap.name" class="settings-snapshot-row">
          <span class="settings-snapshot-name" :title="snap.name">{{ snap.name }}</span>
          <small>{{ formatSnapshotBytes(snap.sizeBytes) }} · {{ snap.createdAt.slice(0, 16).replace('T', ' ') }}</small>
        </div>
      </div>
      <p v-if="pending || notice" class="settings-note" role="status">
        {{ pending === 'save' ? t('正在生成备份…') : pending === 'import' ? t('正在导入…') : pending === 'snapshot' ? t('正在创建快照…') : notice }}
      </p>
      <p v-if="error" class="settings-note settings-data-error" role="alert">{{ error }}</p>
    </section>
  </Transition>
</template>

<style>
.settings-snapshots {
  display: grid;
  gap: 4px;
  margin-top: 6px;
  padding: 8px 10px;
  border: 1px solid var(--ui-line-subtle);
  border-radius: var(--ui-radius-control);
  background: var(--ui-surface-subtle);
  max-height: 156px;
  overflow-y: auto;
}
.settings-snapshot-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--ui-ink-secondary);
}
.settings-snapshot-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.settings-snapshot-row small {
  flex: none;
  color: var(--ui-muted);
  font-variant-numeric: tabular-nums;
}
</style>
