import { getCurrentScope, onScopeDispose, ref, type Ref } from 'vue'

export function currentLocalIsoDate(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

let shared: Ref<string> | undefined
let consumers = 0
let timer = 0

function sync() {
  if (shared) shared.value = currentLocalIsoDate()
  clearTimeout(timer)
  if (!consumers) return
  const now = new Date()
  timer = setTimeout(sync, Math.max(1000, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1).getTime() - now.getTime())) as unknown as number
}

const onVisible = () => { if (document.visibilityState === 'visible') sync() }

export function useTodayIso(): Ref<string> {
  const s = shared ??= ref(currentLocalIsoDate())
  s.value = currentLocalIsoDate()
  if (typeof document !== 'undefined' && getCurrentScope()) {
    if (!consumers++) {
      document.addEventListener('visibilitychange', onVisible)
      sync()
    }
    onScopeDispose(() => {
      if (!--consumers) {
        document.removeEventListener('visibilitychange', onVisible)
        clearTimeout(timer)
      }
    })
  }
  return s
}
