<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import EditorDialog from './EditorDialog.vue'
import Icon from './Icon.vue'
import type { Placement, Task } from './model'
import { duplicateMoveTargetTitles, findMoveTargets, moveTargetPath } from './moveTargets'
import { topicKey } from './outline'
import { placement } from './topicPlacement'
import { t } from './locale'
import type { Outline, Topic } from './outline'

const props = defineProps<{ roots: Task[]; graph: Outline; busy: boolean; error: string }>()
const emit = defineEmits<{ move: [target: Placement]; close: [] }>()
const pageSize = 24
const search = ref('')
const query = ref('')
let timer = 0
const page = ref(0)
const input = ref<HTMLInputElement>()
const list = ref<HTMLElement>()
const submit = ref<HTMLButtonElement>()
const cursor = ref('')
type Row = { topic: Topic; path: ReturnType<typeof moveTargetPath>; idLabel?: string }
const picked = shallowRef<Row>()
const excluded = computed(() => new Set(props.roots.map(task => topicKey(task.id))))
const results = computed(() => findMoveTargets(props.graph, excluded.value, query.value))
const pages = computed(() => Math.max(1, Math.ceil(results.value.length / pageSize)))
const offset = computed(() => Math.min(page.value, pages.value - 1) * pageSize)
const rows = computed<Row[]>(() => {
  const slice = results.value.slice(offset.value, offset.value + pageSize)
  const duplicates = duplicateMoveTargetTitles(slice)
  return slice.map(topic => ({
    topic,
    path: moveTargetPath(props.graph, topic),
    idLabel: topic.task && duplicates.has(topic.title) ? '#' + topic.task.id : undefined,
  }))
})
const chosen = computed(() => {
  const value = picked.value
  return value && rows.value.find(row => row.topic.key === value.topic.key &&
    row.topic.title === value.topic.title && row.path.key === value.path.key && row.path.full === value.path.full)
})
const tabStop = computed(() => rows.value.some(row => row.topic.key === cursor.value) ? cursor.value : rows.value[0]?.topic.key)

const flush = () => { clearTimeout(timer); query.value = search.value }
function resetChoice() {
  picked.value = undefined
  cursor.value = ''
  if (list.value) list.value.scrollTop = 0
}
watch(search, (value, _, onCleanup) => {
  page.value = 0
  resetChoice()
  if (!value.trim()) { query.value = ''; return }
  timer = setTimeout(() => { query.value = value }, 60)
  onCleanup(() => clearTimeout(timer))
}, { flush: 'sync' })
watch(pages, count => { page.value = Math.min(page.value, count - 1) })
watch(chosen, (value, previous) => {
  if (value || !previous) return
  picked.value = undefined
  if (document.activeElement === submit.value) input.value?.focus()
})

const focusRow = (index: number) => list.value?.querySelectorAll<HTMLButtonElement>('button')[index]?.focus()
function changePage(step: number) {
  page.value = Math.max(0, Math.min(pages.value - 1, page.value + step))
  resetChoice()
  void nextTick(() => focusRow(0))
}
function pick(row: Row) {
  picked.value = row
  void nextTick(() => submit.value?.focus())
}
function keys(event: KeyboardEvent) {
  if (props.busy || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return
  const searching = event.target === input.value, k = event.key
  if (searching && k === 'Escape') { event.preventDefault(); event.stopPropagation(); emit('close'); return }
  const step = k === 'ArrowDown' ? 1 : k === 'ArrowUp' ? -1 : 0
  if (searching && (k === 'Enter' || step)) flush()
  if (searching && k === 'Enter') { event.preventDefault(); if (rows.value.length) pick(rows.value[0]); return }
  if (!step || !rows.value.length) return
  event.preventDefault()
  if (searching) focusRow(step > 0 ? 0 : rows.value.length - 1)
  else {
    const position = rows.value.findIndex(row => row.topic.key === cursor.value) + step
    if (position < 0) input.value?.focus()
    else focusRow(Math.min(position, rows.value.length - 1))
  }
}
function confirm() {
  if (props.busy || !chosen.value) return
  const target = placement(props.graph, chosen.value.topic.key, 'child')
  if (target) emit('move', target)
}
</script>

<template>
  <EditorDialog :title="roots.length > 1 ? t('移动 {count} 个分支', { count: roots.length }) : t('移动主题')"
    :busy @close="emit('close')" @submit="confirm">
    <label class="field"><span>{{ t('搜索目标') }}</span>
      <input ref="input" v-model="search" autofocus type="search" maxlength="140" :readonly="busy"
        :placeholder="t('项目、分支或 #编号')" @keydown="keys">
    </label>
    <div v-if="error" class="form-error move-error" role="alert">{{ error }}</div>
    <div v-if="rows.length" ref="list" class="move-targets" role="group" :aria-label="t('移动目标')" @keydown="keys">
      <button v-for="row in rows" :key="row.topic.key" type="button" :disabled="busy" :title="row.path.full || undefined"
        :data-color="row.topic.project?.color"
        :aria-label="row.topic.title" :aria-description="[row.path.full, row.idLabel].filter(Boolean).join(' · ') || undefined"
        :aria-pressed="chosen?.topic.key === row.topic.key" :tabindex="tabStop === row.topic.key ? 0 : -1"
        @focus="cursor = row.topic.key" @click="pick(row)" @dblclick="picked = row; confirm()">
        <Icon :name="row.topic.task ? 'branch' : 'project'" :size="16" />
        <span class="move-target-text"><strong>{{ row.topic.title }}</strong><small v-if="row.path.label">{{ row.path.label }}</small></span>
        <small v-if="row.idLabel" class="move-target-id">{{ row.idLabel }}</small>
      </button>
    </div>
    <div v-if="pages > 1" class="move-pages" :aria-label="t('移动目标分页')">
      <button type="button" class="icon-button" :aria-label="t('上一页目标')" :disabled="busy || page === 0" @click="changePage(-1)">
        <Icon name="chevron" :size="15" class="move-prev-icon" />
      </button>
      <span aria-live="polite">{{ offset + 1 }}–{{ offset + rows.length }} / {{ results.length }}</span>
      <button type="button" class="icon-button" :aria-label="t('下一页目标')" :disabled="busy || page >= pages - 1" @click="changePage(1)">
        <Icon name="chevron" :size="15" />
      </button>
    </div>
    <p v-if="!rows.length" class="dim move-empty">{{ t('未找到可用的目标。') }}</p>
    <template #submit><button ref="submit" class="button primary" type="submit" :disabled="busy || !chosen">
      {{ t(chosen && !chosen.topic.task ? '移至项目顶层' : '移动为子主题') }}
    </button></template>
  </EditorDialog>
</template>

<style>
.move-targets {
  display: grid;
  gap: 2px;
  max-height: min(250px, 40dvh);
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  margin-top: 8px;
  padding: 2px;
}
.move-targets button {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  min-height: 36px;
  padding: 7px 9px;
  border: 0;
  border-radius: var(--ui-radius-control);
  background: transparent;
  text-align: left;
  transition: transform var(--micro-time) var(--motion-ease);
}
.move-targets button:active:not(:disabled) { transform: scale(.988); }
.move-targets button > svg { flex: none; color: var(--project-ink, var(--ui-muted)); }
.move-targets button:hover:not(:disabled) { background: var(--ui-hover); }
.move-targets button[aria-pressed="true"] { background: var(--ui-selection); color: var(--ui-brand); }
[data-motion="reduced"] .move-targets button:active:not(:disabled) { transform: none; }
.move-target-text { display: grid; gap: 2px; flex: 1; min-width: 0; }
.move-target-text :is(strong, small) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.move-target-text strong { font-size: 13px; font-weight: 600; }
.move-target-text small, .move-target-id { color: var(--ui-muted); font-size: 11px; }
.move-target-id { flex: none; font-variant-numeric: tabular-nums; }
.move-pages {
  display: flex;
  justify-content: end;
  align-items: center;
  gap: 5px;
  color: var(--ui-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.move-pages .icon-button { width: 28px; height: 28px; }
.move-prev-icon { transform: rotate(180deg); }
.move-empty { margin: 12px 0 0; }
.move-error { margin-top: 8px; }
</style>
