const tabs = [...document.querySelectorAll('.product-tabs [role="tab"]')]

function select(tab, focus = false) {
  for (const item of tabs) {
    const active = item === tab
    item.tabIndex = active ? 0 : -1
    item.setAttribute('aria-selected', String(active))
    document.getElementById(item.getAttribute('aria-controls')).hidden = !active
  }
  if (focus) tab.focus()
}

for (const [index, tab] of tabs.entries()) {
  tab.addEventListener('click', () => select(tab))
  tab.addEventListener('keydown', event => {
    const last = tabs.length - 1
    const next = { ArrowLeft: index ? index - 1 : last, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last }[event.key]
    if (next === undefined) return
    event.preventDefault()
    select(tabs[next], true)
  })
}

const themeToggle = document.querySelector('[data-theme-toggle]')
if (themeToggle) {
  const systemDark = matchMedia('(prefers-color-scheme: dark)')
  const saved = (() => { try { return localStorage.getItem('weave.site.theme') } catch { return null } })()
  const resolved = () => document.documentElement.dataset.theme || (systemDark.matches ? 'dark' : 'light')
  const syncTheme = next => {
    if (next) document.documentElement.dataset.theme = next
    const dark = resolved() === 'dark'
    themeToggle.textContent = dark ? '浅色' : '深色'
    themeToggle.setAttribute('aria-label', dark ? '切换浅色主题' : '切换深色主题')
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#111419' : '#324e78')
    window.dispatchEvent(new Event('weave:theme-change'))
  }
  syncTheme(saved === 'light' || saved === 'dark' ? saved : undefined)
  themeToggle.addEventListener('click', () => {
    const next = resolved() === 'dark' ? 'light' : 'dark'
    try { localStorage.setItem('weave.site.theme', next) } catch {}
    syncTheme(next)
  })
  systemDark.addEventListener('change', () => { if (!document.documentElement.dataset.theme) syncTheme() })
}
