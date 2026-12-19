<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ApiError, message, send, writeReplyUncertain } from './api'
import type { Change } from './model'

interface TrashedBranch {
  id: number
  version: number
  title: string
  project: string
  taskCount: number
  removedOn: number
  revision: number
  isProject?: boolean
}

const props = defineProps<{ t: (text: string, vars?: Record<string, string | number>) => string }>()
const entries = ref<TrashedBranch[]>([])
const next = ref(0)
const loading = ref(true)
const restoring = ref<string>()
const emptying = ref(false)
const confirmingEmpty = ref(false)
const inboxOption = ref<number>()
const failure = ref('')
const notice = ref('')
const attempts = new Map<string, string>()
const entryPath = (entry: TrashedBranch) => 'trash/' + (entry.isProject ? 'projects/' : '') + entry.id
const needsInbox = (entry: TrashedBranch) => !entry.isProject && (!entry.project || inboxOption.value === entry.id)

interface EmptyTrashReply {
  revision: number
  deletedTasks?: number
  deletedProjects?: number
  deletedImages?: number
  deletedDependencies?: number
}

async function emptyTrash() {
  if (emptying.value || loading.value || restoring.value) return
  emptying.value = true
  failure.value = ''
  notice.value = ''
  try {
    await send<EmptyTrashReply>('v1/trash', 'DELETE')
    entries.value = []
    next.value = 0
    inboxOption.value = undefined
    confirmingEmpty.value = false
    attempts.clear()
    notice.value = props.t('回收站已清空')
  } catch (error) {
    failure.value = message(error)
  } finally {
    emptying.value = false
  }
}

async function load(before = 0) {
  loading.value = true
  failure.value = ''
  try {
    const data = await send<{ branches: TrashedBranch[]; projects?: TrashedBranch[]; nextBefore?: number }>('trash' + (before ? '?before=' + before : ''))
    const items = [...data.branches, ...(data.projects ?? []).map(project => ({ ...project, isProject: true }))]
      .sort((a, b) => b.revision - a.revision)
    entries.value = before ? [...entries.value, ...items] : items
    next.value = data.nextBefore ?? 0
  } catch (error) { failure.value = message(error) }
  finally { loading.value = false }
}

async function restore(entry: TrashedBranch, toInbox = false) {
  if (restoring.value || loading.value) return
  const path = entryPath(entry)
  const key = [path, entry.version, toInbox].join(':')
  const clientId = attempts.get(key) ?? crypto.randomUUID()
  attempts.set(key, clientId)
  restoring.value = path
  failure.value = ''
  notice.value = ''
  try {
    const fields = entry.isProject ? { version: entry.version } : { version: entry.version, clientId, toInbox }
    const result = await send<Change>(path + '/restore', 'POST', fields)
    attempts.delete(key)
    entries.value = entries.value.filter(item => entryPath(item) !== path)
    if (!entry.isProject && inboxOption.value === entry.id) inboxOption.value = undefined
    if (entry.isProject) {
      notice.value = result.missingDependencies
        ? props.t('项目已恢复，已失效的 {count} 条依赖已略过', { count: result.missingDependencies })
        : props.t('项目已恢复')
    } else notice.value = props.t(toInbox ? '已恢复到收集箱' : '已恢复到原位置')
  } catch (error) {
    if (!writeReplyUncertain(error)) attempts.delete(key)
    failure.value = message(error)
    if (!entry.isProject && error instanceof ApiError && error.status === 422 && !toInbox) inboxOption.value = entry.id
    if (error instanceof ApiError && [404, 409].includes(error.status)) await load()
  } finally { restoring.value = undefined }
}

onMounted(() => { void load() })
</script>

<template>
  <p v-if="loading && !entries.length" class="settings-note" role="status">{{ t('正在读取回收站…') }}</p>
  <p v-else-if="!entries.length && !failure && !next" class="settings-note">{{ t('回收站为空') }}</p>
  <div v-if="entries.length && !confirmingEmpty" class="settings-field settings-data-row trash-actions">
    <span class="settings-note">{{ t('永久删除回收站内容并释放本地存储空间。') }}</span>
    <button type="button" class="settings-data-button trash-danger" :disabled="loading || !!restoring || emptying"
      @click="confirmingEmpty = true">{{ t('清空回收站') }}</button>
  </div>
  <div v-else-if="confirmingEmpty" class="settings-field settings-data-row trash-confirm" role="alert">
    <span class="settings-note">{{ t('确定永久清空回收站？此操作无法撤销。') }}</span>
    <div class="trash-confirm-actions">
      <button type="button" class="settings-data-button" :disabled="emptying" @click="confirmingEmpty = false">{{ t('取消') }}</button>
      <button type="button" class="settings-data-button trash-danger" :disabled="emptying" @click="emptyTrash">{{ t(emptying ? '正在清空…' : '确认清空') }}</button>
    </div>
  </div>
  <div v-for="entry in entries" :key="entryPath(entry)" class="settings-field settings-data-row trash-row">
    <div class="trash-entry">
      <h3>{{ entry.title }}</h3>
      <p>{{ entry.isProject ? t('项目') : entry.project || t('原项目已移除') }}<span v-if="entry.isProject || entry.taskCount > 1"> · {{ t('{count} 项', { count: entry.taskCount }) }}</span>
        · {{ new Date(entry.removedOn * 1000).toLocaleDateString() }}</p>
    </div>
    <button v-if="!needsInbox(entry)" type="button" class="settings-data-button"
      :aria-label="t('恢复') + ' ' + entry.title" :disabled="loading || !!restoring || emptying" @click="restore(entry)">{{ t('恢复') }}</button>
    <button v-else type="button" class="settings-data-button" :aria-label="t('恢复到收集箱') + ' ' + entry.title"
      :disabled="loading || !!restoring || emptying" @click="restore(entry, true)">{{ t('恢复到收集箱') }}</button>
  </div>
  <p v-if="entries.some(needsInbox)" class="settings-note">{{ t('恢复到收集箱时，会保留分支和图片，移除已不存在的前置关系。') }}</p>
  <p v-if="failure" class="settings-note settings-data-error" role="alert">{{ failure }}
    <button type="button" class="text-button" :disabled="loading || !!restoring || emptying" @click="load()">{{ t('刷新') }}</button>
  </p>
  <p v-if="notice" class="settings-note" role="status">{{ notice }}</p>
  <button v-if="next" type="button" class="settings-data-button" :disabled="loading || !!restoring || emptying"
    @click="load(next)">{{ t('加载更多') }}</button>
</template>

<style scoped>
.trash-row, .trash-actions, .trash-confirm { gap: 12px; }
.trash-entry { min-width: 0; overflow-wrap: anywhere; }
.trash-row button, .trash-actions button, .trash-confirm-actions { flex-shrink: 0; }
.trash-confirm-actions { display: flex; gap: 6px; }
.trash-danger { color: var(--ui-danger); }
.trash-danger:hover:not(:disabled) { background: var(--ui-danger-tint); color: var(--ui-danger-hover); }
</style>
