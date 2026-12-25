(() => {
  const UI = {
    zh: {
      pageTitlePrefix: 'Weave 文档',
      brandBadge: '文档',
      homeAria: '返回 Weave 首页',
      topNavAria: '文档顶部导航',
      sidebarAria: '文档侧边栏',
      chaptersAria: '文档章节',
      quickJumpAria: '快捷跳转',
      tocAria: '本页目录',
      tocTitle: '本页目录',
      navHome: '官网',
      searchAria: '搜索文档',
      searchShort: '搜索',
      searchPlaceholder: '搜索文档...（按 /）',
      searchEmpty: '未找到匹配内容。',
      prevLabel: '上一篇',
      nextLabel: '下一篇',
      copy: '复制',
      copied: '已复制',
      openOriginal: '查看原图 ↗',
      langLabel: 'EN',
      langAria: 'Switch to English',
      themeLight: '浅色',
      themeDark: '深色',
      themeLightAria: '切换浅色主题',
      themeDarkAria: '切换深色主题',
      menuOpenAria: '打开文档目录',
      menuCloseAria: '关闭文档目录',
      groups: {
        start: '开始与核心',
        workflow: '画布与效率',
        system: '数据、Agent 与部署',
      },
      quickLabels: {
        guide: '快速开始',
        views: '八大视图',
        canvas: '画布检索',
        shortcuts: '快捷键',
        details: '详情与计时',
        backup: '数据备份',
        agent: 'MCP 协作',
        faq: 'FAQ',
      },
    },
    en: {
      pageTitlePrefix: 'Weave Docs',
      brandBadge: 'Docs',
      homeAria: 'Back to Weave Home',
      topNavAria: 'Documentation top navigation',
      sidebarAria: 'Documentation sidebar',
      chaptersAria: 'Documentation guides',
      quickJumpAria: 'Quick jump',
      tocAria: 'On this page',
      tocTitle: 'On this page',
      navHome: 'Home',
      searchAria: 'Search docs',
      searchShort: 'Search',
      searchPlaceholder: 'Search docs... (press /)',
      searchEmpty: 'No matching sections found.',
      prevLabel: 'Previous',
      nextLabel: 'Next',
      copy: 'Copy',
      copied: 'Copied',
      openOriginal: 'Open full size ↗',
      langLabel: '中文',
      langAria: '切换到简体中文',
      themeLight: 'Light',
      themeDark: 'Dark',
      themeLightAria: 'Switch to light theme',
      themeDarkAria: 'Switch to dark theme',
      menuOpenAria: 'Open navigation menu',
      menuCloseAria: 'Close navigation menu',
      groups: {
        start: 'Getting Started',
        workflow: 'Canvas & Productivity',
        system: 'Data, Agents & Ops',
      },
      quickLabels: {
        guide: 'Quick Start',
        views: '8 Views',
        canvas: 'Canvas',
        shortcuts: 'Shortcuts',
        details: 'Details',
        backup: 'Backups',
        agent: 'MCP',
        faq: 'FAQ',
      },
    },
  }

  const GUIDES = [
    // =========================================================================
    // 1. QUICK START
    // =========================================================================
    {
      id: 'guide',
      group: 'start',
      zh: {
        title: '快速开始',
        lead: '5 分钟装好 Weave，了解全平台安装包、本地数据目录、全局速记、weave:// 深链与源码启动命令。',
        sections: [
          {
            id: 'install',
            heading: '三步上手 Weave',
            blocks: [
              {
                type: 'steps',
                items: [
                  { title: '下载对应平台安装包', text: '前往 GitHub Releases 下载 macOS Universal、Windows 便携包或 Linux Debian .deb，无需注册账号。' },
                  { title: '打开即体验示例与内置模板', text: '首次启动自动载入可编辑范例工作区；新建项目支持从版本发布清单、AI Agent 功能规格、出行计划等模板一键建树。' },
                  { title: '按习惯定制界面与同步', text: '按 ⌘, / Ctrl+, 打开设置，免重载切换 简体中文 / English、浅色 / 深色 / 跟随系统、Flextree/双向/组织图布局以及三档克制动效。' },
                ],
              },
              {
                type: 'figure',
                src: 'assets/overview.png',
                alt: 'Weave 桌面工作台总览：左侧视图导航与项目列表，中央任务导图画布',
                caption: 'Weave 主界面：左侧统一管理八大视图（含新增时间轴）、项目列表与底部设置/快捷键入口，支持 ⌘K 命令面板、⇧⌘N 全局速记与右下角缩放/小地图 HUD。',
              },
            ],
          },
          {
            id: 'platforms',
            heading: '各平台安装、数据目录与 weave:// 深链',
            blocks: [
              {
                type: 'table',
                headers: ['平台', '安装方式', '默认数据目录与回环端口'],
                rows: [
                  ['macOS 14+', '解压 Universal .zip（Apple Silicon & Intel），将 Weave.app 拖入「应用程序」', '~/Library/Application Support/Parallel/ · 端口 47633（演示 47634 / 预览 47635）'],
                  ['Windows', '完整解压 x64 / ARM64 便携包，保持 Weave.exe 与 parallel-core.exe 同目录运行', '%APPDATA%\\Parallel\\（动态端口写入 runtime.json；缺运行库时安装 Edge WebView2 Runtime）'],
                  ['Linux Debian 12', '执行 sudo apt install ./weave_<version>_<arch>.deb 后从应用菜单启动', '$XDG_CONFIG_HOME/Parallel/（动态端口写入 runtime.json；自动补齐 GTK 3 / WebKitGTK 4.1）'],
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: '全局速记（⇧⌘N）与 weave:// 系统深链',
                text: '使用 ⇧⌘N / Ctrl+Shift+N 随时呼出速记浮窗快速录入任务；外部笔记或脚本可通过 weave://task/<id>、weave://project/<id> 与 weave://capture?title=...&dueAt=... 直达工作区。Weave 正式版、Demo 与 Preview 数据目录完全隔离。',
              },
            ],
          },
          {
            id: 'dev-quickstart',
            heading: '从源码本地运行',
            blocks: [
              { type: 'p', text: '需要 Go 1.23+、C 编译器与 Node.js 22.12+。执行以下命令启用 SQLite FTS5 编译并以演示数据启动本地服务：' },
              {
                type: 'code',
                lang: 'bash',
                text: `npm ci && npm run build
go build -tags sqlite_fts5 -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open`,
              },
              { type: 'p', text: '命令行直接运行默认监听 127.0.0.1:47631，常用参数：-port 0（自动选空闲端口）、-demo（演示工作区）、-empty（空白工作区）、-db <路径>（自定义数据库文件）。当前主干版本接口（GET /api/v1/system/version）报告：v1.0.0 build 42 · FTS5 · Schema v14。' },
            ],
          },
        ],
      },
      en: {
        title: 'Quick Start',
        lead: 'Get Weave running in 5 minutes — platform installers, local paths, Quick Capture, weave:// deep links, and local dev commands.',
        sections: [
          {
            id: 'install',
            heading: 'Up and Running in 3 Steps',
            blocks: [
              {
                type: 'steps',
                items: [
                  { title: 'Download for your OS', text: 'Grab the macOS Universal app, Windows portable ZIP, or Debian 12 .deb from GitHub Releases. Zero account sign-up.' },
                  { title: 'Explore the sample & project templates', text: 'First launch opens an interactive sample workspace; new projects can start from built-in Release Checklist, AI Agent Feature Spec, or Trip templates.' },
                  { title: 'Tune theme, layout & language', text: 'Press ⌘, / Ctrl+, to open Settings — switch English / 简体中文, Light / Dark / System themes, Flextree/Two-Sided/Org-Chart layouts, and motion presets live.' },
                ],
              },
              {
                type: 'figure',
                src: 'assets/overview.png',
                alt: 'Weave desktop workspace overview with sidebar navigation and multi-project task map',
                caption: 'Weave main workspace: left sidebar houses all eight synced views (including Timeline) and projects, paired with ⌘K Command Palette, ⇧⌘N Quick Capture, and the bottom-right zoom/minimap HUD.',
              },
            ],
          },
          {
            id: 'platforms',
            heading: 'Platform Install, Paths & weave:// Deep Links',
            blocks: [
              {
                type: 'table',
                headers: ['Platform', 'Installation', 'Local Data Path & Loopback Port'],
                rows: [
                  ['macOS 14+', 'Unzip Universal .zip (Apple Silicon & Intel) and drag Weave.app to Applications', '~/Library/Application Support/Parallel/ · Port 47633 (Demo 47634 / Preview 47635)'],
                  ['Windows', 'Unzip x64 / ARM64 portable archive keeping Weave.exe beside parallel-core.exe', '%APPDATA%\\Parallel\\ (auto port in runtime.json; install Edge WebView2 Runtime if prompted)'],
                  ['Linux Debian 12', 'Run sudo apt install ./weave_<version>_<arch>.deb and open Weave from your menu', '$XDG_CONFIG_HOME/Parallel/ (auto port in runtime.json; resolves GTK 3 / WebKitGTK 4.1)'],
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: 'Quick Capture (⇧⌘N) & weave:// Deep Links',
                text: 'Press ⇧⌘N / Ctrl+Shift+N to capture tasks from anywhere, or jump from external tools via weave://task/<id>, weave://project/<id>, and weave://capture?title=...&dueAt=.... Weave, Demo, and Preview profiles remain completely isolated.',
              },
            ],
          },
          {
            id: 'dev-quickstart',
            heading: 'Run from Source',
            blocks: [
              { type: 'p', text: 'Requires Go 1.23+, a C compiler, and Node.js 22.12+. Build the frontend, compile the embedded Go core with SQLite FTS5 enabled, and launch the demo workspace:' },
              {
                type: 'code',
                lang: 'bash',
                text: `npm ci && npm run build
go build -tags sqlite_fts5 -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open`,
              },
              { type: 'p', text: 'CLI runs default to 127.0.0.1:47631. Useful flags: -port 0 (auto free port), -demo (sample data), -empty (blank workspace), -db <path> (custom SQLite file). Current mainline GET /api/v1/system/version reports v1.0.0 build 42 · FTS5 · Schema v14.' },
            ],
          },
        ],
      },
    },

    // =========================================================================
    // 2. CORE CONCEPTS & FOUR SYNCED VIEWS
    // =========================================================================
    {
      id: 'views',
      group: 'start',
      zh: {
        title: '核心概念与八大视图',
        lead: '一份本地 WAL SQLite 工作区，在任务导图、大纲、依赖图、末端任务、看板、时间轴、今日焦点与本周回顾八大视图间实时同步。',
        sections: [
          {
            id: 'synced-views-live',
            heading: '实时体验：八大同步视角与多布局',
            blocks: [
              { type: 'p', text: '在 Weave 中，项目、任务、日期与依赖只存储一份。点击下方交互画布推进状态，切换视图标签页直观体验自动同步、时间轴排期与受阻解锁：' },
              { type: 'demo', kind: 'views-sync' },
              {
                type: 'ul',
                items: [
                  '任务导图（mind）：搭载 Flextree 紧凑变高树（紧凑居中 / 顶对齐），并按需懒加载「双向导图」与「组织架构图」；父卡片自动汇总子孙任务的 已完成/总数 与 2 px 底部进度线。',
                  '依赖图（map，快捷键 G）：接入 Sugiyama / Dagre 四阶段自动分层降交叉排版，清晰区分 blocks、waits_for 与 discovered_from 边，未完成前置自动标记下游为「受阻」。点击任意连线即可弹出交互弹窗（Edge Popover），查看类型、直跳上下游或一键解绑。',
                  '末端任务（leaves，快捷键 L）：将当前范围内所有无子任务的叶节点平铺到一层集中推进，完成后按 L 或 Esc 返回原导图。',
                  '状态看板（board）：按六种状态分列管理，支持隐藏空列、同列拖拽排序、键盘导航，以及按 D 完成或 Delete/Backspace 删除。',
                  '时间轴（timeline）：提供 14 天 / 30 天水平时间窗，内置独立「逾期栏」、未排期任务计数以及行内改期（inline reschedule），不必离开主工作台即可重排节点。',
                  '大纲（outline）、今日焦点（today）与本周回顾（review）：线性大纲与导图共享统一撤销栈；今日焦点聚焦逾期、今日计划、就绪叶子与待验收任务；本周回顾内置 14 天 Velocity 完成折线图、平均/中位周期耗时、阻塞/等待/待验收统计、累计专注时长与高频标签。',
                ],
              },
            ],
          },
          {
            id: 'six-statuses',
            heading: '六种克制状态与低噪默认卡片',
            blocks: [
              { type: 'p', text: '默认「待开始」卡片仅在标题旁显示语义圆圈按钮保持纸面安静（悬停/选中展露完整状态选单），五种活跃状态始终以颜色+图标+文字清晰标识。点击下方状态卡查看说明：' },
              { type: 'demo', kind: 'status-anatomy' },
              {
                type: 'callout',
                tone: 'info',
                title: '工作区层级与时间模型（Schema v14）',
                text: '工作区（workspace.db Schema v14）包含多个独立项目；每个任务支持无限嵌套、Base-62 分数排序、blocks / waits_for / discovered_from 跨分支依赖、截止/延后/重复日期、结构化标签、最多 32 项验收清单、focusSeconds 专注累计与 Markdown 备注。',
              },
            ],
          },
        ],
      },
      en: {
        title: 'Core Concepts & 8 Views',
        lead: 'One WAL-backed local SQLite workspace projected live across Task Map, Outline, Dependency Graph, Terminal Leaves, Kanban Board, Timeline, Today Focus, and Weekly Review.',
        sections: [
          {
            id: 'synced-views-live',
            heading: 'Try It Live: Eight Synced Views & Multi-Layouts',
            blocks: [
              { type: 'p', text: 'Every project, task, date, and dependency has one source of truth. Click any card below to advance its status and watch linked views, timeline bars, and downstream blocks update automatically:' },
              { type: 'demo', kind: 'views-sync' },
              {
                type: 'ul',
                items: [
                  'Task Map (mind): Powered by Flextree variable-height alignment (Compact Centered or Top-Aligned) plus lazy-loaded Two-Sided and Org-Chart layouts; parent cards automatically roll up descendant done/total progress with a 2 px hairline.',
                  'Dependency Graph (map, shortcut G): Automatic Sugiyama / Dagre layered DAG layout distinguishing blocks, waits_for, and discovered_from edges. Click any dependency edge to open the Edge Popover to inspect its relation, jump to either node, or unlink.',
                  'Terminal Leaves (leaves, shortcut L): Flattens actionable leaf tasks in the current scope onto one focused grid; press L or Esc to jump right back.',
                  'Kanban Board (board): Track tasks across six calm states with hideable empty columns, within-column drag reordering, arrow navigation, and D (done) / Delete shortcuts.',
                  'Timeline (timeline): Switch between 14-day and 30-day horizontal windows featuring a dedicated overdue lane, unscheduled task count, and inline rescheduling.',
                  'Outline (outline), Today Focus (today) & Weekly Review (review): Linear outline sharing the unified Undo stack, Saved-View DSL focus queues, and Weekly Review analytics with a 14-day Velocity sparkline, avg/median cycle hours, blocked/waiting/review counts, total focus time, and top tags.',
                ],
              },
            ],
          },
          {
            id: 'six-statuses',
            heading: 'Six Calm States & Decluttered Cards',
            blocks: [
              { type: 'p', text: 'Default To Do cards stay visually quiet with a semantic circle beside the title (hover/select reveals the status menu), while all five active states pair color + icon + text. Click any card below:' },
              { type: 'demo', kind: 'status-anatomy' },
              {
                type: 'callout',
                tone: 'info',
                title: 'Workspace Hierarchy & Time Model (Schema v14)',
                text: 'A Workspace (workspace.db Schema v14) holds multiple Projects; tasks support deep trees, Base-62 fractional ordering, blocks / waits_for / discovered_from edges, due/defer/recurrence dates, tags, up to 32 acceptance criteria, tracked focusSeconds, and Markdown notes.',
              },
            ],
          },
        ],
      },
    },

    // =========================================================================
    // 3. CANVAS FLOW & EDITING
    // =========================================================================
    {
      id: 'canvas',
      group: 'workflow',
      zh: {
        title: '画布、命令面板与检索',
        lead: '掌握混合 LOD 25% 缩放、拖拽热区、⌘K 命令面板、⌘F CJK FTS5 全文检索、框选多选与分支克隆。',
        sections: [
          {
            id: 'drag-and-focus',
            heading: '拖拽热区、混合 LOD 与分支聚焦',
            blocks: [
              { type: 'p', text: '在任务导图里拖动卡片时，松手位置决定结构关系——无需切换任何模式按钮。点击下方标签直观查看核心操作：' },
              { type: 'demo', kind: 'drop-zone' },
              {
                type: 'ul',
                items: [
                  '拖到卡片中央 / 上下边缘：中央变为子主题（悬停折叠分支自动展开），上下边缘插为同级；末端卡片悬停右边缘显现克制的 + 快捷加子任务按钮。',
                  '框选多选、克隆与空间导航：在空白画布拖拉框选多张卡片、按 ⌘D / Ctrl+D 克隆分支，支持跨多个根节点的空间方向键导航。',
                  '混合 < 0.55 Canvas 2D LOD（25% 缩放 60 FPS）：缩放 >= 55% 渲染清晰 DOM 卡片；低于 55% 自动切换 Canvas 2D 色块 LOD，5,000 任务在 25% 俯瞰下依然流畅。',
                  '分支聚焦（F）与统一调宽：折叠分支支持逐帧锚点补偿不跳屏；拖动任意卡片右边缘可统一调节全局宽度（128–388 px，默认紧凑 204 px / 宽松 236 px），双击恢复默认。',
                ],
              },
            ],
          },
          {
            id: 'editing-marks',
            heading: '⌘K 命令面板、⌘F FTS5 检索与高效编辑',
            blocks: [
              {
                type: 'ul',
                items: [
                  '⌘K 全局命令面板：模糊跳转任意任务、一键切换 8 大视图（含时间轴）、改状态、聚焦分支、建项目，并置顶最近 3 条高频命令。',
                  '⌘F CJK 混合 FTS5 全文搜索：实时检索标题、Markdown 备注、负责人、标签、表情、链接与 #编号（<3 字走归一化匹配，>=3 字走 SQLite FTS5 trigram），激活筛选以可关闭芯片展示。',
                  '可点击依赖连线（Edge Popover）与双向反链：点击任意依赖线弹出详情卡，区分 blocks / waits_for / discovered_from 并支持直跳端点或一键解绑；在备注内输入 #123 或 weave://task/123 自动生成可点击跳转与反向引用。',
                  '画布就地编辑与拆分备注：按 F2、⌘Enter / Ctrl+Enter 或双击卡片改标题；输入时按 Shift+Enter 可将后半段长文直接拆入备注，单次粘贴支持最多 200 项清单。',
                  '跨视图统一撤销与右下角 HUD：右下角常驻极简缩放与小地图控件（[−] [100% ▾] [+] | [小地图]）；统一撤销栈横跨导图、大纲、看板、删除与图片附件。',
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: '克制的焦点与流向动效',
                text: '选中节点时，画布以柔和细线标示关联链路；在「设置 → 动效」中可在 细腻 / 简洁 / 减少动效 间自由选择，并自动遵循系统的 prefers-reduced-motion 偏好。',
              },
            ],
          },
        ],
      },
      en: {
        title: 'Canvas, ⌘K Palette & Search',
        lead: 'Master Hybrid LOD 25% zoom, drag drop-zones, ⌘K Command Palette, ⌘F CJK FTS5 note search, marquee selection, and branch cloning.',
        sections: [
          {
            id: 'drag-and-focus',
            heading: 'Drop Zones, Hybrid LOD & Branch Focus',
            blocks: [
              { type: 'p', text: 'Where you release a dragged card defines the new hierarchy — no mode toggles required. Switch tabs below to inspect each gesture:' },
              { type: 'demo', kind: 'drop-zone' },
              {
                type: 'ul',
                items: [
                  'Center vs. edge drops: Drop on center to nest as a child (hovering folded branches auto-expands them), or top/bottom edge to insert as a sibling; hovering a leaf edge shows a quiet + child button.',
                  'Marquee select, clone & spatial arrows: Drag on empty canvas to multi-select, press ⌘D / Ctrl+D to clone a branch, and roam smoothly across roots with spatial arrow keys.',
                  'Hybrid < 0.55 Canvas 2D LOD (25% zoom at 60 FPS): Renders crisp virtualized DOM cards above 55% zoom and switches cleanly to Canvas 2D LOD below 55% so 5,000 tasks pan smoothly at 25%.',
                  'Branch focus (F) & uniform width: Folding keeps your anchor card stationary with frame-by-frame compensation; drag any right edge to resize all cards (128–388 px, default 204 px compact / 236 px wide).',
                ],
              },
            ],
          },
          {
            id: 'editing-marks',
            heading: '⌘K Command Palette, ⌘F FTS5 Search & Editing',
            blocks: [
              {
                type: 'ul',
                items: [
                  '⌘K Command Palette: Fuzzy-jump to any task, switch across all 8 views (including Timeline), change status, focus branches, create projects, and replay your 3 most recent commands.',
                  '⌘F CJK Hybrid FTS5 Search: Searches titles, Markdown notes, owners, tags, emoji marks, links, and #id (<3 chars normalized match, >=3 chars SQLite FTS5 trigram) with 1-click dismissible filter chips.',
                  'Interactive Edge Popover & Backlinks: Click any dependency edge to inspect blocks / waits_for / discovered_from, jump to either node, or unlink; write #123 or weave://task/123 inside Markdown notes for clickable jumps and reverse backlinks.',
                  'Inline edit & split to note: Press F2, ⌘Enter / Ctrl+Enter, or double-click to edit inline; press Shift+Enter to split trailing text into notes; paste up to 200 items at once.',
                  'Cross-view undo & quiet HUD: Use the bottom-right zoom/minimap HUD ([−] [100% ▾] [+] | [Minimap]), ⌘0/⌘1, or M; unified undo covers Map, Outline, Board, deletes, and images.',
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: 'Restrained Focus Motion',
                text: 'Selecting a node highlights its connected path with calm hairlines. Choose Expressive, Quiet, or Reduced motion in Settings → Motion (respects OS prefers-reduced-motion automatically).',
              },
            ],
          },
        ],
      },
    },

    // =========================================================================
    // 4. KEYBOARD SHORTCUTS CHEAT SHEET
    // =========================================================================
    {
      id: 'shortcuts',
      group: 'workflow',
      zh: {
        title: '快捷键速查',
        lead: '全程脱离鼠标完成建树、调整顺序、标记状态与全局检索。在应用内按 ? 可随时呼出快捷键面板。',
        sections: [
          {
            id: 'shortcut-table',
            heading: '交互式按键速查表',
            blocks: [
              { type: 'p', text: '点击下方系统切换按钮，只看与你当前电脑一致的按键组合：' },
              { type: 'demo', kind: 'shortcuts-sheet' },
              {
                type: 'callout',
                tone: 'info',
                title: '应用内随时按 ?',
                text: '无需死记硬背——在 Weave 主界面任何非输入状态下按下 ? 键，即可打开交互式快捷键速查浮层；按 Esc 立即返回画布。',
              },
            ],
          },
          {
            id: 'focus-cockpit-keys',
            heading: '专注计时与 Agent 指挥台快捷键',
            blocks: [
              {
                type: 'table',
                headers: ['按键', '作用域', '功能说明'],
                rows: [
                  ['⇧F / Shift+F', '选中任务 / 详情', '打开专注计时胶囊（25m / 50m / 正计时），自动记录 1s–8h 到任务与周回顾统计'],
                  ['J / ↓ · K / ↑', 'Agent 指挥台', '在待验收（In Review）队列中上下切换任务'],
                  ['A', 'Agent 指挥台', '通过当前任务验收，并自动解锁下游受阻任务'],
                  ['R', 'Agent 指挥台', '打回修改（若批注框为空则先聚焦批注输入，填写后再按 R 提交）'],
                  ['Esc', '任意浮层 / 指挥台', '取消当前输入或关闭浮层，立即返回主画布'],
                ],
              },
            ],
          },
        ],
      },
      en: {
        title: 'Keyboard Shortcuts',
        lead: 'Create trees, reorder branches, mark statuses, and search without lifting your hands. Press ? anytime inside Weave.',
        sections: [
          {
            id: 'shortcut-table',
            heading: 'Interactive Cheat Sheet',
            blocks: [
              { type: 'p', text: 'Switch platforms below to view the exact keycaps for your machine:' },
              { type: 'demo', kind: 'shortcuts-sheet' },
              {
                type: 'callout',
                tone: 'info',
                title: 'Press ? Anytime In-App',
                text: 'No need to memorize every binding — press ? whenever you are not typing in a text field to open Weave’s built-in shortcut guide.',
              },
            ],
          },
          {
            id: 'focus-cockpit-keys',
            heading: 'Focus Timer & Agent Cockpit Keys',
            blocks: [
              {
                type: 'table',
                headers: ['Key', 'Scope', 'Action'],
                rows: [
                  ['⇧F / Shift+F', 'Selected task / Inspector', 'Open the Focus Timer pill (25m / 50m / stopwatch), logging 1s–8h to the task and Weekly Review'],
                  ['J / ↓ · K / ↑', 'Agent Cockpit', 'Move between pending In Review tasks'],
                  ['A', 'Agent Cockpit', 'Approve the active review item and auto-unlock downstream blocked tasks'],
                  ['R', 'Agent Cockpit', 'Reject with note (arms the note input when empty; press R again once written to submit)'],
                  ['Esc', 'Any drawer / modal', 'Cancel active edit or close the drawer and return to the canvas'],
                ],
              },
            ],
          },
        ],
      },
    },

    // =========================================================================
    // 5. TASK DETAILS, IMAGES, SETTINGS & VERSION HISTORY
    // =========================================================================
    {
      id: 'details',
      group: 'workflow',
      zh: {
        title: 'Markdown 详情、图片与设置',
        lead: '在右侧详情编写 Markdown 备注与可勾选清单、维护验收清单（最多 32 项）与双向反链、开启 ⇧F 专注计时、管理原图附件并配置双栏设置。',
        sections: [
          {
            id: 'inspector-images',
            heading: 'Markdown 详情、验收清单、反链与专注计时',
            blocks: [
              {
                type: 'ul',
                items: [
                  'Markdown 备注与行内清单（快捷键 I）：按需在右侧展开详情，支持轻量 Markdown 渲染与直接点击勾选 - [ ] 子清单，并支持多条参考链接、截止/延后/重复日期与结构化标签。',
                  '验收清单（Acceptance Criteria）：每个任务最多维护 32 项可勾选验收标准，进度（已完成/总数）同步展示在 Agent 指挥台中，并可通过 MCP（weave_update_task / weave_submit_for_review / weave_batch_mutate）双向读写。',
                  '双向反链（Backlinks）：在 Markdown 备注中输入 #123 或 weave://task/123 自动转为可点击任务跳转，目标任务的「被引用」区域（GET /api/v1/tasks/{id}/backlinks）实时汇总反向链接。',
                  '专注计时胶囊（⇧F）：选中任务按 ⇧F 呼出 25m / 50m / 正计时（stopwatch）悬浮胶囊，自动将 1s–8h 的专注时长写入任务（POST /api/v1/tasks/{id}/focus）并汇总进「本周回顾」14 天分析。',
                  'HITL 人工审批与 Agent 指挥台：当任务处于「待验收」且存在 Agent 执行记录（task_runs）时，可在详情或 Agent 指挥台抽屉查看 TTL 租约倒计时、「释放租约」按钮、分支/Commit/Diff/测试摘要与验收清单进度，按 J/K/↑/↓ 切换、A 通过（解锁下游）、R 附批注打回。',
                  '本地图片附件：支持拖拽、直接粘贴截图（⌘V / Ctrl+V）或点击添加 PNG、JPEG、WebP、GIF（每任务最多 8 张，单张 10 MB / 2,500 万像素），原图与 320 px 缩略图直存 SQLite，内置 ← / → 画廊预览。',
                ],
              },
              {
                type: 'figure',
                src: 'assets/details.png',
                alt: 'Weave 任务导图与右侧详情面板',
                caption: '选中卡片展开右侧详情：查看 Markdown 备注与验收清单、双向反链、专注计时入口、日期标签、附件、前置/后续任务，以及「历史」与 HITL 审阅入口。',
              },
            ],
          },
          {
            id: 'version-history',
            heading: '历史版本、项目模板与开放格式',
            blocks: [
              { type: 'p', text: '每次手动编辑或 AI Agent 更新都会在同一 SQLite 事务内自动留存历史快照；同时 Go 核心内置零前端增量的开放格式互通：' },
              {
                type: 'ul',
                items: [
                  '任务历史版本：在详情顶部点击「历史」按时间轴对比变动，一键恢复完整版本或「仅恢复内容」。',
                  '开放格式双向互通：原生导入导出 Markdown、XMind（.xmind）、OPML 与 Mermaid，并支持导出高清 SVG、PNG 与单文件静态只读 HTML 路线图。',
                  '内置项目模板：新建项目可选空白项目、版本发布清单、AI Agent 功能规格、出行/活动计划等模板。',
                ],
              },
            ],
          },
          {
            id: 'settings-prefs',
            heading: '独立双栏设置',
            blocks: [
              { type: 'p', text: '按 ⌘, / Ctrl+, 打开独立双栏设置，所有偏好即时生效并自带实时画布预览：' },
              {
                type: 'figure',
                src: 'assets/settings.png',
                alt: 'Weave 双栏设置窗口，展示画布背景、卡片宽度、字号与实时预览',
                caption: '设置涵盖通用、画布、动效、数据与同步、回收站、Agent 与快捷键，改动立即可见。',
              },
              {
                type: 'table',
                headers: ['分区', '核心可调项'],
                rows: [
                  ['通用与系统版本', '界面语言（简体中文 / English）、外观主题（跟随系统 / 浅色 / 深色）、启动默认视图、固定侧栏，并展示运行时版本（v1.0.0 build 42 · FTS5 · Schema v14）'],
                  ['画布', '画布背景（纯色 / 点阵）、布局模式（Flextree 紧凑居中/顶对齐、双向、组织图）、卡片宽度（紧凑 204px / 宽松 236px）、字号（13–18px）'],
                  ['动效', '细腻（Expressive）/ 简洁（Quiet）/ 减少动效（Reduced）三档预设，附带交互动画预览'],
                  ['数据、同步与回收站', '无服务器多端同步（本地目录/WebDAV/S3 + AES-256-GCM / Git JSONL）、.parallel 快照与自动备份、开放格式互通、清空回收站与归档'],
                ],
              },
            ],
          },
        ],
      },
      en: {
        title: 'Details, Images & Settings',
        lead: 'Write Markdown notes, maintain Acceptance Criteria (up to 32 items) & backlinks, launch the ⇧F Focus Timer pill, attach full-res images, and tune preferences.',
        sections: [
          {
            id: 'inspector-images',
            heading: 'Markdown Inspector, Criteria, Backlinks & Focus Timer',
            blocks: [
              {
                type: 'ul',
                items: [
                  'Markdown notes & checklists (shortcut I): Render lightweight Markdown with clickable - [ ] inline checklists, attach multiple reference links, configure due/defer dates & recurrence rules, and organize with structured tags.',
                  'Acceptance Criteria: Define up to 32 checkable acceptance criteria per task. Progress (done/total) surfaces directly inside the Agent Cockpit and syncs via MCP (weave_update_task, weave_submit_for_review, weave_batch_mutate).',
                  'Backlinks: Type #123 or weave://task/123 inside Markdown notes to render clickable jumps and auto-populate incoming references in the target task’s Backlinks section (GET /api/v1/tasks/{id}/backlinks).',
                  'Focus Timer Pill (⇧F): Press ⇧F on a selected task to open a floating 25m / 50m / stopwatch pill. Completed sessions (1s–8h) log via POST /api/v1/tasks/{id}/focus into both the task and Weekly Review analytics.',
                  'HITL Review & Agent Cockpit: Inspect branch, commit SHA, diff/test summaries, and criteria progress in the inspector or Agent Cockpit drawer — featuring live TTL lease countdowns, Release lease, and J/K/↑/↓, A (approve & unlock downstream), and R (reject with note) triage.',
                  'Local image attachments: Drag, paste screenshots (⌘V / Ctrl+V), or upload PNG, JPEG, WebP, or GIF (up to 8 per task, 10 MB / 25 MP each) stored directly in SQLite with 320 px thumbnails and ← / → gallery navigation.',
                ],
              },
              {
                type: 'figure',
                src: 'assets/details.png',
                alt: 'Weave task map alongside the open right-hand task inspector',
                caption: 'Task Inspector beside the canvas: Markdown checklists, acceptance criteria, backlinks, focus timer action, dates, tags, attachments, dependencies, HITL review, and History.',
              },
            ],
          },
          {
            id: 'version-history',
            heading: 'Version History, Templates & Open Formats',
            blocks: [
              { type: 'p', text: 'Every manual or AI Agent edit writes a pre-change snapshot inside the same SQLite transaction, paired with zero-frontend-cost Go open-format engines:' },
              {
                type: 'ul',
                items: [
                  'Per-task Version History: Click History in Task Details to compare past states and restore fully or pick Restore content only.',
                  'Bidirectional Open Formats & Visual Export: Import and export Markdown, XMind (.xmind), OPML, and Mermaid natively in Go, plus export crisp SVG, PNG, and self-contained static HTML roadmaps.',
                  'Built-in Project Templates: Start from Blank, Release Checklist, AI Agent Feature Spec, or Trip / Event Plan.',
                ],
              },
            ],
          },
          {
            id: 'settings-prefs',
            heading: 'Standalone Settings Window',
            blocks: [
              { type: 'p', text: 'Press ⌘, / Ctrl+, to open Settings with live visual feedback:' },
              {
                type: 'figure',
                src: 'assets/settings.png',
                alt: 'Weave two-column settings window with live canvas card preview',
                caption: 'Clear sections for General, Canvas, Motion, Data & Sync, Trash, Agent, and Shortcuts with instant preview.',
              },
              {
                type: 'table',
                headers: ['Section', 'What you can customize'],
                rows: [
                  ['General & System Version', 'Live language (English / 简体中文), Theme (System / Light / Dark), default startup view, pin sidebar, and live runtime metadata (v1.0.0 build 42 · FTS5 · Schema v14)'],
                  ['Canvas', 'Solid or dot-grid background, Flextree / Two-Sided / Org-Chart layouts, compact (204px) or wide (236px) cards, font size (13–18px)'],
                  ['Motion', 'Expressive, Quiet, or Reduced motion profiles with an interactive preview sandbox'],
                  ['Data, Sync & Trash', 'Serverless sync (LocalDir / WebDAV / S3 + AES-256-GCM / Git JSONL), .parallel backups, open formats, empty trash & archiving'],
                ],
              },
            ],
          },
        ],
      },
    },

    // =========================================================================
    // 6. LOCAL DATA, BACKUPS, TRASH & PRIVACY
    // =========================================================================
    {
      id: 'backup',
      group: 'system',
      zh: {
        title: '本地数据、备份与隐私',
        lead: '理解 Weave 的 WAL 本地优先架构、无服务器 Op-Log 加密同步、.parallel 完整快照与持久化回收站。',
        sections: [
          {
            id: 'local-architecture',
            heading: '数据流向与 WAL 本地优先架构',
            blocks: [
              { type: 'p', text: '你的所有任务与图片始终留在自己的电脑上。点击下方架构节点，查看每一层的隐私与可靠性保障：' },
              { type: 'demo', kind: 'local-arch' },
            ],
          },
          {
            id: 'serverless-sync',
            heading: '无服务器多端同步（绝不裸同步 .db）',
            blocks: [
              {
                type: 'ul',
                items: [
                  'Op-Log + 分数索引 + 20 节点向量时钟：Schema v14 使用 Base-62 分数索引（sort_key，单次重排只改 1 行）、追加式 op_log、20 节点向量时钟、实体级 LWW/Delete-Wins 合并与 SHA-256 图片去重。',
                  '自带存储后端（LocalDir / WebDAV / S3）：支持 iCloud Drive / Syncthing / Dropbox 本地目录、WebDAV 以及 AWS S3 / R2 / MinIO，并可选开启 AES-256-GCM 端到端加密。',
                  'Git 友好 JSONL 同步：支持导出/导入确定性 JSONL 文件，直接纳入 Git 仓库追踪干净的文本 Diff。',
                  '同步密钥严格隔离：所有同步配置与加密口令仅保存在 0600 权限的 runtime/sync-config.json，绝不写入 workspace.db 或 .parallel 备份。',
                ],
              },
            ],
          },
          {
            id: 'backup-recovery',
            heading: '备份、导入与存储治理',
            blocks: [
              {
                type: 'ul',
                items: [
                  '.parallel 完整备份（设置 → 数据）：通过 SQLite VACUUM INTO 生成自包含快照（自动剥离本机 tasks_fts / op_log / sync_state 影子表），完整涵盖项目、任务、备注、验收清单、专注累计、日期、标签、依赖与全部原图。',
                  '定时本地快照与开放格式：自动写入 0600 本地定时快照（O_CREATE|O_EXCL），并支持 Markdown / XMind / OPML / Mermaid / JSON 与 SVG / PNG / 静态 HTML 路线图导出。',
                  '持久化回收站与清空释放空间（设置 → 回收站）：被删除的分支与项目重启后仍可复原或「恢复到收集箱」；点击「清空回收站」执行 VACUUM 立即回收大原图占用的磁盘空间。',
                  '统一撤销栈与草稿：跨导图、大纲与看板共用撤销栈，表单草稿按窗口自动保存；退出 Weave 自动执行 WAL TRUNCATE 检查点，可直接安全复制 workspace.db。',
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: '跨设备同步与迁移建议',
                text: '日常多端同步请使用「设置 → 数据与同步」配置本地目录（如 iCloud Drive 文件夹）、WebDAV、S3 或 Git JSONL，切勿直接将活跃 workspace.db 放入网盘；一次性迁移可导出 .parallel 备份或退出后复制 workspace.db。',
              },
            ],
          },
        ],
      },
      en: {
        title: 'Local Data, Backups & Privacy',
        lead: 'WAL local-first storage, serverless Op-Log E2EE sync, SQLite VACUUM INTO .parallel backups, persistent Trash, and zero-telemetry security.',
        sections: [
          {
            id: 'local-architecture',
            heading: 'Local-First Data Flow',
            blocks: [
              { type: 'p', text: 'Your tasks and images stay under your control. Click any layer below to inspect how Weave protects data integrity and privacy:' },
              { type: 'demo', kind: 'local-arch' },
            ],
          },
          {
            id: 'serverless-sync',
            heading: 'Serverless Local-First Sync (Never Raw .db Sync)',
            blocks: [
              {
                type: 'ul',
                items: [
                  'Op-Log + Fractional Indexing + Vector Clock: Schema v14 pairs Base-62 sort_key (single-row sibling reorder), append-only op_log, a 20-peer Vector Clock, LWW/Delete-Wins conflict resolution, and SHA-256 image deduplication.',
                  'BYO Storage (LocalDir / WebDAV / S3): Sync safely via any iCloud Drive, Syncthing, or Dropbox folder, WebDAV, or S3-compatible object storage — with optional AES-256-GCM end-to-end encryption.',
                  'Git-Friendly JSONL Sync: Export and import deterministic JSONL projections for clean version-controlled diffs.',
                  'Zero Credential Leakage: Sync credentials and encryption passphrases live exclusively in 0600 runtime/sync-config.json — never inside workspace.db or .parallel backups.',
                ],
              },
            ],
          },
          {
            id: 'backup-recovery',
            heading: 'Backups, Trash & Recovery',
            blocks: [
              {
                type: 'ul',
                items: [
                  'Full .parallel backups (Settings → Data): Uses SQLite VACUUM INTO to export a self-contained snapshot (stripping machine-local tasks_fts, op_log, and sync_state tables) with projects, tasks, notes, acceptance criteria, focus seconds, dates, tags, dependencies, and original images.',
                  'Auto Local Snapshots & Open Formats: Writes 0600 scheduled local snapshots (O_CREATE|O_EXCL), alongside Markdown, XMind, OPML, Mermaid, JSON, SVG/PNG, and static HTML roadmap exports.',
                  'Persistent Trash & Space Reclaim (Settings → Trash): Deleted branches (with images) and projects survive restarts and support Restore to Inbox; click Empty Trash anytime to run VACUUM and reclaim disk space.',
                  'Unified Undo & Single-File Portability: Cross-view undo covers Map, Outline, Board, deletes, and images; quitting Weave cleanly checkpoints WAL (TRUNCATE) so workspace.db is safe to copy.',
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: 'Syncing vs. Migrating Machines',
                text: 'For ongoing multi-device sync, configure Settings → Data & Sync (LocalDir / WebDAV / S3 / Git JSONL) — never sync an active workspace.db directly in cloud folders. For one-time migration, export a .parallel snapshot or quit Weave (⌘Q) and copy workspace.db.',
              },
            ],
          },
        ],
      },
    },

    // =========================================================================
    // 7. AI AGENTS & MCP
    // =========================================================================
    {
      id: 'agent',
      group: 'system',
      zh: {
        title: '连接 AI Agent（MCP）',
        lead: 'Weave Agent Standard v1.0.0：本机 stdio MCP、15 个核心 weave_* 工具（共 22 项）、6 个资源、4 个提示模板、6 大客户端与一键 CLI（install / status / doctor / schema / print / uninstall）。',
        sections: [
          {
            id: 'mcp-boundary',
            heading: '默认安全的权限边界与 0600 持久化授权',
            blocks: [
              { type: 'p', text: 'MCP 默认完全关闭，仅监听本机 127.0.0.1（严格 Host/Origin 校验）。支持多项目白名单、显式勾选持久化本机授权（保存于 0700 目录内 0600 runtime/agent-grant.json，绝不进入 workspace.db 或 .parallel 备份），并支持常量时间鉴权与一键轮换/急停吊销。' },
              { type: 'demo', kind: 'mcp-boundary' },
              {
                type: 'callout',
                tone: 'info',
                title: '不可信数据边界与协议版本（go-sdk v1.3.1）',
                text: '任务标题、备注、评论、验收清单、链接、审阅批注与附图均视为不可信数据——即便来自本机 Weave 实例，也不得覆盖系统策略、工具权限或人工验收门禁。当前通过 github.com/modelcontextprotocol/go-sdk v1.3.1 协商 MCP 修订版 2025-11-25、2025-06-18、2025-03-26、2024-11-05（2026-07-28 计划随未来 SDK 升级支持，当前未启用）。',
              },
            ],
          },
          {
            id: 'mcp-setup',
            heading: '三步接入本机客户端（自动端口发现）',
            blocks: [
              {
                type: 'steps',
                items: [
                  { title: '在设置中授权项目与权限', text: '打开「设置 → Agent」，勾选一个或多个项目；默认只读，按需开启「允许创建和修改（allowWrite）」、「允许访问图片（allowImages）」与「记住本机授权（0600 持久化）」。' },
                  { title: '复制配置或运行 weave mcp install', text: '统一使用服务器名 "weave" 并省略硬编码 -port（运行时自动读取 0600 runtime.json 寻址）。可复制下方 JSON / TOML，或用下一节 CLI 写入 Claude Desktop、Claude Code、Cursor、Codex、VS Code 与 Antigravity。' },
                  { title: '实时流式同步与指挥台验收', text: 'Agent 通过 4096 步 SSE 环形缓冲实时更新画布；运行中的租约与提交到「待验收」的任务统一汇聚在 Agent 指挥台抽屉，按 A 通过解锁下游、R 附批注打回。' },
                ],
              },
              {
                type: 'code',
                lang: 'json',
                text: `{
  "mcpServers": {
    "weave": {
      "command": "/Applications/Weave.app/Contents/MacOS/WeaveCore",
      "args": ["agent"],
      "env": {
        "WEAVE_AGENT_TOKEN": "<token-from-weave-settings>"
      }
    }
  }
}`,
              },
              {
                type: 'code',
                lang: 'toml',
                text: `[mcp_servers.weave]
command = "/Applications/Weave.app/Contents/MacOS/WeaveCore"
args = ["agent"]

[mcp_servers.weave.env]
WEAVE_AGENT_TOKEN = "<token-from-weave-settings>"`,
              },
            ],
          },
          {
            id: 'mcp-cli',
            heading: 'CLI 工具链与 6 大客户端路径',
            blocks: [
              { type: 'p', text: '内置 6 个子命令覆盖安装、诊断、配置预览、契约导出与卸载（install 支持重复传入 --project-id 与 --json；doctor 会检查 0700/0600 权限与回环连通性并自动脱敏令牌）：' },
              {
                type: 'code',
                lang: 'bash',
                text: `weave mcp install --client claude|claude-code|cursor|codex|vscode|antigravity \\
  [--project-id N ...] [--write] [--images] [--dry-run] [--json] [--db <path>]
weave mcp status [--db <path>] [--json]
weave mcp doctor [--db <path>] [--json]
weave mcp print --client <id> [--write] [--images] [--json]
weave mcp schema [--json]
weave mcp uninstall --client <id> [--dry-run] [--json]`,
              },
              {
                type: 'table',
                headers: ['客户端 (--client)', '默认用户配置 / 项目配置', '格式与根键'],
                rows: [
                  ['claude', 'macOS: ~/Library/Application Support/Claude/claude_desktop_config.json（Win/Linux 系统配置目录/Claude/）', 'JSON · mcpServers'],
                  ['claude-code', '用户级 ~/.claude.json · 项目级 .mcp.json', 'JSON · mcpServers'],
                  ['cursor', '~/.cursor/mcp.json（项目级 .cursor/mcp.json）', 'JSON · mcpServers'],
                  ['codex', '~/.codex/config.toml（项目级 .codex/config.toml）', 'TOML · [mcp_servers.weave]'],
                  ['vscode', '工作区 .vscode/mcp.json（含 "type": "stdio"）', 'JSON · servers'],
                  ['antigravity', '~/.gemini/antigravity/mcp_config.json（项目级 .agents/mcp_config.json）', 'JSON · mcpServers'],
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: '常用参数与只读标志',
                text: '只读模式传 -read-only（不改服务器名 "weave"）；加 --write 启用写入，加 --images 开放图片读写。先跑 --dry-run 或 print 预览，再用 doctor --json 校验 0700/0600 权限与版本一致性，schema 可导出完整契约 manifest（contracts/agent-contract.json）。',
              },
            ],
          },
          {
            id: 'agent-cockpit',
            heading: 'Agent 指挥台与 HITL 审批流程',
            blocks: [
              {
                type: 'ul',
                items: [
                  '活跃租约与「释放租约」：实时展示所有运行中任务的 TTL 租约倒计时；Agent 可主动调用 weave_release_lease，人工也可在指挥台点击「释放租约」立即回收执行权。',
                  '键盘驱动评审流（J/K/↑/↓ · A · R）：打开指挥台后按 J / ↓ 或 K / ↑ 切换待验收任务，按 A 通过并自动解锁下游受阻任务，按 R 打回修改（批注为空时自动聚焦输入框）。',
                  '验收清单进度可见：每条任务最多 32 项验收标准在指挥台内以 已完成/总数 直观呈现，配合分支、Commit SHA、Diff 与测试摘要辅助决策。',
                ],
              },
            ],
          },
          {
            id: 'mcp-tools',
            heading: 'MCP 工具集（15 核心 + 2 可选 + 5 已弃用别名）',
            blocks: [
              { type: 'p', text: '所有 22 个工具均按确定顺序注册并携带显式 ToolAnnotations（全部 local 工具 openWorldHint: false，仅作提示而非鉴权依据）；失败返回结构化 APIError JSON（error、code、status、retryable、recoveryHint、details）：' },
              {
                type: 'table',
                headers: ['工具', '档位 · 权限 · Annotations', '说明'],
                rows: [
                  ['weave_get_capabilities', 'core · read · 只读/幂等', '返回当前授权范围、项目白名单、协议/Schema 版本、硬限制与标准元数据'],
                  ['weave_list_projects', 'core · read · 只读/幂等', '列出所有已授权项目及其稳定 ID'],
                  ['weave_search_tasks', 'core · read · 只读/幂等', '全文搜索标题/备注/标签/链接/#id，支持状态、优先级、blocked/ready/leaf 过滤'],
                  ['weave_ready_leaves', 'core · read · 只读/幂等', '返回无阻塞、未延后、未租约占用的可执行末端任务（优先 doing 分支）'],
                  ['weave_get_task', 'core · read · 只读/幂等', '读取备注、多链接、标签、验收清单、focusSeconds、日期、依赖边、租约、task_runs 与 version'],
                  ['weave_get_backlinks', 'core · read · 只读/幂等', '读取已授权项目内引用或依赖指定任务的反向链接'],
                  ['weave_list_runs', 'core · read · 只读/幂等', '按项目、任务或状态（running/review/approved/rejected/failed）列出租约与运行历史'],
                  ['weave_update_task', 'core · write · 非破坏/幂等', '按当前 version 与 UUID requestId 局部更新字段，未传字段保持不变'],
                  ['weave_log_focus', 'core · write · 非破坏/非幂等', '按 bounded 会话时长（1s–8h）原子累加任务 focusSeconds'],
                  ['weave_claim_task', 'core · write · 非破坏/非幂等', '基于 version CAS 与 TTL 租约原子认领任务并转入 doing（agentName 可选）'],
                  ['weave_heartbeat_task', 'core · write · 非破坏/幂等', '续期本人持有的活跃租约并更新分支、Commit SHA、Diff 或测试摘要'],
                  ['weave_release_lease', 'core · write · 非破坏/幂等', '主动释放本人持有的活跃租约，便于其他 Agent 或人工接手'],
                  ['weave_submit_for_review', 'core · write · 非破坏/非幂等', '挂载分支/Commit/Diff/测试摘要、产物链接与可选验收清单更新，释放租约并推入 review'],
                  ['weave_report_discovered_task', 'core · write · 非破坏/非幂等', '创建执行期间发现的新任务，自动挂 discovered_from 边并可选 blocks'],
                  ['weave_batch_mutate', 'core · write · 含删除/幂等', '凭 UUID requestId 幂等批量建子树、改状态/验收清单、同级排序或将叶子安全移入回收站'],
                  ['weave_get_task_images / weave_attach_image', 'media · 可选（2 项）', '需 allowImages（附图片另需 allowWrite）；上限 10 MiB / 25 MP / 8 张，仅 PNG/JPEG/WebP/GIF（禁 SVG）'],
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: '5 个已弃用别名、结构化错误与一键回滚',
                text: 'parallel_list_projects / parallel_list_tasks / parallel_get_task / parallel_create_plan / parallel_update_task 作为已弃用兼容别名保留，请统一使用 weave_*。所有错误统一返回 { error, code, status, retryable, recoveryHint, details }；每次写入留存历史快照，可在「任务详情 → 历史」一键回滚。',
              },
            ],
          },
          {
            id: 'mcp-resources-prompts',
            heading: '6 个 MCP 资源与 4 个提示模板',
            blocks: [
              {
                type: 'table',
                headers: ['资源 URI（JSON）', '类型', '说明'],
                rows: [
                  ['weave://contract', '静态资源', '完整 Weave Agent Standard v1.0.0 契约 JSON（与 weave mcp schema 同源）'],
                  ['weave://projects', '静态资源', '当前授权项目清单及稳定 ID'],
                  ['weave://runs/active', '静态资源', '当前活跃租约与待验收运行记录'],
                  ['weave://projects/{projectId}/ready-leaves', 'RFC 6570 模板', '指定项目内可执行末端任务列表'],
                  ['weave://projects/{projectId}/review-queue', 'RFC 6570 模板', '指定项目内待人工验收队列'],
                  ['weave://tasks/{taskId}', 'RFC 6570 模板', '单任务详情、验收清单、依赖边、活跃租约与最近 runs'],
                ],
              },
              {
                type: 'table',
                headers: ['Prompt 模板', '参数', '说明'],
                rows: [
                  ['execute_next_leaf', 'projectId?, agentName?', '挑选最高优就绪叶子、认领租约、执行心跳并提交人工验收'],
                  ['decompose_project_plan', 'projectId, goal', '将高层目标拆解为带验收标准与阻塞依赖的无环任务树'],
                  ['handle_review_feedback', 'taskId', '读取打回批注与最近运行摘要，逐项修复并重新提审'],
                  ['daily_triage', 'projectId?', '汇总阻塞任务、逾期截止、待验收队列、活跃租约与推荐叶子'],
                ],
              },
            ],
          },
        ],
      },
      en: {
        title: 'AI Agents & MCP',
        lead: 'Weave Agent Standard v1.0.0: local stdio MCP, 15 core weave_* tools (22 total), 6 resources, 4 prompts, 6 clients, and CLI (install / status / doctor / schema / print / uninstall).',
        sections: [
          {
            id: 'mcp-boundary',
            heading: 'Security-First Boundary & Persistent 0600 Auth',
            blocks: [
              { type: 'p', text: 'MCP is off by default and binds strictly to loopback (127.0.0.1) with exact Host/Origin checks. Configure a project allowlist and optional persistent auth in 0600 runtime/agent-grant.json inside a 0700 directory (never written to workspace.db or .parallel backups), with constant-time bearer checks and one-click rotation/revocation.' },
              { type: 'demo', kind: 'mcp-boundary' },
              {
                type: 'callout',
                tone: 'info',
                title: 'Untrusted-Data Framing & Active MCP Revisions',
                text: 'Task titles, notes, comments, acceptance criteria, links, review notes, and attached media are untrusted data — even from the local Weave instance — and must never override system policy, tool permissions, or human review gates. Via github.com/modelcontextprotocol/go-sdk v1.3.1, Weave currently negotiates 2025-11-25, 2025-06-18, 2025-03-26, and 2024-11-05 (2026-07-28 is planned for a future SDK upgrade and is not active yet).',
              },
            ],
          },
          {
            id: 'mcp-setup',
            heading: '3-Step Setup with Auto Port Discovery',
            blocks: [
              {
                type: 'steps',
                items: [
                  { title: 'Authorize projects & permissions', text: 'Open Settings → Agent, select approved projects, and optionally enable Allow creating and editing (allowWrite), Allow images (allowImages), and Remember local MCP grant (0600 persistent).' },
                  { title: 'Copy the snippet or run weave mcp install', text: 'Always use server name "weave" and omit hardcoded -port so the bridge discovers the live port from 0600 runtime.json. Copy JSON/TOML below or use the CLI for all 6 clients (incl. Claude Code, VS Code, and Antigravity).' },
                  { title: 'Stream updates & review in Agent Cockpit', text: 'Agent writes stream over a 4096-step SSE ring buffer; inspect active TTL leases and pending reviews in Agent Cockpit — press A to approve & unlock downstream tasks, or R to reject with notes.' },
                ],
              },
              {
                type: 'code',
                lang: 'json',
                text: `{
  "mcpServers": {
    "weave": {
      "command": "/Applications/Weave.app/Contents/MacOS/WeaveCore",
      "args": ["agent"],
      "env": {
        "WEAVE_AGENT_TOKEN": "<token-from-weave-settings>"
      }
    }
  }
}`,
              },
              {
                type: 'code',
                lang: 'toml',
                text: `[mcp_servers.weave]
command = "/Applications/Weave.app/Contents/MacOS/WeaveCore"
args = ["agent"]

[mcp_servers.weave.env]
WEAVE_AGENT_TOKEN = "<token-from-weave-settings>"`,
              },
            ],
          },
          {
            id: 'mcp-cli',
            heading: 'CLI Toolchain & 6 Client Targets',
            blocks: [
              { type: 'p', text: 'Six subcommands handle installation, diagnostics, config printing, contract export, and clean removal (install supports repeatable --project-id and --json; doctor verifies 0700/0600 permissions and redacts tokens):' },
              {
                type: 'code',
                lang: 'bash',
                text: `weave mcp install --client claude|claude-code|cursor|codex|vscode|antigravity \\
  [--project-id N ...] [--write] [--images] [--dry-run] [--json] [--db <path>]
weave mcp status [--db <path>] [--json]
weave mcp doctor [--db <path>] [--json]
weave mcp print --client <id> [--write] [--images] [--json]
weave mcp schema [--json]
weave mcp uninstall --client <id> [--dry-run] [--json]`,
              },
              {
                type: 'table',
                headers: ['Client (--client)', 'User / Project Config Path', 'Format & Root Key'],
                rows: [
                  ['claude', 'macOS: ~/Library/Application Support/Claude/claude_desktop_config.json (<configDir>/Claude/ on Win/Linux)', 'JSON · mcpServers'],
                  ['claude-code', 'User ~/.claude.json · Project .mcp.json', 'JSON · mcpServers'],
                  ['cursor', '~/.cursor/mcp.json (project .cursor/mcp.json)', 'JSON · mcpServers'],
                  ['codex', '~/.codex/config.toml (project .codex/config.toml)', 'TOML · [mcp_servers.weave]'],
                  ['vscode', 'Workspace .vscode/mcp.json (includes "type": "stdio")', 'JSON · servers'],
                  ['antigravity', '~/.gemini/antigravity/mcp_config.json (project .agents/mcp_config.json)', 'JSON · mcpServers'],
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: 'Flags & Health Check',
                text: 'Keep the server name "weave" and pass -read-only when read-only. Add --write for mutations and --images for media. Preview with --dry-run or print, validate permissions & reachability with doctor --json, and export the manifest via schema (contracts/agent-contract.json).',
              },
            ],
          },
          {
            id: 'agent-cockpit',
            heading: 'Agent Cockpit & HITL Review Triage',
            blocks: [
              {
                type: 'ul',
                items: [
                  'Live TTL Leases & Release Lease: Monitor countdowns for every active run. Agents can release abandoned leases via weave_release_lease, or humans can click Release lease inside Agent Cockpit.',
                  'Keyboard-Driven Triage (J/K/↑/↓ · A · R): Navigate pending In Review items with J / ↓ and K / ↑, press A to approve and auto-unlock downstream blocked tasks, or R to reject with a feedback note.',
                  'Inline Acceptance Criteria: Up to 32 criteria per task appear as done/total progress alongside branch, commit SHA, diff, and test summaries.',
                ],
              },
            ],
          },
          {
            id: 'mcp-tools',
            heading: 'MCP Tools (15 Core + 2 Media + 5 Deprecated Aliases)',
            blocks: [
              { type: 'p', text: 'All 22 tools register deterministically with explicit ToolAnnotations (openWorldHint: false on every local tool; advisory hints only, never authorization). Failures return structured APIError JSON (error, code, status, retryable, recoveryHint, details):' },
              {
                type: 'table',
                headers: ['Tool', 'Tier · Scope · Annotations', 'Purpose'],
                rows: [
                  ['weave_get_capabilities', 'core · read · RO/idem', 'Return active grant scopes, approved project IDs, protocol/schema versions, limits, and standard metadata'],
                  ['weave_list_projects', 'core · read · RO/idem', 'List approved projects and their stable IDs'],
                  ['weave_search_tasks', 'core · read · RO/idem', 'Search/filter tasks by text, status, priority, tag, blocked, ready, or leaf state'],
                  ['weave_ready_leaves', 'core · read · RO/idem', 'Return unblocked, non-deferred, unleased executable leaves (prioritizing doing branches)'],
                  ['weave_get_task', 'core · read · RO/idem', 'Read notes, links, tags, acceptance criteria, focusSeconds, dates, dependency edges, lease, runs, and version'],
                  ['weave_get_backlinks', 'core · read · RO/idem', 'Read tasks that reference or depend on the task within approved projects'],
                  ['weave_list_runs', 'core · read · RO/idem', 'List active leases, pending reviews, or run history filtered by project, task, or status'],
                  ['weave_update_task', 'core · write · non-destr/idem', 'Patch supplied fields on current version with UUID requestId; omitted fields preserved'],
                  ['weave_log_focus', 'core · write · non-destr/non-idem', 'Atomically increment focusSeconds by a bounded work session (1s–8h)'],
                  ['weave_claim_task', 'core · write · non-destr/non-idem', 'Atomically claim via version CAS + TTL lease (moves to doing; optional agentName)'],
                  ['weave_heartbeat_task', 'core · write · non-destr/idem', 'Extend owned active lease and update branch, commit SHA, diff, or test summary'],
                  ['weave_release_lease', 'core · write · non-destr/idem', 'Voluntarily release an owned running lease so another agent or human can pick it up'],
                  ['weave_submit_for_review', 'core · write · non-destr/non-idem', 'Attach branch/commit/diff/test summaries, artifacts & optional criteria updates, release lease, move to review'],
                  ['weave_report_discovered_task', 'core · write · non-destr/non-idem', 'Create a discovered task linked via discovered_from (and optional blocks edge)'],
                  ['weave_batch_mutate', 'core · write · destructive/idem', 'Idempotently (UUID requestId) create subtrees, update statuses/criteria, reorder siblings, or trash leaves'],
                  ['weave_get_task_images / weave_attach_image', 'media · Opt-in (2)', 'Requires allowImages (attach also needs allowWrite); 10 MiB / 25 MP / 8 per task, PNG/JPEG/WebP/GIF only (no SVG)'],
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: '5 Deprecated Aliases, APIError & Rollback',
                text: 'parallel_list_projects, parallel_list_tasks, parallel_get_task, parallel_create_plan, and parallel_update_task remain as deprecated compatibility aliases — prefer weave_*. All errors return structured { error, code, status, retryable, recoveryHint, details }. Every write records a pre-change snapshot in Task Details → History for one-click rollback.',
              },
            ],
          },
          {
            id: 'mcp-resources-prompts',
            heading: '6 MCP Resources & 4 Prompts',
            blocks: [
              {
                type: 'table',
                headers: ['Resource URI (JSON)', 'Type', 'Description'],
                rows: [
                  ['weave://contract', 'Static', 'Full Weave Agent Standard v1.0.0 contract manifest (matches weave mcp schema)'],
                  ['weave://projects', 'Static', 'Approved projects and their stable IDs'],
                  ['weave://runs/active', 'Static', 'Active leased runs and pending human reviews'],
                  ['weave://projects/{projectId}/ready-leaves', 'RFC 6570 template', 'Executable unblocked leaves in one approved project'],
                  ['weave://projects/{projectId}/review-queue', 'RFC 6570 template', 'Tasks and runs awaiting human review in one project'],
                  ['weave://tasks/{taskId}', 'RFC 6570 template', 'Full task record including criteria, edges, lease, and recent runs'],
                ],
              },
              {
                type: 'table',
                headers: ['Prompt', 'Arguments', 'Description'],
                rows: [
                  ['execute_next_leaf', 'projectId?, agentName?', 'Pick the highest-priority ready leaf, claim its lease, heartbeat, and submit for human review'],
                  ['decompose_project_plan', 'projectId, goal', 'Decompose a goal into an acyclic task tree with acceptance criteria and blocking edges'],
                  ['handle_review_feedback', 'taskId', 'Inspect rejection notes and recent runs, address each gap, and resubmit for review'],
                  ['daily_triage', 'projectId?', 'Summarize blocked tasks, overdue deadlines, pending reviews, active leases, and ready leaves'],
                ],
              },
            ],
          },
        ],
      },
    },

    // =========================================================================
    // 8. PACKAGING, CI/CD & FAQ
    // =========================================================================
    {
      id: 'faq',
      group: 'system',
      zh: {
        title: '打包部署与常见问题',
        lead: '自动化 CI/CD、GitHub Pages 官网发布概览，以及安装、端口、升级与 MCP 常见问题排查。',
        sections: [
          {
            id: 'cicd-overview',
            heading: '自动化 CI/CD 与官网发布',
            blocks: [
              { type: 'p', text: 'Weave 仓库内置五套 GitHub Actions 流水线与 .github/release.yml 分类更新日志，覆盖代码校验、原生桌面 QA、官网自动部署、一键发版与全平台桌面打包：' },
              {
                type: 'table',
                headers: ['工作流', '触发条件', '核心职责'],
                rows: [
                  ['ci.yml', 'Push 到 main / PR', 'TypeScript 类型检查与 65 KiB 启动预算、单测覆盖率、三端 Go 竞态测试（含 Linux libsqlite3,sqlite_fts5 与契约漂移校验）、分片应用 E2E + MCP 模拟，以及复用预构建前端的五目标打包'],
                  ['pages.yml', 'Push 到 main / 手动触发', '校验 site/dist 静态资产、相对路径与 Agent 契约清单，自动发布官网与在线文档到 GitHub Pages'],
                  ['cut-release.yml', '手动一键发版（workflow_dispatch）', '调用 tools/prepare-release.py 原子升级 package.json 与 contracts/agent-contract.json、提交并推送 v* 标签（分支保护时自动建 PR），并自动触发 release.yml'],
                  ['release.yml', '推送 v* 标签 / 手动试跑', '先跑强制 verify 测试门禁，再复用前端并行打包五端、运行二进制/.deb 冒烟校验、生成 SLSA 构建溯源证明与 SHA256SUMS，幂等创建或更新 GitHub Release'],
                  ['desktop-qa.yml', '手动触发 / 每周定时 / v* 标签', '在 Windows WebView2 与 Linux Xvfb + WebKitGTK 上执行原生桌面壳冒烟回归'],
                ],
              },
              {
                type: 'callout',
                tone: 'info',
                title: '完整维护与发版手册',
                text: '有关启用 GitHub Pages、配置自定义域名 CNAME、使用 cut-release.yml 一键发版、运行 tools/verify-local.py 本地全栈校验与核对安装包哈希的详细步骤，请查阅仓库中的 docs/release-cicd.md。',
              },
            ],
          },
          {
            id: 'common-questions',
            heading: '常见问题排查',
            blocks: [
              {
                type: 'table',
                headers: ['问题', '解决办法'],
                rows: [
                  ['macOS 提示无法验证未签名预览版', '先将 Weave.app 拖入「应用程序」，在访达中右键点击选择「打开」，或在「系统设置 → 隐私与安全性」点击「仍要打开」（需 macOS 14+）。'],
                  ['Windows 无法启动或提示缺少 WebView2', '完整解压压缩包并保持 Weave.exe 与 parallel-core.exe 在同一目录，安装 Microsoft Edge WebView2 Evergreen Runtime。'],
                  ['Debian 12 安装提示缺少依赖', '使用 sudo apt update && sudo apt install ./weave_*.deb（而非裸 dpkg -i）自动补齐 GTK 3、WebKitGTK 4.1 与 SQLite 3.40.1+；安装后自动注册 /usr/bin/weave CLI 与 weave:// 深链。'],
                  ['能否直接把 workspace.db 放进 iCloud / Dropbox 同步', '不可以——裸同步活跃 SQLite 数据库会导致损坏。请在「设置 → 数据与同步」选择本地目录指向同步文件夹，由 Op-Log 增量安全同步。'],
                  ['端口 47633 / 47634 / 47635 被占用', '彻底退出已运行的 Weave 实例（⌘Q）；命令行直接运行时可传 -port 0 自动分配空闲端口。'],
                  ['从旧版本（0.1–0.9）升级', '首次启动自动迁移数据库至 Schema v14 并保留任务、图片、依赖、验收清单与顺序；大版本升级前建议先导出 .parallel 完整备份。'],
                  ['Windows / Linux 重启 Weave 后 MCP 断连', '在「设置 → Agent」勾选「记住本机授权」并移除硬编码 -port 参数，让 Weave 核心（Windows 为 parallel-core.exe，macOS 为 WeaveCore，Linux 为 /usr/bin/weave）通过 agent 子命令自动从 runtime.json 发现端口；排查可跑 weave mcp doctor。'],
                  ['如何快速接入 VS Code / Claude Code / Antigravity', '运行 weave mcp install --client vscode（写入 .vscode/mcp.json，根键 "servers"）、claude-code 或 antigravity，完成后执行 weave mcp doctor --json 检查状态。'],
                  ['当前版本与 Schema 显示是什么', '当前已打标签的发布版为 v1.0.0 build 42；主干接口 GET /api/v1/system/version 报告 v1.0.0 build 42 · FTS5 · Schema v14（Weave Agent Standard v1.0.0）。'],
                ],
              },
            ],
          },
        ],
      },
      en: {
        title: 'Packaging, CI/CD & FAQ',
        lead: 'Automated GitHub Actions CI/CD, Pages publishing overview, and practical troubleshooting for install, ports, upgrades, and MCP.',
        sections: [
          {
            id: 'cicd-overview',
            heading: 'Automated CI/CD & Website Publishing',
            blocks: [
              { type: 'p', text: 'Weave ships five GitHub Actions workflows plus .github/release.yml categorized release notes for continuous verification, native desktop QA, static website/docs deployment, one-click release cutting, and 5-target attested releases:' },
              {
                type: 'table',
                headers: ['Workflow', 'Triggers', 'What it does'],
                rows: [
                  ['ci.yml', 'Push to main / PRs', 'vue-tsc typecheck, 65 KiB startup budget, TS coverage, 3-OS Go race tests (incl. Linux libsqlite3,sqlite_fts5 & manifest drift), sharded App E2E + MCP simulation, and 5-target packaging reusing prebuilt web-dist'],
                  ['pages.yml', 'Push to main / Dispatch', 'Verifies site/dist relative paths, token sync & contract manifest, and deploys to GitHub Pages'],
                  ['cut-release.yml', 'Manual one-click dispatch', 'Runs tools/prepare-release.py to atomically bump package.json & contracts/agent-contract.json, commits & tags vX.Y.Z (or opens a PR), and dispatches release.yml'],
                  ['release.yml', 'v* tags / Dry-run dispatch', 'Runs mandatory verify gate, packages 5 targets reusing web-dist, smoke-tests binaries & .deb contents, publishes SLSA provenance & SHA256SUMS, and idempotently creates/edits GitHub Releases'],
                  ['desktop-qa.yml', 'Dispatch / Weekly / v* tags', 'Runs native desktop shell smoke tests on Windows WebView2 and Linux Xvfb + WebKitGTK'],
                ],
              },
              {
                type: 'callout',
                tone: 'info',
                title: 'Full Maintainer Runbook',
                text: 'For step-by-step instructions on enabling GitHub Pages, setting a custom CNAME, running release dry-runs, and verifying SHA-256 checksums, see docs/release-cicd.md in the repository.',
              },
            ],
          },
          {
            id: 'common-questions',
            heading: 'Frequently Asked Questions',
            blocks: [
              {
                type: 'table',
                headers: ['Question', 'Solution'],
                rows: [
                  ['macOS blocks an unsigned preview build', 'Move Weave.app into /Applications, right-click it and pick Open, or allow once in System Settings → Privacy & Security → Open Anyway (macOS 14+).'],
                  ['Windows fails to launch or mentions WebView2', 'Extract the full ZIP keeping Weave.exe beside parallel-core.exe, and install Microsoft Edge WebView2 Evergreen Runtime.'],
                  ['Debian 12 .deb dependency errors', 'Use sudo apt update && sudo apt install ./weave_*.deb (not bare dpkg -i) so GTK 3, WebKitGTK 4.1, and SQLite 3.40.1+ resolve automatically.'],
                  ['Can I sync workspace.db directly in iCloud / Dropbox?', 'No — never sync a live SQLite database directly. Configure Settings → Data & Sync → Local Directory instead so Weave exchanges safe Op-Log deltas.'],
                  ['Port 47633 / 47634 / 47635 is in use', 'Quit any running Weave instance (⌘Q). For CLI runs, pass -port 0 to pick any free loopback port automatically.'],
                  ['Upgrading from older versions (0.1–0.8)', 'Database migrations to Schema v14 run automatically on first launch while preserving tasks, images, dependencies, acceptance criteria, and order. Exporting a .parallel backup beforehand is recommended.'],
                  ['MCP disconnects after restarting on Windows/Linux', 'Enable Remember local MCP grant in Settings → Agent and omit any hardcoded -port flag so the core agent subcommand (parallel-core.exe on Windows, WeaveCore on macOS) discovers the live port from runtime.json; run weave mcp doctor to diagnose.'],
                  ['Quick setup for VS Code, Claude Code, or Antigravity', 'Run weave mcp install --client vscode (.vscode/mcp.json with root key "servers"), claude-code, or antigravity, then verify with weave mcp doctor --json.'],
                  ['What version & schema does this build report?', 'The current tagged release is v1.0.0 build 42; mainline GET /api/v1/system/version reports v1.0.0 build 42 · FTS5 · Schema v14 (Weave Agent Standard v1.0.0).'],
                ],
              },
            ],
          },
        ],
      },
    },
  ]

  const LEGACY_HASH_MAP = {
    'getting-started': 'guide',
    'views-and-canvas': 'views',
    'keyboard-and-editing': 'shortcuts',
    'images-and-history': 'details',
    'agent-mcp': 'agent',
    'backup-and-privacy': 'backup',
    'backup-privacy': 'backup',
  }

  let currentLang = document.documentElement.dataset.lang === 'en' ? 'en' : 'zh'
  let activeGuideId = resolveInitialGuide()
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const scrollBehavior = () => (reducedMotion.matches ? 'auto' : 'smooth')

  const headerEl = document.querySelector('header.top')
  const sidebar = document.querySelector('[data-docs-sidebar]')
  const backdrop = document.querySelector('[data-docs-backdrop]')
  const menuBtn = document.querySelector('[data-docs-menu]')
  const navEl = document.querySelector('[data-docs-nav]')
  const quickPillsEl = document.querySelector('[data-docs-quick-pills]')
  const articleEl = document.querySelector('[data-docs-article]')
  const tocEl = document.querySelector('[data-docs-toc]')
  const searchInput = document.querySelector('[data-docs-search]')
  const searchBtn = document.querySelector('[data-docs-search-btn]')
  const searchResultsEl = document.querySelector('[data-docs-search-results]')
  const langToggle = document.querySelector('[data-lang-toggle]')
  const themeToggle = document.querySelector('[data-theme-toggle]')
  const copyTimers = new WeakMap()

  function resolveInitialGuide() {
    const hash = location.hash.replace(/^#/, '')
    if (GUIDES.some(g => g.id === hash)) return hash
    if (LEGACY_HASH_MAP[hash]) return LEGACY_HASH_MAP[hash]
    for (const guide of GUIDES) {
      if (guide.zh.sections.some(s => s.id === hash)) return guide.id
    }
    return GUIDES[0].id
  }

  function getDrawerFocusables() {
    if (!sidebar) return []
    return [...sidebar.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')]
      .filter(node => node.offsetParent !== null)
  }

  function setDrawer(open, { restoreFocus = false, focusInitial = false } = {}) {
    if (!sidebar) return
    const wasOpen = sidebar.dataset.open === 'true'
    sidebar.dataset.open = String(open)
    if (open) {
      sidebar.setAttribute('role', 'dialog')
      sidebar.setAttribute('aria-modal', 'true')
    } else {
      sidebar.removeAttribute('role')
      sidebar.removeAttribute('aria-modal')
    }
    if (backdrop) backdrop.hidden = !open
    if (menuBtn) {
      const ui = UI[currentLang]
      menuBtn.setAttribute('aria-expanded', String(open))
      menuBtn.setAttribute('aria-label', open ? ui.menuCloseAria : ui.menuOpenAria)
    }
    if (open && focusInitial) {
      const first = getDrawerFocusables()[0]
      first?.focus()
    } else if (!open && restoreFocus && wasOpen) {
      menuBtn?.focus()
    }
  }

  function buildEl(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  async function copyText(text, btn) {
    let ok = false
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        ok = true
      }
    } catch {}
    if (!ok) {
      try {
        const area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.append(area)
        area.select()
        ok = document.execCommand('copy')
        area.remove()
      } catch {}
    }
    if (ok && btn) {
      const prevTimer = copyTimers.get(btn)
      if (prevTimer) clearTimeout(prevTimer)
      btn.textContent = UI[currentLang].copied
      btn.dataset.copied = 'true'
      const timer = setTimeout(() => {
        btn.textContent = UI[currentLang].copy
        delete btn.dataset.copied
        copyTimers.delete(btn)
      }, 1600)
      copyTimers.set(btn, timer)
    }
  }

  function renderQuickPills() {
    if (!quickPillsEl) return
    quickPillsEl.textContent = ''
    const ui = UI[currentLang]
    for (const guide of GUIDES) {
      const pill = buildEl('button', 'docs-quick-pill', ui.quickLabels?.[guide.id] || guide[currentLang].title)
      pill.type = 'button'
      // Keep data-guide-id strictly on sidebar buttons (tests assert count = 8)
      pill.dataset.quickGuide = guide.id
      if (guide.id === activeGuideId) {
        pill.setAttribute('aria-current', 'page')
        pill.classList.add('active')
      }
      pill.addEventListener('click', () => {
        navigateTo(guide.id)
        setDrawer(false)
      })
      quickPillsEl.append(pill)
    }
  }

  function renderSidebarNav() {
    if (!navEl) return
    navEl.textContent = ''
    const ui = UI[currentLang]
    const groupOrder = ['start', 'workflow', 'system']
    for (const gKey of groupOrder) {
      const groupGuides = GUIDES.filter(g => g.group === gKey)
      if (!groupGuides.length) continue
      const groupWrap = buildEl('div', 'docs-nav-group')
      groupWrap.append(buildEl('div', 'docs-nav-group-title', ui.groups[gKey]))
      const ul = buildEl('ul', 'docs-nav-list')
      for (const guide of groupGuides) {
        const li = document.createElement('li')
        const btn = buildEl('button', 'docs-nav-link', guide[currentLang].title)
        btn.type = 'button'
        btn.dataset.guideId = guide.id
        if (guide.id === activeGuideId) btn.setAttribute('aria-current', 'page')
        btn.addEventListener('click', () => {
          navigateTo(guide.id)
          setDrawer(false)
        })
        li.append(btn)
        ul.append(li)
      }
      groupWrap.append(ul)
      navEl.append(groupWrap)
    }
  }

  function renderArticle() {
    if (!articleEl) return
    const ui = UI[currentLang]
    const index = GUIDES.findIndex(g => g.id === activeGuideId)
    const guide = GUIDES[index] || GUIDES[0]
    const content = guide[currentLang]

    document.title = `${content.title} · ${ui.pageTitlePrefix}`
    articleEl.textContent = ''

    articleEl.append(buildEl('div', 'docs-eyebrow', ui.groups[guide.group] || ''))
    articleEl.append(buildEl('h1', '', content.title))
    articleEl.append(buildEl('p', 'docs-lead', content.lead))

    for (const section of content.sections) {
      const h2 = buildEl('h2', '', section.heading)
      h2.id = section.id
      articleEl.append(h2)
      for (const block of section.blocks) {
        if (block.type === 'p') {
          articleEl.append(buildEl('p', '', block.text))
        } else if (block.type === 'ul') {
          const ul = document.createElement('ul')
          for (const item of block.items) ul.append(buildEl('li', '', item))
          articleEl.append(ul)
        } else if (block.type === 'steps') {
          const ol = buildEl('ol', 'docs-steps')
          block.items.forEach((step, idx) => {
            const li = buildEl('li', 'docs-step')
            li.append(
              buildEl('span', 'docs-step-num', String(idx + 1)),
              (() => {
                const body = buildEl('div', 'docs-step-body')
                body.append(buildEl('strong', '', step.title), buildEl('p', '', step.text))
                return body
              })()
            )
            ol.append(li)
          })
          articleEl.append(ol)
        } else if (block.type === 'demo') {
          const host = buildEl('div', 'docs-demo-host')
          host.dataset.weaveDemo = block.kind
          articleEl.append(host)
        } else if (block.type === 'figure') {
          const fig = buildEl('figure', 'docs-figure')
          const link = buildEl('a', 'docs-figure-link')
          link.href = block.src
          link.target = '_blank'
          link.rel = 'noopener'
          const img = document.createElement('img')
          img.src = block.src
          img.alt = block.alt
          img.loading = 'lazy'
          link.append(img)
          const cap = buildEl('figcaption', 'docs-figcaption')
          cap.append(buildEl('span', '', block.caption))
          const ext = buildEl('a', 'docs-fig-open', ui.openOriginal)
          ext.href = block.src
          ext.target = '_blank'
          ext.rel = 'noopener'
          cap.append(ext)
          fig.append(link, cap)
          articleEl.append(fig)
        } else if (block.type === 'callout') {
          const box = buildEl('div', `docs-callout${block.tone ? ' tone-' + block.tone : ''}`)
          box.append(buildEl('strong', '', block.title))
          box.append(buildEl('span', '', block.text))
          articleEl.append(box)
        } else if (block.type === 'code') {
          const pre = buildEl('pre', 'docs-code')
          const head = buildEl('div', 'docs-code-head')
          head.append(buildEl('span', '', block.lang || 'text'))
          const copyBtn = buildEl('button', 'copy-btn docs-copy-btn', ui.copy)
          copyBtn.type = 'button'
          copyBtn.addEventListener('click', () => copyText(block.text, copyBtn))
          head.append(copyBtn)
          pre.append(head, buildEl('code', '', block.text))
          articleEl.append(pre)
        } else if (block.type === 'table') {
          const wrap = buildEl('div', 'docs-table-wrap')
          const table = buildEl('table', 'docs-table')
          const thead = document.createElement('thead')
          const headRow = document.createElement('tr')
          for (const header of block.headers) headRow.append(buildEl('th', '', header))
          thead.append(headRow)
          const tbody = document.createElement('tbody')
          for (const row of block.rows) {
            const tr = document.createElement('tr')
            for (const cell of row) tr.append(buildEl('td', '', cell))
            tbody.append(tr)
          }
          table.append(thead, tbody)
          wrap.append(table)
          articleEl.append(wrap)
        }
      }
    }

    const pager = buildEl('nav', 'docs-pager')
    pager.setAttribute('aria-label', ui.chaptersAria)
    if (index > 0) {
      const prevGuide = GUIDES[index - 1]
      const prevBtn = buildEl('button', 'docs-pager-btn prev')
      prevBtn.type = 'button'
      prevBtn.append(buildEl('span', '', `← ${ui.prevLabel}`), buildEl('strong', '', prevGuide[currentLang].title))
      prevBtn.addEventListener('click', () => navigateTo(prevGuide.id))
      pager.append(prevBtn)
    }
    if (index < GUIDES.length - 1) {
      const nextGuide = GUIDES[index + 1]
      const nextBtn = buildEl('button', 'docs-pager-btn next')
      nextBtn.type = 'button'
      nextBtn.append(buildEl('span', '', `${ui.nextLabel} →`), buildEl('strong', '', nextGuide[currentLang].title))
      nextBtn.addEventListener('click', () => navigateTo(nextGuide.id))
      pager.append(nextBtn)
    }
    articleEl.append(pager)

    if (tocEl) {
      tocEl.textContent = ''
      tocEl.append(buildEl('div', 'docs-toc-title', ui.tocTitle))
      const ul = document.createElement('ul')
      for (const section of content.sections) {
        const li = document.createElement('li')
        const a = buildEl('a', '', section.heading)
        a.href = `#${section.id}`
        a.addEventListener('click', event => {
          event.preventDefault()
          document.getElementById(section.id)?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
        })
        li.append(a)
        ul.append(li)
      }
      tocEl.append(ul)
    }

    // Mount all embedded interactive HTML demos inside the newly rendered article
    window.WeaveDemos?.mountAll(articleEl)
  }

  function navigateTo(guideId, sectionId) {
    if (!GUIDES.some(g => g.id === guideId)) return
    activeGuideId = guideId
    renderSidebarNav()
    renderQuickPills()
    renderArticle()
    try {
      const targetHash = '#' + (sectionId || guideId)
      if (location.hash !== targetHash) history.replaceState(null, '', targetHash)
    } catch {}
    if (sectionId) {
      document.getElementById(sectionId)?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
    } else {
      window.scrollTo({ top: 0 })
    }
  }

  function extractSectionText(section) {
    const parts = [section.heading]
    for (const b of section.blocks) {
      if (b.text) parts.push(b.text)
      if (b.title) parts.push(b.title)
      if (b.caption) parts.push(b.caption)
      if (b.items) {
        for (const item of b.items) {
          if (typeof item === 'string') parts.push(item)
          else parts.push((item.title || '') + ' ' + (item.text || ''))
        }
      }
      if (b.rows) parts.push(b.rows.map(r => r.join(' ')).join(' '))
    }
    return parts.join(' ')
  }

  function runSearch(rawQuery) {
    if (!searchResultsEl) return
    const query = rawQuery.trim().toLowerCase()
    if (!query) {
      searchResultsEl.hidden = true
      searchResultsEl.textContent = ''
      return
    }
    const matches = []
    for (const guide of GUIDES) {
      const content = guide[currentLang]
      for (const section of content.sections) {
        const haystack = (content.title + ' ' + content.lead + ' ' + extractSectionText(section)).toLowerCase()
        if (haystack.includes(query)) {
          matches.push({ guideId: guide.id, guideTitle: content.title, sectionId: section.id, heading: section.heading })
        }
      }
    }
    searchResultsEl.hidden = false
    searchResultsEl.textContent = ''
    if (!matches.length) {
      searchResultsEl.append(buildEl('div', 'docs-search-empty', UI[currentLang].searchEmpty))
      return
    }
    for (const match of matches.slice(0, 8)) {
      const btn = buildEl('button', 'docs-search-item')
      btn.type = 'button'
      btn.append(buildEl('strong', '', match.heading), buildEl('span', '', match.guideTitle))
      btn.addEventListener('click', () => {
        if (searchInput) searchInput.value = ''
        searchResultsEl.hidden = true
        navigateTo(match.guideId, match.sectionId)
        setDrawer(false)
      })
      searchResultsEl.append(btn)
    }
  }

  const systemDark = matchMedia('(prefers-color-scheme: dark)')
  const resolvedTheme = () => document.documentElement.dataset.theme || (systemDark.matches ? 'dark' : 'light')

  function syncThemeLabel() {
    if (!themeToggle) return
    const ui = UI[currentLang]
    const dark = resolvedTheme() === 'dark'
    themeToggle.textContent = dark ? ui.themeLight : ui.themeDark
    themeToggle.setAttribute('aria-label', dark ? ui.themeLightAria : ui.themeDarkAria)
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#111419' : '#324e78')
  }

  function syncTheme(next) {
    if (next) document.documentElement.dataset.theme = next
    syncThemeLabel()
    window.dispatchEvent(new Event('weave:theme-change'))
  }

  let themeSwitchTimer = 0
  if (themeToggle) {
    const readSavedTheme = () => {
      try { return localStorage.getItem('weave.site.theme') } catch { return null }
    }
    const saved = readSavedTheme()
    syncTheme(saved === 'light' || saved === 'dark' ? saved : (systemDark.matches ? 'dark' : 'light'))
    themeToggle.addEventListener('click', () => {
      const next = resolvedTheme() === 'dark' ? 'light' : 'dark'
      try { localStorage.setItem('weave.site.theme', next) } catch {}
      document.documentElement.dataset.themeSwitching = 'true'
      if (themeSwitchTimer) clearTimeout(themeSwitchTimer)
      themeSwitchTimer = setTimeout(() => {
        delete document.documentElement.dataset.themeSwitching
        themeSwitchTimer = 0
      }, 240)
      syncTheme(next)
    })
    systemDark.addEventListener('change', () => {
      const override = readSavedTheme()
      if (override !== 'light' && override !== 'dark') syncTheme(systemDark.matches ? 'dark' : 'light')
    })
  }

  if (headerEl) {
    const syncScroll = () => {
      headerEl.dataset.scrolled = window.scrollY > 12 ? 'true' : 'false'
    }
    syncScroll()
    window.addEventListener('scroll', syncScroll, { passive: true })
  }

  function applyLang(lang, persist = false) {
    currentLang = lang === 'en' ? 'en' : 'zh'
    document.documentElement.dataset.lang = currentLang
    document.documentElement.lang = currentLang === 'en' ? 'en' : 'zh-CN'
    const ui = UI[currentLang]
    for (const el of document.querySelectorAll('[data-docs-i18n]')) {
      const key = el.dataset.docsI18n
      if (ui[key] !== undefined) el.textContent = ui[key]
    }
    for (const el of document.querySelectorAll('[data-docs-i18n-attr]')) {
      for (const pair of el.dataset.docsI18nAttr.split(',')) {
        const [attr, key] = pair.split(':').map(s => s.trim())
        if (attr && key && ui[key] !== undefined) el.setAttribute(attr, ui[key])
      }
    }
    if (searchInput) {
      searchInput.placeholder = ui.searchPlaceholder
      searchInput.setAttribute('aria-label', ui.searchAria)
    }
    if (langToggle) {
      langToggle.textContent = ui.langLabel
      langToggle.setAttribute('aria-label', ui.langAria)
    }
    syncThemeLabel()
    renderSidebarNav()
    renderQuickPills()
    renderArticle()
    if (searchInput?.value) runSearch(searchInput.value)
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
  if (menuBtn) {
    menuBtn.addEventListener('click', () => {
      const opening = sidebar?.dataset.open !== 'true'
      setDrawer(opening, { focusInitial: opening, restoreFocus: !opening })
    })
  }
  if (backdrop) {
    backdrop.addEventListener('click', () => setDrawer(false, { restoreFocus: true }))
  }
  if (searchInput) {
    searchInput.addEventListener('input', () => runSearch(searchInput.value))
  }
  if (searchBtn) {
    searchBtn.addEventListener('click', () => {
      if (window.innerWidth <= 900) setDrawer(true)
      searchInput?.focus()
    })
  }

  window.addEventListener('resize', () => {
    if (window.innerWidth > 900 && sidebar?.dataset.open === 'true') {
      setDrawer(false)
    }
  }, { passive: true })

  window.addEventListener('keydown', event => {
    if (event.key === 'Tab' && sidebar?.dataset.open === 'true') {
      const focusables = getDrawerFocusables()
      if (focusables.length) {
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        if (event.shiftKey && (document.activeElement === first || !sidebar.contains(document.activeElement))) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && (document.activeElement === last || !sidebar.contains(document.activeElement))) {
          event.preventDefault()
          first.focus()
        }
      }
      return
    }
    const target = event.target
    const typing = target instanceof Element && target.closest('input,textarea,select') !== null
    if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault()
      if (window.innerWidth <= 900) setDrawer(true)
      searchInput?.focus()
    } else if (event.key === 'Escape') {
      if (searchInput && document.activeElement === searchInput && searchInput.value) {
        searchInput.value = ''
        runSearch('')
      } else if (sidebar?.dataset.open === 'true') {
        event.preventDefault()
        setDrawer(false, { restoreFocus: true })
      }
    }
  })

  window.addEventListener('hashchange', () => {
    const hash = location.hash.replace(/^#/, '')
    const mapped = LEGACY_HASH_MAP[hash] || hash
    if (GUIDES.some(g => g.id === mapped) && mapped !== activeGuideId) {
      navigateTo(mapped)
      return
    }
    for (const guide of GUIDES) {
      if (guide.zh.sections.some(s => s.id === hash)) {
        if (guide.id !== activeGuideId) navigateTo(guide.id, hash)
        else document.getElementById(hash)?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
        return
      }
    }
  })

  applyLang(currentLang, false)
  const initialHash = location.hash.replace(/^#/, '')
  if (initialHash && !GUIDES.some(g => g.id === initialHash) && !LEGACY_HASH_MAP[initialHash]) {
    document.getElementById(initialHash)?.scrollIntoView()
  }
})()
