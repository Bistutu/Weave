<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import EditorDialog from './EditorDialog.vue'
import { ApiError, message, send, writeReplyUncertain } from './api'
import { priorityLabels, statusLabels } from './model'
import { t } from './locale'
import type { Project, Task } from './model'

interface TaskRevision {
  task: Task
  operation: string
  savedOn: number
}

const props = defineProps<{ task: Task; tasks: ReadonlyMap<number, Task>; projects: ReadonlyMap<number, Project> }>()
const emit = defineEmits<{ close: [] }>()
const versions = shallowRef<TaskRevision[]>([])
const selected = ref<number>()
const currentVersion = ref<number>()
const nextBefore = ref(0)
const loading = ref(true)
const busy = ref(false)
const notice = ref('')
const failure = ref('')
const relationsUnavailable = ref(false)
const preview = computed(() => versions.value.find(item => item.task.version === selected.value))
let attempt: { target: number; version: number; contentOnly: boolean; requestId: string } | undefined

function taskName(id: number) {
  return props.tasks.get(id)?.title ?? t('已移除的任务')
}

async function load(before = 0) {
  loading.value = true
  failure.value = ''
  try {
    const page = await send<{ currentVersion: number; versions: TaskRevision[]; nextBefore?: number }>(
      'tasks/' + props.task.id + '/versions' + (before ? '?before=' + before : ''))
    versions.value = before ? [...versions.value, ...page.versions] : page.versions
    nextBefore.value = page.nextBefore ?? 0
    if (!before) {
      currentVersion.value = page.currentVersion
      selected.value = undefined
      relationsUnavailable.value = false
    }
  } catch (error) { failure.value = message(error) }
  finally { loading.value = false }
}

function select(version: number) {
  if (relationsUnavailable.value && selected.value !== version) {
    relationsUnavailable.value = false
    failure.value = ''
  }
  selected.value = version
}

async function restore(contentOnly = false) {
  const target = preview.value?.task.version
  const version = currentVersion.value
  if (!target || !version || busy.value || loading.value) return
  busy.value = true
  notice.value = ''
  failure.value = ''
  if (attempt?.target !== target || attempt.version !== version || attempt.contentOnly !== contentOnly) {
    attempt = { target, version, contentOnly, requestId: crypto.randomUUID() }
  }
  try {
    await send('tasks/' + props.task.id + '/versions/' + target + '/restore', 'POST',
      { version, requestId: attempt.requestId, contentOnly: contentOnly || undefined })
    attempt = undefined
    currentVersion.value = undefined
    selected.value = undefined
    notice.value = contentOnly ? t('已恢复版本 {version} 的内容', { version: target }) : t('已恢复版本 {version}', { version: target })
    await load()
  } catch (error) {
    if (!writeReplyUncertain(error)) attempt = undefined
    failure.value = message(error)
    if (error instanceof ApiError) {
      if (error.status === 422 && !contentOnly) {
        relationsUnavailable.value = true
        failure.value = t('原位置或前置关系已变更。仅恢复内容会保留当前位置和前置任务。')
      } else if (error.status === 409 || error.status === 404) {
        currentVersion.value = undefined
        selected.value = undefined
        await load()
        if (currentVersion.value && !failure.value) failure.value = t('任务已更新，历史版本已刷新。请重新选择要恢复的版本。')
      }
    }
  } finally { busy.value = false }
}

function operationLabel(operation: string) {
  if (operation === 'patch') return t('Agent 修改前')
  if (operation === 'restore-version') return t('恢复前')
  if (operation === 'marks') return t('修改标记前')
  return t('编辑前')
}

onMounted(() => { void load() })
</script>

<template>
  <EditorDialog :title="t('版本历史')" :busy close-only :cancel-label="t('完成')" @close="emit('close')" @submit="restore()">
    <p v-if="loading && !versions.length" class="version-note" role="status">{{ t('正在读取版本…') }}</p>
    <p v-else-if="currentVersion === 0" class="version-note">{{ t('任务已移出当前工作区') }}</p>
    <p v-else-if="!versions.length && !failure" class="version-note">{{ t('这项任务还没有历史版本') }}</p>
    <div v-if="versions.length" class="version-list" role="group" :aria-label="t('历史版本')">
      <button v-for="entry in versions" :key="entry.task.version" type="button" class="version-item"
        :aria-pressed="selected === entry.task.version" :disabled="busy" @click="select(entry.task.version)">
        <span>{{ t('版本 {version}', { version: entry.task.version }) }} · {{ operationLabel(entry.operation) }}</span>
        <small>{{ new Date(entry.savedOn * 1000).toLocaleString() }}</small>
      </button>
    </div>
    <button v-if="nextBefore" type="button" class="text-button" :disabled="loading || busy"
      @click="load(nextBefore)">{{ t('加载更早版本') }}</button>
    <section v-if="preview" class="version-preview" :aria-label="t('版本详情')">
      <h3>{{ preview.task.title }}</h3>
      <p>{{ t(statusLabels[preview.task.status]) }}<template v-if="preview.task.priority"> · {{ t(priorityLabels[preview.task.priority]) }}</template><template v-if="preview.task.owner"> · {{ preview.task.owner }}</template></p>
      <p v-if="preview.task.markers?.length">{{ t('表情标记') }} · {{ preview.task.markers.join(' ') }}</p>
      <p v-if="preview.task.projectId !== task.projectId || preview.task.parentId !== task.parentId">
        {{ projects.get(preview.task.projectId)?.name ?? t('已移除的项目') }} ·
        {{ preview.task.parentId ? taskName(preview.task.parentId) : t('主主题') }}
      </p>
      <p v-if="preview.task.dependsOn.length">{{ t('前置任务') }} · {{ preview.task.dependsOn.map(taskName).join(t('、')) }}</p>
      <p v-if="preview.task.notes" class="version-notes">{{ preview.task.notes }}</p>
      <p v-if="preview.task.link">{{ preview.task.link }}</p>
    </section>
    <p v-if="failure" class="form-error" role="alert">{{ failure }}
      <button v-if="currentVersion === undefined" type="button" class="text-button" :disabled="loading || busy" @click="load()">{{ t('重试') }}</button>
    </p>
    <p v-if="notice" class="version-note" role="status">{{ notice }}</p>
    <template v-if="preview && currentVersion" #submit>
      <button class="button" :class="relationsUnavailable ? 'ghost' : 'primary'" type="submit" :disabled="loading || busy">
        {{ t(relationsUnavailable ? '重试完整恢复' : '恢复此版本') }}
      </button>
      <button v-if="relationsUnavailable" class="button primary" type="button" :disabled="loading || busy"
        @click="restore(true)">{{ t('仅恢复内容') }}</button>
    </template>
  </EditorDialog>
</template>

<style scoped>
.version-list { display: grid; gap: 4px; }
.version-item {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
  gap: 4px 8px; padding: 8px 10px; border: 1px solid transparent; border-radius: var(--ui-radius-control);
  background: var(--ui-control); color: var(--ui-ink); text-align: left;
  font-variant-numeric: tabular-nums;
  transition: transform var(--micro-time) var(--motion-ease);
}
.version-item:hover:not(:disabled) { background: var(--ui-hover); }
.version-item:active:not(:disabled) { transform: scale(.988); }
.version-item[aria-pressed="true"] {
  background: var(--ui-selection);
  border-color: color-mix(in srgb, var(--ui-brand) 38%, transparent);
  color: var(--ui-brand);
  font-weight: 600;
}
:global([data-motion="reduced"]) .version-item:active:not(:disabled) { transform: none; }
.version-item small, .version-preview p, .version-note { color: var(--ui-muted); }
.version-note { margin-top: 10px; font-size: 12px; text-wrap: pretty; }
.version-preview { margin-block-start: 12px; padding: 12px; border: 1px solid var(--ui-border-subtle); background: var(--ui-control); border-radius: var(--ui-radius-card); }
.version-preview :is(h3, p) { margin: 0 0 5px; overflow-wrap: anywhere; }
.version-notes { white-space: pre-wrap; }
</style>
