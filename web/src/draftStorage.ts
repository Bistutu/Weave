import { createDraftSlot, openFreshWorkspaceDraft, readDraftValue, workspaceDraftStorage } from './draftSlot.ts'
import type { DraftRecord, DraftSlot, DraftStorageOptions, Release, SavedDraft } from './draftSlot.ts'

export type { DraftSlot, DraftStorageOptions } from './draftSlot.ts'

type DraftOptions<T> = {
  scope: string; readDraft: (raw: string) => DraftRecord<T> | undefined
}
export async function openDraftSlot<T>(options: DraftOptions<T> & DraftStorageOptions): Promise<DraftSlot<T>> {
  const { scope, readDraft, storage, bookmarks, claim, newId = () => crypto.randomUUID() } = options
  const prefix = scope + '.'
  const belongs = (k: string | null): k is string => k !== null && (k === scope || k.startsWith(prefix))
  const pointer = readDraftValue(bookmarks, scope)
  const preferred = belongs(pointer) ? pointer : undefined
  const read = (key: string): SavedDraft<T> | undefined => {
    const raw = readDraftValue(storage, key)
    if (!raw) return
    try { const rec = readDraft(raw); return rec && { key, raw, ...rec } } catch { return undefined }
  }
  const slot = (key: string, prior?: SavedDraft<T>, unlock?: Release) => createDraftSlot(scope, key, options, prior, unlock)

  if (claim && storage) {
    const restore = async (key: string) => {
      const unlock = await claim(key)
      if (!unlock) return
      const saved = read(key)
      if (saved) return slot(key, saved, unlock)
      unlock()
    }
    try {
      const own = preferred && await restore(preferred)
      if (own) return own
      const list: SavedDraft<T>[] = []
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)
        if (!belongs(key) || key === preferred) continue
        const saved = read(key)
        if (saved) list.push(saved)
      }
      for (const c of list.sort((a, b) => b.savedAt - a.savedAt)) {
        const hit = await restore(c.key)
        if (hit) return hit
      }
      return await openFreshWorkspaceDraft(scope, options)
    } catch {}
  }
  return slot(prefix + newId(), (preferred ? read(preferred) : undefined) ?? read(scope))
}

export function openWorkspaceDraft<T>(options: DraftOptions<T>) {
  return openDraftSlot({ ...options, ...workspaceDraftStorage() })
}
