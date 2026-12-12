import { nextTick, watch } from 'vue'
import type { Ref } from 'vue'
import { ApiError, message, send, writeReplyUncertain } from './api.ts'
import { tText as t } from './localeText.ts'
import type { Change, Project } from './model.ts'

type Projects = Readonly<Ref<Project[]>>
let projectOrder: Promise<boolean> | undefined
let hint: HTMLElement | undefined
const orderChanged = () => t('项目顺序已更新，请重新排序。')

export function clearProjectHint(event?: DragEvent) {
  if (event?.relatedTarget instanceof Node && hint?.contains(event.relatedTarget)) return
  hint?.removeAttribute('data-project-drop')
  hint = undefined
}

export function previewProjectDrop(event: DragEvent, row: HTMLElement) {
  if (hint !== row) clearProjectHint()
  const { top, height } = row.getBoundingClientRect()
  event.dataTransfer!.dropEffect = 'move'
  row.dataset.projectDrop = event.clientY >= top + height / 2 ? 'after' : 'before'
  hint = row
}

export function handleProjectDrop(event: DragEvent, target: number, dragType: string,
  move: (id: number, target: number, after: boolean) => void) {
  const data = event.dataTransfer
  if (!data?.types.includes(dragType)) return
  event.preventDefault()
  const row = event.currentTarget as HTMLElement
  if (event.type === 'drop') {
    const { top, height } = row.getBoundingClientRect()
    clearProjectHint()
    move(Number(data.getData(dragType)), target, event.clientY >= top + height / 2)
  } else previewProjectDrop(event, row)
}

function keepProjectFocus() {
  const row = globalThis.document?.activeElement as HTMLElement | null | undefined
  if (!row?.matches('.project-item')) return
  void nextTick(() => {
    if (row.isConnected && row.ownerDocument.activeElement === row.ownerDocument.body) row.focus({ preventScroll: true })
  })
}

export async function reorderProjects(projects: Projects, moving: number, anchor: number | undefined, after: boolean,
  accept: (change: Change) => Promise<void>, refresh: () => Promise<void>, report: (text: string) => void) {
  const previous = projectOrder
  const next = (async () => {
    if (previous && !await previous) return false
    if (moving === anchor) return true
    const before = projects.value.map(project => project.id)
    const from = before.indexOf(moving)
    if (from < 0) return true
    const target = anchor === undefined ? before[from + (after ? 1 : -1)] : anchor
    if (target === undefined) return true
    const order = before.filter(id => id !== moving)
    const destination = order.indexOf(target)
    if (destination < 0) return true
    order.splice(destination + Number(after), 0, moving)
    if (order.every((id, index) => id === before[index])) return true

    const hasOrder = () => projects.value.length === order.length &&
      projects.value.every(({ id }, index) => id === order[index])
    const stop = watch(projects, keepProjectFocus)
    try {
      await accept(await send<Change>('projects/order', 'PATCH', { before, order }))
      if (hasOrder()) return true
      report(orderChanged())
    } catch (error) {
      const uncertain = writeReplyUncertain(error)
      const conflict = error instanceof ApiError && error.status === 409
      if (uncertain || conflict) await refresh()
      if (uncertain && hasOrder()) return true
      report(conflict ? orderChanged() : message(error))
    } finally { stop() }
    return false
  })()
  projectOrder = next
  try { await next }
  finally { if (projectOrder === next) projectOrder = undefined }
}
