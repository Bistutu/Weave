const focusableSelector =
  'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

function isElementVisible(el: HTMLElement): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false
  if (typeof el.closest === 'function' && el.closest('[inert], [hidden]')) return false
  if (typeof el.tabIndex === 'number' && el.tabIndex < 0) return false
  if (typeof globalThis.getComputedStyle === 'function') {
    const style = globalThis.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return false
  }
  return true
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(focusableSelector)).filter(isElementVisible)
}

export function trapFocusKeydown(event: KeyboardEvent, container: HTMLElement | null | undefined): boolean {
  if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey || !container) return false
  const focusable = getFocusableElements(container)
  if (!focusable.length) {
    event.preventDefault()
    container.focus({ preventScroll: true })
    return true
  }
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  const active = (container.ownerDocument?.activeElement ?? (typeof document !== 'undefined' ? document.activeElement : null)) as HTMLElement | null
  if (event.shiftKey) {
    if (!active || active === first || !container.contains(active)) {
      event.preventDefault()
      last.focus({ preventScroll: true })
      return true
    }
    return false
  }
  if (!active || active === last || !container.contains(active)) {
    event.preventDefault()
    first.focus({ preventScroll: true })
    return true
  }
  return false
}

export function handleTablistKeydown<T extends string>(
  event: KeyboardEvent,
  tabs: readonly T[],
  current: T,
  onSelect: (tab: T) => void,
  container?: HTMLElement | null,
): boolean {
  if (event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || !tabs.length) {
    return false
  }
  const idx = tabs.indexOf(current)
  let nextIdx = -1
  if (event.key === 'ArrowRight') nextIdx = idx < 0 ? 0 : (idx + 1) % tabs.length
  else if (event.key === 'ArrowLeft') nextIdx = idx < 0 ? tabs.length - 1 : (idx - 1 + tabs.length) % tabs.length
  else if (event.key === 'Home') nextIdx = 0
  else if (event.key === 'End') nextIdx = tabs.length - 1
  if (nextIdx < 0) return false
  event.preventDefault()
  onSelect(tabs[nextIdx])
  const host = container ?? (event.currentTarget as HTMLElement | null)
  const buttons = host?.querySelectorAll<HTMLElement>('[role="tab"]')
  buttons?.[nextIdx]?.focus({ preventScroll: true })
  return true
}

export function prefersReducedMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement?.dataset?.motion === 'reduced') return true
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}
