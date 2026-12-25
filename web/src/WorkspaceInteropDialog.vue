<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { message } from './api'
import { exportScenePngBlob, exportSceneSvgBlob, readExportPalette, triggerBlobDownload } from './canvasExport'
import { detectInteropFormat, exportFormatURL, importInteropFile, importInteropText, interopFormats } from './interopApi'
import type { InteropFormat, InteropImportResult, MermaidFormat } from './interopApi'
import { currentLocale, t } from './locale'
import type { Project, Task, TaskIndex } from './model'
import { layoutOutline, scopedOutline } from './outline'
import type { MindLayout } from './preferences'
import { announceWorkspaceImport } from './useWorkspaceBackup'
import { isComposing } from './shortcuts'
import { handleTablistKeydown, prefersReducedMotion, trapFocusKeydown } from './focusTrap'

const props = defineProps<{
  projects: readonly Project[]
  tasks: readonly Task[]
  index: TaskIndex
  initialProjectId?: number
  initialTab?: 'export' | 'import'
  cardFontSize: number
  mindLayout?: MindLayout
  theme?: 'light' | 'dark'
  refresh: () => Promise<void>
}>()

const emit = defineEmits<{
  close: []
  imported: [result: InteropImportResult]
}>()

const visible = ref(true)
let closing = false
const interopTabs = ['export', 'import'] as const
const tab = ref<'export' | 'import'>(props.initialTab ?? 'export')
const activeProjects = computed(() => props.projects.filter(p => !p.archived))
const selectedProjectId = ref<number>(
  props.initialProjectId
  ?? activeProjects.value[0]?.id
  ?? props.projects[0]?.id
  ?? 0,
)
watch(() => props.initialProjectId, id => {
  if (id) selectedProjectId.value = id
})

const selectedProject = computed(() => props.projects.find(p => p.id === selectedProjectId.value))
const mermaidStyle = ref<MermaidFormat>('mindmap')
const exportingVisual = ref<'svg' | 'png' | 'html' | ''>('')
const exportStatus = ref('')
const exportError = ref('')

// Import state
const importFormat = ref<InteropFormat>('markdown')
const importTarget = ref<'new' | 'existing'>('new')
const importProjectId = ref<number>(selectedProjectId.value)
const importProjectName = ref('')
const importText = ref('')
const importFile = ref<File>()
const fileInput = ref<HTMLInputElement>()
const importing = ref(false)
const importError = ref('')
const importNotice = ref('')

const canSubmitImport = computed(() => {
  if (importing.value) return false
  if (importTarget.value === 'existing' && !importProjectId.value) return false
  if (importFormat.value === 'xmind') return Boolean(importFile.value)
  return Boolean(importFile.value || importText.value.trim())
})

function onPickFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  importFile.value = file
  importError.value = ''
  importNotice.value = ''
  if (file) {
    const detected = detectInteropFormat(file.name)
    if (detected) importFormat.value = detected
  }
}

async function buildExportScene() {
  const pid = selectedProjectId.value
  const projectList = pid ? props.projects.filter(p => p.id === pid) : [...props.projects]
  const graph = scopedOutline(projectList, [...props.tasks], { projectId: pid || undefined })
  const extra = props.mindLayout && props.mindLayout !== 'right'
    ? (await import('./extraLayouts')).layoutExtraMindScene
    : undefined
  const scene = layoutOutline(graph, new Set(), {
    layout: 'mind',
    mindLayout: props.mindLayout,
    extraLayout: extra,
    index: props.index,
    cardFontSize: props.cardFontSize,
  })
  return { graph, scene }
}

async function exportVisual(kind: 'svg' | 'png' | 'html') {
  if (exportingVisual.value) return
  exportingVisual.value = kind
  exportError.value = ''
  exportStatus.value = ''
  try {
    const { graph, scene } = await buildExportScene()
    const palette = readExportPalette(document.documentElement)
    const baseName = (selectedProject.value?.name || 'weave-map').replace(/[\\/:*?"<>|]/g, '_')
    if (kind === 'svg') {
      const blob = exportSceneSvgBlob(scene, props.index, palette, {
        title: selectedProject.value?.name,
        fontSize: props.cardFontSize,
      })
      triggerBlobDownload(blob, `${baseName}.svg`)
      exportStatus.value = t('已导出 SVG 矢量图')
    } else if (kind === 'png') {
      const blob = await exportScenePngBlob(scene, props.index, palette, {
        scale: 2,
        fontSize: props.cardFontSize,
      })
      triggerBlobDownload(blob, `${baseName}.png`)
      exportStatus.value = t('已导出高清 PNG 图片')
    } else {
      const { exportRoadmapHtmlBlob } = await import('./roadmapShareExport')
      const scopedTasks = selectedProjectId.value
        ? props.tasks.filter(task => task.projectId === selectedProjectId.value)
        : props.tasks
      const blob = exportRoadmapHtmlBlob({
        title: selectedProject.value?.name || t('任务总览'),
        project: selectedProject.value,
        tasks: scopedTasks,
        graph,
        scene,
        index: props.index,
        palette,
        theme: props.theme,
        fontSize: props.cardFontSize,
        locale: currentLocale.value,
      })
      triggerBlobDownload(blob, `${baseName}-roadmap.html`)
      exportStatus.value = t('已导出只读 HTML 路线图网页')
    }
  } catch (error) {
    exportError.value = message(error)
  } finally {
    exportingVisual.value = ''
  }
}

async function submitImport() {
  if (!canSubmitImport.value) return
  importing.value = true
  importError.value = ''
  importNotice.value = ''
  try {
    const options = importTarget.value === 'existing'
      ? { projectId: importProjectId.value }
      : (importProjectName.value.trim() ? { projectName: importProjectName.value.trim() } : undefined)
    let result: InteropImportResult
    if (importFile.value) {
      result = await importInteropFile(importFormat.value, importFile.value, options)
    } else if (importFormat.value !== 'xmind') {
      result = await importInteropText(importFormat.value, importText.value, options)
    } else {
      return
    }
    announceWorkspaceImport(result.revision)
    await props.refresh()
    importNotice.value = t('已导入 {count} 项任务到「{project}」', { count: result.taskCount, project: result.project.name })
    importFile.value = undefined
    importText.value = ''
    if (fileInput.value) fileInput.value.value = ''
    emit('imported', result)
  } catch (error) {
    importError.value = message(error)
  } finally {
    importing.value = false
  }
}
const dialogEl = ref<HTMLElement>()
const tablistEl = ref<HTMLElement>()
const busy = computed(() => importing.value || Boolean(exportingVisual.value))

function requestClose() {
  if (busy.value || closing) return
  closing = true
  if (prefersReducedMotion()) emit('close')
  else visible.value = false
}

function onKeydown(event: KeyboardEvent) {
  if (isComposing(event)) return
  if (trapFocusKeydown(event, dialogEl.value)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    requestClose()
  }
}

function onTablistKeydown(event: KeyboardEvent) {
  handleTablistKeydown(event, interopTabs, tab.value, next => { tab.value = next }, tablistEl.value)
}

onMounted(() => {
  void nextTick(() => dialogEl.value?.focus({ preventScroll: true }))
})
</script>

<template>
  <Transition name="interop-fade" appear @after-leave="emit('close')">
    <div v-if="visible" class="interop-scrim" role="presentation" @pointerdown.self="requestClose">
      <div ref="dialogEl" class="interop-dialog" role="dialog" aria-modal="true" tabindex="-1"
        :aria-label="t('开放格式导入与导出')"
        data-testid="interop-dialog" @keydown="onKeydown">
        <header class="interop-header">
          <h2>{{ t('导入与导出') }}</h2>
          <div ref="tablistEl" class="interop-tabs" role="tablist" :aria-label="t('操作类型')" @keydown="onTablistKeydown">
            <button id="interop-tab-export" type="button" role="tab" :aria-selected="tab === 'export'"
              :tabindex="tab === 'export' ? 0 : -1" aria-controls="interop-panel-export" @click="tab = 'export'">{{ t('导出') }}</button>
            <button id="interop-tab-import" type="button" role="tab" :aria-selected="tab === 'import'"
              :tabindex="tab === 'import' ? 0 : -1" aria-controls="interop-panel-import" @click="tab = 'import'">{{ t('导入') }}</button>
          </div>
          <button type="button" class="icon-button" :aria-label="t('关闭')" :title="t('关闭') + ' (Esc)'"
            :disabled="busy" @click="requestClose">
            <Icon name="close" :size="16" />
          </button>
        </header>

        <div v-if="tab === 'export'" id="interop-panel-export" class="interop-body" role="tabpanel"
          aria-labelledby="interop-tab-export" :aria-label="t('导出')">
          <label class="interop-field">
            <span>{{ t('目标项目') }}</span>
            <select v-model.number="selectedProjectId" :aria-label="t('导出项目')">
              <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
          </label>

          <div class="interop-section">
            <h3>{{ t('文档格式') }}</h3>
            <div class="interop-grid">
              <a v-if="selectedProjectId" :href="exportFormatURL('markdown', selectedProjectId)" class="interop-card" download>
                <strong>Markdown</strong>
                <small>.md</small>
              </a>
              <a v-if="selectedProjectId" :href="exportFormatURL('xmind', selectedProjectId)" class="interop-card" download>
                <strong>XMind</strong>
                <small>.xmind</small>
              </a>
              <a v-if="selectedProjectId" :href="exportFormatURL('opml', selectedProjectId)" class="interop-card" download>
                <strong>OPML</strong>
                <small>.opml</small>
              </a>
              <div v-if="selectedProjectId" class="interop-card interop-mermaid-card">
                <div class="interop-mermaid-head">
                  <strong>Mermaid</strong>
                  <select v-model="mermaidStyle" :aria-label="t('Mermaid 图表类型')">
                    <option value="mindmap">{{ t('思维导图') }}</option>
                    <option value="flowchart">{{ t('流程图') }}</option>
                  </select>
                </div>
                <a :href="exportFormatURL('mermaid', selectedProjectId, mermaidStyle)" class="button quiet" download>
                  <Icon name="export" :size="14" />{{ t('下载 .mmd') }}
                </a>
              </div>
            </div>
          </div>

          <div class="interop-section">
            <h3>{{ t('画布图像（跟随当前主题）') }}</h3>
            <div class="interop-visual-actions">
              <button type="button" class="button quiet" :disabled="!!exportingVisual || !selectedProjectId"
                @click="exportVisual('svg')">
                <Icon name="export" :size="15" />{{ t(exportingVisual === 'svg' ? '正在导出 SVG…' : '导出 SVG 矢量图') }}
              </button>
              <button type="button" class="button quiet" :disabled="!!exportingVisual || !selectedProjectId"
                @click="exportVisual('png')">
                <Icon name="image" :size="15" />{{ t(exportingVisual === 'png' ? '正在导出 PNG…' : '导出高清 PNG 图片') }}
              </button>
              <button type="button" class="button quiet" data-testid="export-roadmap-html-btn"
                :disabled="!!exportingVisual || !selectedProjectId" @click="exportVisual('html')">
                <Icon name="external" :size="15" />{{ t(exportingVisual === 'html' ? '正在生成 HTML…' : '导出只读路线图网页 (.html)') }}
              </button>
            </div>
          </div>

          <p v-if="exportStatus" class="interop-status" role="status">{{ exportStatus }}</p>
          <p v-if="exportError" class="interop-error" role="alert">{{ exportError }}</p>
        </div>

        <form v-else id="interop-panel-import" class="interop-import-form" role="tabpanel"
          aria-labelledby="interop-tab-import" :aria-label="t('导入')" @submit.prevent="submitImport">
          <div class="interop-body">
            <div class="interop-row-2">
              <label class="interop-field">
                <span>{{ t('文件格式') }}</span>
                <select v-model="importFormat" :aria-label="t('导入格式')" :disabled="importing">
                  <option v-for="fmt in interopFormats" :key="fmt.id" :value="fmt.id">{{ fmt.label }} ({{ fmt.ext }})</option>
                </select>
              </label>
              <label class="interop-field">
                <span>{{ t('导入位置') }}</span>
                <select v-model="importTarget" :aria-label="t('导入位置')" :disabled="importing">
                  <option value="new">{{ t('创建为新项目') }}</option>
                  <option v-if="projects.length" value="existing">{{ t('导入到已有项目') }}</option>
                </select>
              </label>
            </div>

            <label v-if="importTarget === 'new'" class="interop-field">
              <span>{{ t('新项目名称（可选）') }}</span>
              <input v-model="importProjectName" type="text" maxlength="60" :disabled="importing"
                :placeholder="t('留空则自动使用文档标题')">
            </label>
            <label v-else class="interop-field">
              <span>{{ t('目标项目') }}</span>
              <select v-model.number="importProjectId" :aria-label="t('导入目标项目')" :disabled="importing">
                <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
              </select>
            </label>

            <div class="interop-file-row">
              <button type="button" class="button quiet" :disabled="importing" @click="fileInput?.click()">
                {{ t('选择文件…') }}
              </button>
              <span class="interop-file-name">{{ importFile ? importFile.name : t('支持 .md / .xmind / .opml / .mmd') }}</span>
              <input ref="fileInput" type="file" hidden accept=".md,.markdown,.xmind,.opml,.xml,.mmd,.mermaid"
                :aria-label="t('导入文件')" @change="onPickFile">
            </div>

            <label v-if="importFormat !== 'xmind'" class="interop-field">
              <span>{{ t('或直接粘贴文本内容') }}</span>
              <textarea v-model="importText" rows="5" :disabled="importing"
                :aria-label="t('导入文本内容')" :placeholder="t('在此粘贴 Markdown / OPML / Mermaid 内容…')"></textarea>
            </label>

            <p v-if="importNotice" class="interop-status" role="status">{{ importNotice }}</p>
            <p v-if="importError" class="interop-error" role="alert">{{ importError }}</p>
          </div>

          <footer class="interop-footer">
            <button type="button" class="button ghost" :disabled="busy" @click="requestClose">{{ t('关闭') }}</button>
            <button type="submit" class="button primary" :disabled="!canSubmitImport">
              {{ t(importing ? '正在导入…' : '开始导入') }}
            </button>
          </footer>
        </form>
      </div>
    </div>
  </Transition>
</template>

<style>
.interop-scrim {
  position: fixed;
  inset: 0;
  z-index: 42;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: var(--ui-scrim);
}
.interop-dialog {
  width: min(540px, 100%);
  max-height: min(86vh, 620px);
  display: flex;
  flex-direction: column;
  border: 0;
  border-radius: var(--ui-radius-panel);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-dialog);
  overflow: hidden;
  outline: 2px solid transparent;
}
.interop-fade-enter-active {
  transition: opacity var(--panel-enter-time) var(--motion-ease);
}
.interop-fade-leave-active {
  transition: opacity var(--panel-exit-time) var(--motion-ease);
  pointer-events: none;
}
.interop-fade-enter-active .interop-dialog {
  transition: opacity var(--panel-enter-time) var(--motion-ease), transform var(--panel-enter-time) var(--motion-ease);
}
.interop-fade-leave-active .interop-dialog {
  transition: opacity var(--panel-exit-time) var(--motion-ease), transform var(--panel-exit-time) var(--motion-ease);
}
.interop-fade-enter-from,
.interop-fade-leave-to {
  opacity: 0;
}
.interop-fade-enter-from .interop-dialog {
  opacity: 0;
  transform: translateY(8px) scale(.975);
}
.interop-fade-leave-to .interop-dialog {
  opacity: 0;
  transform: translateY(4px) scale(.985);
}
[data-motion="reduced"] .interop-fade-enter-active,
[data-motion="reduced"] .interop-fade-leave-active,
[data-motion="reduced"] .interop-fade-enter-active .interop-dialog,
[data-motion="reduced"] .interop-fade-leave-active .interop-dialog {
  transition: none;
}
.interop-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 18px 10px;
  border-bottom: 1px solid var(--ui-line-subtle);
}
.interop-header h2 { margin: 0; font-size: 15.5px; font-weight: 600; letter-spacing: -.015em; flex: 1; }
.interop-tabs {
  display: inline-flex;
  padding: 3px;
  border-radius: 9px;
  background: var(--ui-segment-track);
  box-shadow: inset 0 0 0 1px var(--ui-border-subtle);
  gap: 2px;
}
.interop-tabs button {
  padding: 4px 12px;
  border: 0;
  border-radius: var(--ui-radius-sm);
  background: transparent;
  color: var(--ui-muted);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.interop-tabs button:hover:not([aria-selected="true"]) { color: var(--ui-ink); }
.interop-tabs button:active:not(:disabled) { transform: scale(.97); }
.interop-tabs button[aria-selected="true"] {
  background: var(--ui-segment-active);
  box-shadow: var(--ui-shadow-xs);
  color: var(--ui-ink);
  font-weight: 600;
}
.interop-import-form {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.interop-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px 18px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.interop-row-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.interop-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-muted);
}
.interop-field select,
.interop-field input,
.interop-field textarea {
  padding: 7px 10px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-control);
  background-color: var(--ui-surface-subtle);
  color: var(--ui-ink);
  font-size: 13px;
  font-weight: 400;
  font-family: inherit;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), box-shadow var(--micro-time) var(--motion-ease);
}
.interop-field select {
  padding-inline-end: 28px;
  cursor: pointer;
}
.interop-field :is(select, input, textarea):focus,
.interop-mermaid-head select:focus {
  outline: 2px solid transparent;
  border-color: var(--ui-focus);
  background-color: var(--ui-paper);
  box-shadow: var(--ui-focus-ring);
}
.interop-field textarea { font-family: var(--ui-font-mono); font-size: 12px; resize: vertical; }
.interop-section { display: flex; flex-direction: column; gap: 8px; }
.interop-section h3 { margin: 0; font-size: 12px; font-weight: 600; color: var(--ui-muted); }
.interop-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.interop-card {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 12px;
  border: 1px solid var(--ui-border-default);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface-subtle);
  color: var(--ui-ink);
  text-decoration: none;
  font-size: 13px;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.interop-card:hover { background: var(--ui-hover); border-color: var(--ui-brand); }
a.interop-card:active { transform: scale(.97); }
.interop-card small { color: var(--ui-muted); font-size: 11px; font-family: var(--ui-font-mono); }
.interop-mermaid-card {
  grid-column: 1 / -1;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.interop-mermaid-head { display: flex; align-items: center; gap: 8px; }
.interop-mermaid-head select {
  padding: 4px 26px 4px 8px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-sm);
  background-color: var(--ui-paper);
  color: var(--ui-ink);
  font-size: 12px;
  cursor: pointer;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), box-shadow var(--micro-time) var(--motion-ease);
}
.interop-visual-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.interop-file-row { display: flex; align-items: center; gap: 10px; }
.interop-file-name { font-size: 12px; color: var(--ui-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.interop-status { margin: 0; font-size: 12.5px; color: var(--ui-done); }
.interop-error { margin: 0; font-size: 12.5px; color: var(--ui-danger); }
.interop-footer {
  flex: none;
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 11px 18px 14px;
  border-top: 1px solid var(--ui-line-subtle);
}
[data-motion="reduced"] .interop-tabs button:active,
[data-motion="reduced"] a.interop-card:active {
  transform: none;
}
@media (max-width: 760px) {
  .interop-field select,
  .interop-field input,
  .interop-field textarea,
  .interop-mermaid-head select { font-size: 16px; }
}
@media (max-width: 520px) {
  .interop-scrim { padding: 12px; }
  .interop-header { flex-wrap: wrap; gap: 8px; padding: 11px 14px 10px; }
  .interop-body { padding: 14px; }
  .interop-row-2,
  .interop-grid { grid-template-columns: 1fr; }
  .interop-mermaid-card { flex-direction: column; align-items: stretch; }
}
</style>
