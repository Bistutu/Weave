<script setup lang="ts">
import { onMounted, ref } from 'vue'
import Icon from './Icon.vue'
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

  <div v-else-if="!entries.length && !failure && !next" class="trash-empty">
    <span class="trash-empty-icon"><Icon name="trash" :size="22" /></span>
    <strong>{{ t('回收站为空') }}</strong>
    <p>{{ t('删除的任务和项目会暂存于此，随时可以恢复。') }}</p>
  </div>

  <template v-else>
    <div v-if="entries.length && !confirmingEmpty" class="trash-toolbar">
      <div class="trash-toolbar-copy">
        <strong>{{ next ? t('已加载 {count} 项', { count: entries.length }) : t('已删除 {count} 项', { count: entries.length }) }}</strong>
        <span>{{ t('永久删除回收站内容并释放本地存储空间。') }}</span>
      </div>
      <button type="button" class="button quiet danger-text settings-btn trash-danger"
        :disabled="loading || !!restoring || emptying" @click="confirmingEmpty = true">{{ t('清空回收站') }}</button>
    </div>

    <div v-else-if="confirmingEmpty" class="trash-confirm" role="alert">
      <span>{{ t('确定永久清空回收站？此操作无法撤销。') }}</span>
      <div class="trash-confirm-actions">
        <button type="button" class="button quiet settings-btn" :disabled="emptying" @click="confirmingEmpty = false">{{ t('取消') }}</button>
        <button type="button" class="button danger settings-btn" :disabled="emptying" @click="emptyTrash">{{ t(emptying ? '正在清空…' : '确认清空') }}</button>
      </div>
    </div>

    <div v-if="entries.length" class="settings-card">
      <div v-for="entry in entries" :key="entryPath(entry)" class="settings-field settings-row trash-row">
        <div class="settings-row-copy trash-entry">
          <div class="trash-title-line">
            <span class="settings-row-title">{{ entry.title }}</span>
            <span class="trash-badge" :data-kind="entry.isProject ? 'project' : 'task'">
              {{ t(entry.isProject ? '项目' : entry.taskCount > 1 ? '分支' : '任务') }}
            </span>
          </div>
          <p v-if="entry.isProject">
            {{ t('{count} 项任务', { count: entry.taskCount }) }} · {{ new Date(entry.removedOn * 1000).toLocaleDateString() }}
          </p>
          <p v-else>
            {{ entry.project || t('原项目已移除') }}<span v-if="entry.taskCount > 1"> · {{ t('{count} 项', { count: entry.taskCount }) }}</span>
            · {{ new Date(entry.removedOn * 1000).toLocaleDateString() }}
          </p>
        </div>
        <button v-if="!needsInbox(entry)" type="button" class="button quiet settings-btn"
          :aria-label="t('恢复') + ' ' + entry.title" :disabled="loading || !!restoring || emptying" @click="restore(entry)">{{ t('恢复') }}</button>
        <button v-else type="button" class="button quiet settings-btn" :aria-label="t('恢复到收集箱') + ' ' + entry.title"
          :disabled="loading || !!restoring || emptying" @click="restore(entry, true)">{{ t('恢复到收集箱') }}</button>
      </div>
    </div>

    <p v-if="entries.some(needsInbox)" class="settings-note">{{ t('恢复到收集箱时，会保留分支和图片，移除已不存在的前置关系。') }}</p>
  </template>

  <p v-if="failure" class="settings-note settings-data-error" role="alert">{{ failure }}
    <button type="button" class="text-button" :disabled="loading || !!restoring || emptying" @click="load()">{{ t('刷新') }}</button>
  </p>
  <p v-if="notice" class="settings-note" role="status">{{ notice }}</p>
  <button v-if="next" type="button" class="button quiet settings-btn trash-more" :disabled="loading || !!restoring || emptying"
    @click="load(next)">{{ t('加载更多') }}</button>
</template>

<style scoped>
.trash-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 8px;
  padding: 44px 20px;
  border: 1px dashed var(--ui-line);
  border-radius: var(--ui-radius-lg);
  background: var(--ui-surface-subtle);
}
.trash-empty-icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: var(--ui-radius-menu);
  background: var(--ui-control);
  color: var(--ui-muted);
}
.trash-empty strong { font-size: 14px; font-weight: 600; color: var(--ui-ink); }
.trash-empty p { margin: 0; font-size: 12.5px; color: var(--ui-muted); text-wrap: pretty; }
.trash-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  padding: 10px 14px;
  border: 1px solid var(--ui-border-subtle);
  border-radius: var(--ui-radius-lg);
  background: var(--ui-surface-subtle);
}
.trash-toolbar-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.trash-toolbar-copy strong { font-size: 13px; font-weight: 600; color: var(--ui-ink); font-variant-numeric: tabular-nums; }
.trash-toolbar-copy span { font-size: 12px; color: var(--ui-muted); text-wrap: pretty; }
.trash-confirm {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 12px;
  padding: 10px 14px;
  border: 1px solid var(--ui-danger);
  border-color: color-mix(in srgb, var(--ui-danger) 28%, transparent);
  border-radius: var(--ui-radius-lg);
  background: var(--ui-danger-tint);
  font-size: 12.5px;
  color: var(--ui-danger);
}
.trash-confirm-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.trash-toolbar .settings-btn,
.trash-confirm .settings-btn,
.trash-row .settings-btn { border-radius: var(--ui-radius-sm); }
.trash-entry { min-width: 0; overflow-wrap: anywhere; }
.trash-entry p { font-variant-numeric: tabular-nums; }
.trash-title-line { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.trash-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: var(--ui-radius-xs);
  background: var(--ui-control);
  color: var(--ui-muted);
  font-size: 10.5px;
  font-weight: 600;
}
.trash-badge[data-kind="project"] {
  background: var(--ui-brand-wash);
  color: var(--ui-brand);
}
.trash-danger:hover:not(:disabled) { background: var(--ui-danger-tint); color: var(--ui-danger-hover); }
.trash-more { margin-top: 12px; }
</style>
