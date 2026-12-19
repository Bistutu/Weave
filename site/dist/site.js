(() => {
  const I18N = {
    zh: {
      pageTitle: 'Weave · 把手头的事连成一张图',
      pageDesc: '用 Weave 把日常待办、项目规划与 AI Agent 协作连成一张图。七大同步视图、本地 WAL SQLite、无服务器加密同步与 MCP v2 审批台。',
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
      'product.mapDesc': 'Flextree 紧凑布局与父节点进度聚合，支持 Markdown 清单、多链接、日期与标签，低于 55% 缩放自动切换 Canvas 2D LOD。',
      'product.mapLinkAria': '查看任务画布原图',
      'product.mapAlt': 'Weave 的任务画布与右侧详情',
      'product.statusTitle': '看见每个任务的进度',
      'product.statusDesc': 'Sugiyama 依赖图自动分层防交叉，看板支持隐藏空列与同列拖拽排序，联动大纲、今日焦点与本周回顾。',
      'product.statusLinkAria': '查看任务进度原图',
      'product.statusAlt': 'Weave 按状态排列任务的看板',
      'product.reviewTitle': '把图片留在任务里',
      'product.reviewDesc': '路线图、收据和验收截图都可以随任务保存。用左右键翻阅，也可以下载当前原图。',
      'product.reviewLinkAria': '查看桌面图片预览原图',
      'product.reviewAlt': 'Weave 的多图预览，底部可翻页和下载原图',
      'product.settingsTitle': '自由定制与无服务器加密同步',
      'product.settingsDesc': '自由切换主题、布局与动效；通过本地目录、WebDAV、S3（可选 AES-256-GCM 加密）或 Git JSONL 安全多端同步。',
      'product.settingsLinkAria': '查看独立设置原图',
      'product.settingsAlt': 'Weave 的双栏设置窗口',
      'product.agentLink': '内置本机 MCP v2 与 HITL 审批驾驶舱，查看 AI Agent 接入指南 →',
      'views.eyebrow': '实时交互演示',
      'views.title': '同一份本地数据，七大同步视角',
      'views.subtitle': '切换 Flextree / 双向 / 组织图布局，一键审批 AI Agent 待验收任务解锁下游受阻卡片，或按 ⌘K 极速跳转视图——零安装体验 v0.9.0 核心联动。',
      'views.guideLink': '阅读七大视图与多布局完整指南 →',
      'highlights.eyebrow': '设计原则',
      'highlights.title': '克制、流畅、数据完全属于你',
      'pillars.p1Tag': 'LOCAL-FIRST & SYNC',
      'pillars.p1Title': '本地 SQLite · 无服务器安全同步',
      'pillars.p1Desc': 'WAL 双连接池严格绑定 127.0.0.1；支持 Op-Log + 向量时钟多端加密同步（本地目录/WebDAV/S3/Git JSONL）与 .parallel 完整备份。',
      'pillars.p2Tag': 'KEYBOARD & 60 FPS LOD',
      'pillars.p2Title': '⌘K 命令面板 · 25% 全览 60 FPS',
      'pillars.p2Desc': '⌘K 全局命令、⌘F CJK 混合 FTS5 全文搜索备注、⇧⌘N 全局速记与 weave:// 深链；混合 Canvas 2D LOD 让 5,000 任务始终顺滑。',
      'pillars.p3Tag': 'CALM CRAFT & OPEN FORMATS',
      'pillars.p3Title': '克制纸面 · 开放格式自由流转',
      'pillars.p3Desc': 'Flextree 紧凑/双向/组织图多布局、双主题与 Markdown 清单；原生支持 Markdown、XMind、OPML、Mermaid 及 SVG/PNG/HTML 导出。',
      'pillars.p4Tag': 'MCP v2 & HITL COCKPIT',
      'pillars.p4Title': '本机 AI Agent 审批驾驶舱',
      'pillars.p4Desc': '0600 持久化本机授权（禁入 DB）与 runtime.json 自动端口发现；9 个核心 weave_* 工具配合 TTL 租约、一键验收解锁下游与 256 步 SSE。',
      'docsStrip.eyebrow': '在线文档',
      'docsStrip.title': '简单、清晰，5 分钟上手',
      'docsStrip.all': '打开文档中心 →',
      'docsStrip.c1Title': '快速开始',
      'docsStrip.c1Desc': '全平台安装、数据目录、全局速记与 weave:// 深链。',
      'docsStrip.c2Title': '七大视图与多布局',
      'docsStrip.c2Desc': '导图、Sugiyama 依赖图、末端、看板、大纲、今日焦点与周回顾。',
      'docsStrip.c3Title': '画布、命令面板与检索',
      'docsStrip.c3Desc': '混合 LOD 全览、⌘K 命令面板、⌘F CJK FTS5 搜备注与框选克隆。',
      'docsStrip.c4Title': '快捷键速查表',
      'docsStrip.c4Desc': '支持 macOS 与 Windows/Linux 一键切换按键提示。',
      'docsStrip.c5Title': '无服务器同步与开放格式',
      'docsStrip.c5Desc': 'Op-Log 加密同步、Git JSONL、XMind/Markdown 互通与 .parallel 快照。',
      'docsStrip.c6Title': '接入 AI Agent（MCP v2）',
      'docsStrip.c6Desc': '0600 持久化授权、9 个 weave_* 工具、HITL 审批与 256 步 SSE。',
      'download.title': '下载 Weave',
      'download.note': '原生支持 macOS（Universal）、Windows（x64 / ARM64）与 Linux Debian 12，完全本地优先、零遥测。',
      'download.empty': '安装包暂未上架。',
      'download.loading': '正在获取 GitHub 最新发行版…',
      'download.recommended': '为你推荐',
      'download.latestLabel': '最新发行版',
      'download.releaseNotes': '发行说明 ↗',
      'download.allAssets': '在 GitHub 查看全部安装包 ↗',
      'download.checksums': 'SHA256SUMS.txt 校验和',
      'download.macTitle': 'macOS',
      'download.macDesc': 'macOS 14+ · Apple Silicon 与 Intel 通用',
      'download.macAction': '下载 Mac 版',
      'download.macGuideSummary': '安装说明',
      'download.macGuide': '适用于 Apple Silicon 和 Intel Mac。解压后将 Weave.app 拖入「应用程序」并双击打开；包内附带 Weave Demo.app 示例工作区。',
      'download.winTitle': 'Windows',
      'download.winDesc': 'Windows 10/11 · 绿色便携版',
      'download.winGuideSummary': '选择架构与安装',
      'download.winGuidePrefix': '在「设置 → 系统 → 关于」查看系统类型。解压整个文件夹后双击 Weave.exe；若提示缺少运行时，请安装 ',
      'download.winGuideSuffix': '。',
      'download.linuxTitle': 'Linux',
      'download.linuxDesc': 'Debian 12+ / Ubuntu 24.04+ · .deb 安装包',
      'download.linuxGuideSummary': '安装 Debian 版',
      'download.linuxGuideNote': '在下载目录执行对应命令，安装完成后可从系统应用菜单打开 Weave。',
      'download.fallbackTitle': '从 GitHub Releases 获取最新桌面端',
      'download.fallbackDesc': '提供 macOS Universal、Windows（x64 / ARM64）与 Linux Debian 12（amd64 / arm64）安装包及 SHA256SUMS.txt 校验文件。',
      'download.fallbackCta': '前往 GitHub Releases 下载最新版 ↗',
      'download.fallbackDocs': '查看安装文档',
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
      pageDesc: 'A calm, local-first visual task workspace and AI Agent review cockpit with 7 synced views, Hybrid LOD 60 FPS canvas, serverless E2EE sync, and MCP v2.',
      'nav.homeAria': 'Weave Home',
      'nav.aria': 'Site navigation',
      'nav.features': 'Features',
      'nav.docs': 'Docs',
      'nav.download': 'Download',
      'nav.githubAria': 'GitHub repository',
      'hero.titleLead': 'Weave your work',
      'hero.titleAccent': 'into one clear map',
      'hero.subtitle': 'Plan trips, personal goals, and software releases across 7 synced views — with Markdown checklists, local-first sync, and an MCP v2 AI review cockpit.',
      'hero.download': 'Download Desktop',
      'hero.docs': 'Read Docs',
      'hero.try': 'Try canvas',
      'product.title': 'Follow Every Branch to the Details',
      'product.tablistAria': 'Product features',
      'product.tabMap': 'Task Canvas',
      'product.tabStatus': 'Progress',
      'product.tabReview': 'Images & Formats',
      'product.tabSettings': 'Settings & Sync',
      'product.mapTitle': 'Structure and details side by side',
      'product.mapDesc': 'Flextree compact alignment with parent progress rollups, Markdown checklists, dates, tags, and Hybrid Canvas 2D LOD below 55% zoom.',
      'product.mapLinkAria': 'Open full-size Task Canvas screenshot',
      'product.mapAlt': 'Weave task map canvas with the right-hand detail inspector open',
      'product.statusTitle': 'See what moves next',
      'product.statusDesc': 'Trace prerequisites in the Sugiyama Dependency Graph, reorder Kanban columns freely, and stay focused with Outline, Today Focus, and Weekly Review.',
      'product.statusLinkAria': 'Open full-size Status Board screenshot',
      'product.statusAlt': 'Weave status board grouping tasks by state',
      'product.reviewTitle': 'Local images & open format freedom',
      'product.reviewDesc': 'Keep full-res images in SQLite alongside bidirectional Markdown, XMind, OPML, and Mermaid interop plus crisp SVG, PNG, and static HTML roadmap exports.',
      'product.reviewLinkAria': 'Open full-size desktop image preview screenshot',
      'product.reviewAlt': 'Weave multi-image gallery preview with keyboard navigation and original download',
      'product.settingsTitle': 'Tailor the canvas & sync without servers',
      'product.settingsDesc': 'Switch themes, layouts, and motion presets; sync privately over LocalDir, WebDAV, S3 (optional AES-256-GCM E2EE), or Git-friendly JSONL.',
      'product.settingsLinkAria': 'Open full-size Settings screenshot',
      'product.settingsAlt': 'Weave two-column standalone settings window',
      'product.agentLink': 'Orchestrate AI Agents safely with local MCP v2 & HITL review — read the guide →',
      'views.eyebrow': 'INTERACTIVE SHOWCASE',
      'views.title': 'One local workspace, seven synced views',
      'views.subtitle': 'Switch between Flextree, Two-Sided, and Org-Chart layouts, approve a live HITL AI Agent review to unblock downstream tasks, or press ⌘K to jump views right in your browser.',
      'views.guideLink': 'Read the complete Views & Layouts guide →',
      'highlights.eyebrow': 'BUILT FOR CALM FOCUS',
      'highlights.title': 'Restrained craft, instant speed, local ownership',
      'pillars.p1Tag': 'LOCAL-FIRST & SYNC',
      'pillars.p1Title': 'WAL SQLite · Serverless E2EE Sync',
      'pillars.p1Desc': 'Loopback-only 127.0.0.1 core with Base-62 Op-Log + 20-peer Vector Clock sync over LocalDir, WebDAV, S3 (AES-256-GCM), or Git JSONL, plus .parallel backups.',
      'pillars.p2Tag': 'KEYBOARD & 60 FPS LOD',
      'pillars.p2Title': '⌘K Palette · 25% Zoom at 60 FPS',
      'pillars.p2Desc': '⌘K Command Palette, ⌘F CJK Hybrid FTS5 search (including notes), ⇧⌘N Quick Capture, weave:// deep links, and <0.55 Canvas 2D LOD for 5,000 tasks.',
      'pillars.p3Tag': 'CALM CRAFT & OPEN FORMATS',
      'pillars.p3Title': 'Paper Calm · Open Format Interop',
      'pillars.p3Desc': 'Flextree, Two-Sided & Org-Chart layouts, Markdown checklists, built-in templates, plus Markdown, XMind, OPML, Mermaid, SVG/PNG & static HTML export.',
      'pillars.p4Tag': 'MCP v2 & HITL COCKPIT',
      'pillars.p4Title': 'Local AI Agent Review Cockpit',
      'pillars.p4Desc': 'Persistent 0600 local auth (never in DB), runtime.json port discovery, 9 core weave_* tools with TTL leases, one-click Approve unlocking downstream tasks & 256-step SSE.',
      'docsStrip.eyebrow': 'DOCUMENTATION',
      'docsStrip.title': 'Detailed yet simple — up and running in 5 minutes',
      'docsStrip.all': 'Browse All Docs →',
      'docsStrip.c1Title': 'Quick Start',
      'docsStrip.c1Desc': 'Platform installers, local data paths, Quick Capture & weave:// links.',
      'docsStrip.c2Title': '7 Synced Views & Layouts',
      'docsStrip.c2Desc': 'Task Map, Sugiyama Graph, Leaves, Kanban, Outline, Today & Weekly Review.',
      'docsStrip.c3Title': 'Canvas, ⌘K & FTS5 Search',
      'docsStrip.c3Desc': 'Hybrid LOD overview, ⌘K palette, ⌘F note search, marquee & clone.',
      'docsStrip.c4Title': 'Shortcut Cheat Sheet',
      'docsStrip.c4Desc': 'Clean visual keycaps with one-click macOS / Windows·Linux switching.',
      'docsStrip.c5Title': 'Serverless Sync & Formats',
      'docsStrip.c5Desc': 'Op-Log E2EE sync, Git JSONL, XMind/Markdown interop & .parallel backups.',
      'docsStrip.c6Title': 'AI Agents & MCP v2',
      'docsStrip.c6Desc': '0600 auth, 9 weave_* tools, HITL approval cockpit & 256-step SSE.',
      'download.title': 'Download Weave',
      'download.note': 'Native desktop builds for macOS (Universal), Windows (x64 / ARM64), and Linux Debian 12. Local-first with zero telemetry.',
      'download.empty': 'No staged installers yet — grab prebuilt releases on GitHub.',
      'download.loading': 'Fetching latest GitHub release…',
      'download.recommended': 'Recommended',
      'download.latestLabel': 'Latest Release',
      'download.releaseNotes': 'Release notes ↗',
      'download.allAssets': 'View all assets on GitHub ↗',
      'download.checksums': 'SHA256SUMS.txt checksums',
      'download.macTitle': 'macOS',
      'download.macDesc': 'macOS 14+ · Universal (Apple Silicon & Intel)',
      'download.macAction': 'Download for macOS',
      'download.macGuideSummary': 'Install instructions',
      'download.macGuide': 'Works on both Apple Silicon and Intel Macs. Unzip, drag Weave.app to Applications, and open. Includes Weave Demo.app for trying sample data.',
      'download.winTitle': 'Windows',
      'download.winDesc': 'Windows 10/11 · Portable ZIP',
      'download.winGuideSummary': 'Choose architecture & install',
      'download.winGuidePrefix': 'Check Settings → System → About for x64 vs ARM64. Extract the full folder and run Weave.exe. Install ',
      'download.winGuideSuffix': ' if prompted for a runtime.',
      'download.linuxTitle': 'Linux',
      'download.linuxDesc': 'Debian 12+ / Ubuntu 24.04+ · .deb package',
      'download.linuxGuideSummary': 'Install on Debian / Ubuntu',
      'download.linuxGuideNote': 'Run the command for your architecture in your Downloads folder, then launch Weave from your application menu.',
      'download.fallbackTitle': 'Download the latest desktop builds on GitHub Releases',
      'download.fallbackDesc': 'Official builds for macOS Universal, Windows (x64 / ARM64), and Linux Debian 12 (amd64 / arm64) with SHA256SUMS.txt.',
      'download.fallbackCta': 'Download Latest on GitHub Releases ↗',
      'download.fallbackDocs': 'Installation guide',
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

  const searchParams = (() => {
    try { return new URLSearchParams(location.search) } catch { return new URLSearchParams() }
  })()

  function detectOS() {
    const override = (searchParams.get('os') || '').toLowerCase()
    if (override === 'macos' || override === 'windows' || override === 'linux') return override
    const raw = (navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '').toLowerCase()
    if (raw.includes('mac')) return 'macos'
    if (raw.includes('win')) return 'windows'
    if (raw.includes('linux') || raw.includes('x11')) return 'linux'
    return 'default'
  }
  const detectedOS = detectOS()

  function detectArchSync() {
    const override = (searchParams.get('arch') || '').toLowerCase()
    if (override === 'arm64' || override === 'amd64') return override
    const raw = (navigator.userAgent || '').toLowerCase()
    if (raw.includes('arm64') || raw.includes('aarch64')) return 'arm64'
    return 'amd64'
  }
  let detectedArch = detectArchSync()

  const platformsEl = document.querySelector('#download .platforms')
  const RELEASE_REPO = platformsEl?.dataset.releaseRepo || 'Bistutu/Weave'
  const RELEASES_LATEST_URL = `https://github.com/${RELEASE_REPO}/releases/latest`
  const RELEASE_CACHE_KEY = 'weave.site.release.v1'
  const RELEASE_CACHE_TTL_MS = 15 * 60 * 1000

  function shouldHydrateLiveReleases() {
    if (!platformsEl || platformsEl.hasAttribute('data-release')) return false
    if (window.__WEAVE_RELEASE_API__ || searchParams.get('liveReleases') === '1') return true
    if (location.protocol !== 'http:' && location.protocol !== 'https:') return false
    const host = location.hostname
    if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]') return false
    return true
  }

  const liveReleasesEnabled = shouldHydrateLiveReleases()
  const liveReleaseState = { status: 'idle', release: null }

  function safeHttpsUrl(raw, fallback = RELEASES_LATEST_URL) {
    if (typeof raw !== 'string') return fallback
    try {
      const parsed = new URL(raw)
      return parsed.protocol === 'https:' ? parsed.href : fallback
    } catch {
      return fallback
    }
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return ''
    const mb = bytes / (1024 * 1024)
    return mb >= 10 ? `${mb.toFixed(1)} MB` : `${mb.toFixed(2)} MB`
  }

  function parseGitHubRelease(payload) {
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.assets)) return null
    const findAsset = pattern => {
      const hit = payload.assets.find(a => a && typeof a.name === 'string' && pattern.test(a.name))
      if (!hit) return null
      return {
        name: hit.name,
        url: safeHttpsUrl(hit.browser_download_url, ''),
        size: Number(hit.size) || 0,
      }
    }
    const macos = findAsset(/macos-universal-app\.zip$/i) || findAsset(/macos-.*\.zip$/i)
    const windowsAmd64 = findAsset(/windows-amd64.*\.zip$/i)
    const windowsArm64 = findAsset(/windows-arm64.*\.zip$/i)
    const linuxAmd64 = findAsset(/amd64\.deb$/i)
    const linuxArm64 = findAsset(/arm64\.deb$/i)
    const checksums = findAsset(/^SHA256SUMS\.txt$/i)
    const hasInstaller = Boolean(
      (macos && macos.url) ||
      (windowsAmd64 && windowsAmd64.url) ||
      (windowsArm64 && windowsArm64.url) ||
      (linuxAmd64 && linuxAmd64.url) ||
      (linuxArm64 && linuxArm64.url),
    )
    if (!hasInstaller) return null
    return {
      tag: typeof payload.tag_name === 'string' ? payload.tag_name.trim() : '',
      url: safeHttpsUrl(payload.html_url, RELEASES_LATEST_URL),
      publishedAt: typeof payload.published_at === 'string' ? payload.published_at.slice(0, 10) : '',
      assets: { macos, windowsAmd64, windowsArm64, linuxAmd64, linuxArm64, checksums },
    }
  }

  function makeNode(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  function makeExternalLink(href, className, text, ariaLabel) {
    const link = makeNode('a', className, text)
    link.href = safeHttpsUrl(href)
    link.target = '_blank'
    link.rel = 'noopener'
    if (ariaLabel) link.setAttribute('aria-label', ariaLabel)
    return link
  }

  function renderFallbackDownloads(dict, isLoading) {
    platformsEl.textContent = ''
    platformsEl.dataset.liveStatus = isLoading ? 'loading' : 'fallback'
    const card = makeNode('div', 'release-fallback-card')
    card.append(
      makeNode('p', 'release-build', isLoading ? dict['download.loading'] : dict['download.fallbackTitle']),
      makeNode('p', 'release-fallback-desc', dict['download.fallbackDesc']),
    )
    const actions = makeNode('div', 'release-fallback-actions')
    const primary = makeExternalLink(RELEASES_LATEST_URL, 'primary', dict['download.fallbackCta'])
    primary.dataset.releaseFallbackLink = 'true'
    const docsLink = makeNode('a', 'secondary', dict['download.fallbackDocs'])
    docsLink.href = './docs.html#guide'
    actions.append(primary, docsLink)
    card.append(actions)
    platformsEl.append(card)
  }

  function renderLiveDownloads() {
    if (!liveReleasesEnabled || !platformsEl || platformsEl.hasAttribute('data-release')) return
    const dict = I18N[currentLang]
    if (liveReleaseState.status === 'loading' || liveReleaseState.status === 'idle') {
      renderFallbackDownloads(dict, true)
      return
    }
    const rel = liveReleaseState.release
    if (liveReleaseState.status !== 'ready' || !rel) {
      renderFallbackDownloads(dict, false)
      return
    }

    platformsEl.textContent = ''
    platformsEl.dataset.liveStatus = 'ready'
    if (rel.tag) platformsEl.dataset.liveTag = rel.tag

    const head = makeNode('div', 'release-live-head')
    const headLeft = makeNode('div', 'release-live-meta')
    if (rel.tag) {
      const tagBadge = makeNode('span', 'release-tag-badge', rel.tag)
      tagBadge.dataset.liveReleaseTag = rel.tag
      headLeft.append(tagBadge)
    }
    const buildSummary = [dict['download.latestLabel'], rel.publishedAt].filter(Boolean).join(' · ')
    headLeft.append(makeNode('span', 'release-build', buildSummary))
    const notesLink = makeExternalLink(rel.url, 'release-notes-link', dict['download.releaseNotes'])
    head.append(headLeft, notesLink)
    platformsEl.append(head)

    const { macos, windowsAmd64, windowsArm64, linuxAmd64, linuxArm64, checksums } = rel.assets
    const order = detectedOS === 'windows'
      ? ['windows', 'macos', 'linux']
      : detectedOS === 'linux'
        ? ['linux', 'macos', 'windows']
        : ['macos', 'windows', 'linux']

    for (const osKey of order) {
      const recommended = detectedOS === osKey || (detectedOS === 'default' && osKey === 'macos')
      if (osKey === 'macos' && macos && macos.url) {
        const art = makeNode('article', 'platform')
        art.dataset.platformOs = 'macos'
        art.dataset.recommended = String(recommended)
        const row = makeNode('div', 'platform-row')
        const info = makeNode('div')
        const titleRow = makeNode('div', 'platform-title-row')
        titleRow.append(makeNode('h3', '', dict['download.macTitle']))
        if (recommended) titleRow.append(makeNode('span', 'platform-rec-badge', dict['download.recommended']))
        const sizeLabel = formatBytes(macos.size)
        info.append(titleRow, makeNode('p', '', sizeLabel ? `${dict['download.macDesc']} · ${sizeLabel}` : dict['download.macDesc']))
        const btn = makeExternalLink(
          macos.url,
          recommended ? 'primary' : 'secondary',
          dict['download.macAction'],
          `${dict['download.macAction']} (${macos.name})`,
        )
        btn.dataset.releaseAsset = macos.name
        row.append(info, btn)
        const details = makeNode('details', 'platform-guide')
        details.append(makeNode('summary', '', dict['download.macGuideSummary']), makeNode('p', '', dict['download.macGuide']))
        art.append(row, details)
        platformsEl.append(art)
      } else if (osKey === 'windows' && ((windowsAmd64 && windowsAmd64.url) || (windowsArm64 && windowsArm64.url))) {
        const art = makeNode('article', 'platform')
        art.dataset.platformOs = 'windows'
        art.dataset.recommended = String(recommended)
        const row = makeNode('div', 'platform-row')
        const info = makeNode('div')
        const titleRow = makeNode('div', 'platform-title-row')
        titleRow.append(makeNode('h3', '', dict['download.winTitle']))
        if (recommended) titleRow.append(makeNode('span', 'platform-rec-badge', dict['download.recommended']))
        const sizes = [
          windowsAmd64 ? `x64 ${formatBytes(windowsAmd64.size)}`.trim() : '',
          windowsArm64 ? `ARM64 ${formatBytes(windowsArm64.size)}`.trim() : '',
        ].filter(Boolean).join(' · ')
        info.append(titleRow, makeNode('p', '', sizes ? `${dict['download.winDesc']} · ${sizes}` : dict['download.winDesc']))
        const actions = makeNode('div', 'platform-actions')
        if (windowsAmd64 && windowsAmd64.url) {
          const isPrimary = recommended && detectedArch !== 'arm64'
          const btn = makeExternalLink(
            windowsAmd64.url,
            isPrimary ? 'primary' : 'secondary',
            'x64',
            `Download Windows x64 (${windowsAmd64.name})`,
          )
          btn.dataset.releaseAsset = windowsAmd64.name
          actions.append(btn)
        }
        if (windowsArm64 && windowsArm64.url) {
          const isPrimary = recommended && detectedArch === 'arm64'
          const btn = makeExternalLink(
            windowsArm64.url,
            isPrimary ? 'primary' : 'secondary',
            'ARM64',
            `Download Windows ARM64 (${windowsArm64.name})`,
          )
          btn.dataset.releaseAsset = windowsArm64.name
          actions.append(btn)
        }
        row.append(info, actions)
        const details = makeNode('details', 'platform-guide')
        const guideP = makeNode('p')
        guideP.append(
          document.createTextNode(dict['download.winGuidePrefix']),
          makeExternalLink('https://developer.microsoft.com/microsoft-edge/webview2/', '', 'Microsoft WebView2'),
          document.createTextNode(dict['download.winGuideSuffix']),
        )
        details.append(makeNode('summary', '', dict['download.winGuideSummary']), guideP)
        art.append(row, details)
        platformsEl.append(art)
      } else if (osKey === 'linux' && ((linuxAmd64 && linuxAmd64.url) || (linuxArm64 && linuxArm64.url))) {
        const art = makeNode('article', 'platform')
        art.dataset.platformOs = 'linux'
        art.dataset.recommended = String(recommended)
        const row = makeNode('div', 'platform-row')
        const info = makeNode('div')
        const titleRow = makeNode('div', 'platform-title-row')
        titleRow.append(makeNode('h3', '', dict['download.linuxTitle']))
        if (recommended) titleRow.append(makeNode('span', 'platform-rec-badge', dict['download.recommended']))
        const sizes = [
          linuxAmd64 ? `amd64 ${formatBytes(linuxAmd64.size)}`.trim() : '',
          linuxArm64 ? `arm64 ${formatBytes(linuxArm64.size)}`.trim() : '',
        ].filter(Boolean).join(' · ')
        info.append(titleRow, makeNode('p', '', sizes ? `${dict['download.linuxDesc']} · ${sizes}` : dict['download.linuxDesc']))
        const actions = makeNode('div', 'platform-actions')
        if (linuxAmd64 && linuxAmd64.url) {
          const isPrimary = recommended && detectedArch !== 'arm64'
          const btn = makeExternalLink(
            linuxAmd64.url,
            isPrimary ? 'primary' : 'secondary',
            'x64 (.deb)',
            `Download Linux amd64 (${linuxAmd64.name})`,
          )
          btn.dataset.releaseAsset = linuxAmd64.name
          actions.append(btn)
        }
        if (linuxArm64 && linuxArm64.url) {
          const isPrimary = recommended && detectedArch === 'arm64'
          const btn = makeExternalLink(
            linuxArm64.url,
            isPrimary ? 'primary' : 'secondary',
            'ARM64 (.deb)',
            `Download Linux arm64 (${linuxArm64.name})`,
          )
          btn.dataset.releaseAsset = linuxArm64.name
          actions.append(btn)
        }
        row.append(info, actions)
        const details = makeNode('details', 'platform-guide')
        details.append(makeNode('summary', '', dict['download.linuxGuideSummary']))
        if (linuxAmd64) {
          const p = makeNode('p')
          p.append(document.createTextNode('x64 '), makeNode('code', '', `sudo apt install ./${linuxAmd64.name}`))
          details.append(p)
        }
        if (linuxArm64) {
          const p = makeNode('p')
          p.append(document.createTextNode('ARM64 '), makeNode('code', '', `sudo apt install ./${linuxArm64.name}`))
          details.append(p)
        }
        details.append(makeNode('p', '', dict['download.linuxGuideNote']))
        art.append(row, details)
        platformsEl.append(art)
      }
    }

    const foot = makeNode('div', 'release-live-foot')
    if (checksums && checksums.url) {
      const sumLink = makeExternalLink(checksums.url, 'download-integrity', dict['download.checksums'])
      sumLink.dataset.releaseChecksums = 'true'
      foot.append(sumLink)
    }
    foot.append(makeExternalLink(rel.url, 'download-integrity', dict['download.allAssets']))
    platformsEl.append(foot)
  }

  async function hydrateLiveReleases() {
    if (!liveReleasesEnabled) return
    const bypassCache = Boolean(window.__WEAVE_RELEASE_API__ || searchParams.get('liveReleases') === '1')
    if (!bypassCache) {
      try {
        const cached = JSON.parse(sessionStorage.getItem(RELEASE_CACHE_KEY) || 'null')
        if (cached && Date.now() - cached.savedAt < RELEASE_CACHE_TTL_MS && cached.release) {
          liveReleaseState.status = 'ready'
          liveReleaseState.release = cached.release
          renderLiveDownloads()
          syncPlatformHint()
          return
        }
      } catch {}
    }

    liveReleaseState.status = 'loading'
    renderLiveDownloads()

    const endpoint = typeof window.__WEAVE_RELEASE_API__ === 'string' && window.__WEAVE_RELEASE_API__
      ? window.__WEAVE_RELEASE_API__
      : `https://api.github.com/repos/${RELEASE_REPO}/releases/latest`

    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), 7000) : null
    try {
      const response = await fetch(endpoint, {
        headers: { Accept: 'application/vnd.github+json' },
        signal: controller?.signal,
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      const parsed = parseGitHubRelease(payload)
      if (!parsed) throw new Error('No installers in release payload')
      liveReleaseState.status = 'ready'
      liveReleaseState.release = parsed
      if (!bypassCache) {
        try {
          sessionStorage.setItem(RELEASE_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), release: parsed }))
        } catch {}
      }
    } catch {
      liveReleaseState.status = 'fallback'
      liveReleaseState.release = null
    } finally {
      if (timer) clearTimeout(timer)
      renderLiveDownloads()
      syncPlatformHint()
    }
  }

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

  function syncPlatformHint() {
    if (!platformHintEl) return
    const dict = I18N[currentLang]
    const base = dict.platformHints[detectedOS] || dict.platformHints.default
    const liveTag = liveReleaseState.status === 'ready' ? liveReleaseState.release?.tag : ''
    platformHintEl.textContent = liveTag ? `${base} · ${liveTag}` : base
  }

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
    syncPlatformHint()
    if (platformsEl && !platformsEl.hasAttribute('data-release')) {
      if (liveReleasesEnabled) {
        renderLiveDownloads()
      } else {
        const emptyBuild = platformsEl.querySelector('.release-build')
        if (emptyBuild) emptyBuild.textContent = dict['download.empty']
      }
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
  if (liveReleasesEnabled) {
    if (!searchParams.get('arch') && navigator.userAgentData?.getHighEntropyValues) {
      navigator.userAgentData.getHighEntropyValues(['architecture']).then(info => {
        const arch = String(info?.architecture || '').toLowerCase()
        const resolved = arch.includes('arm') ? 'arm64' : arch ? 'amd64' : detectedArch
        if (resolved !== detectedArch) {
          detectedArch = resolved
          renderLiveDownloads()
        }
      }).catch(() => {})
    }
    hydrateLiveReleases()
  }
})()
