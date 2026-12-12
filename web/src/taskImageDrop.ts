import { message } from './api.ts'
import type { ApplyImages } from './taskAttachments.ts'

type AddImages = (task: number, files: File[]) => void

export async function uploadDroppedTaskImages(
  id: number,
  files: File[],
  apply: ApplyImages,
  disposed: () => boolean,
  notice: (text: string) => void,
) {
  try {
    const { error } = await (await import('./taskAttachments.ts')).uploadTaskImages(id, files, apply)
    if (!disposed() && error) notice(error)
  } catch (e) { if (!disposed()) notice(message(e)) }
}

export function createTaskImageDrop(add: AddImages) {
  let highlighted: HTMLElement | null = null
  function highlight(next: HTMLElement | null) {
    if (next === highlighted) return
    highlighted?.removeAttribute('data-image-drop')
    highlighted = next
    highlighted?.setAttribute('data-image-drop', '')
  }

  return (event: DragEvent) => {
    if (event.type === 'dragleave') {
      if (!(event.relatedTarget instanceof Node && highlighted?.contains(event.relatedTarget))) highlight(null)
      return
    }
    const data = event.dataTransfer
    if (!data?.types.includes('Files')) return
    event.preventDefault()
    event.stopPropagation()
    const card = event.target instanceof Element
      ? event.target.closest<HTMLElement>('[data-task],[data-attachment-task]') : null
    const target = card?.closest('[inert],[aria-hidden="true"],dialog') ? null : card
    if (event.type === 'dragover') {
      data.dropEffect = target ? 'copy' : 'none'
      highlight(target)
    } else {
      highlight(null)
      const id = Number(target?.dataset.task ?? target?.dataset.attachmentTask)
      if (id > 0 && data.files.length) add(id, Array.from(data.files))
    }
  }
}
