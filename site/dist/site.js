(() => {
  const I18N = {
    zh: {
      pageTitle: 'Weave · 把手头的事连成一张图',
      pageDesc: '用 Weave 整理日常待办、旅行、搬家和工作项目。在同一张导图里理清步骤、进度与资料。',
      'nav.homeAria': 'Weave 首页',
      'nav.aria': '网站导航',
      'nav.features': '功能',
      'nav.docs': '文档',
      'nav.download': '下载',
      'nav.githubAria': 'GitHub 仓库',
      'hero.titleLead': '把手头的事',
      'hero.titleAccent': '连成一张图',
      'hero.subtitle': '用分支安排旅行、搬家、学习或工作项目。每件事的进度、备注和图片，都留在对应的卡片里。',
      'hero.download': '下载桌面版',
      'hero.docs': '在线文档',
      'hero.try': '试试画布',
      'product.title': '顺着分支看细节',
      'product.tablistAria': '产品功能',
      'product.tabMap': '任务画布',
      'product.tabStatus': '任务进度',
      'product.tabReview': '图片附件',
      'product.tabSettings': '独立设置',
      'product.mapTitle': '关系和细节放在一起',
      'product.mapDesc': '拖到卡片中央建立子主题，拖到边缘插到同一级。在画布旁展开备注与原图。',
      'product.mapLinkAria': '查看任务画布原图',
      'product.mapAlt': 'Weave 的任务画布与右侧详情',
      'product.statusTitle': '看见每个任务的进度',
      'product.statusDesc': '在依赖图里看哪一步要先做，在看板里跟进每件事的状态。',
      'product.statusLinkAria': '查看任务进度原图',
      'product.statusAlt': 'Weave 按状态排列任务的看板',
      'product.reviewTitle': '把图片留在任务里',
      'product.reviewDesc': '路线图、收据和验收截图都可以随任务保存。用左右键翻阅，也可以下载当前原图。',
      'product.reviewLinkAria': '查看桌面图片预览原图',
      'product.reviewAlt': 'Weave 的多图预览，底部可翻页和下载原图',
      'product.settingsTitle': '让画布适合你的习惯',
      'product.settingsDesc': '固定侧栏，调整卡片与动效。从设置里保存工作区备份，保留任务和原图。',
      'product.settingsLinkAria': '查看独立设置原图',
      'product.settingsAlt': 'Weave 的双栏设置窗口',
      'product.agentLink': '支持可选本机 MCP 接入 AI Agent，查看使用指南 →',
      'views.eyebrow': '实时交互演示',
      'views.title': '同一份本地数据，四种同步视角',
      'views.subtitle': '在下方直接点击卡片推进状态，再切换任务导图、依赖图、末端任务与状态看板——感受前置依赖自动解除受阻的顺滑联动。',
      'views.guideLink': '阅读四视图与画布完整指南 →',
      'highlights.eyebrow': '设计原则',
      'highlights.title': '克制、流畅、数据完全属于你',
      'pillars.p1Tag': 'LOCAL-FIRST',
      'pillars.p1Title': '本地 SQLite · 零遥测',
      'pillars.p1Desc': '无需账号，内嵌 Go 服务严格绑定 127.0.0.1；支持 .parallel 完整备份、持久化回收站与逐次修改历史。',
      'pillars.p2Tag': 'KEYBOARD & 60 FPS',
      'pillars.p2Title': '键盘优先 · 5,000 任务不卡顿',
      'pillars.p2Desc': '纯键盘完成建树、升降级、就地编辑与 200 项批量粘贴；统一撤销覆盖编辑、删除与图片附件。',
      'pillars.p3Tag': 'CALM CRAFT',
      'pillars.p3Title': '纸面留白 · 双主题三档动效',
      'pillars.p3Desc': '浅色/深色/跟随系统与简体中文/English 免重载切换；提供细腻、简洁、减少动效三档克制动效。',
      'pillars.p4Tag': 'OPT-IN MCP',
      'pillars.p4Title': '可选本机 AI Agent 协作',
      'pillars.p4Desc': '按单项目授权 stdio MCP，默认只读、按需开启写入；每次 Agent 写入自动留存历史版本随时回滚。',
      'docsStrip.eyebrow': '在线文档',
      'docsStrip.title': '简单、清晰，5 分钟上手',
      'docsStrip.all': '打开文档中心 →',
      'docsStrip.c1Title': '快速开始',
      'docsStrip.c1Desc': '全平台安装、数据目录、端口说明与外观偏好。',
      'docsStrip.c2Title': '四视图与六种状态',
      'docsStrip.c2Desc': '任务导图、依赖图、末端任务与状态看板的联动逻辑。',
      'docsStrip.c3Title': '画布交互与拖拽',
      'docsStrip.c3Desc': '中心建子级、边缘排同级、分支聚焦与卡片调宽。',
      'docsStrip.c4Title': '快捷键速查表',
      'docsStrip.c4Desc': '支持 macOS 与 Windows/Linux 一键切换按键提示。',
      'docsStrip.c5Title': '本地数据与备份',
      'docsStrip.c5Desc': '.parallel 完整快照、JSON 导出、回收站与版本历史。',
      'docsStrip.c6Title': '接入 AI Agent（MCP）',
      'docsStrip.c6Desc': '三步连接 Codex / Claude / Cursor，默认只读安全边界。',
      'download.title': '下载 Weave',
      'download.note': '原生支持 macOS（Universal）、Windows（x64 / ARM64）与 Linux Debian 12，完全本地优先、零遥测。',
      'download.empty': '安装包暂未上架。',
      'footer.docs': '文档',
      themeLight: '浅色',
      themeDark: '深色',
      themeLightAria: '切换浅色主题',
      themeDarkAria: '切换深色主题',
      langLabel: 'EN',
      langAria: 'Switch to English',
      platformHints: {
        macos: 'macOS Universal · 本地优先',
        windows: 'Windows x64 / ARM64 · 本地优先',
        linux: 'Linux Debian 12 · 本地优先',
        default: 'macOS · Windows · Linux',
      },
    },
    en: {
      pageTitle: 'Weave · Turn Your Work Into One Clear Map',
      pageDesc: 'Organize daily tasks, trips, study plans, and projects in Weave. Local-first desktop mind map with synced views and opt-in MCP Agent support.',
      'nav.homeAria': 'Weave Home',
      'nav.aria': 'Site navigation',
      'nav.features': 'Features',
      'nav.docs': 'Docs',
      'nav.download': 'Download',
      'nav.githubAria': 'GitHub repository',
      'hero.titleLead': 'Weave your work',
      'hero.titleAccent': 'into one clear map',
      'hero.subtitle': 'Organize trips, moves, study plans, and software projects in clear branches. Progress, notes, and images stay right on each card.',
      'hero.download': 'Download Desktop',
      'hero.docs': 'Read Docs',
      'hero.try': 'Try canvas',
      'product.title': 'Follow Every Branch to the Details',
      'product.tablistAria': 'Product features',
      'product.tabMap': 'Task Canvas',
      'product.tabStatus': 'Progress',
      'product.tabReview': 'Images',
      'product.tabSettings': 'Settings',
      'product.mapTitle': 'Structure and details side by side',
      'product.mapDesc': 'Drop onto a card center to nest a child topic, or onto an edge to reorder siblings. Open notes and full-res images right beside the map.',
      'product.mapLinkAria': 'Open full-size Task Canvas screenshot',
      'product.mapAlt': 'Weave task map canvas with the right-hand detail inspector open',
      'product.statusTitle': 'See what moves next',
      'product.statusDesc': 'Trace prerequisites in the Dependency Graph and advance every item across six clear statuses in the Board.',
      'product.statusLinkAria': 'Open full-size Status Board screenshot',
      'product.statusAlt': 'Weave status board grouping tasks by state',
      'product.reviewTitle': 'Keep images attached to tasks',
      'product.reviewDesc': 'Store maps, receipts, and QA screenshots alongside each task (up to 8 images). Browse with arrow keys or save originals.',
      'product.reviewLinkAria': 'Open full-size desktop image preview screenshot',
      'product.reviewAlt': 'Weave multi-image gallery preview with keyboard navigation and original download',
      'product.settingsTitle': 'Tailor the canvas to your flow',
      'product.settingsDesc': 'Pin the sidebar, tune card width and motion style, switch light/dark themes, and export full .parallel workspace backups.',
      'product.settingsLinkAria': 'Open full-size Settings screenshot',
      'product.settingsAlt': 'Weave two-column standalone settings window',
      'product.agentLink': 'Connect AI Agents safely via local stdio MCP — read the guide →',
      'views.eyebrow': 'INTERACTIVE SHOWCASE',
      'views.title': 'One local workspace, four synced views',
      'views.subtitle': 'Click any card below to advance its status, then switch between Task Map, Dependencies, Terminal Leaves, and Kanban Board — watch prerequisites automatically unblock downstream tasks.',
      'views.guideLink': 'Read the complete Views & Canvas guide →',
      'highlights.eyebrow': 'BUILT FOR CALM FOCUS',
      'highlights.title': 'Restrained craft, instant speed, local ownership',
      'pillars.p1Tag': 'LOCAL-FIRST',
      'pillars.p1Title': 'Local SQLite · Zero Telemetry',
      'pillars.p1Desc': 'No accounts or cloud lock-in. The embedded Go core binds strictly to 127.0.0.1, with .parallel VACUUM backups, Trash, and Version History.',
      'pillars.p2Tag': 'KEYBOARD & 60 FPS',
      'pillars.p2Title': 'Keyboard-First · 5,000 Tasks Smooth',
      'pillars.p2Desc': 'Build trees, indent, edit inline, and batch-paste up to 200 items from the keyboard. Unified undo covers edits, deletes, and images.',
      'pillars.p3Tag': 'CALM CRAFT',
      'pillars.p3Title': 'Paper Whitespace · Dual Theme',
      'pillars.p3Desc': 'Switch Light/Dark/System themes and English/简体中文 live without reload, paired with Expressive, Quiet, and Reduced motion modes.',
      'pillars.p4Tag': 'OPT-IN MCP',
      'pillars.p4Title': 'Scoped Local AI Agent Support',
      'pillars.p4Desc': 'Authorize stdio MCP for one project at a time (read-only by default). Every Agent edit saves a restorable snapshot in task History.',
      'docsStrip.eyebrow': 'DOCUMENTATION',
      'docsStrip.title': 'Detailed yet simple — up and running in 5 minutes',
      'docsStrip.all': 'Browse All Docs →',
      'docsStrip.c1Title': 'Quick Start',
      'docsStrip.c1Desc': 'Platform installers, local data paths, ports, and preferences.',
      'docsStrip.c2Title': 'Synced Views & Statuses',
      'docsStrip.c2Desc': 'How Task Map, Dependencies, Terminal Leaves, and Board stay in sync.',
      'docsStrip.c3Title': 'Canvas & Drag Flow',
      'docsStrip.c3Desc': 'Nest children, reorder siblings, focus branches, and resize cards.',
      'docsStrip.c4Title': 'Shortcut Cheat Sheet',
      'docsStrip.c4Desc': 'Clean visual keycaps with one-click macOS / Windows·Linux switching.',
      'docsStrip.c5Title': 'Local Data & Backups',
      'docsStrip.c5Desc': 'Full .parallel snapshots, JSON export, persistent Trash, and History.',
      'docsStrip.c6Title': 'AI Agents & MCP',
      'docsStrip.c6Desc': '3-step setup for Codex, Claude, and Cursor with read-only defaults.',
      'download.title': 'Download Weave',
      'download.note': 'Native desktop builds for macOS (Universal), Windows (x64 / ARM64), and Linux Debian 12. Local-first with zero telemetry.',
      'download.empty': 'No staged installers yet — grab prebuilt releases on GitHub.',
      'footer.docs': 'Docs',
      themeLight: 'Light',
      themeDark: 'Dark',
      themeLightAria: 'Switch to light theme',
      themeDarkAria: 'Switch to dark theme',
      langLabel: '中文',
      langAria: '切换到简体中文',
      platformHints: {
        macos: 'macOS Universal · Local-first',
        windows: 'Windows x64 / ARM64 · Local-first',
        linux: 'Linux Debian 12 · Local-first',
        default: 'macOS · Windows · Linux',
      },
    },
  }

  let currentLang = document.documentElement.dataset.lang === 'en' ? 'en' : 'zh'

  function detectOS() {
    const raw = (navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '').toLowerCase()
    if (raw.includes('mac')) return 'macos'
    if (raw.includes('win')) return 'windows'
    if (raw.includes('linux') || raw.includes('x11')) return 'linux'
    return 'default'
  }
  const detectedOS = detectOS()

  const tabs = [...document.querySelectorAll('.product-tabs [role="tab"]')]
  function selectTab(tab, focus = false) {
    for (const item of tabs) {
      const active = item === tab
      item.tabIndex = active ? 0 : -1
      item.setAttribute('aria-selected', String(active))
      const panel = document.getElementById(item.getAttribute('aria-controls'))
      if (panel) panel.hidden = !active
    }
    if (focus) tab.focus()
  }
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener('click', () => selectTab(tab))
    tab.addEventListener('keydown', event => {
      const last = tabs.length - 1
      const next = { ArrowLeft: index ? index - 1 : last, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last }[event.key]
      if (next === undefined) return
      event.preventDefault()
      selectTab(tabs[next], true)
    })
  }

  const themeToggle = document.querySelector('[data-theme-toggle]')
  const systemDark = matchMedia('(prefers-color-scheme: dark)')
  const resolvedTheme = () => document.documentElement.dataset.theme || (systemDark.matches ? 'dark' : 'light')

  function syncThemeLabel() {
    if (!themeToggle) return
    const dict = I18N[currentLang]
    const dark = resolvedTheme() === 'dark'
    themeToggle.textContent = dark ? dict.themeLight : dict.themeDark
    themeToggle.setAttribute('aria-label', dark ? dict.themeLightAria : dict.themeDarkAria)
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#111419' : '#324e78')
  }

  function syncTheme(next) {
    if (next) document.documentElement.dataset.theme = next
    syncThemeLabel()
    window.dispatchEvent(new Event('weave:theme-change'))
  }

  if (themeToggle) {
    const saved = (() => { try { return localStorage.getItem('weave.site.theme') } catch { return null } })()
    syncTheme(saved === 'light' || saved === 'dark' ? saved : undefined)
    themeToggle.addEventListener('click', () => {
      const next = resolvedTheme() === 'dark' ? 'light' : 'dark'
      try { localStorage.setItem('weave.site.theme', next) } catch {}
      syncTheme(next)
    })
    systemDark.addEventListener('change', () => { if (!document.documentElement.dataset.theme) syncTheme() })
  }

  const langToggle = document.querySelector('[data-lang-toggle]')
  const platformHintEl = document.querySelector('[data-platform-hint]')

  function applyLang(lang, persist = false) {
    currentLang = lang === 'en' ? 'en' : 'zh'
    document.documentElement.dataset.lang = currentLang
    document.documentElement.lang = currentLang === 'en' ? 'en' : 'zh-CN'
    const dict = I18N[currentLang]
    document.title = dict.pageTitle
    document.querySelector('meta[name="description"]')?.setAttribute('content', dict.pageDesc)
    for (const el of document.querySelectorAll('[data-i18n]')) {
      const key = el.dataset.i18n
      if (dict[key] !== undefined) el.textContent = dict[key]
    }
    for (const el of document.querySelectorAll('[data-i18n-attr]')) {
      for (const pair of el.dataset.i18nAttr.split(',')) {
        const [attr, key] = pair.split(':').map(s => s.trim())
        if (attr && key && dict[key] !== undefined) el.setAttribute(attr, dict[key])
      }
    }
    if (platformHintEl) {
      platformHintEl.textContent = dict.platformHints[detectedOS] || dict.platformHints.default
    }
    const platformsEl = document.querySelector('#download .platforms')
    if (platformsEl && !platformsEl.hasAttribute('data-release')) {
      const emptyBuild = platformsEl.querySelector('.release-build')
      if (emptyBuild) emptyBuild.textContent = dict['download.empty']
    }
    if (langToggle) {
      langToggle.textContent = dict.langLabel
      langToggle.setAttribute('aria-label', dict.langAria)
    }
    syncThemeLabel()
    if (persist) {
      try { localStorage.setItem('weave.site.lang', currentLang) } catch {}
      try {
        const url = new URL(location.href)
        url.searchParams.set('lang', currentLang)
        history.replaceState(null, '', url)
      } catch {}
    }
    window.dispatchEvent(new CustomEvent('weave:lang-change', { detail: { lang: currentLang } }))
  }

  if (langToggle) {
    langToggle.addEventListener('click', () => applyLang(currentLang === 'en' ? 'zh' : 'en', true))
  }

  applyLang(currentLang, false)
})()
