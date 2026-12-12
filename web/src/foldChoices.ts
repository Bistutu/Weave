export type FoldStorage = Pick<Storage, 'getItem' | 'setItem'>

export function createFoldChoices(storage: FoldStorage, storageKey: string, empty = '[]') {
  function read() {
    try {
      const saved: unknown = JSON.parse(storage.getItem(storageKey) || '[]')
      return new Set(Array.isArray(saved) ? saved.filter(key => typeof key === 'string') : [])
    } catch { return undefined }
  }
  let choices = read() ?? new Set<string>()
  let canSave = true
  return {
    get current(): ReadonlySet<string> { return choices },
    reload() {
      if (canSave) choices = read() ?? choices
      return choices
    },
    set(key: string, closed: boolean) {
      // Merge the latest persisted choices in case the storage event is still pending.
      const next = (canSave && read()) || new Set(choices)
      if (closed) next.add(key)
      else next.delete(key)
      choices = next
      if (canSave) {
        try { storage.setItem(storageKey, next.size ? JSON.stringify([...next]) : empty) }
        catch { canSave = false }
      }
      return choices
    },
  }
}
