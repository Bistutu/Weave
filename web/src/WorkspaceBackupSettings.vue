<script setup lang="ts">
import { watch } from 'vue'
import { workspaceResourceURL } from './api'
import { useWorkspaceBackup } from './useWorkspaceBackup'

const props = defineProps<{ active: boolean; t: (text: string) => string }>()
const { input, selectedFile, pending, notice, error, retry, chooseFile, transferBackup, recoverImport } =
  useWorkspaceBackup()
watch(() => props.active, active => { if (active) void recoverImport() }, { immediate: true })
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
      <p v-if="pending || notice" class="settings-note" role="status">
        {{ pending === 'save' ? t('正在生成备份…') : pending === 'import' ? t('正在导入…') : notice }}
      </p>
      <p v-if="error" class="settings-note settings-data-error" role="alert">{{ error }}</p>
    </section>
  </Transition>
</template>
