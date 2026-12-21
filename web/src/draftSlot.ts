type BookmarkStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
type DraftStorage = BookmarkStorage & Pick<Storage, 'key' | 'length'>
export type Release = () => void
type Claim = (key: string) => Promise<Release | undefined>
export type DraftRecord<T> = { draft: T; savedAt: number }
export type SavedDraft<T> = DraftRecord<T> & { key: string; raw: string }
export type DraftStorageOptions = {
  storage?: DraftStorage; bookmarks?: BookmarkStorage; claim?: Claim; newId?: () => string; clock?: () => number
}
export type DraftSlot<T> = {
  restored?: T
  checkpoint: (draft: T) => void
  clear: () => void
  release: Release
}

export function readDraftValue(storage: BookmarkStorage | undefined, key: string) {
  try { return storage?.getItem(key) ?? null } catch { return null }
}

function removeIfCurrent(storage: BookmarkStorage | undefined, key: string, value: string) {
  try { if (storage?.getItem(key) === value) storage.removeItem(key) } catch {}
}

export function createDraftSlot<T>(
  scope: string, key: string, { storage, bookmarks, clock = Date.now }: DraftStorageOptions,
  prior?: SavedDraft<T>, unlock?: Release,
): DraftSlot<T> {
  let savedKey = prior?.key ?? key, savedRaw = prior?.raw, payload = prior && JSON.stringify(prior.draft), released = false
  const bookmark = (k: string) => { try { bookmarks?.setItem(scope, k) } catch {} }
  if (prior) bookmark(savedKey)
  return {
    restored: prior?.draft,
    checkpoint(draft) {
      if (released || !storage) return
      const next = JSON.stringify(draft)
      if (savedKey === key && payload === next && (unlock || readDraftValue(storage, key) === savedRaw)) return
      const raw = JSON.stringify({ ...draft, savedAt: clock() })
      try { storage.setItem(key, raw) } catch { return }
      if (savedRaw && savedKey !== key) removeIfCurrent(storage, savedKey, savedRaw)
      savedKey = key; savedRaw = raw; payload = next
      bookmark(key)
    },
    clear() {
      if (released || !savedRaw) return
      removeIfCurrent(storage, savedKey, savedRaw)
      removeIfCurrent(bookmarks, scope, savedKey)
      savedRaw = undefined
    },
    release() { if (!released) { released = true; unlock?.() } },
  }
}

const browserStorage = (name: 'localStorage' | 'sessionStorage') => { try { return window[name] } catch {} }

export function workspaceDraftStorage(): DraftStorageOptions {
  const m = navigator.locks
  return {
    storage: browserStorage('localStorage'), bookmarks: browserStorage('sessionStorage'),
    claim: m && (k => new Promise((res, rej) => {
      void m.request(k, { ifAvailable: true }, l => l ? new Promise<void>(r => res(r)) : res(undefined)).catch(rej)
    })),
  }
}

export async function openFreshWorkspaceDraft<T>(scope: string, options = workspaceDraftStorage()): Promise<DraftSlot<T>> {
  const fresh = () => scope + '.' + (options.newId?.() ?? crypto.randomUUID())
  let key = fresh(), unlock: Release | undefined
  if (options.storage && options.claim) {
    try { unlock = await options.claim(key) } catch {}
    if (!unlock) key = fresh()
  }
  return createDraftSlot(scope, key, options, undefined, unlock)
}
