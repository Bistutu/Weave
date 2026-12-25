import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Script } from 'node:vm'
import { createRenderer, defineComponent, h, nextTick, ref } from 'vue'
import { defaultPreferences, readPreferences } from '../web/src/preferences.ts'
import type { Preferences } from '../web/src/preferences.ts'
import { useMotionPreference } from '../web/src/useMotionPreference.ts'
import { useThemePreference } from '../web/src/useThemePreference.ts'
import { applyLocale, currentLocale, loadLocaleMessages, localeLabels, t, translate } from '../web/src/locale.ts'
import { tText } from '../web/src/localeText.ts'

function mountComposable<T>(setup: () => T) {
  let result!: T
  const noop = () => {}
  const renderer = createRenderer({
    patchProp: noop, insert: noop, remove: noop,
    createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    setText: noop, setElementText: noop, parentNode: () => null, nextSibling: () => null,
  })
  const app = renderer.createApp(defineComponent({
    setup() { result = setup(); return () => h('div') },
  }))
  app.mount({})
  return { result, unmount: () => app.unmount() }
}

test('useThemePreference resolves system, light, and dark themes and updates document attributes', async () => {
  let listener: ((event: MediaQueryListEvent) => void) | undefined
  const originalMatchMedia = globalThis.matchMedia
  const originalDocument = globalThis.document
  const root = { dataset: {} as Record<string, string>, lang: '' }
  globalThis.matchMedia = (() => ({
    matches: false,
    addEventListener: (_: string, fn: (event: MediaQueryListEvent) => void) => { listener = fn },
    removeEventListener: (_: string, fn: (event: MediaQueryListEvent) => void) => { if (listener === fn) listener = undefined },
  })) as unknown as typeof matchMedia
  globalThis.document = { documentElement: root } as unknown as Document

  const prefs = ref<Preferences>({ ...defaultPreferences })
  const mounted = mountComposable(() => useThemePreference(prefs))
  try {
    assert.equal(mounted.result.theme.value, 'light')
    assert.equal(root.dataset.theme, 'light')
    assert.equal(root.lang, 'zh-CN')

    prefs.value = { ...prefs.value, theme: 'dark', locale: 'en' }
    await nextTick()
    assert.equal(mounted.result.theme.value, 'dark')
    assert.equal(root.dataset.theme, 'dark')
    assert.equal(root.lang, 'en')

    prefs.value = { ...prefs.value, theme: 'system' }
    await nextTick()
    assert.equal(mounted.result.theme.value, 'light')
    listener?.({ matches: true } as MediaQueryListEvent)
    await nextTick()
    assert.equal(mounted.result.theme.value, 'dark')
    assert.equal(mounted.result.systemDark.value, true)
    assert.equal(root.dataset.theme, 'dark')
  } finally {
    mounted.unmount()
    assert.equal(listener, undefined)
    globalThis.matchMedia = originalMatchMedia
    globalThis.document = originalDocument
  }
})

test('useMotionPreference syncs documentElement.dataset.motion and prioritizes prefers-reduced-motion', async () => {
  let listener: ((event: MediaQueryListEvent) => void) | undefined
  const originalMatchMedia = globalThis.matchMedia
  const originalDocument = globalThis.document
  const root = { dataset: {} as Record<string, string> }
  globalThis.matchMedia = (() => ({
    matches: false,
    addEventListener: (_: string, fn: (event: MediaQueryListEvent) => void) => { listener = fn },
    removeEventListener: (_: string, fn: (event: MediaQueryListEvent) => void) => { if (listener === fn) listener = undefined },
  })) as unknown as typeof matchMedia
  globalThis.document = { documentElement: root } as unknown as Document

  const prefs = ref<Preferences>({ ...defaultPreferences, motion: 'expressive' })
  const mounted = mountComposable(() => useMotionPreference(prefs))
  try {
    assert.equal(mounted.result.motion.value, 'expressive')
    assert.equal(root.dataset.motion, 'expressive')

    prefs.value = { ...prefs.value, motion: 'quiet' }
    await nextTick()
    assert.equal(mounted.result.motion.value, 'quiet')
    assert.equal(root.dataset.motion, 'quiet')

    listener?.({ matches: true } as MediaQueryListEvent)
    await nextTick()
    assert.equal(mounted.result.systemReduced.value, true)
    assert.equal(mounted.result.motion.value, 'reduced')
    assert.equal(root.dataset.motion, 'reduced')

    listener?.({ matches: false } as MediaQueryListEvent)
    await nextTick()
    assert.equal(mounted.result.motion.value, 'quiet')
    assert.equal(root.dataset.motion, 'quiet')
  } finally {
    mounted.unmount()
    assert.equal(listener, undefined)
    globalThis.matchMedia = originalMatchMedia
    globalThis.document = originalDocument
  }
})

test('theme-init.js initializes theme, motion, and locale before first paint', () => {
  const code = readFileSync(resolve('web/public/theme-init.js'), 'utf8')
  const script = new Script(code)
  const run = (stored: Record<string, unknown> | null, queries: Record<string, boolean>) => {
    const root = { dataset: {} as Record<string, string>, lang: 'zh-CN' }
    script.runInNewContext({
      localStorage: { getItem: () => stored ? JSON.stringify(stored) : null },
      document: { documentElement: root },
      window: { matchMedia: (q: string) => ({ matches: Boolean(queries[q]) }) },
    })
    return root
  }

  const sysDarkReduced = run(null, { '(prefers-color-scheme: dark)': true, '(prefers-reduced-motion: reduce)': true })
  assert.equal(sysDarkReduced.dataset.theme, 'dark')
  assert.equal(sysDarkReduced.dataset.motion, 'reduced')
  assert.equal(sysDarkReduced.lang, 'zh-CN')

  const quietEn = run({ theme: 'light', motion: 'quiet', locale: 'en' }, { '(prefers-color-scheme: dark)': true })
  assert.equal(quietEn.dataset.theme, 'light')
  assert.equal(quietEn.dataset.motion, 'quiet')
  assert.equal(quietEn.lang, 'en')

  const reducedOverridesQuiet = run({ motion: 'quiet' }, { '(prefers-reduced-motion: reduce)': true })
  assert.equal(reducedOverridesQuiet.dataset.motion, 'reduced')

  const legacyReduced = run({ reduceMotion: true }, {})
  assert.equal(legacyReduced.dataset.motion, 'reduced')
})

test('ui-tokens.css maintains byte-sync, complete dark media-query parity, and WCAG AA contrast ratios', () => {
  const appCss = readFileSync(resolve('web/src/ui-tokens.css'), 'utf8')
  const siteCss = readFileSync(resolve('site/dist/assets/ui-tokens.css'), 'utf8')
  assert.equal(appCss, siteCss, 'site/dist/assets/ui-tokens.css must be byte-identical to web/src/ui-tokens.css')

  const extractVars = (block: string) => {
    const map = new Map<string, string>()
    for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      map.set(match[1], match[2].trim())
    }
    return map
  }
  const lightMatch = appCss.match(/:root\s*\{([\s\S]*?)\n\}/)
  const darkMatch = appCss.match(/:root\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)
  const mediaMatch = appCss.match(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\)\s*\{([\s\S]*?)\n  \}/)
  assert.ok(lightMatch && darkMatch && mediaMatch)

  const lightVars = extractVars(lightMatch[1])
  const darkVars = extractVars(darkMatch[1])
  const mediaVars = extractVars(mediaMatch[1])

  for (const [key, val] of darkVars) {
    assert.equal(mediaVars.get(key), val, `prefers-color-scheme: dark missing or drifted token ${key}`)
  }
  for (const color of ['violet', 'blue', 'amber', 'green', 'rose', 'slate']) {
    assert.ok(
      appCss.includes(`:root:not([data-theme="light"]) [data-color="${color}"]`),
      `prefers-color-scheme: dark missing [data-color="${color}"] override`,
    )
  }

  const lum = (hex: string) => {
    const clean = hex.replace('#', '')
    const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean
    const [r, g, b] = [0, 2, 4].map(i => {
      const v = Number.parseInt(full.slice(i, i + 2), 16) / 255
      return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const contrast = (a: string, b: string) => {
    const la = lum(a), lb = lum(b)
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
  }

  assert.ok(contrast(darkVars.get('--ui-brand')!, darkVars.get('--ui-selection')!) >= 5.0)
  assert.ok(contrast(darkVars.get('--ui-on-brand')!, darkVars.get('--ui-brand')!) >= 7.0)
  assert.ok(contrast(lightVars.get('--ui-focus')!, lightVars.get('--ui-selection')!) >= 3.6)
})

test('readPreferences parses theme and locale safely with defaults', () => {
  const storage = (raw: string | null) => ({ getItem: () => raw, setItem() {} })
  assert.equal(readPreferences(storage(JSON.stringify({ theme: 'dark', locale: 'en' }))).theme, 'dark')
  assert.equal(readPreferences(storage(JSON.stringify({ theme: 'dark', locale: 'en' }))).locale, 'en')
  assert.equal(readPreferences(storage(JSON.stringify({ theme: 'light', locale: 'fr' }))).theme, 'light')
  assert.equal(readPreferences(storage(JSON.stringify({ theme: 'light', locale: 'fr' }))).locale, 'zh-CN')
  assert.equal(readPreferences(storage(JSON.stringify({ theme: 'neon' }))).theme, 'system')
})

test('locale dictionary provides complete Chinese and lazy-loaded English settings labels', async () => {
  assert.equal(localeLabels['zh-CN'], '简体中文')
  assert.equal(localeLabels.en, 'English')
  assert.equal(await loadLocaleMessages('zh-CN'), undefined)
  assert.equal(translate('外观主题', undefined), '外观主题')
  const en = await loadLocaleMessages('en')
  assert.equal(translate('外观主题', en), 'Appearance')
  assert.equal(translate('通用', en), 'General')
  assert.equal(translate('深色', en), 'Dark')
  assert.equal(translate('未收录', en), '未收录')
  assert.equal(translate('已创建 {count} 项任务', en, { count: 3 }), 'Created 3 tasks')
  assert.equal(translate('已创建 {count} 项任务', undefined, { count: 3 }), '已创建 3 项任务')
  assert.equal(translate('已创建 {count} 项任务', en, {}), 'Created  tasks')

  // Every English dictionary entry must be non-empty, free of CJK characters, and preserve placeholders.
  assert.ok(en && Object.keys(en).length > 200)
  for (const [key, value] of Object.entries(en!)) {
    assert.ok(value.trim().length > 0, `empty translation for ${key}`)
    assert.ok(!/[\u4e00-\u9fff]/.test(value), `CJK leaked into English value for ${key}: ${value}`)
    const expectedVars = [...key.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()
    const actualVars = [...value.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()
    assert.deepEqual(actualVars, expectedVars, `placeholder mismatch for ${key} -> ${value}`)
  }
})

test('applyLocale updates reactive t() and imperative tText() and guards stale async switches', async () => {
  try {
    await applyLocale('en')
    assert.equal(currentLocale.value, 'en')
    assert.equal(t('工作总览'), 'Workspace')
    assert.equal(t('已选 {count} 张卡片', { count: 2 }), '2 cards selected')
    assert.equal(tText('已复制分支'), 'Branch copied')

    await applyLocale('zh-CN')
    assert.equal(currentLocale.value, 'zh-CN')
    assert.equal(t('工作总览'), '工作总览')
    assert.equal(tText('已复制分支'), '已复制分支')

    // Start switching to 'en' then immediately revert to 'zh-CN' before the async import settles.
    const slowEn = applyLocale('en')
    const backZh = applyLocale('zh-CN')
    await Promise.all([slowEn, backZh])
    assert.equal(currentLocale.value, 'zh-CN')
    assert.equal(t('工作总览'), '工作总览')
  } finally {
    await applyLocale('zh-CN')
  }
})
