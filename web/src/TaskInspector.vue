<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import Icon from './Icon.vue'
import TaskImages from './TaskImages.vue'
import { api, ApiError, message } from './api'
import { fetchTaskBacklinks } from './agentCockpit'
import type { TaskBacklink } from './agentCockpit'
import { formatFocusDuration } from './focusTimer'
import { fetchTaskRuns, latestTaskRun, runStatusLabel, safeArtifactLinks, shortCommitSha, submitTaskReview } from './taskRuns'
import type { ReviewDecisionResponse } from './taskRuns'
import { isUploadingImages, observeImageUploads } from './taskAttachments'
import type { ApplyImages } from './taskAttachments'
import { taskState } from './completion'
import { priorities, priorityLabels, statuses, statusLabels } from './model'
import { diagramDestination, taskLocation } from './taskLocation'
import type { AcceptanceCriterion, Priority, Project, RecurrenceRule, Status, Task, TaskImage, TaskIndex, TaskLink, TaskRun } from './model'
import type { TaskDetails, TaskMarks } from './taskUndo'
import { markerGroups, maxTaskMarkers, normalizeMarker, quickMarkers, toggleMarker } from './taskMarks'
import { isSaveShortcut, shortcutLabel } from './shortcuts'
import { recurrenceLabels, recurrenceRules, toDateInputValue } from './dailyViews'
import type { MarkdownBlock } from './markdownNotes'
import { t } from './locale'

const TaskVersionDialog = defineAsyncComponent(() => import('./TaskVersionDialog.vue'))
const DeleteTopicDialog = defineAsyncComponent(() => import('./DeleteTopicDialog.vue'))

const props = defineProps<{
  anchor: Task; projects: ReadonlyMap<number, Project>; index: TaskIndex; busy: boolean; apply: ApplyImages; imagesRevision: number
  locateInMap?: boolean
  saveDetails?: (task: Task, details: TaskDetails) => Promise<unknown>
  allTasks?: Task[]
  writeTask?: (task: Task, mutation: import('./taskUndo').TaskWrite) => Promise<import('./model').Change | undefined>
  refresh?: () => Promise<void>
}>()
const emit = defineEmits<{
  close: []; locate: [number]; edit: [Task]; status: [Task, Status]; marks: [Task, TaskMarks]; ready: []
  reviewed: [ReviewDecisionResponse]
  jumpTask: [number]
  startFocus: [number]
}>()
onMounted(() => { void nextTick(() => emit('ready')) })

const trail = shallowRef<number[]>([])
const direction = ref<'forward' | 'back'>()
const task = computed(() => props.index.tasks.get(trail.value.at(-1) ?? props.anchor.id) ?? props.anchor)
const taskId = computed(() => task.value.id)
const project = computed(() => props.projects.get(task.value.projectId))
const previousTask = computed(() => trail.value.length
  ? props.index.tasks.get(trail.value.at(-2) ?? props.anchor.id) : undefined)
const panel = ref<HTMLElement>()
const heading = ref<HTMLElement>()
const closeButton = ref<HTMLButtonElement>()
const info = ref<Task>()
const scroll = ref<HTMLElement>()
const images = ref<InstanceType<typeof TaskImages>>()
const uploadingImages = ref(isUploadingImages(taskId.value))
const failed = ref('')
const reload = ref(0)
const noImages: readonly TaskImage[] = []
const currentState = computed(() => taskState(task.value, props.index))
const completionSource = computed(() => {
  const id = props.index.completed.get(task.value.parentId)
  return id ? props.index.tasks.get(id) : undefined
})
const waiting = computed(() => props.index.pending.get(taskId.value)?.length ?? 0)
const upstream = computed(() => task.value.dependsOn.flatMap(id => props.index.tasks.get(id) ?? []))
const downstream = computed(() => props.index.dependents.get(taskId.value) ?? [])
const relationLists = computed(() => [
  { label: '前置任务', tasks: upstream.value },
  { label: '后续任务', tasks: downstream.value },
].filter(list => list.tasks.length).map(list => ({
  label: list.label,
  items: list.tasks.map(related => ({
    task: related, state: taskState(related, props.index),
    location: taskLocation(related, props.index, props.projects.get(related.projectId), task.value.projectId),
  })),
})))
const canEdit = computed(() => info.value?.id === taskId.value && info.value.version >= task.value.version && !failed.value && !props.busy)
const versionsOpen = ref(false)
const deletingTask = shallowRef<Task>()
const deletingBusy = ref(false)
const moreOpen = ref(false)
const moreButton = ref<HTMLButtonElement>()
const moreMenu = ref<HTMLElement>()
const editingTitle = ref(false)
const titleDraft = ref('')
const titleInput = ref<HTMLInputElement>()
const savingTitle = ref(false)
const editingNotes = ref(false)
const noteDraft = ref('')
const noteInput = ref<HTMLTextAreaElement>()
const savingNotes = ref(false)
const markerPickerOpen = ref(false)
const markerCatalogOpen = ref(false)
const markerAddButton = ref<HTMLButtonElement>()
const notesTrigger = ref<HTMLElement>()
const customMarker = ref('')
const taskMarkers = computed(() => task.value.markers ?? [])
const markerSet = computed(() => new Set(taskMarkers.value))
const atMarkerLimit = computed(() => taskMarkers.value.length >= maxTaskMarkers)
const mdMod = shallowRef<typeof import('./markdownNotes')>()
watch(() => Boolean(info.value?.notes), hasNotes => {
  if (hasNotes && !mdMod.value) void import('./markdownNotes').then(m => { mdMod.value = m }, () => undefined)
}, { immediate: true })
const noteBlocks = computed<MarkdownBlock[]>(() => {
  const raw = info.value?.notes
  return raw && mdMod.value ? mdMod.value.parseMarkdownNotes(raw) : []
})
const taskTags = computed(() => info.value?.tags ?? task.value.tags ?? [])
const taskLinks = computed<TaskLink[]>(() => {
  const current = info.value
  if (!current) return []
  if (current.links?.length) return current.links
  return current.link ? [{ url: current.link }] : []
})
const newTag = ref('')
const showDefer = ref(false)
const deferInput = ref<HTMLInputElement>()
const addingLink = ref(false)
const linkUrlInput = ref<HTMLInputElement>()
const newLinkUrl = ref('')
const newLinkLabel = ref('')
const savingField = ref(false)
const newCriterion = ref('')
const backlinks = shallowRef<TaskBacklink[]>([])
const taskCriteria = computed<AcceptanceCriterion[]>(() => info.value?.acceptanceCriteria ?? [])
const criteriaDoneCount = computed(() => taskCriteria.value.filter(c => c.done).length)
const criteriaRatio = computed(() => taskCriteria.value.length ? criteriaDoneCount.value / taskCriteria.value.length : 0)
const hasSchedule = computed(() => Boolean(info.value?.dueAt || info.value?.deferUntil || info.value?.recurrenceRule))
const showDeferField = computed(() => Boolean(info.value?.deferUntil || showDefer.value))
const taskFocusSeconds = computed(() => info.value?.focusSeconds ?? task.value.focusSeconds ?? 0)
const runs = shallowRef<TaskRun[]>([])
const latestRun = computed(() => latestTaskRun(runs.value))
const showAllRuns = ref(false)
const reviewNote = ref('')
const reviewingAction = ref<'approve' | 'reject' | ''>('')
const reviewError = ref('')
const showHitlSection = computed(() => Boolean(runs.value.length || task.value.status === 'review' || task.value.activeRun))
const safeArtifacts = computed(() => safeArtifactLinks(latestRun.value?.artifactLinks))
const copiedDeepLink = ref(false)
let copiedLinkTimer = 0

async function copyTaskDeepLink() {
  moreOpen.value = false
  const mod = await import('./deepLinks')
  const url = mod.buildTaskDeepLink(taskId.value)
  await mod.copyDeepLink(url)
  copiedDeepLink.value = true
  clearTimeout(copiedLinkTimer)
  copiedLinkTimer = window.setTimeout(() => { copiedDeepLink.value = false }, 1600)
}

async function decideReview(action: 'approve' | 'reject') {
  if (reviewingAction.value || props.busy || completionSource.value) return
  reviewingAction.value = action
  reviewError.value = ''
  try {
    const res = await submitTaskReview(taskId.value, {
      action,
      note: reviewNote.value,
      version: info.value?.version ?? task.value.version,
      runId: latestRun.value?.id,
    })
    reviewNote.value = ''
    emit('reviewed', res)
    reload.value++
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) await props.refresh?.()
    reviewError.value = message(e)
  } finally {
    reviewingAction.value = ''
  }
}

function formatLinkDisplay(raw: string) {
  try {
    const url = new URL(raw)
    const path = url.pathname === '/' ? '' : url.pathname
    const text = url.host + path
    return text.length > 42 ? text.slice(0, 41) + '…' : text
  } catch { return raw }
}

function buildDetails(current: Task, patch: Partial<TaskDetails>): TaskDetails {
  const links = patch.links ?? (current.links?.length ? current.links : current.link ? [{ url: current.link }] : [])
  return {
    title: patch.title ?? current.title,
    projectId: current.projectId,
    owner: current.owner,
    status: current.status,
    priority: current.priority ?? '',
    markers: current.markers ?? [],
    notes: patch.notes ?? current.notes ?? '',
    link: patch.link ?? links[0]?.url ?? '',
    links,
    dueAt: patch.dueAt !== undefined ? patch.dueAt : (current.dueAt ?? ''),
    deferUntil: patch.deferUntil !== undefined ? patch.deferUntil : (current.deferUntil ?? ''),
    recurrenceRule: patch.recurrenceRule !== undefined ? patch.recurrenceRule : (current.recurrenceRule ?? ''),
    tags: patch.tags ?? current.tags ?? [],
    acceptanceCriteria: patch.acceptanceCriteria !== undefined ? patch.acceptanceCriteria : (current.acceptanceCriteria ?? []),
    dependsOn: current.dependsOn,
  }
}

async function savePatch(patch: Partial<TaskDetails>) {
  const current = info.value
  if (!current || !props.saveDetails || !canEdit.value || savingField.value) return
  savingField.value = true
  try {
    await props.saveDetails(current, buildDetails(current, patch))
  } finally {
    savingField.value = false
  }
}

async function toggleNoteCheckbox(lineIndex: number) {
  const current = info.value
  if (!current?.notes || !mdMod.value || !canEdit.value) return
  const next = mdMod.value.toggleMarkdownCheckbox(current.notes, lineIndex)
  if (next !== current.notes) await savePatch({ notes: next })
}

function updateSchedule(field: 'dueAt' | 'deferUntil', value: string) {
  void savePatch({ [field]: value })
}

function updateRecurrence(event: Event) {
  const raw = (event.target as HTMLSelectElement).value
  const rule: RecurrenceRule = recurrenceRules.find(r => r === raw) ?? ''
  void savePatch({ recurrenceRule: rule })
}

function addTag() {
  const cleaned = newTag.value.trim().replace(/^#/, '')
  if (!cleaned || taskTags.value.length >= 16) return
  if (taskTags.value.includes(cleaned)) { newTag.value = ''; return }
  newTag.value = ''
  void savePatch({ tags: [...taskTags.value, cleaned] })
}

function removeTag(tag: string) {
  void savePatch({ tags: taskTags.value.filter(item => item !== tag) })
}

function submitLink() {
  const url = newLinkUrl.value.trim()
  if (!url || taskLinks.value.length >= 16) return
  const label = newLinkLabel.value.trim()
  const next: TaskLink[] = [...taskLinks.value, label ? { url, label } : { url }]
  newLinkUrl.value = ''
  newLinkLabel.value = ''
  addingLink.value = false
  void savePatch({ links: next, link: next[0]?.url ?? '' })
}

function removeLink(index: number) {
  const next = taskLinks.value.filter((_, i) => i !== index)
  void savePatch({ links: next, link: next[0]?.url ?? '' })
}

function addCriterion() {
  const text = newCriterion.value.trim()
  if (!text || taskCriteria.value.length >= 32) return
  newCriterion.value = ''
  void savePatch({ acceptanceCriteria: [...taskCriteria.value, { text, done: false }] })
}

function toggleCriterion(index: number) {
  const next = taskCriteria.value.map((item, i) => i === index ? { ...item, done: !item.done } : item)
  void savePatch({ acceptanceCriteria: next })
}

function removeCriterion(index: number) {
  const next = taskCriteria.value.filter((_, i) => i !== index)
  void savePatch({ acceptanceCriteria: next })
}

function changePriority(event: Event) {
  const select = event.target as HTMLSelectElement
  const raw = select.value
  const next: Priority = raw === '' ? '' : (priorities.find(p => p === raw) ?? '')
  select.value = task.value.priority ?? ''
  if (next !== (task.value.priority ?? '')) emit('marks', task.value, { priority: next })
}

function toggleInspectorMarker(emoji: string) {
  if (props.busy) return
  const next = toggleMarker(taskMarkers.value, emoji)
  if (next) emit('marks', task.value, { markers: next })
}

function addInspectorCustomMarker() {
  const normalized = normalizeMarker(customMarker.value)
  if (!normalized || props.busy) return
  const next = toggleMarker(taskMarkers.value, normalized)
  if (!next) return
  customMarker.value = ''
  emit('marks', task.value, { markers: next })
}

function closeMarkerPicker() {
  markerPickerOpen.value = false
  markerCatalogOpen.value = false
  void nextTick(() => markerAddButton.value?.focus({ preventScroll: true }))
}

function markerPickerKeydown(event: KeyboardEvent) {
  if (!markerPickerOpen.value || event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  event.stopPropagation()
  closeMarkerPicker()
}

function startTitleEdit() {
  if (!info.value || !canEdit.value || !props.saveDetails) return
  titleDraft.value = info.value.title
  editingTitle.value = true
  void nextTick(() => {
    titleInput.value?.focus()
    titleInput.value?.select()
  })
}

async function commitTitleEdit() {
  if (!editingTitle.value || savingTitle.value) return
  const current = info.value
  const next = titleDraft.value.trim()
  if (!current || !props.saveDetails || !next || next === current.title) {
    editingTitle.value = false
    void nextTick(() => heading.value?.focus({ preventScroll: true }))
    return
  }
  savingTitle.value = true
  try {
    await props.saveDetails(current, buildDetails(current, { title: next }))
    editingTitle.value = false
    void nextTick(() => heading.value?.focus({ preventScroll: true }))
  } finally {
    savingTitle.value = false
  }
}

function cancelTitleEdit() {
  editingTitle.value = false
  void nextTick(() => heading.value?.focus({ preventScroll: true }))
}

function titleKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelTitleEdit() }
  else if (event.key === 'Enter') { event.preventDefault(); void commitTitleEdit() }
}

function restoreNotesFocus() {
  void nextTick(() => (notesTrigger.value ?? heading.value)?.focus({ preventScroll: true }))
}

function noteKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelNotesEdit() }
  else if (isSaveShortcut(event)) { event.preventDefault(); void commitNotesEdit() }
}

function startNotesEdit() {
  if (!info.value || !canEdit.value || !props.saveDetails) return
  noteDraft.value = info.value.notes ?? ''
  editingNotes.value = true
  void nextTick(() => {
    noteInput.value?.focus()
    noteInput.value?.setSelectionRange(noteDraft.value.length, noteDraft.value.length)
  })
}

async function commitNotesEdit() {
  if (!editingNotes.value || savingNotes.value) return
  const current = info.value
  const next = noteDraft.value.trim()
  if (!current || !props.saveDetails || next === (current.notes ?? '').trim()) {
    editingNotes.value = false
    restoreNotesFocus()
    return
  }
  savingNotes.value = true
  try {
    await props.saveDetails(current, buildDetails(current, { notes: next }))
    editingNotes.value = false
    restoreNotesFocus()
  } finally {
    savingNotes.value = false
  }
}

function cancelNotesEdit() {
  editingNotes.value = false
  restoreNotesFocus()
}

function closeVersions() {
  versionsOpen.value = false
  void nextTick(() => moreButton.value?.focus({ preventScroll: true }))
}

function openHistory() {
  moreOpen.value = false
  versionsOpen.value = true
}

function requestDelete() {
  moreOpen.value = false
  deletingTask.value = task.value
}

function closeMoreMenu(focus = false) {
  if (!moreOpen.value) return
  moreOpen.value = false
  if (focus) void nextTick(() => moreButton.value?.focus({ preventScroll: true }))
}

function moreMenuKeydown(event: KeyboardEvent) {
  if (!moreOpen.value || event.isComposing || event.keyCode === 229) return
  const k = event.key
  if (k === 'Escape' || k === 'Tab') {
    event.preventDefault()
    event.stopPropagation()
    closeMoreMenu(true)
    return
  }
  if (k !== 'ArrowDown' && k !== 'ArrowUp' && k !== 'Home' && k !== 'End') return
  const items = Array.from(moreMenu.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
  if (!items.length) return
  event.preventDefault()
  event.stopPropagation()
  const at = items.indexOf(event.target as HTMLButtonElement)
  const next = k === 'Home' ? 0
    : k === 'End' ? items.length - 1
    : at < 0 ? 0 : (at + items.length + (k === 'ArrowDown' ? 1 : -1)) % items.length
  items[next].focus({ preventScroll: true })
}

watch(moreOpen, (open, _, onCleanup) => {
  if (!open) return
  void nextTick(() => {
    moreMenu.value?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  })
  const dismiss = (event: PointerEvent) => {
    if (event.target instanceof Node && !panel.value?.querySelector('.inspector-more-wrap')?.contains(event.target)) moreOpen.value = false
  }
  window.addEventListener('pointerdown', dismiss, true)
  onCleanup(() => window.removeEventListener('pointerdown', dismiss, true))
})

watch(markerPickerOpen, (open, _, onCleanup) => {
  if (!open) return
  const dismiss = (event: PointerEvent) => {
    if (event.target instanceof Node && !panel.value?.querySelector('.inspector-marks')?.contains(event.target)) {
      markerPickerOpen.value = false
      markerCatalogOpen.value = false
    }
  }
  window.addEventListener('pointerdown', dismiss, true)
  onCleanup(() => window.removeEventListener('pointerdown', dismiss, true))
})

function titleHeadingKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    startTitleEdit()
  }
}

function notesTriggerKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.target !== event.currentTarget) return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    startNotesEdit()
  }
}

function revealDefer() {
  showDefer.value = true
  void nextTick(() => deferInput.value?.focus({ preventScroll: true }))
}

function openLinkForm() {
  addingLink.value = true
  void nextTick(() => linkUrlInput.value?.focus({ preventScroll: true }))
}

function cancelTagInput(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  event.stopPropagation()
  newTag.value = ''
  ;(event.target as HTMLInputElement | null)?.blur()
}

function cancelLinkForm() {
  addingLink.value = false
  newLinkUrl.value = ''
  newLinkLabel.value = ''
}

function linkFormKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  cancelLinkForm()
}

function cancelCriterionInput(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  event.stopPropagation()
  newCriterion.value = ''
  ;(event.target as HTMLInputElement | null)?.blur()
}

function resetTrail() {
  if (!trail.value.length && !direction.value) return
  trail.value = []
  direction.value = undefined
}

function focusAfterTurn(id: number, relationId?: number) {
  void nextTick(() => {
    if (taskId.value !== id) return
    const relation = relationId && scroll.value?.querySelector<HTMLButtonElement>('[data-related-task="' + relationId + '"]')
    if (relation) {
      relation.focus({ preventScroll: true })
      relation.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    } else heading.value?.focus({ preventScroll: true })
  })
}

function follow(id: number) {
  if (id === taskId.value || !props.index.tasks.has(id)) return
  const path = [props.anchor.id, ...trail.value]
  const earlier = path.indexOf(id)
  direction.value = earlier < 0 ? 'forward' : 'back'
  trail.value = earlier < 0 ? [...trail.value, id] : path.slice(1, earlier + 1)
  focusAfterTurn(id, earlier < 0 ? undefined : path[earlier + 1])
}

watch(() => props.anchor.id, resetTrail)
watch(() => [props.index.structureRev ?? 0, props.index.tasks] as const, ([, tasks]) => {
  if (trail.value.every(id => tasks.has(id))) return
  const last = trail.value.at(-1)
  trail.value = trail.value.filter(id => tasks.has(id))
  if (last !== trail.value.at(-1) && panel.value?.contains(document.activeElement)) {
    direction.value = 'back'
    focusAfterTurn(taskId.value)
  }
})
watch(taskId, id => {
  editingTitle.value = false
  editingNotes.value = false
  markerPickerOpen.value = false
  markerCatalogOpen.value = false
  moreOpen.value = false
  showDefer.value = false
  customMarker.value = ''
  newTag.value = ''
  newCriterion.value = ''
  addingLink.value = false
  newLinkUrl.value = ''
  newLinkLabel.value = ''
  showAllRuns.value = false
  reviewNote.value = ''
  reviewError.value = ''
  uploadingImages.value = isUploadingImages(id)
  scroll.value?.scrollTo(0, 0)
}, { flush: 'post' })
watch(() => [taskId.value, task.value.version, props.imagesRevision, reload.value] as const, async ([id], _, onCleanup) => {
  let active = true
  onCleanup(() => { active = false })
  if (info.value?.id !== id) info.value = undefined
  failed.value = ''
  try {
    const data = await api.task(id)
    if (!active) return
    const focused = document.activeElement
    info.value = data
    if (focused instanceof HTMLButtonElement && focused.matches('[data-related-task]') && scroll.value?.contains(focused)) {
      await nextTick()
      if (active && document.activeElement === focused) focused.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  } catch (e) {
    if (active) failed.value = message(e)
  }
}, { immediate: true })
watch(() => [taskId.value, task.value.version, task.value.activeRun?.id, reload.value] as const, async ([id], _, onCleanup) => {
  let active = true
  const controller = new AbortController()
  onCleanup(() => { active = false; controller.abort() })
  try {
    const data = await fetchTaskRuns(id, controller.signal)
    if (active) runs.value = data.runs ?? []
  } catch {
    if (active && runs.value[0]?.taskId !== id) runs.value = []
  }
}, { immediate: true })
let backlinkDebounce = 0
watch(() => [taskId.value, task.value.version, props.index.tasks.size, reload.value] as const, ([id, version, size, rel], prev, onCleanup) => {
  let active = true
  const controller = new AbortController()
  clearTimeout(backlinkDebounce)
  onCleanup(() => { active = false; clearTimeout(backlinkDebounce); controller.abort() })
  const run = async () => {
    try {
      const data = await fetchTaskBacklinks(id, controller.signal)
      if (active) backlinks.value = data.backlinks ?? []
    } catch {
      if (active) backlinks.value = []
    }
  }
  // Refetch immediately on task switch, version bump, or manual reload; debounce unrelated burst adds/deletes.
  if (!prev || prev[0] !== id || prev[1] !== version || prev[3] !== rel) {
    void run()
  } else if (prev[2] !== size) {
    backlinkDebounce = window.setTimeout(() => { void run() }, 300)
  }
}, { immediate: true })
onBeforeUnmount(() => {
  clearTimeout(copiedLinkTimer)
  clearTimeout(backlinkDebounce)
})
onBeforeUnmount(observeImageUploads((id, uploading) => {
  if (id !== taskId.value) return
  uploadingImages.value = uploading
  if (!uploading) refreshImages()
}))

function refreshImages(removed?: number) {
  const current = info.value
  if (removed !== undefined && current?.id === taskId.value) {
    info.value = { ...current, images: current.images?.filter(image => image.id !== removed) }
  }
  reload.value++
}

function pasteImages(event: Event) {
  const target = event.target
  if (event.defaultPrevented || !images.value ||
      (target instanceof Element && target.closest('input,textarea,[contenteditable],dialog'))) return
  if (event.type === 'beforepaste') { event.preventDefault(); return }
  const files = Array.from((event as ClipboardEvent).clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'))
  if (!files.length) return
  event.preventDefault()
  void images.value.add(files)
}

function changeStatus(event: Event) {
  const select = event.target as HTMLSelectElement
  const next = statuses.find(status => status === select.value)
  select.value = currentState.value
  if (next) emit('status', task.value, next)
}

function focusClose() {
  closeButton.value?.focus({ preventScroll: true })
}

function destinationInDiagram(branch?: number | null) {
  return diagramDestination(props.index, taskId.value, branch)
}

defineExpose({ taskId, resetTrail, focusClose, destinationInDiagram })
</script>

<template>
  <aside ref="panel" class="inspector" :data-state="currentState" :data-attachment-task="taskId"
    :aria-label="t('任务详情')" tabindex="-1"
    @beforepaste="pasteImages" @paste="pasteImages">
    <div class="inspector-bar">
      <button v-if="previousTask" type="button" class="icon-button" :aria-label="t('返回上一项任务')"
        :title="t('返回') + ' ' + previousTask.title" @click="follow(previousTask.id)"><Icon name="chevron" class="inspector-back-icon" :size="16" /></button>
      <input v-if="editingTitle" ref="titleInput" v-model="titleDraft" class="inspector-title-input" maxlength="140"
        :aria-label="t('任务标题')" :disabled="savingTitle" @keydown="titleKeydown" @blur="commitTitleEdit">
      <h2 v-else ref="heading" :tabindex="canEdit && saveDetails ? 0 : -1" :class="{ editable: canEdit && !!saveDetails }"
        :aria-description="canEdit && saveDetails ? t('点击编辑标题') : undefined"
        :title="canEdit && saveDetails ? t('点击编辑标题') : task.title" @click="startTitleEdit" @keydown="titleHeadingKeydown">{{ task.title }}</h2>
      <div class="inspector-actions">
        <button v-if="locateInMap || previousTask" type="button" class="icon-button"
          :aria-label="t(locateInMap ? '在导图中定位' : '定位任务')" :title="t(locateInMap ? '在导图中定位' : '定位任务')"
          @click="emit('locate', taskId)"><Icon name="focus" :size="15" /></button>
        <div class="inspector-more-wrap" @keydown="moreMenuKeydown">
          <button ref="moreButton" type="button" class="icon-button" :aria-label="t('更多任务操作')" :title="t('更多任务操作')"
            aria-haspopup="menu" :aria-expanded="moreOpen" :disabled="busy" @click="moreOpen = !moreOpen"><Icon name="more" :size="16" /></button>
          <Transition name="task-menu" @before-leave="el => el.setAttribute('inert', '')">
            <div v-if="moreOpen" ref="moreMenu" class="ui-menu ui-menu--anchored inspector-more-menu" role="menu"
              :aria-label="t('更多任务操作')" @contextmenu.prevent>
              <button type="button" role="menuitem" class="ui-menu-item" data-testid="copy-deeplink-btn" @click="copyTaskDeepLink">
                <span class="ui-menu-icon"><Icon :name="copiedDeepLink ? 'check' : 'link'" :size="15" /></span>
                <span class="ui-menu-label">{{ t(copiedDeepLink ? '已复制 weave:// 链接' : '复制 weave:// 链接') }}</span>
              </button>
              <button type="button" role="menuitem" class="ui-menu-item" :disabled="busy" @click="openHistory">
                <span class="ui-menu-icon"><Icon name="history" :size="15" /></span>
                <span class="ui-menu-label">{{ t('版本历史') }}</span>
              </button>
              <div class="ui-menu-rule" role="separator"></div>
              <button type="button" role="menuitem" class="ui-menu-item danger" :disabled="busy" @click="requestDelete">
                <span class="ui-menu-icon"><Icon name="trash" :size="15" /></span>
                <span class="ui-menu-label">{{ t('删除任务…') }}</span>
              </button>
            </div>
          </Transition>
        </div>
        <button ref="closeButton" type="button" class="icon-button" :aria-label="t('关闭任务详情')" :title="t('关闭任务详情') + ' (Esc)'" @click="emit('close')"><Icon name="close" :size="17" /></button>
      </div>
    </div>
    <div ref="scroll" class="inspector-scroll">
      <div :key="taskId" class="inspector-content" :data-direction="direction">
        <div v-if="project || task.owner" class="inspector-meta">
          <span v-if="project" class="inline-project" :title="project.name"><i :data-color="project.color"></i>{{ project.name }}</span>
          <span v-if="project && task.owner" aria-hidden="true">·</span>
          <span v-if="task.owner" :title="task.owner"><span class="sr-only">{{ t('负责人') }} </span>{{ task.owner }}</span>
        </div>
        <div class="inspector-controls">
          <div class="inspector-primary-props">
            <label class="status-select" :data-state="currentState"
              :title="completionSource && t('随「{title}」完成', { title: completionSource.title })">
              <Icon :name="currentState" :size="15" />
              <select :value="currentState" :aria-label="t('更新状态')" :disabled="busy || !!completionSource"
                :aria-description="completionSource && t('随上级任务完成')" @change="changeStatus">
                <option v-if="currentState === 'blocked'" disabled value="blocked">{{ t(statusLabels.blocked) }}</option>
                <option v-for="status in statuses" :key="status" :value="status">{{ t(statusLabels[status]) }}</option>
              </select>
              <Icon name="down" :size="12" />
            </label>
            <label class="priority-select" :data-priority="task.priority || 'none'">
              <select :value="task.priority ?? ''" :aria-label="t('重要等级')" :disabled="busy" @change="changePriority">
                <option value="">{{ t('无等级') }}</option>
                <option v-for="level in priorities" :key="level" :value="level">{{ t(priorityLabels[level]) }}</option>
              </select>
              <Icon name="down" :size="11" />
            </label>
          </div>
          <div class="inspector-control-right">
            <button type="button" class="text-button inspector-focus-btn" data-testid="inspector-focus-btn"
              :title="t('开始专注计时') + ' · ' + shortcutLabel('Shift', 'F')" :disabled="busy" @click="emit('startFocus', taskId)">
              <Icon name="timer" :size="14" />
              <span>{{ taskFocusSeconds > 0 ? formatFocusDuration(taskFocusSeconds, t) : t('专注') }}</span>
            </button>
            <button type="button" class="text-button inspector-edit" :aria-label="t('编辑任务')"
              :disabled="!canEdit" @click="info && emit('edit', info)">
              <Icon name="edit" :size="15" />{{ t('编辑') }}
            </button>
          </div>
        </div>
        <p v-if="waiting" class="inspector-blocker">{{ t('{count} 项前置任务未完成', { count: waiting }) }}</p>
        <section v-if="showHitlSection" class="inspector-review" data-testid="hitl-review" :aria-label="t('Agent 执行与验收')">
          <div class="inspector-review-head">
            <h3>{{ t('Agent 执行与验收') }}</h3>
            <span v-if="latestRun" class="inspector-run-badge" :data-run-status="latestRun.status">
              <i aria-hidden="true"></i>
              <span>{{ latestRun.agentName }}</span>
              <small>{{ t(runStatusLabel(latestRun.status)) }}</small>
            </span>
          </div>
          <div v-if="latestRun" class="inspector-run-details">
            <div v-if="latestRun.branch || latestRun.commitSha" class="inspector-run-kv">
              <span v-if="latestRun.branch" class="inspector-run-code" :title="latestRun.branch">{{ latestRun.branch }}</span>
              <code v-if="latestRun.commitSha" class="inspector-run-sha">{{ shortCommitSha(latestRun.commitSha) }}</code>
            </div>
            <p v-if="latestRun.diffSummary" class="inspector-run-summary"><strong>{{ t('变更摘要') }}</strong> {{ latestRun.diffSummary }}</p>
            <p v-if="latestRun.testSummary" class="inspector-run-summary"><strong>{{ t('测试摘要') }}</strong> {{ latestRun.testSummary }}</p>
            <div v-if="safeArtifacts.length" class="inspector-run-artifacts">
              <a v-for="(item, idx) in safeArtifacts" :key="item.url + ':' + idx" :href="item.url" target="_blank" rel="noopener noreferrer" class="task-link">
                <Icon name="external" :size="13" /><span>{{ item.label || formatLinkDisplay(item.url) }}</span>
              </a>
            </div>
            <p v-if="latestRun.reviewNote" class="inspector-run-note"><strong>{{ t('验收批注') }}</strong> {{ latestRun.reviewNote }}</p>
          </div>
          <div v-if="task.status === 'review' && !completionSource" class="inspector-review-actions">
            <textarea v-model="reviewNote" rows="2" maxlength="1000" class="inspector-review-input"
              :aria-label="t('验收批注')" :placeholder="t('验收批注（打回修改时建议填写）…')"
              :disabled="!!reviewingAction || busy"></textarea>
            <div class="inspector-review-buttons">
              <button type="button" class="button primary inspector-approve-btn" :disabled="!!reviewingAction || busy"
                @click="decideReview('approve')">
                <Icon name="check" :size="14" />{{ t(reviewingAction === 'approve' ? '正在通过…' : '通过验收') }}
              </button>
              <button type="button" class="button ghost inspector-reject-btn" :disabled="!!reviewingAction || busy"
                @click="decideReview('reject')">
                {{ t(reviewingAction === 'reject' ? '正在打回…' : '打回修改') }}
              </button>
            </div>
          </div>
          <p v-if="reviewError" class="inspector-review-error" role="alert">{{ reviewError }}</p>
          <template v-if="runs.length > 1">
            <button type="button" class="text-button inspector-runs-toggle" @click="showAllRuns = !showAllRuns">
              {{ t(showAllRuns ? '收起历史执行记录' : '查看全部 {count} 次执行记录', { count: runs.length }) }}
            </button>
            <ul v-if="showAllRuns" class="inspector-runs-list">
              <li v-for="run in runs.slice(1)" :key="run.id">
                <span>{{ run.agentName }}</span>
                <small>{{ t(runStatusLabel(run.status)) }}</small>
                <small v-if="run.reviewNote">{{ run.reviewNote }}</small>
              </li>
            </ul>
          </template>
        </section>
        <div class="inspector-marks" :class="{ empty: !taskMarkers.length && !markerPickerOpen }" @keydown="markerPickerKeydown">
          <div class="inspector-marks-bar">
            <div class="inspector-markers" role="group" :aria-label="t('表情标记')">
              <button v-for="emoji in taskMarkers" :key="emoji" type="button" class="inspector-marker-chip"
                :disabled="busy" :aria-label="t('点击移除 {emoji}', { emoji })" :title="t('点击移除') + ' ' + emoji"
                @click="toggleInspectorMarker(emoji)">{{ emoji }}</button>
              <button ref="markerAddButton" type="button" class="inspector-marker-add" :aria-expanded="markerPickerOpen"
                :disabled="busy" :aria-label="t('添加表情标记')" :title="t('添加表情标记')"
                @click="markerPickerOpen = !markerPickerOpen; if (!markerPickerOpen) markerCatalogOpen = false">
                <Icon name="smile" :size="13" /><span>{{ taskMarkers.length ? '+' : t('加表情') }}</span>
              </button>
            </div>
          </div>
          <Transition name="inspector-reveal">
            <div v-if="markerPickerOpen" class="inspector-marker-picker" role="group" :aria-label="t('选择表情标记')">
              <div class="inspector-quick-bar">
                <div class="inspector-quick-emojis">
                  <button v-for="emoji in quickMarkers" :key="emoji" type="button" class="inspector-emoji-btn"
                    :aria-pressed="markerSet.has(emoji)" :aria-label="t('表情标记') + ' ' + emoji"
                    :disabled="busy || (!markerSet.has(emoji) && atMarkerLimit)"
                    @click="toggleInspectorMarker(emoji)">{{ emoji }}</button>
                </div>
                <button type="button" class="inspector-emoji-more" :aria-expanded="markerCatalogOpen"
                  :title="t(markerCatalogOpen ? '收起更多表情' : '更多表情')" :aria-label="t(markerCatalogOpen ? '收起更多表情' : '更多表情')"
                  @click="markerCatalogOpen = !markerCatalogOpen">
                  <Icon name="down" :size="12" :class="{ rotated: markerCatalogOpen }" />
                </button>
              </div>
              <template v-if="markerCatalogOpen">
                <div v-for="group in markerGroups" :key="group.label" class="inspector-emoji-group">
                  <small>{{ t(group.label) }}</small>
                  <div class="inspector-emoji-grid">
                    <button v-for="emoji in group.items" :key="emoji" type="button" class="inspector-emoji-btn"
                      :aria-pressed="markerSet.has(emoji)" :aria-label="t('表情标记') + ' ' + emoji"
                      :disabled="busy || (!markerSet.has(emoji) && atMarkerLimit)"
                      @click="toggleInspectorMarker(emoji)">{{ emoji }}</button>
                  </div>
                </div>
                <form class="inspector-emoji-custom" @submit.prevent="addInspectorCustomMarker">
                  <input v-model="customMarker" type="text" maxlength="16" :aria-label="t('自定义表情')"
                    :placeholder="t('自定义表情…')" :disabled="busy">
                  <button type="submit" class="button quiet"
                    :disabled="busy || !normalizeMarker(customMarker) || (!markerSet.has(normalizeMarker(customMarker)) && atMarkerLimit)">{{ t('添加') }}</button>
                </form>
              </template>
            </div>
          </Transition>
        </div>
        <div v-if="info && saveDetails" class="inspector-schedule" :class="{ 'is-empty': !hasSchedule && !showDeferField }" :aria-label="t('计划与重复')">
          <label class="inspector-field">
            <span>{{ t('截止日期') }}</span>
            <input type="date" :value="toDateInputValue(info.dueAt)" :disabled="!canEdit || savingField"
              :aria-label="t('截止日期')" @change="updateSchedule('dueAt', ($event.target as HTMLInputElement).value)">
          </label>
          <label class="inspector-field">
            <span>{{ t('重复') }}</span>
            <select :value="info.recurrenceRule ?? ''" :disabled="!canEdit || savingField"
              :aria-label="t('重复周期')" @change="updateRecurrence">
              <option v-for="rule in recurrenceRules" :key="rule || 'none'" :value="rule">{{ t(recurrenceLabels[rule]) }}</option>
            </select>
          </label>
          <Transition name="inspector-reveal">
            <label v-if="showDeferField" class="inspector-field inspector-field-full">
              <span>{{ t('延后至') }}</span>
              <input ref="deferInput" type="date" :value="toDateInputValue(info.deferUntil)" :disabled="!canEdit || savingField"
                :aria-label="t('延后至')" @change="updateSchedule('deferUntil', ($event.target as HTMLInputElement).value)">
            </label>
          </Transition>
        </div>
        <div v-if="info && saveDetails" class="inspector-tags" :class="{ empty: !taskTags.length }" :aria-label="t('任务标签')">
          <span v-for="tag in taskTags" :key="tag" class="inspector-tag-pill">
            <span>#{{ tag }}</span>
            <button type="button" class="inspector-pill-x" :disabled="!canEdit || savingField"
              :aria-label="t('移除标签') + ' ' + tag" @click="removeTag(tag)"><Icon name="close" :size="10" /></button>
          </span>
          <form v-if="taskTags.length < 16" class="inspector-tag-form" @submit.prevent="addTag">
            <input v-model="newTag" type="text" maxlength="32" :aria-label="t('添加标签')"
              :placeholder="t('+ 标签')" :disabled="!canEdit || savingField" @keydown.esc="cancelTagInput">
          </form>
        </div>
        <div v-if="info || failed" class="inspector-notes">
          <p v-if="failed" class="dim" role="status">{{ failed }} <button class="text-button" @click="reload++">{{ t('重试') }}</button></p>
          <div v-if="editingNotes" class="inspector-note-editor">
            <textarea ref="noteInput" v-model="noteDraft" :aria-label="t('快速编辑备注')" rows="4" maxlength="4000"
              :placeholder="t('输入详细说明、Markdown 或 - [ ] 清单…')" :disabled="savingNotes"
              @keydown="noteKeydown"></textarea>
            <div class="inspector-note-actions">
              <button type="button" class="button primary" :disabled="savingNotes" @click="commitNotesEdit">{{ t('保存备注') }}</button>
              <button type="button" class="button ghost" :disabled="savingNotes" @click="cancelNotesEdit">{{ t('取消') }}</button>
            </div>
          </div>
          <template v-else-if="info?.notes">
            <div ref="notesTrigger" :tabindex="canEdit && saveDetails ? 0 : -1" class="task-notes task-notes-md"
              :class="{ editable: canEdit && !!saveDetails }"
              :aria-description="canEdit && saveDetails ? t('点击编辑备注') : undefined"
              :title="canEdit && saveDetails ? t('点击编辑备注') : undefined"
              @click="($event.target as Element)?.closest('a,button,input,label') ? undefined : startNotesEdit()"
              @keydown="notesTriggerKeydown">
              <template v-if="noteBlocks.length">
                <template v-for="(block, idx) in noteBlocks" :key="idx">
                  <div v-if="block.kind === 'heading'" class="md-heading" :data-level="block.level">
                    <template v-for="(tok, ti) in block.tokens" :key="ti">
                      <strong v-if="tok.kind === 'bold'">{{ tok.text }}</strong>
                      <em v-else-if="tok.kind === 'italic'">{{ tok.text }}</em>
                      <code v-else-if="tok.kind === 'code'">{{ tok.text }}</code>
                      <a v-else-if="tok.kind === 'link'" :href="tok.href" target="_blank" rel="noopener noreferrer">{{ tok.text }}</a>
                      <button v-else-if="tok.kind === 'taskRef'" type="button" class="md-task-ref" :data-task-ref="tok.taskId" @click.stop="emit('jumpTask', tok.taskId)">{{ tok.text }}</button>
                      <template v-else>{{ tok.text }}</template>
                    </template>
                  </div>
                  <label v-else-if="block.kind === 'checkbox'" class="md-checkbox" :class="{ checked: block.checked }" @click.stop>
                    <input type="checkbox" :checked="block.checked" :disabled="!canEdit || savingField"
                      @change="toggleNoteCheckbox(block.lineIndex)">
                    <span>
                      <template v-for="(tok, ti) in block.tokens" :key="ti">
                        <strong v-if="tok.kind === 'bold'">{{ tok.text }}</strong>
                        <em v-else-if="tok.kind === 'italic'">{{ tok.text }}</em>
                        <code v-else-if="tok.kind === 'code'">{{ tok.text }}</code>
                        <a v-else-if="tok.kind === 'link'" :href="tok.href" target="_blank" rel="noopener noreferrer">{{ tok.text }}</a>
                        <button v-else-if="tok.kind === 'taskRef'" type="button" class="md-task-ref" :data-task-ref="tok.taskId" @click.stop="emit('jumpTask', tok.taskId)">{{ tok.text }}</button>
                        <template v-else>{{ tok.text }}</template>
                      </template>
                    </span>
                  </label>
                  <div v-else-if="block.kind === 'bullet'" class="md-bullet">
                    <span aria-hidden="true">•</span>
                    <span>
                      <template v-for="(tok, ti) in block.tokens" :key="ti">
                        <strong v-if="tok.kind === 'bold'">{{ tok.text }}</strong>
                        <em v-else-if="tok.kind === 'italic'">{{ tok.text }}</em>
                        <code v-else-if="tok.kind === 'code'">{{ tok.text }}</code>
                        <a v-else-if="tok.kind === 'link'" :href="tok.href" target="_blank" rel="noopener noreferrer">{{ tok.text }}</a>
                        <button v-else-if="tok.kind === 'taskRef'" type="button" class="md-task-ref" :data-task-ref="tok.taskId" @click.stop="emit('jumpTask', tok.taskId)">{{ tok.text }}</button>
                        <template v-else>{{ tok.text }}</template>
                      </template>
                    </span>
                  </div>
                  <pre v-else-if="block.kind === 'code'" class="md-code"><code>{{ block.text }}</code></pre>
                  <p v-else class="md-paragraph">
                    <template v-for="(tok, ti) in block.tokens" :key="ti">
                      <strong v-if="tok.kind === 'bold'">{{ tok.text }}</strong>
                      <em v-else-if="tok.kind === 'italic'">{{ tok.text }}</em>
                      <code v-else-if="tok.kind === 'code'">{{ tok.text }}</code>
                      <a v-else-if="tok.kind === 'link'" :href="tok.href" target="_blank" rel="noopener noreferrer">{{ tok.text }}</a>
                      <button v-else-if="tok.kind === 'taskRef'" type="button" class="md-task-ref" :data-task-ref="tok.taskId" @click.stop="emit('jumpTask', tok.taskId)">{{ tok.text }}</button>
                      <template v-else>{{ tok.text }}</template>
                    </template>
                  </p>
                </template>
              </template>
              <template v-else>{{ info.notes }}</template>
            </div>
          </template>
          <div v-if="taskLinks.length || addingLink" class="inspector-links">
            <div v-for="(item, idx) in taskLinks" :key="item.url + ':' + idx" class="inspector-link-row">
              <a class="task-link" :href="item.url" target="_blank" rel="noopener noreferrer" :title="item.url">
                <Icon name="external" :size="14" /><span>{{ item.label || formatLinkDisplay(item.url) }}</span>
              </a>
              <button v-if="saveDetails" type="button" class="icon-button inspector-link-remove" :disabled="!canEdit || savingField"
                :aria-label="t('移除链接')" @click="removeLink(idx)"><Icon name="close" :size="12" /></button>
            </div>
            <Transition name="inspector-reveal">
              <form v-if="addingLink" class="inspector-link-form" @submit.prevent="submitLink" @keydown="linkFormKeydown">
                <input ref="linkUrlInput" v-model="newLinkUrl" type="url" maxlength="500" :aria-label="t('链接地址')" placeholder="https://…" required>
                <input v-model="newLinkLabel" type="text" maxlength="80" :aria-label="t('链接名称')" :placeholder="t('名称（可选）')">
                <div class="inspector-note-actions">
                  <button type="submit" class="button primary" :disabled="!canEdit || savingField">{{ t('添加') }}</button>
                  <button type="button" class="button ghost" @click="cancelLinkForm">{{ t('取消') }}</button>
                </div>
              </form>
            </Transition>
          </div>
          <div v-if="info && canEdit && saveDetails && ((!info.notes && !editingNotes) || (!addingLink && taskLinks.length < 16) || !showDeferField)" class="inspector-quick-adds">
            <button v-if="!info.notes && !editingNotes" ref="notesTrigger" type="button" class="inspector-add-chip inspector-add-note"
              @click="startNotesEdit"><Icon name="plus" :size="13" />{{ t('添加备注') }}</button>
            <button v-if="!addingLink && taskLinks.length < 16" type="button" class="inspector-add-chip inspector-add-note"
              @click="openLinkForm"><Icon name="plus" :size="13" />{{ t('添加链接') }}</button>
            <button v-if="!showDeferField" type="button" class="inspector-add-chip"
              @click="revealDefer"><Icon name="plus" :size="13" />{{ t('延后至') }}</button>
          </div>
        </div>
        <section v-if="info && (taskCriteria.length || saveDetails)" class="inspector-section inspector-criteria"
          :class="{ empty: !taskCriteria.length }" data-testid="acceptance-criteria">
          <h3 v-if="taskCriteria.length">
            <span>{{ t('验收标准') }}</span>
            <small class="inspector-criteria-progress">{{ criteriaDoneCount }}/{{ taskCriteria.length }}</small>
          </h3>
          <div v-if="taskCriteria.length" class="inspector-criteria-bar" aria-hidden="true">
            <span :style="{ transform: `scaleX(${criteriaRatio})` }"></span>
          </div>
          <div v-if="taskCriteria.length" class="inspector-criteria-list">
            <div v-for="(item, idx) in taskCriteria" :key="idx" class="inspector-criterion-row" :class="{ done: item.done }">
              <label class="inspector-criterion-check">
                <input type="checkbox" :checked="item.done" :disabled="!canEdit || savingField" @change="toggleCriterion(idx)">
                <span>{{ item.text }}</span>
              </label>
              <button v-if="saveDetails" type="button" class="icon-button inspector-link-remove" :disabled="!canEdit || savingField"
                :aria-label="t('移除验收项')" @click="removeCriterion(idx)">
                <Icon name="close" :size="12" />
              </button>
            </div>
          </div>
          <form v-if="saveDetails && taskCriteria.length < 32" class="inspector-criteria-form" @submit.prevent="addCriterion">
            <input v-model="newCriterion" type="text" maxlength="240" :aria-label="t('添加验收标准')"
              :placeholder="t('添加验收标准…')" :disabled="!canEdit || savingField" @keydown.esc="cancelCriterionInput">
            <button type="submit" class="button quiet" :disabled="!canEdit || savingField || !newCriterion.trim()">{{ t('添加') }}</button>
          </form>
        </section>
        <TaskImages v-if="info" ref="images" :task-id="taskId" :images="info.images ?? noImages" :uploading="uploadingImages" :apply
          @changed="refreshImages" />
        <section v-if="backlinks.length" class="inspector-section" data-testid="task-backlinks">
          <h3>{{ t('被引用') }} <small>{{ backlinks.length }}</small></h3>
          <div class="relations">
            <button v-for="bl in backlinks" :key="bl.id" type="button" class="relation-item"
              :data-backlink-task="bl.id" @click="emit('jumpTask', bl.id)">
              <span class="task-state" :data-state="bl.status">
                <Icon :name="bl.status" :size="15" />
              </span>
              <span class="relation-text">
                {{ bl.title }}
                <small class="relation-project">{{ bl.projectName }}{{ bl.excerpt ? ' · ' + bl.excerpt : '' }}</small>
              </span>
              <Icon name="chevron" :size="14" />
            </button>
          </div>
        </section>
        <section v-for="list in relationLists" :key="list.label" class="inspector-section">
          <h3>{{ t(list.label) }}</h3>
          <div class="relations">
            <button v-for="relation in list.items" :key="relation.task.id" type="button" class="relation-item"
              :data-related-task="relation.task.id" @click="follow(relation.task.id)">
              <span class="task-state" :data-state="relation.state">
                <Icon :name="relation.state" :size="15" />
              </span>
              <span class="relation-text">{{ relation.task.title }}<small v-if="relation.location"
                class="relation-project">{{ relation.location }}</small></span>
              <Icon name="chevron" :size="14" />
            </button>
          </div>
        </section>
      </div>
    </div>
    <TaskVersionDialog v-if="versionsOpen" :key="taskId" :task :tasks="index.tasks" :projects @close="closeVersions" />
    <DeleteTopicDialog v-if="deletingTask && allTasks && writeTask && refresh" v-model:busy="deletingBusy"
      :task="deletingTask" :tasks="allTasks" :write-task :refresh @deleted="deletingTask = undefined" @close="deletingTask = undefined" />
  </aside>
</template>

<style>
.inspector {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  border: 1px solid var(--ui-border-default);
  border-radius: var(--ui-radius-panel);
  background: var(--ui-paper);
  box-shadow: var(--ui-shadow-inspector);
}
.inspector-bar {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 16px 12px 12px 18px;
  border-bottom: 1px solid var(--ui-line-subtle);
}
.inspector-bar h2 {
  flex: 1;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
  margin: 2px 0 0;
  font-size: 16.5px;
  line-height: 1.38;
  font-weight: 600;
  letter-spacing: -.015em;
  overflow-wrap: anywhere;
}
.inspector-bar .icon-button { flex: none; width: 28px; height: 28px; border-radius: var(--ui-radius-sm); color: var(--ui-muted); }
.inspector-scroll { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--ui-scrollbar) transparent; padding: 14px 18px 24px; }
.inspector-meta { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--ui-muted); }
.inspector-meta > span { min-width: 0; overflow-wrap: anywhere; }
.inspector-bar h2.editable { cursor: text; border-radius: var(--ui-radius-xs); transition: background-color var(--micro-time) var(--motion-ease); }
.inspector-bar h2.editable:hover,
.inspector-bar h2.editable:focus-visible { background: var(--ui-hover); }
.inspector-title-input {
  flex: 1;
  min-width: 0;
  margin: 0;
  padding: 2px 6px;
  border: 1px solid var(--ui-focus);
  border-radius: var(--ui-radius-sm);
  background-color: var(--ui-paper);
  color: var(--ui-ink);
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -.015em;
  line-height: 1.38;
}
.inspector-more-wrap { position: relative; }
.inspector-more-menu {
  z-index: 12;
  top: calc(100% + 4px);
  right: 0;
  min-width: 188px;
  transform-origin: top right;
}
.inspector-primary-props { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.inspector-quick-bar { display: flex; align-items: center; gap: 3px; }
.inspector-quick-emojis { flex: 1; display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 2px; }
.inspector-emoji-more {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--ui-radius-sm);
  background: transparent;
  color: var(--ui-muted);
  transition: background-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease);
}
.inspector-emoji-more:hover { background: var(--ui-hover); color: var(--ui-ink); }
.inspector-emoji-more svg { transition: transform var(--status-time) var(--motion-ease); }
.inspector-emoji-more svg.rotated { transform: rotate(180deg); }
.inspector-controls { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 6px 8px; margin: 12px 0 14px; }
.inspector-control-right { display: inline-flex; align-items: center; gap: 8px; flex: none; margin-inline-start: auto; }
.inspector-focus-btn { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.inspector-edit { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.status-select {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  background: var(--state-tint);
  border: 1px solid transparent;
  border-color: color-mix(in srgb, var(--state-color) 16%, transparent);
  padding: 0 8px;
  border-radius: var(--ui-radius-sm);
  height: 28px;
  color: var(--state-color);
  transition: border-color var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease);
}
.status-select select {
  appearance: none;
  color: inherit;
  background: none;
  background-image: none;
  border: 0;
  outline: 0;
  padding: 0;
  padding-inline-end: 0;
  min-width: 0;
  width: 100%;
  height: 100%;
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
}
.status-select:focus-within {
  outline: 2px solid transparent;
  border-color: var(--ui-focus);
  box-shadow: var(--ui-focus-ring);
}
.status-select option { background: var(--ui-paper); color: var(--ui-ink); }
.inspector-section { margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--ui-line-subtle); }
.inspector-section h3 { display: flex; align-items: baseline; gap: 8px; color: var(--ui-muted); font-size: 11.5px; font-weight: 600; letter-spacing: .015em; margin-bottom: 10px; }
.inspector-section h3 small { font-variant-numeric: tabular-nums; font-weight: 500; }
.inspector .task-images:not(:has(.image-gallery)) { margin-top: 10px; padding-top: 6px; border-top: 0; }
.inspector-blocker { margin: -4px 0 14px; color: var(--ui-blocked); font-size: 12px; }
.inspector-marks { display: grid; gap: 8px; margin: -4px 0 12px; }
.inspector-marks.empty { margin-bottom: 8px; }
.inspector-marks-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.priority-select {
  display: inline-flex; align-items: center; gap: 4px; height: 28px; padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--ui-radius-sm); background: var(--ui-surface-subtle); color: var(--ui-muted); flex: none;
  transition: border-color var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease);
}
.priority-select[data-priority="none"]:hover:not(:focus-within) {
  background: var(--ui-hover);
  border-color: var(--ui-border-subtle);
}
.priority-select[data-priority="urgent"] { color: var(--ui-prio-urgent); background: var(--ui-prio-urgent-bg); border-color: var(--ui-prio-urgent); border-color: color-mix(in srgb, var(--ui-prio-urgent) 20%, transparent); }
.priority-select[data-priority="high"] { color: var(--ui-prio-high); background: var(--ui-prio-high-bg); border-color: var(--ui-prio-high); border-color: color-mix(in srgb, var(--ui-prio-high) 20%, transparent); }
.priority-select[data-priority="medium"] { color: var(--ui-prio-medium); background: var(--ui-prio-medium-bg); border-color: var(--ui-prio-medium); border-color: color-mix(in srgb, var(--ui-prio-medium) 20%, transparent); }
.priority-select[data-priority="low"] { color: var(--ui-prio-low); background: var(--ui-prio-low-bg); border-color: var(--ui-prio-low); border-color: color-mix(in srgb, var(--ui-prio-low) 18%, transparent); }
.priority-select select {
  appearance: none; border: 0; outline: 0; background: none; background-image: none; padding: 0; padding-inline-end: 0; color: inherit;
  font-size: 12px; font-weight: 600; cursor: pointer;
}
.priority-select:focus-within {
  outline: 2px solid transparent;
  border-color: var(--ui-focus);
  box-shadow: var(--ui-focus-ring);
}
.priority-select option { background: var(--ui-paper); color: var(--ui-ink); }
.inspector-markers { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; flex: 1; min-width: 0; }
.inspector-marker-chip, .inspector-marker-add {
  display: inline-flex; align-items: center; justify-content: center; gap: 3px; height: 26px;
  padding: 0 7px; border: 1px solid var(--ui-marker-border); border-radius: var(--ui-radius-sm);
  background: var(--ui-marker-bg); color: var(--ui-ink); font-size: 13px; line-height: 1;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.inspector-marks.empty .inspector-marker-add {
  border-color: transparent;
  background: transparent;
  padding-inline: 5px;
}
.inspector-marker-chip:hover:not(:disabled), .inspector-marker-add:hover:not(:disabled) {
  background: var(--ui-marker-hover); border-color: var(--ui-border-default);
}
.inspector-marker-chip:active:not(:disabled), .inspector-marker-add:active:not(:disabled) {
  transform: scale(.97);
}
.inspector-marker-add { color: var(--ui-muted); font-size: 11.5px; font-weight: 500; }
.inspector-marker-add[aria-expanded="true"] {
  background: var(--ui-selection);
  color: var(--ui-brand);
  border-color: var(--ui-brand);
  border-color: color-mix(in srgb, var(--ui-brand) 35%, transparent);
}
.inspector-marker-picker {
  display: grid; gap: 8px; padding: 8px; border: 1px solid var(--ui-border-default);
  border-radius: var(--ui-radius-lg); background: var(--ui-surface-subtle);
}
.inspector-emoji-group { display: grid; gap: 3px; padding-top: 6px; border-top: 1px solid var(--ui-line-subtle); }
.inspector-emoji-group small { color: var(--ui-muted); font-size: 10.5px; font-weight: 600; }
.inspector-emoji-grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 2px; }
.inspector-emoji-btn {
  display: inline-grid; place-items: center; height: 26px; padding: 0; border: 1px solid transparent;
  border-radius: var(--ui-radius-sm); background: transparent; font-size: 14px; line-height: 1;
  transition: background-color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.inspector-emoji-btn:hover:not(:disabled) { background: var(--ui-hover); }
.inspector-emoji-btn:active:not(:disabled) { transform: scale(.96); }
.inspector-emoji-btn[aria-pressed="true"] {
  background: var(--ui-selection);
  border-color: var(--ui-brand);
  border-color: color-mix(in srgb, var(--ui-brand) 36%, transparent);
}
.inspector-emoji-btn:disabled { opacity: .42; }
.inspector-emoji-custom { display: flex; gap: 5px; }
.inspector-emoji-custom input {
  flex: 1; min-width: 0; height: 28px; padding: 0 8px; border: 1px solid var(--ui-border-default);
  border-radius: var(--ui-radius-sm); background-color: var(--ui-paper); color: var(--ui-ink); font-size: 12px;
  transition: border-color var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease);
}
.inspector-emoji-custom .button { min-height: 28px; padding: 0 8px; border-radius: var(--ui-radius-sm); font-size: 11.5px; flex: none; }
.task-notes { color: var(--ui-ink); font-size: 13px; line-height: 1.65; overflow-wrap: anywhere; white-space: pre-wrap; }
.task-link { display: inline-flex; align-items: center; gap: 5px; color: var(--ui-brand); font-size: 12px; }
.task-notes + .task-link { margin-top: 6px; }
.task-link:hover { text-decoration: underline; }
.relations { display: grid; gap: 2px; }
.relation-item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 3px 4px;
  width: 100%;
  text-align: left;
  border: 0;
  border-radius: var(--ui-radius-sm);
  background: transparent;
  color: var(--ui-ink);
  font-size: 12px;
  transition: background-color var(--micro-time) var(--motion-ease);
}
.relation-item:hover { background: var(--ui-hover); }
.relation-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.inspector-actions { display: flex; gap: 2px; }
.relation-project { display: block; color: var(--ui-muted); font-weight: 400; margin-top: 2px; }
.relation-status { color: var(--ui-muted); font-size: 11px; white-space: nowrap; }
.inspector-back-icon { transform: rotate(180deg); }
.task-notes.editable {
  cursor: text;
  border: 1px solid transparent;
  border-radius: var(--ui-radius-control);
  background: var(--ui-surface-subtle);
  padding: 10px 12px;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease);
}
.task-notes.editable:hover { background: var(--ui-control); border-color: var(--ui-border-subtle); }
.task-notes.editable:focus-visible {
  outline: 2px solid transparent;
  border-color: var(--ui-focus);
  background: var(--ui-paper);
  box-shadow: var(--ui-focus-ring);
}
.inspector-quick-adds {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  margin-top: 8px;
}
.inspector-add-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 26px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--ui-radius-sm);
  background: transparent;
  color: var(--ui-muted);
  font-size: 11.5px;
  font-weight: 500;
  transition: background-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), transform var(--micro-time) var(--motion-ease);
}
.inspector-add-chip:hover:not(:disabled) {
  background: var(--ui-hover);
  border-color: var(--ui-border-subtle);
  color: var(--ui-brand);
}
.inspector-add-chip:active:not(:disabled) {
  transform: scale(.97);
}
.inspector-note-editor { display: grid; gap: 7px; }
.inspector-note-editor textarea { width: 100%; min-height: 84px; padding: 8px 10px; border: 1px solid var(--ui-border-default); border-radius: var(--ui-radius-control); background-color: var(--ui-paper); color: var(--ui-ink); font-size: 13px; line-height: 1.6; resize: vertical; transition: border-color var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease); }
.inspector-note-actions { display: flex; gap: 6px; justify-content: flex-end; }
.inspector-note-actions .button { min-height: 28px; padding: 0 10px; border-radius: var(--ui-radius-sm); font-size: 12px; }
.inspector-schedule {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 12px;
}
.inspector-schedule.is-empty {
  gap: 6px 8px;
  margin-bottom: 10px;
}
.inspector-field {
  display: grid;
  gap: 3px;
  font-size: 11px;
  font-weight: 500;
  color: var(--ui-muted);
}
.inspector-field-full { grid-column: 1 / -1; }
.inspector-field input, .inspector-field select {
  width: 100%;
  min-width: 0;
  height: 28px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--ui-radius-sm);
  background-color: var(--ui-surface-subtle);
  color: var(--ui-ink);
  font-size: 12px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease), color var(--micro-time) var(--motion-ease);
}
.inspector-field select {
  padding-inline-end: 26px;
  background-position: right 8px center;
}
:where(.inspector-schedule.is-empty) .inspector-field :is(input, select) {
  border-color: transparent;
  background-color: transparent;
  color: var(--ui-muted);
}
.inspector-field :is(input, select):hover:not(:disabled):not(:focus) {
  border-color: var(--ui-border-subtle);
  background-color: var(--ui-hover);
  color: var(--ui-ink);
}
.inspector-field :is(input, select):focus,
.inspector-tag-form input:focus,
.inspector-criteria-form input:focus,
.inspector-link-form input:focus,
.inspector-review-input:focus,
.inspector-emoji-custom input:focus,
.inspector-title-input:focus,
.inspector-note-editor textarea:focus {
  outline: 2px solid transparent;
  border-color: var(--ui-focus);
  background-color: var(--ui-paper);
  color: var(--ui-ink);
  box-shadow: var(--ui-focus-ring);
}
.inspector-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-bottom: 12px;
}
.inspector-tags.empty { margin-bottom: 8px; }
.inspector-tag-pill {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  min-height: 24px;
  padding: 0 0 0 8px;
  border-radius: var(--ui-radius-sm);
  background: var(--ui-brand-wash);
  color: var(--ui-brand);
  font-size: 11.5px;
  font-weight: 500;
}
.inspector-pill-x {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--ui-radius-sm);
  background: transparent;
  color: inherit;
  opacity: .75;
  cursor: pointer;
  transition: opacity var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease);
}
.inspector-pill-x:hover { opacity: 1; background: var(--ui-brand-wash-hover); }
.inspector-tag-form input {
  width: 96px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--ui-radius-sm);
  background-color: transparent;
  color: var(--ui-ink);
  font-size: 11.5px;
  transition: border-color var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease);
}
.inspector-tag-form input:hover:not(:focus):not(:disabled) {
  background-color: var(--ui-hover);
  border-color: var(--ui-border-subtle);
}
.task-notes-md { display: grid; gap: 5px; white-space: normal; }
.md-heading { font-weight: 600; color: var(--ui-ink); line-height: 1.4; }
.md-heading[data-level="1"] { font-size: 15px; }
.md-heading[data-level="2"] { font-size: 14px; }
.md-heading[data-level="3"] { font-size: 13px; }
.md-paragraph { margin: 0; }
.md-checkbox { display: flex; align-items: flex-start; gap: 7px; cursor: pointer; }
.md-checkbox input { margin-top: 3px; accent-color: var(--ui-brand); }
.md-checkbox.checked span { color: var(--ui-muted); text-decoration: line-through; }
.md-bullet { display: flex; gap: 6px; }
.md-code {
  margin: 2px 0;
  padding: 7px 9px;
  border-radius: var(--ui-radius-sm);
  background: var(--ui-control);
  font-family: var(--ui-font-mono);
  font-size: 12px;
  overflow-x: auto;
}
.task-notes-md code {
  padding: 1px 4px;
  border-radius: var(--ui-radius-xs);
  background: var(--ui-control);
  font-family: var(--ui-font-mono);
  font-size: 12px;
}
.task-notes-md pre code { padding: 0; background: transparent; }
.task-notes-md a { color: var(--ui-link); text-decoration: underline; }
.md-task-ref {
  display: inline;
  padding: 0 5px;
  border: 0;
  border-radius: var(--ui-radius-xs);
  background: var(--ui-brand-wash);
  color: var(--ui-brand);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.md-task-ref:hover { background: var(--ui-brand-wash-hover); text-decoration: underline; }
.inspector-criteria.empty { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--ui-line-subtle); }
.inspector-criteria-progress { font-variant-numeric: tabular-nums; color: var(--ui-done); }
.inspector-criteria-bar {
  height: 2px;
  border-radius: 999px;
  background: var(--ui-line-subtle);
  overflow: hidden;
  margin-bottom: 8px;
}
.inspector-criteria-bar span {
  display: block;
  width: 100%;
  height: 100%;
  transform-origin: left center;
  background: var(--ui-done);
  transition: transform var(--status-time) var(--motion-ease);
}
.inspector-criteria-list { display: grid; gap: 5px; margin-bottom: 8px; }
.inspector-criterion-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px; font-size: 12.5px; color: var(--ui-ink); }
.inspector-criterion-row.done span { color: var(--ui-muted); text-decoration: line-through; }
.inspector-criterion-check { flex: 1; min-width: 0; display: flex; align-items: flex-start; gap: 7px; cursor: pointer; line-height: 1.45; }
.inspector-criterion-check input { margin-top: 2px; accent-color: var(--ui-brand); }
.inspector-criteria-form { display: flex; gap: 6px; }
.inspector-criteria-form input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--ui-radius-sm);
  background-color: var(--ui-surface-subtle);
  color: var(--ui-ink);
  font-size: 12px;
  transition: background-color var(--micro-time) var(--motion-ease), border-color var(--micro-time) var(--motion-ease);
}
:where(.inspector-criteria.empty) .inspector-criteria-form input {
  background-color: transparent;
  border-color: transparent;
  padding-inline: 8px;
}
.inspector-criteria-form input:hover:not(:focus):not(:disabled) {
  background-color: var(--ui-hover);
  border-color: var(--ui-border-subtle);
}
.inspector-criteria-form .button { min-height: 28px; padding: 0 9px; border-radius: var(--ui-radius-sm); font-size: 11.5px; flex: none; }
.inspector-links { display: grid; gap: 2px; margin-top: 8px; }
.inspector-link-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-height: 28px;
  padding: 2px 2px 2px 6px;
  border: 1px solid transparent;
  border-radius: var(--ui-radius-sm);
  transition: background-color var(--micro-time) var(--motion-ease);
}
.inspector-link-row:hover { background: var(--ui-surface-subtle); }
.inspector-link-row .task-link { min-width: 0; overflow: hidden; }
.inspector-link-row .task-link span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.inspector-link-remove { flex: none; width: 24px; height: 24px; color: var(--ui-muted); border-radius: var(--ui-radius-sm); }
.inspector-link-remove:hover { background: var(--ui-danger-tint); color: var(--ui-danger); }
.inspector-link-form { display: grid; gap: 6px; padding: 8px; border: 1px solid var(--ui-border-default); border-radius: var(--ui-radius-lg); background: var(--ui-surface-subtle); }
.inspector-link-form input {
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--ui-border-default);
  border-radius: var(--ui-radius-sm);
  background-color: var(--ui-paper);
  color: var(--ui-ink);
  font-size: 12px;
  transition: border-color var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease);
}
.inspector-reveal-enter-active {
  transition: opacity var(--popover-enter-time) var(--motion-ease), transform var(--popover-enter-time) var(--motion-ease);
}
.inspector-reveal-leave-active {
  transition: opacity var(--popover-exit-time) var(--motion-ease), transform var(--popover-exit-time) var(--motion-ease);
  pointer-events: none;
}
.inspector-reveal-enter-from,
.inspector-reveal-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
.inspector-review {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 14px;
  padding: 10px 12px;
  border: 1px solid var(--ui-border-default);
  border-radius: var(--ui-radius-lg);
  background: var(--ui-surface-subtle);
}
.inspector-review-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.inspector-review-head h3 {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--ui-ink-secondary);
}
.inspector-run-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border-radius: var(--ui-radius-sm);
  background: var(--ui-control);
  color: var(--ui-ink-secondary);
  font-size: 11px;
}
.inspector-run-badge i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ui-muted);
}
.inspector-run-badge[data-run-status="running"] i { background: var(--ui-doing); }
.inspector-run-badge[data-run-status="review"] i { background: var(--ui-review); }
.inspector-run-badge[data-run-status="approved"] i { background: var(--ui-done); }
.inspector-run-badge[data-run-status="rejected"] i { background: var(--ui-blocked); }
.inspector-run-badge small { color: var(--ui-muted); }
.inspector-run-details { display: flex; flex-direction: column; gap: 5px; font-size: 12px; color: var(--ui-ink-secondary); }
.inspector-run-kv { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.inspector-run-code, .inspector-run-sha {
  padding: 1px 6px;
  border-radius: var(--ui-radius-xs);
  background: var(--ui-control);
  color: var(--ui-ink);
  font-family: var(--ui-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
}
.inspector-run-summary, .inspector-run-note { margin: 0; line-height: 1.5; overflow-wrap: anywhere; }
.inspector-run-summary strong, .inspector-run-note strong { color: var(--ui-muted); font-weight: 600; margin-right: 4px; }
.inspector-run-artifacts { display: flex; flex-direction: column; gap: 3px; }
.inspector-review-actions { display: flex; flex-direction: column; gap: 8px; margin-top: 2px; }
.inspector-review-input {
  width: 100%;
  padding: 6px 8px;
  border: 1px solid var(--ui-border-default);
  border-radius: var(--ui-radius-sm);
  background-color: var(--ui-paper);
  color: var(--ui-ink);
  font-size: 12px;
  font-family: inherit;
  resize: vertical;
  transition: border-color var(--micro-time) var(--motion-ease), background-color var(--micro-time) var(--motion-ease);
}
.inspector-review-buttons { display: flex; flex-wrap: wrap; gap: 6px; }
.inspector-review-buttons .button { min-height: 28px; padding: 0 10px; border-radius: var(--ui-radius-sm); font-size: 12px; }
.inspector-reject-btn { color: var(--ui-danger); }
.inspector-review-error { margin: 0; font-size: 12px; color: var(--ui-danger); }
.inspector-runs-toggle { align-self: flex-start; font-size: 11.5px; }
.inspector-runs-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11.5px;
  color: var(--ui-muted);
}
.inspector-runs-list li { display: flex; flex-wrap: wrap; gap: 6px; }
.inspector-content[data-direction] { animation: inspector-arrive var(--micro-time) var(--motion-ease); }
.inspector-content[data-direction="back"] { --inspector-step: -7px; }
@keyframes inspector-arrive {
  from { opacity: .45; transform: translateX(var(--inspector-step, 7px)); }
  to { opacity: 1; transform: translateX(0); }
}
[data-motion="reduced"] .inspector-content[data-direction] { animation: none; }
[data-motion="reduced"] .inspector-reveal-enter-active,
[data-motion="reduced"] .inspector-reveal-leave-active,
[data-motion="reduced"] .inspector-criteria-bar span,
[data-motion="reduced"] .inspector-emoji-btn,
[data-motion="reduced"] .inspector-emoji-more svg {
  transition: none;
}
[data-motion="reduced"] .inspector-emoji-btn:active:not(:disabled),
[data-motion="reduced"] .inspector-marker-chip:active:not(:disabled),
[data-motion="reduced"] .inspector-marker-add:active:not(:disabled),
[data-motion="reduced"] .inspector-add-chip:active:not(:disabled) {
  transform: none;
}
@media (max-width: 760px) {
  .inspector input:not([type="checkbox"]):not([type="radio"]),
  .inspector select,
  .inspector textarea {
    font-size: 16px;
  }
}
</style>
