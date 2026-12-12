import { api, message, send, workspaceResourceURL, writeReplyUncertain } from './api.ts'
import { tText as t } from './localeText.ts'
import type { Change, ImageChange, Task } from './model.ts'
import type { ImageUndo } from './taskUndo.ts'
import { confirmedWrite } from './taskWriteReceipt.ts'

export function withImagePreview(change: Change, tasks: ReadonlyMap<number, Task>): Change {
  const img = change.imageChange
  if (!img || img.imageCount === undefined) return change
  const task = tasks.get(img.taskId)
  if (!task) return change
  return {
    ...change,
    tasks: [{ ...task, imageCount: img.imageCount || undefined, coverImageId: img.imageCount ? img.coverImageId : undefined }],
  }
}

function imagePath(task: number, image?: number) {
  return 'tasks/' + task + '/images' + (image === undefined ? '' : '/' + image)
}

let clientId: string | undefined
const owner = () => clientId ??= crypto.randomUUID()

function writeImage(path: string, method: 'POST' | 'DELETE', file?: File, requestId: string = crypto.randomUUID()) {
  return confirmedWrite(requestId, () => send<Change>(path, method, file, undefined, {
    'X-Parallel-Client-Id': owner(), 'X-Parallel-Request-Id': requestId,
  }))
}

export const taskAttachments = {
  add: (task: number, file: File) => writeImage(imagePath(task) + '?' + new URLSearchParams({ name: file.name }), 'POST', file),
  remove: (task: number, image: number, requestId?: string) => writeImage(imagePath(task, image), 'DELETE', undefined, requestId),
  url: (task: number, image: number, mode?: 'preview' | 'download', retry?: number) => {
    const query = mode ? mode + '=1' + (retry ? '&retry=' + retry : '') : retry ? 'retry=' + retry : ''
    return workspaceResourceURL('/api/' + imagePath(task, image) + (query ? '?' + query : ''))
  },
}

const historyRequests = new WeakMap<ImageUndo, string>()
export async function replayImages(action: ImageUndo) {
  const requestId = historyRequests.get(action) ?? crypto.randomUUID()
  historyRequests.set(action, requestId)
  try {
    const change = await confirmedWrite(requestId, () => send<Change>(imagePath(action.id), 'PATCH', {
      clientId: owner(), requestId, imageIds: action.imageIds, attach: action.attach,
    }))
    historyRequests.delete(action)
    return change
  } catch (error) {
    if (!writeReplyUncertain(error)) historyRequests.delete(action)
    throw error
  }
}

export function undoForImages(change: Change): ImageUndo | undefined {
  const images = change.imageChange
  if (images?.imageIds.length) return { kind: 'images', id: images.taskId, imageIds: images.imageIds, attach: !images.attached }
}

export function imageFeedback(change: ImageChange, replay = false) {
  const count = change.imageIds.length
  if (count > 1) return t(change.attached ? (replay ? '已恢复 {count} 张图片' : '已添加 {count} 张图片') : '已移除 {count} 张图片', { count })
  return t(change.attached ? (replay ? '已恢复图片' : '已添加图片') : '已移除图片')
}

const imageUploads = new Set<number>()
const observers = new Set<(id: number, uploading: boolean) => void>()
const maxImages = 8
const maxBytes = 10 * 1024 * 1024

export function isUploadingImages(id: number) {
  return imageUploads.has(id)
}

export function observeImageUploads(observer: (id: number, uploading: boolean) => void) {
  observers.add(observer)
  return () => { observers.delete(observer) }
}

export function notifyImagesChanged(id: number) {
  for (const observe of observers) observe(id, isUploadingImages(id))
}

export type ApplyImages = (change: Change, writes?: readonly Change[]) => Promise<void>

export async function uploadTaskImages(id: number, files: File[], apply: ApplyImages, knownCount?: number) {
  let added = 0
  if (!files.length) return { added }
  if (isUploadingImages(id)) return { added, error: t('这项任务正在添加图片。') }
  if (files.some(file => file.size > maxBytes)) return { added, error: t('每张图片不能超过 10 MB。') }
  imageUploads.add(id)
  const imageIds: number[] = []
  let failure = ''
  const writes: Change[] = []
  try {
    notifyImagesChanged(id)
    const count = knownCount ?? (await api.task(id)).images?.length ?? 0
    if (count + files.length > maxImages) return { added, error: t('每项任务最多添加 8 张图片。') }
    try {
      for (const file of files) {
        const change = await taskAttachments.add(id, file)
        writes.push(change)
        imageIds.push(...(change.imageChange?.imageIds ?? []))
        added++
      }
    } catch (error) {
      failure = message(error)
    }
    const last = writes.at(-1)
    if (last) await apply({
      ...last,
      imageChange: imageIds.length ? { ...last.imageChange, taskId: id, imageIds, attached: true } : undefined,
    }, writes)
  } catch (error) {
    failure ||= message(error)
  } finally {
    imageUploads.delete(id)
    notifyImagesChanged(id)
  }
  if (failure) return { added, error: added ? t('已添加 {count} 张图片。', { count: added }) + failure : failure }
  return { added }
}
