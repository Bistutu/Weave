(() => {
  const I18N = {
    zh: {
      pageTitle: 'Weave · 把手头的事连成一张图',
      pageDesc: '本地优先的桌面任务工作台。导图、大纲、依赖图、末端、看板、时间轴、今日焦点与本周回顾实时同步，内置 Weave Agent Standard v1.0.0（15 核心 weave_* 工具、6 资源、4 提示词、6 客户端与指挥台）。',
      'nav.homeAria': 'Weave 首页',
      'nav.aria': '网站导航',
      'nav.features': '功能',
      'nav.docs': '文档',
      'nav.download': '下载',
      'nav.githubAria': 'GitHub 仓库',
      'hero.eyebrow': 'LOCAL-FIRST · 8 SYNCED VIEWS · AGENT MCP',
      'hero.titleLead': '把手头的事',
      'hero.titleAccent': '连成一张图',
      'hero.subtitle': '本地优先的桌面任务工作台。导图、依赖图、看板与时间轴实时同步，也让 AI Agent 在可控边界内协作。',
      'hero.download': '下载桌面版',
      'hero.docs': '在线文档',
      'hero.license': 'MIT 开源',
      'hero.try': '试试画布',
      'why.eyebrow': '为什么是 Weave',
      'why.title': '少切换几个工具，心流不断线',
      'why.p1Tag': '01 · 规划与执行脱节',
      'why.p1Before': '脑图画完就吃灰，搬进看板又是一遍。',
      'why.p1After': '一份本地 SQLite，8 视图实时投影。',
      'why.p2Tag': '02 · 云端绑账号',
      'why.p2Before': '强制登录、加载慢，离线打不开。',
      'why.p2After': '纯本机 127.0.0.1，零遥测，MIT 开源。',
      'why.p3Tag': '03 · 网盘裸同步损库',
      'why.p3Before': '直接同步 .db，多端并发易损坏。',
      'why.p3After': 'Op-Log 增量同步，支持 E2EE 与 Git JSONL。',
      'why.p4Tag': '04 · 大图卡顿缠线',
      'why.p4Before': '任务一多就掉帧，依赖关系看不清。',
      'why.p4After': '5,000 任务 25% LOD 流畅，自动分层。',
      'why.p5Tag': '05 · Agent 黑盒失控',
      'why.p5Before': 'AI 改了什么、有没有撞车全靠猜。',
      'why.p5After': 'TTL 租约、APIError 自愈与指挥台验收。',
      'why.p6Tag': '06 · 细节与复盘分散',
      'why.p6Before': '验收清单、计时器和周报散落四处。',
      'why.p6After': '反链、专注计时与 14 天节奏内置。',
      'views.eyebrow': '实时交互演示',
      'views.title': '同一份本地数据，八大同步视角',
      'views.subtitle': '切换 Flextree / 双向 / 组织图布局，一键审批 AI Agent 待验收任务解锁下游，或按 ⌘K 跳转视图与时间轴。',
      'views.guideLink': '阅读八大视图与多布局完整指南 →',
      'product.eyebrow': '核心能力',
      'product.title': '一张图装下规划、排期与复盘',
      'product.tablistAria': '产品功能',
      'product.tabMap': '任务导图',
      'product.tabStatus': '状态看板',
      'product.tabReview': '本地图片',
      'product.tabSettings': '独立设置',
      'product.mapTitle': '关系和细节放在一起',
      'product.mapDesc': 'Flextree 紧凑布局与父节点进度聚合，支持 Markdown 清单、标签与反链，低于 55% 缩放自动切 Canvas 2D LOD。',
      'product.mapLinkAria': '查看任务导图原图',
      'product.mapAlt': 'Weave 任务导图与多项目进度视图',
      'product.statusTitle': '看见每个任务的进度',
      'product.statusDesc': 'Sugiyama 依赖图自动分层防交叉，看板支持隐藏空列与拖拽排序，联动大纲、时间轴、今日焦点与本周回顾。',
      'product.statusLinkAria': '查看状态看板原图',
      'product.statusAlt': 'Weave 按状态排列任务的看板',
      'product.reviewTitle': '把图片留在任务里',
      'product.reviewDesc': '路线图、收据和验收截图直接存进本地 SQLite，支持键盘翻阅与原图下载，也兼容开放格式双向导出。',
      'product.reviewLinkAria': '查看桌面图片预览原图',
      'product.reviewAlt': 'Weave 的多图预览，底部可翻页和下载原图',
      'product.settingsTitle': '自由定制与无服务器加密同步',
      'product.settingsDesc': '切换主题、布局与动效，查看系统版本与 Schema v14 状态；通过本地目录、WebDAV、S3（AES-256-GCM）或 Git JSONL 同步。',
      'product.settingsLinkAria': '查看独立设置原图',
      'product.settingsAlt': 'Weave 的双栏设置窗口',
      'product.agentLink': 'Agent 接入指南 →',
      'bento.tlTag': '时间轴 · 第 8 视图',
      'bento.tlTitle': '14 / 30 天窗口与逾期泳道',
      'bento.tlDesc': '一眼看清排期与逾期项，行内改期实时同步到导图和看板。',
      'bento.tlRangeAria': '时间轴窗口',
      'bento.tlRow1': 'API 迁移',
      'bento.tlRow2': '时间轴视图',
      'bento.tlRow3': 'Agent 验收',
      'bento.tlRow4': '发布校验',
      'bento.tlOverdue': '逾期 2d',
      'bento.tlDoing': '进行中',
      'bento.tlReview': '待验收',
      'bento.tlWaiting': '待排期 · 3',
      'bento.edgeTag': '依赖连线弹窗',
      'bento.edgeTitle': '点击连线即跳转或解绑',
      'bento.edgeDesc': '清晰区分三种语义关系，点击标签切换查看：',
      'bento.edgeGroupAria': '依赖连线类型',
      'bento.chkTag': '验收清单 & 反链',
      'bento.chkTitle': '每条任务最多 32 项标准',
      'bento.chkGroupAria': '交互验收清单演示',
      'bento.chk1': '覆盖 EN / ZH 双向切换',
      'bento.chk2': '深浅模式对比度 ≥ 4.5:1',
      'bento.chk3': '390px 移动端零横向溢出',
      'bento.backlinkAria': '双向反链示例',
      'bento.velTag': '本周回顾 · 示例',
      'bento.velTitle': '14 天推进节奏与周期统计',
      'bento.velDesc': '完成折线、平均周期、阻塞统计与累计专注时长自动汇总，不靠回忆写周报。',
      'bento.velSvgAria': '14 天任务完成趋势折线图',
      'bento.velDotsAria': '14 天任务完成数据点',
      'bento.velM1Val': '4.2h',
      'bento.velM1Lbl': '平均周期',
      'bento.velM2Val': '2.8h',
      'bento.velM2Lbl': '中位耗时',
      'bento.velM3Val': '6h 40m',
      'bento.velM3Lbl': '累计专注',
      'bento.focusTag': '专注计时',
      'bento.focusTitle': '轻量计时胶囊',
      'bento.focusModeAria': '专注计时模式',
      'bento.focusNote': '单次记录 1s–8h，自动汇入本周回顾。',
      'bento.openTag': '开放格式',
      'bento.openTitle': '随时进出，不被锁定',
      'bento.openNote': '含完整附件快照与离线静态路线图导出。',
      'agent.eyebrow': 'WEAVE AGENT STANDARD v1.0.0',
      'agent.title': '让 Agent 干活，把验收留给自己',
      'agent.desc': '一行命令接入 Claude、Claude Code、Cursor、Codex、VS Code 或 Antigravity。0600 授权永不入库；15 个核心 weave_* 工具（共 22 个含媒体与兼容别名）、6 资源、4 提示词，配显式 ToolAnnotations 与结构化 APIError。',
      'agent.tablistAria': 'MCP 客户端',
      'agent.cliNote': '支持 --write / --images / --project-id；配套 weave mcp status · doctor · schema · print · uninstall。',
      'agent.fact1': '0600 授权不入库',
      'agent.fact2': '15 core weave_*',
      'agent.fact3': '6 Resources · 4 Prompts',
      'agent.fact4': 'Schema v14',
      'agent.detailsNote': '含 weave_release_lease · weave_list_runs · weave_get_backlinks · weave_log_focus · weave_get_capabilities；支持 weave://contract、runs/active、tasks/{taskId} 资源，APIError 返回 code / retryable / recoveryHint，全工具 openWorldHint: false。',
      'agent.cockpitAria': 'Agent 指挥台交互演示',
      'agent.cockpitTitle': 'Agent 指挥台',
      'agent.leaseTask': '实现时间轴逾期栏',
      'agent.reviewTask': '依赖连线弹窗交互',
      'highlights.eyebrow': '本地优先与工程克制',
      'highlights.title': '安静、轻量，数据完全由你掌控',
      'trust.s1Val': '< 65 KiB',
      'trust.s1Title': '极轻冷启动',
      'trust.s1Desc': '前端主包 gzip 不足 65 KiB，表单与草稿模块 < 6 KiB。',
      'trust.s2Val': '5,000 任务',
      'trust.s2Title': '25% 全览依然跟手',
      'trust.s2Desc': '低于 55% 缩放自动切换混合 Canvas 2D LOD 渲染。',
      'trust.s3Val': '0 遥测',
      'trust.s3Title': '纯本机 127.0.0.1',
      'trust.s3Desc': '无账号墙、无云端上报，0600 凭证与数据库物理隔离。',
      'trust.s4Val': 'Op-Log / E2EE',
      'trust.s4Title': '无服务器安全同步',
      'trust.s4Desc': '本地目录、WebDAV、S3（AES-256-GCM）或 Git JSONL，绝不裸同步 .db。',
      'docsStrip.eyebrow': '在线文档',
      'docsStrip.title': '结构清楚，5 分钟上手',
      'docsStrip.all': '打开文档中心 →',
      'docsStrip.c1Title': '快速开始',
      'docsStrip.c1Desc': '三端安装、数据目录、⇧⌘N 速记与 weave:// 深链。',
      'docsStrip.c2Title': '八大视图与多布局',
      'docsStrip.c2Desc': '导图、大纲、依赖图、末端、看板、时间轴、今日与周回顾。',
      'docsStrip.c3Title': '画布、⌘K 与检索',
      'docsStrip.c3Desc': '混合 LOD 全览、CJK FTS5 搜备注、反链与框选克隆。',
      'docsStrip.c4Title': '快捷键速查表',
      'docsStrip.c4Desc': '支持 macOS 与 Windows/Linux 按键一键切换。',
      'docsStrip.c5Title': '同步、备份与格式',
      'docsStrip.c5Desc': 'Op-Log 加密同步、Git JSONL、XMind/MD 与 .parallel 快照。',
      'docsStrip.c6Title': 'AI Agent（Standard v1.0.0）',
      'docsStrip.c6Desc': '6 客户端 CLI、15 核心 weave_*（共 22）、6 资源、4 提示词与指挥台。',
      'download.eyebrow': 'DESKTOP RELEASES',
      'download.title': '下载 Weave',
      'download.note': '支持 macOS 14+（通用版）、Windows（x64 / ARM64，需 WebView2）与 Debian 12+（.deb）。自动拉取 GitHub 最新正式发行版（内置 Schema v14、Weave Agent Standard v1.0.0、时间轴与指挥台）。',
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
      'download.winDesc': 'Windows 10/11 · 绿色便携版（x64 / ARM64）',
      'download.winAction': '获取 Windows 版',
      'download.winGuideSummary': '选择架构与安装',
      'download.winGuidePrefix': '在「设置 → 系统 → 关于」查看系统类型。解压整个文件夹后双击 Weave.exe；若提示缺少运行时，请安装 ',
      'download.winGuideSuffix': '。',
      'download.linuxTitle': 'Linux',
      'download.linuxDesc': 'Debian 12+ · .deb 安装包',
      'download.linuxAction': '获取 Linux .deb',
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
        macos: 'macOS Universal',
        windows: 'Windows x64 / ARM64',
        linux: 'Debian 12+',
        default: 'macOS · Windows · Linux',
      },
      edgeKinds: {
        blocks: { label: 'blocks · 阻塞', desc: '上游未验收前，下游 #112 保持受阻。' },
        waits_for: { label: 'waits_for · 等待', desc: '建议先完成 #104，再推进 #112。' },
        discovered_from: { label: 'discovered_from · 发现自', desc: '记录 #112 由执行 #104 时衍生发现。' },
      },
      focus: { start: '开始', pause: '暂停', resume: '继续' },
      cli: { copy: '复制', copied: '已复制', failed: '复制失败' },
      cockpit: {
        summary: (active, review) => `${active} 运行中 · ${review} 待验收`,
        leaseRunning: '运行中 · Codex',
        leaseReleased: '已释放 · 等待领取',
        releaseBtn: '释放租约',
        releasedBtn: '已释放',
        reviewPending: '待验收 · Claude',
        reviewApproved: '已通过 · 下游解锁',
        reviewRejected: '已打回 · 需补充说明',
        criteriaDone: '验收 3/3',
        approveBtn: '通过 (A)',
        rejectBtn: '打回 (R)',
        resetBtn: '重置演示',
        hintIdle: '聚焦此卡片后可按 A 通过 / R 打回，随时可重置。',
        hintReleased: '已释放 Codex 租约，其他 Agent 可重新原子领取。',
        hintApproved: '已通过验收，下游受阻任务已自动解锁。',
        hintRejected: '已附批注打回，任务返回 Agent 待修订状态。',
      },
      velDay: (day, val) => `D${day} · ${val} 项`,
      velDotAria: (day, val) => `第 ${day} 天 · 完成 ${val} 项`,
    },
    en: {
      pageTitle: 'Weave · Turn Your Work Into One Clear Map',
      pageDesc: 'Local-first desktop task workspace with 8 synced views, Hybrid LOD canvas, E2EE sync, and Weave Agent Standard v1.0.0 (15 core weave_* tools, 6 resources, 4 prompts, 6 clients, and review cockpit).',
      'nav.homeAria': 'Weave Home',
      'nav.aria': 'Site navigation',
      'nav.features': 'Features',
      'nav.docs': 'Docs',
      'nav.download': 'Download',
      'nav.githubAria': 'GitHub repository',
      'hero.eyebrow': 'LOCAL-FIRST · 8 SYNCED VIEWS · AGENT MCP',
      'hero.titleLead': 'Weave your work ',
      'hero.titleAccent': 'into one clear map',
      'hero.subtitle': 'A local-first desktop workspace. Mind map, dependency graph, board, and timeline stay in sync—with an approval cockpit for AI agents.',
      'hero.download': 'Download',
      'hero.docs': 'Docs',
      'hero.license': 'MIT',
      'hero.try': 'Try the canvas',
      'why.eyebrow': 'WHY WEAVE',
      'why.title': 'Fewer tools, clearer flow',
      'why.p1Tag': '01 · Planning ≠ doing',
      'why.p1Before': 'Maps go stale; boards get re-typed.',
      'why.p1After': 'One local SQLite, 8 live views.',
      'why.p2Tag': '02 · Cloud lock-in',
      'why.p2Before': 'Logins, lag, offline lockouts.',
      'why.p2After': 'Loopback-only, zero telemetry, MIT.',
      'why.p3Tag': '03 · Broken DB sync',
      'why.p3Before': 'Raw DB sync corrupts on conflict.',
      'why.p3After': 'Op-Log sync with E2EE & Git JSONL.',
      'why.p4Tag': '04 · Laggy large maps',
      'why.p4Before': 'Big boards stall; edges tangle.',
      'why.p4After': '5k-task Canvas LOD & layered DAG.',
      'why.p5Tag': '05 · Unsupervised agents',
      'why.p5Before': 'Blind agent edits collide silently.',
      'why.p5After': 'TTL leases, APIError hints & cockpit.',
      'why.p6Tag': '06 · Scattered rituals',
      'why.p6Before': 'Checklists, timers, reviews split up.',
      'why.p6After': 'Backlinks, focus pill & 14-day velocity.',
      'views.eyebrow': 'INTERACTIVE SHOWCASE',
      'views.title': 'One local workspace, eight synced views',
      'views.subtitle': 'Switch between Flextree, Two-Sided, and Org-Chart layouts, approve an AI Agent review to unblock downstream tasks, or press ⌘K to jump views and Timeline.',
      'views.guideLink': 'Read the complete 8 Views & Layouts guide →',
      'product.eyebrow': 'CORE WORKFLOW',
      'product.title': 'Plan, schedule, and review in one place',
      'product.tablistAria': 'Product features',
      'product.tabMap': 'Task Map',
      'product.tabStatus': 'Kanban Board',
      'product.tabReview': 'Local Images',
      'product.tabSettings': 'Settings',
      'product.mapTitle': 'Structure and details side by side',
      'product.mapDesc': 'Flextree compact alignment with parent progress rollups, Markdown checklists, tags, backlinks, and Canvas 2D LOD below 55% zoom.',
      'product.mapLinkAria': 'Open full-size Task Map screenshot',
      'product.mapAlt': 'Weave task map canvas showing multi-project progress',
      'product.statusTitle': 'See what moves next',
      'product.statusDesc': 'Sugiyama layered dependency graph, Kanban drag-and-drop with empty-column hiding, synced with Outline, Timeline, Today Focus, and Weekly Review.',
      'product.statusLinkAria': 'Open full-size Kanban Board screenshot',
      'product.statusAlt': 'Weave status board grouping tasks by state',
      'product.reviewTitle': 'Keep images inside the task',
      'product.reviewDesc': 'Store maps, receipts, and review captures directly in local SQLite with keyboard navigation, original download, and open-format export.',
      'product.reviewLinkAria': 'Open full-size desktop image preview screenshot',
      'product.reviewAlt': 'Weave multi-image gallery preview with keyboard navigation and original download',
      'product.settingsTitle': 'Tailor the canvas & sync without servers',
      'product.settingsDesc': 'Switch themes, layouts, and motion presets, inspect system version and Schema v14, and sync over LocalDir, WebDAV, S3 (AES-256-GCM), or Git JSONL.',
      'product.settingsLinkAria': 'Open full-size Settings screenshot',
      'product.settingsAlt': 'Weave two-column standalone settings window',
      'product.agentLink': 'Agent setup guide →',
      'bento.tlTag': 'TIMELINE · 8TH VIEW',
      'bento.tlTitle': '14 / 30-day window & overdue lane',
      'bento.tlDesc': 'Spot schedules and overdue tasks at a glance; inline rescheduling updates map and board live.',
      'bento.tlRangeAria': 'Timeline window',
      'bento.tlRow1': 'API migration',
      'bento.tlRow2': 'Timeline view',
      'bento.tlRow3': 'Agent review',
      'bento.tlRow4': 'Release check',
      'bento.tlOverdue': 'Overdue 2d',
      'bento.tlDoing': 'In progress',
      'bento.tlReview': 'In review',
      'bento.tlWaiting': 'Unscheduled · 3',
      'bento.edgeTag': 'EDGE POPOVER',
      'bento.edgeTitle': 'Click any edge to jump or unlink',
      'bento.edgeDesc': 'Distinguish three edge semantics — click a chip to preview:',
      'bento.edgeGroupAria': 'Dependency edge types',
      'bento.chkTag': 'CRITERIA & BACKLINKS',
      'bento.chkTitle': 'Up to 32 checklist items per task',
      'bento.chkGroupAria': 'Interactive acceptance criteria demo',
      'bento.chk1': 'Full EN / ZH bilingual toggle',
      'bento.chk2': 'AA contrast ≥ 4.5:1',
      'bento.chk3': 'Zero overflow at 390px mobile',
      'bento.backlinkAria': 'Backlink syntax examples',
      'bento.velTag': 'WEEKLY REVIEW · SAMPLE',
      'bento.velTitle': '14-day velocity & cycle stats',
      'bento.velDesc': 'Completion sparkline, cycle time, blocked counts, and logged focus totals ready without guesswork.',
      'bento.velSvgAria': '14-day task completion sparkline',
      'bento.velDotsAria': '14-day completion data points',
      'bento.velM1Val': '4.2h',
      'bento.velM1Lbl': 'Avg cycle',
      'bento.velM2Val': '2.8h',
      'bento.velM2Lbl': 'Median',
      'bento.velM3Val': '6h 40m',
      'bento.velM3Lbl': 'Focus logged',
      'bento.focusTag': 'FOCUS TIMER',
      'bento.focusTitle': 'Quiet timer pill',
      'bento.focusModeAria': 'Focus timer mode',
      'bento.focusNote': 'Logs 1s–8h straight into Weekly Review.',
      'bento.openTag': 'OPEN FORMATS',
      'bento.openTitle': 'Move data freely, zero lock-in',
      'bento.openNote': 'Includes attachment snapshots and static HTML roadmaps.',
      'agent.eyebrow': 'WEAVE AGENT STANDARD v1.0.0',
      'agent.title': 'Let agents execute. Keep approval human.',
      'agent.desc': 'Install into Claude, Claude Code, Cursor, Codex, VS Code, or Antigravity in one command. 0600 grants never touch workspace.db. 15 core weave_* tools (22 total w/ media & aliases), 6 resources, 4 prompts, explicit ToolAnnotations, and structured APIError hints.',
      'agent.tablistAria': 'MCP clients',
      'agent.cliNote': 'Add --write / --images / --project-id; inspect with weave mcp status · doctor · schema · print · uninstall.',
      'agent.fact1': '0600 secrets off-DB',
      'agent.fact2': '15 core weave_*',
      'agent.fact3': '6 Resources · 4 Prompts',
      'agent.fact4': 'Schema v14',
      'agent.detailsNote': 'Includes weave_release_lease · weave_list_runs · weave_get_backlinks · weave_log_focus · weave_get_capabilities, weave://contract, runs/active & tasks/{taskId} resources, structured APIError (code / retryable / recoveryHint), and openWorldHint: false.',
      'agent.cockpitAria': 'Interactive Agent Cockpit demo',
      'agent.cockpitTitle': 'Agent Cockpit',
      'agent.leaseTask': 'Implement timeline overdue lane',
      'agent.reviewTask': 'Interactive edge popover',
      'highlights.eyebrow': 'LOCAL-FIRST & CRAFT',
      'highlights.title': 'Quiet, light, and strictly yours',
      'trust.s1Val': '< 65 KiB',
      'trust.s1Title': 'Instant cold startup',
      'trust.s1Desc': 'Main bundle under 65 KiB gzip; form & draft module < 6 KiB.',
      'trust.s2Val': '5,000 tasks',
      'trust.s2Title': 'Smooth at 25% zoom',
      'trust.s2Desc': 'Hybrid Canvas 2D LOD engages automatically below 55% zoom.',
      'trust.s3Val': '0 telemetry',
      'trust.s3Title': 'Loopback 127.0.0.1 only',
      'trust.s3Desc': 'No account wall, no analytics; 0600 secrets stay out of SQLite.',
      'trust.s4Val': 'Op-Log / E2EE',
      'trust.s4Title': 'Serverless encrypted sync',
      'trust.s4Desc': 'LocalDir, WebDAV, S3 (AES-256-GCM), or Git JSONL — never raw .db.',
      'docsStrip.eyebrow': 'DOCUMENTATION',
      'docsStrip.title': 'Clear guides, ready in 5 minutes',
      'docsStrip.all': 'Open Docs →',
      'docsStrip.c1Title': 'Quick Start',
      'docsStrip.c1Desc': 'Install, data paths, ⇧⌘N capture & weave:// deep links.',
      'docsStrip.c2Title': '8 Views & Layouts',
      'docsStrip.c2Desc': 'Map, Outline, DAG, Leaves, Board, Timeline, Today & Review.',
      'docsStrip.c3Title': 'Canvas, ⌘K & Search',
      'docsStrip.c3Desc': 'Canvas LOD, CJK FTS5 search, backlinks & branch clone.',
      'docsStrip.c4Title': 'Shortcuts',
      'docsStrip.c4Desc': 'Toggle macOS and Windows/Linux keycaps live.',
      'docsStrip.c5Title': 'Sync & Formats',
      'docsStrip.c5Desc': 'Op-Log E2EE, Git JSONL, XMind/MD & .parallel backups.',
      'docsStrip.c6Title': 'AI Agents (Standard v1.0.0)',
      'docsStrip.c6Desc': '6-client CLI, 15 core weave_* (22 total), 6 resources, 4 prompts & cockpit.',
      'download.eyebrow': 'DESKTOP RELEASES',
      'download.title': 'Download Weave',
      'download.note': 'Native macOS 14+ (Universal), Windows (x64/ARM64, WebView2), and Debian 12+ (.deb). Automatically pulls the latest tagged GitHub release (Schema v14, Weave Agent Standard v1.0.0, Timeline, and Agent Cockpit).',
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
      'download.winDesc': 'Windows 10/11 · Portable ZIP (x64 / ARM64)',
      'download.winAction': 'Get Windows build',
      'download.winGuideSummary': 'Choose architecture & install',
      'download.winGuidePrefix': 'Check Settings → System → About for x64 vs ARM64. Extract the full folder and run Weave.exe. Install ',
      'download.winGuideSuffix': ' if prompted for a runtime.',
      'download.linuxTitle': 'Linux',
      'download.linuxDesc': 'Debian 12+ · .deb package',
      'download.linuxAction': 'Get Linux .deb',
      'download.linuxGuideSummary': 'Install on Debian',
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
        macos: 'macOS Universal',
        windows: 'Windows x64 / ARM64',
        linux: 'Debian 12+',
        default: 'macOS · Windows · Linux',
      },
      edgeKinds: {
        blocks: { label: 'blocks · Blocks', desc: 'Downstream #112 stays blocked until #104 is approved.' },
        waits_for: { label: 'waits_for · Waits for', desc: 'Complete #104 before starting #112.' },
        discovered_from: { label: 'discovered_from · Origin', desc: 'Tracks #112 as discovered while working on #104.' },
      },
      focus: { start: 'Start', pause: 'Pause', resume: 'Resume' },
      cli: { copy: 'Copy', copied: 'Copied', failed: 'Copy failed' },
      cockpit: {
        summary: (active, review) => `${active} active · ${review} review`,
        leaseRunning: 'Running · Codex',
        leaseReleased: 'Released · Ready to claim',
        releaseBtn: 'Release lease',
        releasedBtn: 'Released',
        reviewPending: 'Pending review · Claude',
        reviewApproved: 'Approved · Unlocked',
        reviewRejected: 'Rejected · Needs revision',
        criteriaDone: 'Criteria 3/3',
        approveBtn: 'Approve (A)',
        rejectBtn: 'Reject (R)',
        resetBtn: 'Reset demo',
        hintIdle: 'Focus this card to press A to approve or R to reject; reset anytime.',
        hintReleased: 'Codex lease released — another agent can claim it atomically.',
        hintApproved: 'Approved — downstream blocked tasks are now unlocked.',
        hintRejected: 'Rejected with note — returned to the agent for revision.',
      },
      velDay: (day, val) => `D${day} · ${val} done`,
      velDotAria: (day, val) => `Day ${day} · ${val} completed`,
    },
  }

  let currentLang = document.documentElement.dataset.lang === 'en' ? 'en' : 'zh'
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const fineHover = matchMedia('(hover: hover) and (pointer: fine)')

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

  function promoteStaticPlatformCard() {
    if (!platformsEl || liveReleasesEnabled || platformsEl.hasAttribute('data-release')) return
    const targetOs = detectedOS === 'default' ? 'macos' : detectedOS
    const cards = [...platformsEl.querySelectorAll('article.platform[data-platform-os]')]
    if (!cards.length) return
    const order = targetOs === 'windows'
      ? ['windows', 'macos', 'linux']
      : targetOs === 'linux'
        ? ['linux', 'macos', 'windows']
        : ['macos', 'windows', 'linux']
    const foot = platformsEl.querySelector('.release-live-foot')
    const byOs = new Map(cards.map(card => [card.dataset.platformOs, card]))
    for (const osKey of order) {
      const card = byOs.get(osKey)
      if (!card) continue
      const recommended = osKey === targetOs
      card.dataset.recommended = String(recommended)
      const cta = card.querySelector('.platform-row a')
      if (cta) {
        cta.classList.toggle('primary', recommended)
        cta.classList.toggle('secondary', !recommended)
      }
      const titleRow = card.querySelector('.platform-title-row')
      let badge = titleRow?.querySelector('.platform-rec-badge')
      if (recommended && titleRow && !badge) {
        badge = makeNode('span', 'platform-rec-badge', I18N[currentLang]['download.recommended'])
        badge.dataset.i18n = 'download.recommended'
        titleRow.append(badge)
      } else if (!recommended && badge) {
        badge.remove()
      }
      if (foot) platformsEl.insertBefore(card, foot)
      else platformsEl.append(card)
    }
  }

  function renderFallbackDownloads(dict, isLoading) {
    platformsEl.textContent = ''
    platformsEl.dataset.liveStatus = isLoading ? 'loading' : 'fallback'
    const card = makeNode('div', 'release-fallback')
    card.append(
      makeNode('p', 'release-build', isLoading ? dict['download.loading'] : dict['download.fallbackTitle']),
      makeNode('p', 'release-fallback-desc', dict['download.fallbackDesc']),
    )
    const actions = makeNode('div', 'release-fallback-actions')
    const primary = makeExternalLink(RELEASES_LATEST_URL, 'btn primary', dict['download.fallbackCta'])
    primary.dataset.releaseFallbackLink = 'true'
    const docsLink = makeNode('a', 'btn secondary', dict['download.fallbackDocs'])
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
        info.append(titleRow, makeNode('p', '', dict['download.macDesc']))
        if (sizeLabel) {
          const sizeP = makeNode('p', 'release-sizes', sizeLabel)
          sizeP.style.cssText = 'margin-top:2px;font-family:var(--page-mono);font-size:0.74rem;color:var(--page-muted);font-variant-numeric:tabular-nums'
          info.append(sizeP)
        }
        const btn = makeExternalLink(
          macos.url,
          recommended ? 'btn primary' : 'btn secondary',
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
        info.append(titleRow, makeNode('p', '', dict['download.winDesc']))
        if (sizes) {
          const sizeP = makeNode('p', 'release-sizes', sizes)
          sizeP.style.cssText = 'margin-top:2px;font-family:var(--page-mono);font-size:0.74rem;color:var(--page-muted);font-variant-numeric:tabular-nums'
          info.append(sizeP)
        }
        const actions = makeNode('div', 'platform-actions')
        if (windowsAmd64 && windowsAmd64.url) {
          const isPrimary = recommended && detectedArch !== 'arm64'
          const btn = makeExternalLink(
            windowsAmd64.url,
            isPrimary ? 'btn primary' : 'btn secondary',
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
            isPrimary ? 'btn primary' : 'btn secondary',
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
        info.append(titleRow, makeNode('p', '', dict['download.linuxDesc']))
        if (sizes) {
          const sizeP = makeNode('p', 'release-sizes', sizes)
          sizeP.style.cssText = 'margin-top:2px;font-family:var(--page-mono);font-size:0.74rem;color:var(--page-muted);font-variant-numeric:tabular-nums'
          info.append(sizeP)
        }
        const actions = makeNode('div', 'platform-actions')
        if (linuxAmd64 && linuxAmd64.url) {
          const isPrimary = recommended && detectedArch !== 'arm64'
          const btn = makeExternalLink(
            linuxAmd64.url,
            isPrimary ? 'btn primary' : 'btn secondary',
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
            isPrimary ? 'btn primary' : 'btn secondary',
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

  // --- Shared segmented sliding thumb controller (compositor-only clip-path) ---
  const segmentedControllers = []
  function initSegmented(container) {
    const thumb = container.querySelector('.seg-thumb')
    if (!thumb) return null
    const buttons = [...container.querySelectorAll('[role="tab"], .seg-tab')]
    const getActive = () => buttons.find(b => b.getAttribute('aria-selected') === 'true' || b.classList.contains('active')) || buttons[0]

    function update(instant = false) {
      const active = getActive()
      if (!active || !active.offsetWidth) return
      const trackW = Math.max(container.scrollWidth, container.clientWidth)
      const left = active.offsetLeft
      const right = Math.max(0, trackW - (left + active.offsetWidth))
      if (instant || reducedMotion.matches) {
        container.classList.remove('seg-animate')
      } else {
        container.classList.add('seg-animate')
      }
      thumb.style.setProperty('--seg-track-w', `${trackW}px`)
      thumb.style.setProperty('--seg-l', `${left}px`)
      thumb.style.setProperty('--seg-r', `${right}px`)
      container.classList.add('seg-ready')
    }

    const ctrl = { container, update }
    segmentedControllers.push(ctrl)
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => update(true))
      ro.observe(container)
      for (const btn of buttons) ro.observe(btn)
    }
    requestAnimationFrame(() => update(true))
    return ctrl
  }

  const segByEl = new Map()
  for (const el of document.querySelectorAll('[data-segmented]')) {
    const ctrl = initSegmented(el)
    if (ctrl) segByEl.set(el, ctrl)
  }
  function refreshAllSegmented(instant = false) {
    requestAnimationFrame(() => {
      for (const ctrl of segmentedControllers) ctrl.update(instant)
    })
  }
  window.addEventListener('resize', () => refreshAllSegmented(true), { passive: true })

  // --- Product screenshot tabs ---
  const productTablist = document.querySelector('#product [role="tablist"]')
  const productTabs = productTablist ? [...productTablist.querySelectorAll('[role="tab"]')] : []
  function selectProductTab(tab, focus = false) {
    for (const item of productTabs) {
      const active = item === tab
      item.tabIndex = active ? 0 : -1
      item.setAttribute('aria-selected', String(active))
      const panel = document.getElementById(item.getAttribute('aria-controls'))
      if (panel) {
        panel.hidden = !active
        panel.classList.toggle('is-active', active)
        const shot = panel.querySelector('.showcase-shot')
        if (shot) shot.classList.toggle('is-active', active)
      }
    }
    segByEl.get(productTablist)?.update(false)
    if (focus) tab.focus()
  }
  for (const [index, tab] of productTabs.entries()) {
    tab.addEventListener('click', () => selectProductTab(tab))
    tab.addEventListener('keydown', event => {
      const last = productTabs.length - 1
      const next = { ArrowLeft: index ? index - 1 : last, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last }[event.key]
      if (next === undefined) return
      event.preventDefault()
      selectProductTab(productTabs[next], true)
    })
  }

  // --- Sticky header scrolled state ---
  const topHeader = document.querySelector('header.top')
  function syncHeaderScroll() {
    if (!topHeader) return
    if (window.scrollY > 12) topHeader.dataset.scrolled = 'true'
    else delete topHeader.dataset.scrolled
  }
  syncHeaderScroll()
  window.addEventListener('scroll', syncHeaderScroll, { passive: true })

  // --- Safe progressive-enhancement [data-reveal] ---
  function initReveals() {
    const nodes = [...document.querySelectorAll('[data-reveal]')]
    if (!nodes.length || !('IntersectionObserver' in window) || reducedMotion.matches) return

    const armed = new Set()
    const staggerCounter = new WeakMap()

    function revealNode(el) {
      if (!armed.has(el)) return
      armed.delete(el)
      el.classList.remove('reveal-armed')
      el.classList.add('reveal-in')
      observer.unobserve(el)
    }

    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) revealNode(entry.target)
      }
    }, { threshold: 0.06, rootMargin: '0px 0px -4% 0px' })

    const foldLimit = window.innerHeight * 0.94
    for (const el of nodes) {
      const rect = el.getBoundingClientRect()
      if (rect.top <= foldLimit) continue
      const parent = el.parentElement
      const idx = staggerCounter.get(parent) || 0
      staggerCounter.set(parent, idx + 1)
      el.style.setProperty('--stagger-i', String(Math.min(idx, 4)))
      el.classList.add('reveal-armed')
      armed.add(el)
      observer.observe(el)
    }

    let checkRaf = 0
    function checkVisibleArmed(margin = 1.05) {
      checkRaf = 0
      if (!armed.size) return
      const limit = window.innerHeight * margin
      for (const el of [...armed]) {
        const rect = el.getBoundingClientRect()
        if (rect.top < limit || rect.bottom < 0) revealNode(el)
      }
    }
    const scheduleCheck = () => { if (!checkRaf && armed.size) checkRaf = requestAnimationFrame(() => checkVisibleArmed(1.05)) }

    function revealAll() {
      for (const el of [...armed]) revealNode(el)
    }

    window.addEventListener('scroll', scheduleCheck, { passive: true })
    window.addEventListener('hashchange', () => requestAnimationFrame(() => checkVisibleArmed(1.15)))
    window.addEventListener('beforeprint', revealAll)
    reducedMotion.addEventListener('change', event => { if (event.matches) revealAll() })
    setTimeout(() => checkVisibleArmed(1.15), 900)
  }

  // --- Delegated specular spotlight on .bento-card (fine pointer only) ---
  if (fineHover.matches) {
    let spotRaf = 0
    let spotCard = null
    let spotX = 0
    let spotY = 0
    document.addEventListener('pointermove', event => {
      if (reducedMotion.matches) return
      const card = event.target instanceof Element ? event.target.closest('.bento-card') : null
      if (!card) return
      spotCard = card
      spotX = event.clientX
      spotY = event.clientY
      if (!spotRaf) {
        spotRaf = requestAnimationFrame(() => {
          spotRaf = 0
          if (!spotCard) return
          const rect = spotCard.getBoundingClientRect()
          spotCard.style.setProperty('--mx', `${(spotX - rect.left).toFixed(1)}px`)
          spotCard.style.setProperty('--my', `${(spotY - rect.top).toFixed(1)}px`)
        })
      }
    }, { passive: true })
  }

  // --- Interactive Bento: Timeline 14d / 30d window toggle ---
  const tlRangeEl = document.querySelector('[data-tl-range]')
  const tlScale = document.querySelector('[data-tl-scale]')
  const tlBarB = document.querySelector('[data-tl-bar="b"]')
  const tlBarC = document.querySelector('[data-tl-bar="c"]')
  const tlBarD = document.querySelector('[data-tl-bar="d"]')
  if (tlRangeEl) {
    const tlBtns = [...tlRangeEl.querySelectorAll('[data-tl-days]')]
    function setTimelineDays(days, focus = false) {
      for (const btn of tlBtns) {
        const active = btn.dataset.tlDays === days
        btn.setAttribute('aria-selected', String(active))
        btn.tabIndex = active ? 0 : -1
        if (active && focus) btn.focus()
      }
      if (tlScale) {
        const labels = days === '30' ? ['D1', 'D10', 'D20', 'D30'] : ['D1', 'D5', 'D9', 'D14']
        tlScale.textContent = ''
        for (const text of labels) tlScale.append(makeNode('span', '', text))
      }
      const barUpdates = [
        [tlBarB, days === '30' ? '14%' : '22%', days === '30' ? '30%' : '44%'],
        [tlBarC, days === '30' ? '40%' : '54%', days === '30' ? '26%' : '32%'],
        [tlBarD, days === '30' ? '64%' : '72%', '24%'],
      ].filter(([bar]) => Boolean(bar))
      const prevRects = !reducedMotion.matches ? barUpdates.map(([bar]) => bar.getBoundingClientRect()) : null
      for (const [bar, left, width] of barUpdates) {
        bar.style.left = left
        bar.style.width = width
      }
      if (prevRects) {
        barUpdates.forEach(([bar], i) => {
          const from = prevRects[i]
          const to = bar.getBoundingClientRect()
          if (!from.width || !to.width) return
          const dx = from.left - to.left
          const sx = from.width / to.width
          if ((Math.abs(dx) > 0.5 || Math.abs(sx - 1) > 0.01) && typeof bar.animate === 'function') {
            bar.animate(
              [
                { transform: `translateX(${dx}px) scaleX(${sx})` },
                { transform: 'translateX(0) scaleX(1)' },
              ],
              { duration: 220, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
            )
          }
        })
      }
      segByEl.get(tlRangeEl)?.update(false)
    }
    for (const [index, btn] of tlBtns.entries()) {
      btn.addEventListener('click', () => setTimelineDays(btn.dataset.tlDays))
      btn.addEventListener('keydown', event => {
        const last = tlBtns.length - 1
        const next = { ArrowLeft: index ? index - 1 : last, ArrowRight: index === last ? 0 : index + 1 }[event.key]
        if (next === undefined) return
        event.preventDefault()
        setTimelineDays(tlBtns[next].dataset.tlDays, true)
      })
    }
  }

  // --- Interactive Bento: Dependency Edge type switcher ---
  const edgeDemo = document.querySelector('[data-edge-demo]')
  const edgeLabelEl = edgeDemo?.querySelector('[data-edge-label]')
  const edgeDescEl = edgeDemo?.querySelector('[data-edge-desc]')
  const edgePathEl = edgeDemo?.querySelector('[data-edge-path]')
  const edgeArrowEl = edgeDemo?.querySelector('[data-edge-arrow]')
  const edgeBtns = edgeDemo ? [...edgeDemo.querySelectorAll('[data-edge-btn]')] : []
  let activeEdgeKind = 'blocks'
  const EDGE_STYLE = {
    blocks: { stroke: 'var(--ui-blocked)', dash: '' },
    waits_for: { stroke: 'var(--ui-waiting)', dash: '5 4' },
    discovered_from: { stroke: 'var(--page-thread)', dash: '2 4' },
  }

  function syncEdgeDemo() {
    if (!edgeDemo) return
    const info = I18N[currentLang].edgeKinds[activeEdgeKind]
    const visual = EDGE_STYLE[activeEdgeKind] || EDGE_STYLE.blocks
    edgeDemo.dataset.edgeKind = activeEdgeKind
    for (const btn of edgeBtns) {
      const active = btn.dataset.edgeBtn === activeEdgeKind
      btn.classList.toggle('active', active)
      btn.setAttribute('aria-pressed', String(active))
    }
    if (edgePathEl) {
      edgePathEl.setAttribute('stroke', visual.stroke)
      if (visual.dash) edgePathEl.setAttribute('stroke-dasharray', visual.dash)
      else edgePathEl.removeAttribute('stroke-dasharray')
    }
    if (edgeArrowEl) edgeArrowEl.setAttribute('fill', visual.stroke)
    if (edgeLabelEl) edgeLabelEl.textContent = activeEdgeKind
    if (edgeDescEl && info) edgeDescEl.textContent = info.desc
  }
  for (const btn of edgeBtns) {
    btn.addEventListener('click', () => {
      activeEdgeKind = btn.dataset.edgeBtn
      syncEdgeDemo()
    })
  }

  // --- Interactive Bento: Acceptance Criteria checklist ---
  const checkItems = [...document.querySelectorAll('[data-check-item]')]
  const checkCountEl = document.querySelector('[data-check-count]')
  function syncCheckCount() {
    if (!checkCountEl || !checkItems.length) return
    const done = checkItems.filter(btn => btn.getAttribute('aria-checked') === 'true').length
    checkCountEl.textContent = `${done} / ${checkItems.length}`
    checkCountEl.classList.toggle('is-complete', done === checkItems.length)
  }
  for (const btn of checkItems) {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('aria-checked') !== 'true'
      btn.setAttribute('aria-checked', String(next))
      btn.classList.toggle('is-done', next)
      syncCheckCount()
    })
  }

  // --- Interactive Bento: 14-day Velocity sparkline tooltip & roving tabindex ---
  const velTooltip = document.querySelector('[data-vel-tooltip]')
  const velDots = [...document.querySelectorAll('[data-vel-dots] circle')]
  let activeVelDay = 14
  let activeVelVal = 6
  function syncVelTooltip() {
    if (velTooltip) velTooltip.textContent = I18N[currentLang].velDay(activeVelDay, activeVelVal)
    const fmtAria = I18N[currentLang].velDotAria
    if (fmtAria) {
      for (const dot of velDots) {
        const day = Number(dot.dataset.day) || 1
        const val = Number(dot.dataset.val) || 0
        dot.setAttribute('aria-label', fmtAria(day, val))
      }
    }
  }
  function selectVelDot(dot, focus = false) {
    if (!dot) return
    activeVelDay = Number(dot.dataset.day) || 14
    activeVelVal = Number(dot.dataset.val) || 0
    for (const d of velDots) {
      const isCurrent = d === dot
      d.classList.toggle('is-selected', isCurrent)
      d.setAttribute('tabindex', isCurrent ? '0' : '-1')
      d.setAttribute('aria-pressed', String(isCurrent))
    }
    syncVelTooltip()
    if (focus) dot.focus()
  }
  for (const [index, dot] of velDots.entries()) {
    dot.addEventListener('pointerenter', () => selectVelDot(dot, false))
    dot.addEventListener('focus', () => selectVelDot(dot, false))
    dot.addEventListener('click', () => selectVelDot(dot, false))
    dot.addEventListener('keydown', event => {
      const last = velDots.length - 1
      const next = {
        ArrowLeft: index ? index - 1 : last,
        ArrowRight: index === last ? 0 : index + 1,
        Home: 0,
        End: last,
      }[event.key]
      if (next === undefined) return
      event.preventDefault()
      selectVelDot(velDots[next], true)
    })
  }

  // --- Interactive Bento: Focus Timer pill ---
  const focusDemo = document.querySelector('[data-focus-demo]')
  const focusClockEl = focusDemo?.querySelector('[data-focus-clock]')
  const focusToggleBtn = focusDemo?.querySelector('[data-focus-toggle]')
  const focusModeBtns = focusDemo ? [...focusDemo.querySelectorAll('[data-focus-mode]')] : []
  let focusMode = '25'
  let focusSeconds = 25 * 60
  let focusRunning = false
  let focusStartedOnce = false
  let focusTimerId = 0

  function formatClock(totalSec) {
    const s = Math.max(0, Math.floor(totalSec))
    const mm = String(Math.floor(s / 60)).padStart(2, '0')
    const ss = String(s % 60).padStart(2, '0')
    return `${mm}:${ss}`
  }

  function syncFocusUI() {
    if (!focusDemo) return
    const copy = I18N[currentLang].focus
    if (focusClockEl) focusClockEl.textContent = formatClock(focusSeconds)
    if (focusToggleBtn) {
      focusToggleBtn.textContent = focusRunning ? copy.pause : (focusStartedOnce ? copy.resume : copy.start)
      focusToggleBtn.classList.toggle('is-running', focusRunning)
    }
    for (const btn of focusModeBtns) {
      const active = btn.dataset.focusMode === focusMode
      btn.classList.toggle('active', active)
      btn.setAttribute('aria-pressed', String(active))
    }
  }

  function stopFocusTimer() {
    focusRunning = false
    if (focusTimerId) {
      clearInterval(focusTimerId)
      focusTimerId = 0
    }
  }

  for (const btn of focusModeBtns) {
    btn.addEventListener('click', () => {
      stopFocusTimer()
      focusMode = btn.dataset.focusMode
      focusStartedOnce = false
      focusSeconds = focusMode === '25' ? 25 * 60 : focusMode === '50' ? 50 * 60 : 0
      syncFocusUI()
    })
  }

  focusToggleBtn?.addEventListener('click', () => {
    if (focusRunning) {
      stopFocusTimer()
    } else {
      focusRunning = true
      focusStartedOnce = true
      focusTimerId = setInterval(() => {
        if (focusMode === 'up') {
          focusSeconds += 1
        } else if (focusSeconds > 0) {
          focusSeconds -= 1
        } else {
          stopFocusTimer()
        }
        if (focusClockEl) focusClockEl.textContent = formatClock(focusSeconds)
      }, 1000)
    }
    syncFocusUI()
  })

  // --- Interactive Agent CLI tabs & copy button ---
  const agentTablist = document.querySelector('[data-agent-tabs]')
  const agentTabs = agentTablist ? [...agentTablist.querySelectorAll('[data-agent-client]')] : []
  const cliOutput = document.querySelector('[data-cli-output]')
  const copyCliBtn = document.querySelector('[data-copy-cli]')
  let activeAgentClient = 'claude'
  let copyFeedbackState = 'idle'
  let copyFeedbackTimer = 0

  function syncCliUI() {
    if (cliOutput) cliOutput.textContent = `weave mcp install --client ${activeAgentClient}`
    if (copyCliBtn) {
      const copy = I18N[currentLang].cli
      copyCliBtn.textContent = copyFeedbackState === 'copied' ? copy.copied : copyFeedbackState === 'failed' ? copy.failed : copy.copy
      copyCliBtn.classList.toggle('is-copied', copyFeedbackState === 'copied')
    }
  }

  function selectAgentTab(tab, focus = false) {
    activeAgentClient = tab.dataset.agentClient
    for (const item of agentTabs) {
      const active = item === tab
      item.setAttribute('aria-selected', String(active))
      item.tabIndex = active ? 0 : -1
    }
    copyFeedbackState = 'idle'
    syncCliUI()
    segByEl.get(agentTablist)?.update(false)
    if (agentTablist && agentTablist.scrollWidth > agentTablist.clientWidth && typeof tab.scrollIntoView === 'function') {
      tab.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', inline: 'nearest', block: 'nearest' })
    }
    if (focus) tab.focus()
  }

  for (const [index, tab] of agentTabs.entries()) {
    tab.addEventListener('click', () => selectAgentTab(tab))
    tab.addEventListener('keydown', event => {
      const last = agentTabs.length - 1
      const next = { ArrowLeft: index ? index - 1 : last, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last }[event.key]
      if (next === undefined) return
      event.preventDefault()
      selectAgentTab(agentTabs[next], true)
    })
  }

  copyCliBtn?.addEventListener('click', async () => {
    const cmd = `weave mcp install --client ${activeAgentClient}`
    let ok = false
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(cmd)
        ok = true
      }
    } catch {}
    if (!ok) {
      try {
        const helper = document.createElement('textarea')
        helper.value = cmd
        helper.setAttribute('readonly', '')
        helper.style.position = 'fixed'
        helper.style.opacity = '0'
        document.body.append(helper)
        helper.select()
        ok = document.execCommand('copy')
        helper.remove()
      } catch {}
    }
    copyFeedbackState = ok ? 'copied' : 'failed'
    clearTimeout(copyFeedbackTimer)
    syncCliUI()
    copyFeedbackTimer = setTimeout(() => {
      copyFeedbackState = 'idle'
      syncCliUI()
    }, 1800)
  })

  // --- Interactive Agent Cockpit mini-demo ---
  const cockpitEl = document.querySelector('[data-cockpit-demo]')
  const cockpitSummary = cockpitEl?.querySelector('[data-cockpit-summary]')
  const leaseRow = cockpitEl?.querySelector('[data-cockpit-lease-row]')
  const leaseTag = cockpitEl?.querySelector('[data-lease-tag]')
  const leaseTtlEl = cockpitEl?.querySelector('[data-lease-ttl]')
  const leaseReleaseBtn = cockpitEl?.querySelector('[data-lease-release]')
  const reviewRow = cockpitEl?.querySelector('[data-cockpit-review-row]')
  const reviewTag = cockpitEl?.querySelector('[data-review-tag]')
  const reviewCriteriaEl = cockpitEl?.querySelector('[data-review-criteria]')
  const reviewApproveBtn = cockpitEl?.querySelector('[data-review-approve]')
  const reviewRejectBtn = cockpitEl?.querySelector('[data-review-reject]')
  const cockpitStatusEl = cockpitEl?.querySelector('[data-cockpit-status]')
  const cockpitResetBtn = cockpitEl?.querySelector('[data-cockpit-reset]')

  let leaseState = 'active'
  let reviewState = 'review'
  let leaseTtlSec = 14 * 60 + 28
  let lastCockpitHint = 'hintIdle'

  function syncCockpitUI() {
    if (!cockpitEl) return
    const copy = I18N[currentLang].cockpit
    const activeCount = leaseState === 'active' ? 1 : 0
    const reviewCount = reviewState === 'review' ? 1 : 0
    if (cockpitSummary) cockpitSummary.textContent = copy.summary(activeCount, reviewCount)
    if (leaseRow) leaseRow.dataset.state = leaseState
    if (leaseTag) {
      leaseTag.textContent = leaseState === 'active' ? copy.leaseRunning : copy.leaseReleased
      leaseTag.style.background = leaseState === 'active' ? 'var(--ui-card-doing)' : 'var(--ui-card-waiting)'
      leaseTag.style.color = leaseState === 'active' ? 'var(--ui-doing)' : 'var(--ui-waiting)'
    }
    if (leaseTtlEl) leaseTtlEl.textContent = leaseState === 'active' ? `TTL ${formatClock(leaseTtlSec)}` : 'TTL --:--'
    if (leaseReleaseBtn) {
      leaseReleaseBtn.textContent = leaseState === 'active' ? copy.releaseBtn : copy.releasedBtn
      leaseReleaseBtn.disabled = leaseState !== 'active'
    }
    if (reviewRow) reviewRow.dataset.state = reviewState
    if (reviewTag) {
      reviewTag.textContent = reviewState === 'approved' ? copy.reviewApproved : reviewState === 'rejected' ? copy.reviewRejected : copy.reviewPending
      reviewTag.style.background = reviewState === 'approved' ? 'var(--ui-card-done)' : reviewState === 'rejected' ? 'var(--ui-card-blocked)' : 'var(--ui-card-review)'
      reviewTag.style.color = reviewState === 'approved' ? 'var(--ui-done)' : reviewState === 'rejected' ? 'var(--ui-blocked)' : 'var(--ui-review)'
    }
    if (reviewCriteriaEl) reviewCriteriaEl.textContent = copy.criteriaDone
    if (reviewApproveBtn) {
      reviewApproveBtn.textContent = copy.approveBtn
      reviewApproveBtn.disabled = reviewState !== 'review'
    }
    if (reviewRejectBtn) {
      reviewRejectBtn.textContent = copy.rejectBtn
      reviewRejectBtn.disabled = reviewState !== 'review'
    }
    if (cockpitStatusEl) cockpitStatusEl.textContent = copy[lastCockpitHint] || copy.hintIdle
    if (cockpitResetBtn) {
      cockpitResetBtn.textContent = copy.resetBtn
      cockpitResetBtn.hidden = leaseState === 'active' && reviewState === 'review'
    }
  }

  let cockpitPulseTimer = 0
  function triggerUnlockPulse(row) {
    if (!row || reducedMotion.matches) return
    row.classList.remove('is-pulsing')
    clearTimeout(cockpitPulseTimer)
    requestAnimationFrame(() => {
      row.classList.add('is-pulsing')
      cockpitPulseTimer = setTimeout(() => { row.classList.remove('is-pulsing') }, 340)
    })
  }

  if (cockpitEl) {
    cockpitEl.tabIndex = 0
    setInterval(() => {
      if (leaseState === 'active' && leaseTtlSec > 0) {
        leaseTtlSec -= 1
        if (leaseTtlEl) leaseTtlEl.textContent = `TTL ${formatClock(leaseTtlSec)}`
      }
    }, 1000)

    leaseReleaseBtn?.addEventListener('click', () => {
      if (leaseState !== 'active') return
      leaseState = 'released'
      lastCockpitHint = 'hintReleased'
      syncCockpitUI()
    })

    const approveReview = () => {
      if (reviewState !== 'review') return
      reviewState = 'approved'
      lastCockpitHint = 'hintApproved'
      syncCockpitUI()
      triggerUnlockPulse(reviewRow)
    }
    const rejectReview = () => {
      if (reviewState !== 'review') return
      reviewState = 'rejected'
      lastCockpitHint = 'hintRejected'
      syncCockpitUI()
    }

    reviewApproveBtn?.addEventListener('click', approveReview)
    reviewRejectBtn?.addEventListener('click', rejectReview)

    cockpitResetBtn?.addEventListener('click', () => {
      leaseState = 'active'
      reviewState = 'review'
      leaseTtlSec = 14 * 60 + 28
      lastCockpitHint = 'hintIdle'
      syncCockpitUI()
    })

    cockpitEl.addEventListener('keydown', event => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === 'a') {
        approveReview()
      } else if (key === 'r') {
        rejectReview()
      }
    })
  }

  // --- Theme toggle with scoped 240ms transition ---
  const themeToggle = document.querySelector('[data-theme-toggle]')
  const systemDark = matchMedia('(prefers-color-scheme: dark)')
  const resolvedTheme = () => document.documentElement.dataset.theme || (systemDark.matches ? 'dark' : 'light')
  let themeSwitchTimer = 0

  function syncThemeLabel() {
    if (!themeToggle) return
    const dict = I18N[currentLang]
    const dark = resolvedTheme() === 'dark'
    themeToggle.textContent = dark ? dict.themeLight : dict.themeDark
    themeToggle.setAttribute('aria-label', dark ? dict.themeLightAria : dict.themeDarkAria)
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#111419' : '#324e78')
  }

  function syncTheme(next, animate = false) {
    if (animate) {
      document.documentElement.dataset.themeSwitching = 'true'
      clearTimeout(themeSwitchTimer)
      themeSwitchTimer = setTimeout(() => { delete document.documentElement.dataset.themeSwitching }, 240)
    }
    if (next) document.documentElement.dataset.theme = next
    syncThemeLabel()
    window.dispatchEvent(new Event('weave:theme-change'))
  }

  if (themeToggle) {
    const saved = (() => { try { return localStorage.getItem('weave.site.theme') } catch { return null } })()
    syncTheme(saved === 'light' || saved === 'dark' ? saved : undefined, false)
    themeToggle.addEventListener('click', () => {
      const next = resolvedTheme() === 'dark' ? 'light' : 'dark'
      try { localStorage.setItem('weave.site.theme', next) } catch {}
      syncTheme(next, true)
    })
    systemDark.addEventListener('change', () => { if (!document.documentElement.dataset.theme) syncTheme(undefined, false) })
  }

  // --- Language toggle ---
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
    if (platformsEl && !platformsEl.hasAttribute('data-release') && liveReleasesEnabled) {
      renderLiveDownloads()
    }
    if (langToggle) {
      langToggle.textContent = dict.langLabel
      langToggle.setAttribute('aria-label', dict.langAria)
    }
    syncThemeLabel()
    syncEdgeDemo()
    syncCheckCount()
    syncVelTooltip()
    syncFocusUI()
    syncCliUI()
    syncCockpitUI()
    refreshAllSegmented(true)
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

  promoteStaticPlatformCard()
  applyLang(currentLang, false)
  initReveals()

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
