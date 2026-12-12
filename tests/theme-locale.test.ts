import test from 'node:test'
import assert from 'node:assert/strict'
import { createRenderer, defineComponent, h, nextTick, ref } from 'vue'
import { defaultPreferences, readPreferences } from '../web/src/preferences.ts'
import type { Preferences } from '../web/src/preferences.ts'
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
