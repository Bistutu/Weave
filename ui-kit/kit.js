const tabs = [...document.querySelectorAll('.book-settings [role="tab"]')]

function selectTab(active, focus) {
  for (const tab of tabs) {
    const selected = tab === active
    tab.tabIndex = selected ? 0 : -1
    tab.setAttribute('aria-selected', String(selected))
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !selected
  }
  if (focus) active.focus()
}

for (const [index, tab] of tabs.entries()) {
  tab.addEventListener('click', () => selectTab(tab, false))
  tab.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    selectTab(tabs[1 - index], true)
  })
}

const themeButtons = [...document.querySelectorAll('[data-theme-choice]')]
function applyTheme(next) {
  document.documentElement.dataset.theme = next
  for (const button of themeButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.themeChoice === next))
  }
}
for (const button of themeButtons) {
  button.addEventListener('click', () => applyTheme(button.dataset.themeChoice))
}

const mode = document.getElementById('sample-motion-mode')
const systemMotion = matchMedia('(prefers-reduced-motion: reduce)')
function applyMotion() { document.body.dataset.motion = systemMotion.matches ? 'reduced' : mode.value }
mode.addEventListener('change', applyMotion)
systemMotion.addEventListener('change', applyMotion)
applyMotion()

document.getElementById('play-sample').addEventListener('click', () => {
  const preview = document.getElementById('motion-sample')
  const replay = preview.cloneNode(true)
  replay.dataset.play = 'true'
  preview.replaceWith(replay)
})

const copyResult = document.getElementById('copy-result')
for (const button of document.querySelectorAll('[data-copy-source]')) {
  button.addEventListener('click', async () => {
    const source = document.getElementById(button.dataset.copySource)
    if (!source) return
    try {
      await navigator.clipboard.writeText(source.textContent)
      copyResult.textContent = '已复制'
    } catch {
      const range = document.createRange()
      range.selectNodeContents(source)
      const selection = getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      copyResult.textContent = '代码已选中，可以复制。'
    }
  })
}
