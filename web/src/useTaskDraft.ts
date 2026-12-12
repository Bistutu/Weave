import { onBeforeUnmount, onMounted, watch } from 'vue'
import type { TaskDraft } from './taskDraft'
import type { TaskDraftSlot } from './taskDraftStorage'

export function useTaskDraft(slot: TaskDraftSlot, snapshot: () => TaskDraft | undefined) {
  let timer = 0
  const clearTimer = () => { window.clearTimeout(timer); timer = 0 }
  function flush() {
    if (!timer) return
    clearTimer()
    const draft = snapshot()
    if (draft) slot.checkpoint(draft)
    else slot.clear()
  }
  const stop = watch(snapshot, () => { window.clearTimeout(timer); timer = window.setTimeout(flush, 200) }, { flush: 'sync' })
  const pageHidden = (e: PageTransitionEvent) => { flush(); if (!e.persisted) slot.release() }
  const bind = (on: boolean) => {
    const m = on ? 'addEventListener' : 'removeEventListener'
    window[m]('pagehide', pageHidden as EventListener)
    window[m]('parallel:checkpoint', flush)
  }
  onMounted(() => bind(true))
  onBeforeUnmount(() => { flush(); slot.release(); bind(false) })
  return { flush, finish() { stop(); clearTimer(); slot.clear(); slot.release() } }
}
