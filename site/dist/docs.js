(() => {
  const UI = {
    zh: {
      pageTitlePrefix: 'Weave 文档',
      brandBadge: '文档',
      homeAria: '返回 Weave 首页',
      topNavAria: '文档顶部导航',
      sidebarAria: '文档侧边栏',
      chaptersAria: '文档章节',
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
    },
    en: {
      pageTitlePrefix: 'Weave Docs',
      brandBadge: 'Docs',
      homeAria: 'Back to Weave Home',
      topNavAria: 'Documentation top navigation',
      sidebarAria: 'Documentation sidebar',
      chaptersAria: 'Documentation guides',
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
        lead: '5 分钟装好 Weave，了解全平台安装包、本地数据目录、语言主题偏好与开发启动命令。',
        sections: [
          {
            id: 'install',
            heading: '三步上手 Weave',
            blocks: [
              {
                type: 'steps',
                items: [
                  { title: '下载对应平台安装包', text: '前往 GitHub Releases 下载 macOS Universal、Windows 便携包或 Linux Debian .deb，无需注册账号。' },
                  { title: '打开即体验示例项目', text: '首次启动自动载入可编辑范例工作区，直接点击卡片、拖拽分支或切换右侧详情面板即可熟悉操作。' },
                  { title: '按习惯定制界面', text: '按 ⌘, / Ctrl+, 打开设置，免重载切换 简体中文 / English、浅色 / 深色 / 跟随系统 与三档克制动效。' },
                ],
              },
              {
                type: 'figure',
                src: 'assets/overview.png',
                alt: 'Weave 桌面工作台总览：左侧四视图与项目列表，中央任务导图画布',
                caption: 'Weave 主界面：左侧统一管理四视图（含末端任务）、项目列表（悬停 ⋯ 管理）与底部设置/快捷键入口，画布右下角常驻克制的缩放与小地图控件。',
              },
            ],
          },
          {
            id: 'platforms',
            heading: '各平台安装与本地目录',
            blocks: [
              {
                type: 'table',
                headers: ['平台', '安装方式', '默认数据目录与回环端口'],
                rows: [
                  ['macOS 14+', '解压 Universal .zip（Apple Silicon & Intel），将 Weave.app 拖入「应用程序」', '~/Library/Application Support/Parallel/ · 端口 47633（演示 47634 / 预览 47635）'],
                  ['Windows', '完整解压 x64 / ARM64 便携包，保持 Weave.exe 与 parallel-core.exe 同目录运行', '%APPDATA%\\Parallel\\（缺少运行库时安装 Edge WebView2 Runtime）'],
                  ['Linux Debian 12', '执行 sudo apt install ./weave_<version>_<arch>.deb 后从应用菜单启动', '$XDG_CONFIG_HOME/Parallel/（自动补齐 GTK 3 / WebKitGTK 4.1 依赖）'],
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: '多配置完全隔离',
                text: 'Weave 正式版（workspace.db / 47633）、Weave Demo（demo-v2.db / 47634）与 Weave Preview（独立目录 / 47635）互不干扰，可以放心地试用新版本。',
              },
            ],
          },
          {
            id: 'dev-quickstart',
            heading: '从源码本地运行',
            blocks: [
              { type: 'p', text: '需要 Go 1.23+、C 编译器与 Node.js 22.12+。执行以下命令即可编译并以演示数据启动本地服务：' },
              {
                type: 'code',
                lang: 'bash',
                text: `npm ci && npm run build
go build -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open`,
              },
              { type: 'p', text: '命令行直接运行默认监听 127.0.0.1:47631，常用参数：-port 0（自动选空闲端口）、-demo（演示工作区）、-empty（空白工作区）、-db <路径>（自定义数据库文件）。' },
            ],
          },
        ],
      },
      en: {
        title: 'Quick Start',
        lead: 'Get Weave running in 5 minutes — platform installers, local storage paths, appearance settings, and local dev commands.',
        sections: [
          {
            id: 'install',
            heading: 'Up and Running in 3 Steps',
            blocks: [
              {
                type: 'steps',
                items: [
                  { title: 'Download for your OS', text: 'Grab the macOS Universal app, Windows portable ZIP, or Debian 12 .deb from GitHub Releases. Zero account sign-up.' },
                  { title: 'Explore the editable sample', text: 'First launch opens an interactive sample workspace so you can click cards, drag branches, and inspect details immediately.' },
                  { title: 'Tune theme & language', text: 'Press ⌘, / Ctrl+, to open Settings — switch English / 简体中文, Light / Dark / System themes, and Expressive / Quiet / Reduced motion live.' },
                ],
              },
              {
                type: 'figure',
                src: 'assets/overview.png',
                alt: 'Weave desktop workspace overview with four synced views and multi-project task map',
                caption: 'Weave main workspace: left sidebar houses all views (including Terminal Leaves), projects (hover ⋯ menu), and footer Settings/? triggers, with a quiet zoom & minimap HUD at bottom-right.',
              },
            ],
          },
          {
            id: 'platforms',
            heading: 'Platform Install & Data Paths',
            blocks: [
              {
                type: 'table',
                headers: ['Platform', 'Installation', 'Local Data Path & Loopback Port'],
                rows: [
                  ['macOS 14+', 'Unzip Universal .zip (Apple Silicon & Intel) and drag Weave.app to Applications', '~/Library/Application Support/Parallel/ · Port 47633 (Demo 47634 / Preview 47635)'],
                  ['Windows', 'Unzip x64 / ARM64 portable archive keeping Weave.exe beside parallel-core.exe', '%APPDATA%\\Parallel\\ (install Edge WebView2 Runtime if prompted)'],
                  ['Linux Debian 12', 'Run sudo apt install ./weave_<version>_<arch>.deb and open Weave from your menu', '$XDG_CONFIG_HOME/Parallel/ (resolves GTK 3 / WebKitGTK 4.1 automatically)'],
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: 'Isolated Profiles',
                text: 'Weave (workspace.db / 47633), Weave Demo (demo-v2.db / 47634), and Weave Preview (separate folder / 47635) keep completely separate databases and images.',
              },
            ],
          },
          {
            id: 'dev-quickstart',
            heading: 'Run from Source',
            blocks: [
              { type: 'p', text: 'Requires Go 1.23+, a C compiler, and Node.js 22.12+. Build the frontend, compile the embedded Go core, and launch the demo workspace:' },
              {
                type: 'code',
                lang: 'bash',
                text: `npm ci && npm run build
go build -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open`,
              },
              { type: 'p', text: 'CLI runs default to 127.0.0.1:47631. Useful flags: -port 0 (auto free port), -demo (sample data), -empty (blank workspace), -db <path> (custom SQLite file).' },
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
        title: '核心概念与四视图',
        lead: '一份本地 SQLite 工作区，在任务导图、依赖图、末端任务与状态看板间实时同步。',
        sections: [
          {
            id: 'synced-views-live',
            heading: '实时体验：四种同步视角',
            blocks: [
              { type: 'p', text: '在 Weave 中，项目、任务与依赖只存储一份。你可以在下方交互画布中点击卡片切换状态，再切换四个视图标签页，直接感受自动同步与受阻解锁：' },
              { type: 'demo', kind: 'views-sync' },
              {
                type: 'ul',
                items: [
                  '任务导图：按树状分支拆解多阶段目标，自动统计进度、折叠分支，并在父任务完成时继承完成语义。',
                  '依赖图：显式呈现前置与后续关系；选中任意任务自动高亮其上下游完整链路，存在未完成前置时自动标记为「受阻」。',
                  '末端任务（快捷键 L，侧栏直达）：将当前范围内所有无子任务的叶节点平铺到一层集中推进，完成后按 L 或 Esc 回到原导图范围。',
                  '状态看板：按待开始、进行中、等待中、待验收、受阻、已完成分列管理，支持拖拽流转、方向键导航，以及对聚焦卡片按 D 完成或 Delete/Backspace 删除。',
                ],
              },
            ],
          },
          {
            id: 'six-statuses',
            heading: '六种轻色状态卡片',
            blocks: [
              { type: 'p', text: 'Weave 用克制的浅色卡片底色与清晰状态图标区分进度，拒绝刺眼色块和破坏阅读的删除线。点击下方任意状态卡查看说明：' },
              { type: 'demo', kind: 'status-anatomy' },
              {
                type: 'callout',
                tone: 'info',
                title: '工作区层级结构',
                text: '工作区（workspace.db）包含多个独立项目（Project），每个项目由一棵可无限嵌套的任务树组成，并支持跨分支设置前置依赖与自定义收集箱。',
              },
            ],
          },
        ],
      },
      en: {
        title: 'Core Concepts & Views',
        lead: 'One local SQLite workspace projected live across Task Map, Dependency Graph, Terminal Leaves, and Kanban Board.',
        sections: [
          {
            id: 'synced-views-live',
            heading: 'Try It Live: Four Synced Views',
            blocks: [
              { type: 'p', text: 'Every project, task, and dependency has one source of truth. Click any card below to advance its status, then switch tabs to watch all four views stay in sync and unblock downstream work:' },
              { type: 'demo', kind: 'views-sync' },
              {
                type: 'ul',
                items: [
                  'Task Map: Break multi-step goals into clean visual branches with live progress counters, foldable subtrees, and blue leaf cues.',
                  'Dependency Graph: Visualize prerequisites and follow-ups; selecting any card highlights its upstream and downstream chain and auto-marks unfinished prerequisites as Blocked.',
                  'Terminal Leaves (L, directly in Sidebar): Flatten actionable leaf tasks in the current scope onto one focused grid; press L or Esc to jump right back.',
                  'Kanban Board: Track tasks across To Do, In Progress, Waiting, In Review, Blocked, and Done with drag-and-drop, arrow navigation, and D (done) / Delete (remove) shortcuts on focused cards.',
                ],
              },
            ],
          },
          {
            id: 'six-statuses',
            heading: 'Six Calm Status States',
            blocks: [
              { type: 'p', text: 'Weave uses soft paper-tinted card surfaces and clear geometric indicators — no loud neon badges and no strikethrough clutter on completed items. Click any card below:' },
              { type: 'demo', kind: 'status-anatomy' },
              {
                type: 'callout',
                tone: 'info',
                title: 'Workspace Hierarchy',
                text: 'A Workspace (workspace.db) holds multiple Projects; each Project owns a tree of Tasks with optional cross-branch prerequisites, notes, marks, and images.',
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
        title: '画布交互与高效编辑',
        lead: '掌握拖拽热区、分支聚焦、就地编辑、200 项批量粘贴以及克制的焦点流向提示。',
        sections: [
          {
            id: 'drag-and-focus',
            heading: '拖拽热区与分支聚焦',
            blocks: [
              { type: 'p', text: '在任务导图里拖动卡片时，松手位置决定结构关系——无需切换任何模式按钮。点击下方标签直观查看三种核心操作：' },
              { type: 'demo', kind: 'drop-zone' },
              {
                type: 'ul',
                items: [
                  '拖到卡片中央：把当前卡片变为目标卡片的子主题；悬停在折叠分支上会自动展开。',
                  '拖到卡片上下边缘：将卡片精确插入目标的上方或下方同级位置，拖到画布边缘自动平滑滚屏，按 Esc 随时取消。',
                  '分支聚焦（F）：只保留所选分支及其子项，搜索与筛选自动限定在该范围内，已完成任务自动折叠进旁侧汇总卡。',
                  '统一卡片调宽：拖动任意卡片右侧边缘即可统一调节全局宽度（128–388 px），双击边缘立刻恢复默认。',
                ],
              },
            ],
          },
          {
            id: 'editing-marks',
            heading: '就地编辑、批量粘贴与标记',
            blocks: [
              {
                type: 'ul',
                items: [
                  '画布就地编辑与快速建卡：按 F2、⌘Enter / Ctrl+Enter 或双击卡片直接改标题；新建任务表单提供一键直达字段标签（+ 备注 / + 等级与表情 / + 来源链接 / + 前置任务）。',
                  '卡片悬停操作与详情切换：悬停或选中卡片显示清晰的 ⋯ 菜单与详情入口，按 I 一键展开/收起右侧任务详情；点击卡片上的表情徽标安全打开标记浮层，不会误删。',
                  '筛选芯片与实时搜索计数：顶部搜索栏实时显示命中数量，状态筛选完整支持「等待中」并在激活时展示可一键关闭的筛选标签；按 ⌘V / Ctrl+V 支持最多 200 项批量粘贴。',
                  '常驻右下角缩放与小地图控件：通过右下角极简 HUD（[−] [100% ▾] [+] | [小地图]）、⌘0/⌘1、滚轮/捏合或 M 键快速定位；统一撤销提示保留 5 秒，5,000 任务下维持 60 FPS。',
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
        title: 'Canvas & Editing Flow',
        lead: 'Master drag drop-zones, branch focus, inline editing, 200-item batch paste, marks, and calm focus transitions.',
        sections: [
          {
            id: 'drag-and-focus',
            heading: 'Drop Zones & Branch Focus',
            blocks: [
              { type: 'p', text: 'Where you release a dragged card defines the new hierarchy — no mode toggles required. Switch tabs below to inspect each gesture:' },
              { type: 'demo', kind: 'drop-zone' },
              {
                type: 'ul',
                items: [
                  'Drop on card center: Nests the dragged card as a child topic; hovering over a folded branch auto-expands it.',
                  'Drop on top/bottom edge: Inserts the card as a sibling above or below; dragging near viewport edges auto-scrolls smoothly. Press Esc to cancel.',
                  'Focus branch (F): Isolates a single branch so search and filters stay scoped inside it, while completed items fold into a tidy summary pill.',
                  'Uniform card width: Drag any card’s right edge to resize all cards together (128–388 px); double-click the edge to reset.',
                ],
              },
            ],
          },
          {
            id: 'editing-marks',
            heading: 'Inline Editing, Batch Paste & Marks',
            blocks: [
              {
                type: 'ul',
                items: [
                  'Inline editing & 1-click task fields: Press F2, ⌘Enter / Ctrl+Enter, or double-click any card to rename inline; Task Editor offers 1-click field chips (+ Note, + Priority & Emoji, + Source URL, + Prerequisites).',
                  'Card ergonomics & quick inspect: Hovering or selecting a card reveals crisp ⋯ menu and inspect triggers; press I to toggle the right-hand Task Inspector, and click any emoji chip safely to edit it in the marker popover.',
                  'Active filter chips & live search counts: The top search bar shows live match counts, status filters include Waiting, and active filters appear as 1-click dismissible chips; batch paste supports up to 200 items.',
                  'Persistent bottom-right Zoom & Minimap HUD: Adjust zoom or toggle Minimap from the quiet bottom-right HUD ([−] [100% ▾] [+] | [Minimap]), ⌘0/⌘1, scroll/pinch, or M; undo toasts stay visible for 5 seconds at 60 FPS up to 5,000 tasks.',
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
        title: '详情、图片与设置',
        lead: '在画布右侧按需展开任务详情、管理多图附件、定制双栏设置，并随时回看任务历史版本。',
        sections: [
          {
            id: 'inspector-images',
            heading: '任务详情与图片附件',
            blocks: [
              {
                type: 'ul',
                items: [
                  '右侧详情面板（快捷键 I）：支持点击标题就地编辑、精简快捷表情栏（可展开完整目录），以及顶部 ⋯ 菜单快速访问「版本历史」与「删除任务…」。',
                  '本地图片附件：支持拖拽、直接粘贴截图（⌘V / Ctrl+V）或点击添加图片，兼容 PNG、JPEG、WebP、GIF（每任务最多 8 张，单张上限 10 MB / 2,500 万像素）。',
                  '无损保存与画廊预览：原图与 320 px 缩略图直接存入本地 SQLite，不依赖外部图床；点击缩略图打开画廊，支持 ← / → 翻页、下载原图与撤销删除。',
                ],
              },
              {
                type: 'figure',
                src: 'assets/details.png',
                alt: 'Weave 任务导图与右侧详情面板',
                caption: '选中卡片展开右侧详情：查看备注、附件、前置/后续任务，以及顶部的「历史」与「编辑」入口。',
              },
            ],
          },
          {
            id: 'version-history',
            heading: '任务历史版本与一键恢复',
            blocks: [
              { type: 'p', text: '无论你是手动编辑，还是通过 MCP 由 AI Agent 更新任务，Weave 都会在同一 SQLite 事务内自动记录修改前的完整快照。' },
              {
                type: 'ul',
                items: [
                  '在右侧任务详情顶部点击「历史」，按时间轴逐条对比标题、状态、备注与依赖变动。',
                  '点击恢复即可回退到选定版本；如果原父节点或关联依赖已被删除，可选择「仅恢复内容」安全找回文案与备注。',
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
                caption: '设置分为通用、画布、动效、数据、回收站、Agent 与快捷键七大分区，改动立即可见。',
              },
              {
                type: 'table',
                headers: ['分区', '核心可调项'],
                rows: [
                  ['通用', '界面语言（简体中文 / English）、外观主题（跟随系统 / 浅色 / 深色）、启动默认视图、固定侧栏'],
                  ['画布', '画布背景（纯色 / 点阵）、卡片默认宽度（紧凑 176px / 宽松 206px）、字号（13–18px）、显示负责人与层级标题'],
                  ['动效', '细腻（Expressive）/ 简洁（Quiet）/ 减少动效（Reduced）三档预设，附带交互动画预览'],
                  ['数据与回收站', '导出/导入 .parallel 备份、JSON 导出、恢复持久化回收站中的任务分支与原图'],
                ],
              },
            ],
          },
        ],
      },
      en: {
        title: 'Details, Images & Settings',
        lead: 'Open the task inspector on demand, attach full-resolution screenshots, customize preferences, and restore past task revisions.',
        sections: [
          {
            id: 'inspector-images',
            heading: 'Task Inspector & Image Attachments',
            blocks: [
              {
                type: 'ul',
                items: [
                  'On-demand right inspector (shortcut I): Supports inline title editing, a compact quick-emoji bar (with expandable catalog), and a header ⋯ menu for Version History and Delete Task.',
                  'Local image attachments: Drag, paste screenshots (⌘V / Ctrl+V), or upload PNG, JPEG, WebP, or GIF (up to 8 per task, 10 MB / 25 MP each).',
                  'Self-contained gallery: Full originals and 320 px thumbnails live inside SQLite with zero external hosting; browse with ← / → keys, download originals, and undo removals.',
                ],
              },
              {
                type: 'figure',
                src: 'assets/details.png',
                alt: 'Weave task map alongside the open right-hand task inspector',
                caption: 'Task Inspector beside the canvas: notes, attachments, follow-up links, and one-click History access.',
              },
            ],
          },
          {
            id: 'version-history',
            heading: 'Per-Task Version History',
            blocks: [
              { type: 'p', text: 'Every edit — whether made by you or by an authorized AI Agent over MCP — writes a pre-change snapshot inside the same SQLite transaction.' },
              {
                type: 'ul',
                items: [
                  'Click History in Task Details to inspect prior titles, statuses, notes, and prerequisite links.',
                  'Restore any revision in one click, or pick Restore content only if the original parent branch or project was removed.',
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
                caption: 'Seven clear sections — General, Canvas, Motion, Data, Trash, Agent, and Shortcuts — with live preview.',
              },
              {
                type: 'table',
                headers: ['Section', 'What you can customize'],
                rows: [
                  ['General', 'Live language (English / 简体中文), Theme (System / Light / Dark), default startup view, pin sidebar'],
                  ['Canvas', 'Solid or dot-grid background, compact (176px) or wide (206px) cards, font size (13–18px), owner & level headers'],
                  ['Motion', 'Expressive, Quiet, or Reduced motion profiles with an interactive preview sandbox'],
                  ['Data & Trash', 'Export/import .parallel snapshots, JSON export, and recover deleted branches & images from Trash'],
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
        lead: '理解 Weave 的本地优先架构、.parallel 完整快照、持久化回收站与统一撤销栈边界。',
        sections: [
          {
            id: 'local-architecture',
            heading: '数据流向与本地架构',
            blocks: [
              { type: 'p', text: '你的所有任务与图片始终留在自己的电脑上。点击下方架构节点，查看每一层的隐私与可靠性保障：' },
              { type: 'demo', kind: 'local-arch' },
            ],
          },
          {
            id: 'backup-recovery',
            heading: '备份、导入与安全恢复',
            blocks: [
              {
                type: 'ul',
                items: [
                  '.parallel 完整备份（设置 → 数据）：通过 SQLite VACUUM INTO 生成自包含快照，完整涵盖项目、任务、备注、依赖与全部原图附件。',
                  '导入副本与幂等回执：导入 .parallel 时先校验图片完整性再原子写入，永不覆盖现有项目（同名自动添加「副本」后缀）；即便中途意外中断，重开也可凭回执安全恢复而不产生重复项。',
                  'JSON 导出（设置 → 数据）：导出结构清晰、易于脚本处理的纯文本 JSON（包含项目、任务、备注、来源链接与依赖，不含图片二进制）。',
                  '持久化回收站（设置 → 回收站）：删除的任务分支（含原图）与项目在重启后仍可一键复原；原位置不存在时支持「恢复到收集箱」。',
                  '统一撤销栈与草稿：单会话内新建、移动、编辑、删除与图片操作共用撤销栈（最多保留 64 步删除/撤销新建、256 项任务与 128 MiB 图片）；表单草稿按窗口自动保存。',
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: '跨设备迁移最简单的方法',
                text: '在旧电脑打开「设置 → 数据 → 导出 .parallel 备份」，把文件传到新电脑导入即可；或者彻底退出 Weave（⌘Q）后直接复制整个 workspace.db（含回收站与历史版本）。',
              },
            ],
          },
        ],
      },
      en: {
        title: 'Local Data, Backups & Privacy',
        lead: 'How Weave keeps your workspace 100% local — .parallel snapshots, persistent Trash, unified undo limits, and zero-telemetry design.',
        sections: [
          {
            id: 'local-architecture',
            heading: 'Local-First Data Flow',
            blocks: [
              { type: 'p', text: 'Your tasks and images never leave your machine. Click any layer below to inspect how Weave protects data integrity and privacy:' },
              { type: 'demo', kind: 'local-arch' },
            ],
          },
          {
            id: 'backup-recovery',
            heading: 'Backups, Trash & Recovery',
            blocks: [
              {
                type: 'ul',
                items: [
                  'Full .parallel backups (Settings → Data): Uses SQLite VACUUM INTO to create a self-contained snapshot with projects, tasks, notes, dependencies, and original images.',
                  'Idempotent Copy Import: Validates images and merges atomically without overwriting existing projects (duplicate names get a Copy suffix); stored receipts prevent duplicates after interruption.',
                  'JSON export (Settings → Data): Clean human- and script-readable export of projects, tasks, notes, links, and dependencies (excluding image binaries).',
                  'Persistent Trash (Settings → Trash): Deleted branches (including images) and projects survive restarts; if the original parent is gone, choose Restore to Inbox.',
                  'Unified Undo & Drafts: One session stack covers creates, moves, edits, deletes, and images (up to 64 destructive ops, 256 tasks, and 128 MiB images), paired with per-window draft recovery.',
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: 'Easiest Way to Move Machines',
                text: 'Export a .parallel backup in Settings → Data and import it on your new machine — or quit Weave completely (⌘Q) and copy workspace.db directly (includes Trash and Version History).',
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
        lead: '按单个项目授权本机 stdio MCP，默认只读，适配 Codex、Claude Desktop 与 Cursor，所有写入均可一键回滚。',
        sections: [
          {
            id: 'mcp-boundary',
            heading: '默认安全的权限边界',
            blocks: [
              { type: 'p', text: 'MCP 服务默认完全关闭。开启时严格限定到单个项目，且每次生成独立的临时会话凭证 WEAVE_AGENT_TOKEN：' },
              { type: 'demo', kind: 'mcp-boundary' },
            ],
          },
          {
            id: 'mcp-setup',
            heading: '三步接入本机客户端',
            blocks: [
              {
                type: 'steps',
                items: [
                  { title: '在设置中授权单项目', text: '打开「设置 → Agent」，选择单个项目并开启 MCP（默认只读；确需让 Agent 创建或修改任务时再勾选「允许创建和修改」）。' },
                  { title: '复制自动生成的配置', text: '展开「查看配置」，将 JSON（Claude Desktop / Cursor）或 TOML（Codex）粘贴到本机客户端配置，凭证通过环境变量传递。' },
                  { title: '用完即关、实时同步', text: '连接期间保持 Weave 运行；关闭 MCP、删除所选项目或退出 Weave 时，当前 Token 会立即失效。' },
                ],
              },
              {
                type: 'code',
                lang: 'json',
                text: `{
  "mcpServers": {
    "parallel-read-only": {
      "command": "/Applications/Weave.app/Contents/MacOS/parallel-core",
      "args": ["agent", "-port", "47633", "-read-only"],
      "env": {
        "WEAVE_AGENT_TOKEN": "<session-token-from-weave-settings>"
      }
    }
  }
}`,
              },
              {
                type: 'code',
                lang: 'toml',
                text: `[mcp_servers.parallel-read-only]
command = "/Applications/Weave.app/Contents/MacOS/parallel-core"
args = ["agent", "-port", "47633", "-read-only"]

[mcp_servers.parallel-read-only.env]
WEAVE_AGENT_TOKEN = "<session-token-from-weave-settings>"`,
              },
            ],
          },
          {
            id: 'mcp-tools',
            heading: 'MCP 工具与版本回滚',
            blocks: [
              {
                type: 'table',
                headers: ['工具', '权限', '说明'],
                rows: [
                  ['parallel_list_projects', '只读', '查询当前已授权项目与稳定 ID'],
                  ['parallel_list_tasks', '只读', '分页查询任务（nextAfterId）、父节点、前置依赖与 version'],
                  ['parallel_get_task', '只读', '查询单项任务的备注、来源链接与完整详情'],
                  ['parallel_create_plan', '需开启写入', '单事务原子创建计划分支及前置关系（通过 UUID requestId 保证幂等）'],
                  ['parallel_update_task', '需开启写入', '按最新 version 更新指定字段或标记完成，写入前自动保存历史版本'],
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: '每次 Agent 修改都可一键回滚',
                text: 'Agent 提交的更改会实时出现在打开的 Weave 画布上，并在「任务详情 → 历史」自动留存修改前快照，随时可对比并恢复。',
              },
            ],
          },
        ],
      },
      en: {
        title: 'AI Agents & MCP',
        lead: 'Connect Codex, Claude Desktop, or Cursor over local stdio MCP — scoped to one project, read-only by default, with full version history rollback.',
        sections: [
          {
            id: 'mcp-boundary',
            heading: 'Security-First Permission Boundary',
            blocks: [
              { type: 'p', text: 'MCP is off by default. When enabled, access is scoped to a single project and authenticated by an ephemeral WEAVE_AGENT_TOKEN:' },
              { type: 'demo', kind: 'mcp-boundary' },
            ],
          },
          {
            id: 'mcp-setup',
            heading: '3-Step Opt-In Setup',
            blocks: [
              {
                type: 'steps',
                items: [
                  { title: 'Authorize one project', text: 'Open Settings → Agent in Weave, pick one project, and enable MCP (read-only by default; check "Allow creating and editing" only when needed).' },
                  { title: 'Copy the generated snippet', text: 'Expand View Config and copy the ready-to-use JSON (Claude Desktop / Cursor) or TOML (Codex) snippet into your local client.' },
                  { title: 'Instant revocation on close', text: 'Keep Weave open while connected. Turning MCP off, deleting the project, or quitting Weave revokes the session token immediately.' },
                ],
              },
              {
                type: 'code',
                lang: 'json',
                text: `{
  "mcpServers": {
    "parallel-read-only": {
      "command": "/Applications/Weave.app/Contents/MacOS/parallel-core",
      "args": ["agent", "-port", "47633", "-read-only"],
      "env": {
        "WEAVE_AGENT_TOKEN": "<session-token-from-weave-settings>"
      }
    }
  }
}`,
              },
              {
                type: 'code',
                lang: 'toml',
                text: `[mcp_servers.parallel-read-only]
command = "/Applications/Weave.app/Contents/MacOS/parallel-core"
args = ["agent", "-port", "47633", "-read-only"]

[mcp_servers.parallel-read-only.env]
WEAVE_AGENT_TOKEN = "<session-token-from-weave-settings>"`,
              },
            ],
          },
          {
            id: 'mcp-tools',
            heading: 'MCP Tools & Rollback',
            blocks: [
              {
                type: 'table',
                headers: ['Tool', 'Access', 'Purpose'],
                rows: [
                  ['parallel_list_projects', 'Read-only', 'Return the authorized project and its stable ID'],
                  ['parallel_list_tasks', 'Read-only', 'Paginate tasks (nextAfterId) with parent, prerequisites, and version'],
                  ['parallel_get_task', 'Read-only', 'Read notes, source link, and full task details'],
                  ['parallel_create_plan', 'Write opt-in', 'Atomically create a branch with dependencies (idempotent UUID requestId)'],
                  ['parallel_update_task', 'Write opt-in', 'Update fields or complete a task on its latest version'],
                ],
              },
              {
                type: 'callout',
                tone: 'tip',
                title: 'Non-Destructive Rollback',
                text: 'Agent changes sync live to your open Weave window and snapshot the prior revision in Task Details → History for one-click rollback.',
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
              { type: 'p', text: 'Weave 仓库内置三套 GitHub Actions 流水线，覆盖代码校验、官网自动部署与全平台桌面打包：' },
              {
                type: 'table',
                headers: ['工作流', '触发条件', '核心职责'],
                rows: [
                  ['ci.yml', 'Push 到 main / PR', 'TypeScript 类型检查、65 KiB 启动体积校验、单元测试覆盖率、三端 Go 测试、网站资源一致性与 Playwright 冒烟'],
                  ['pages.yml', 'Push 到 main / 手动触发', '校验 site/dist 静态资产与相对路径（支持根域名与 /<repo>/ 子路径），自动发布官网与在线文档到 GitHub Pages'],
                  ['release.yml', '推送 v* 标签 / 手动试跑', '并行构建 macOS Universal、Windows x64/ARM64、Linux Debian 12 x64/ARM64 安装包，校验二进制与 SHA256SUMS 后发布 Release'],
                ],
              },
              {
                type: 'callout',
                tone: 'info',
                title: '完整维护与发版手册',
                text: '有关启用 GitHub Pages、配置自定义域名 CNAME、试跑发版流水线与校验安装包哈希的详细步骤，请查阅仓库中的 docs/release-cicd.md。',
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
                  ['Debian 12 安装提示缺少依赖', '使用 sudo apt update && sudo apt install ./weave_*.deb（而非裸 dpkg -i）自动补齐 GTK 3、WebKitGTK 4.1 与 SQLite 3.40.1+。'],
                  ['端口 47633 / 47634 / 47635 被占用', '彻底退出已运行的 Weave 实例（⌘Q）；命令行直接运行时可传 -port 0 自动分配空闲端口。'],
                  ['从旧版本（0.1 / 0.4）升级', '首次启动自动迁移数据库并保留任务、依赖与顺序；大版本升级前建议先导出 .parallel 完整备份。'],
                  ['MCP 客户端提示凭证无效或连不上', '保持 Weave 处于运行状态、核对 -port 与当前配置一致（47633 / 47634 / 47635），修改权限或重启后从「设置 → Agent」重新复制配置。'],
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
              { type: 'p', text: 'Weave ships three self-contained GitHub Actions workflows for continuous verification, static website/docs deployment, and 5-target desktop releases:' },
              {
                type: 'table',
                headers: ['Workflow', 'Triggers', 'What it does'],
                rows: [
                  ['ci.yml', 'Push to main / PRs', 'vue-tsc typecheck, 65 KiB startup budget, TS coverage, 3-OS Go tests, site asset checks & Playwright smoke tests'],
                  ['pages.yml', 'Push to main / Dispatch', 'Verifies site/dist relative paths & token sync (works on custom domains and /<repo>/ subpaths) and deploys to GitHub Pages'],
                  ['release.yml', 'v* tags / Dry-run dispatch', 'Packages macOS Universal, Windows x64/ARM64, and Debian 12 x64/ARM64 builds, validates binaries & SHA256SUMS, and publishes GitHub Releases'],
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
                  ['Port 47633 / 47634 / 47635 is in use', 'Quit any running Weave instance (⌘Q). For CLI runs, pass -port 0 to pick any free loopback port automatically.'],
                  ['Upgrading from 0.1 or 0.4', 'Database migrations run automatically on first launch while preserving tasks, dependencies, and order. Exporting a .parallel backup beforehand is recommended.'],
                  ['MCP client reports invalid token or connection error', 'Keep Weave open, verify -port matches your profile (47633 / 47634 / 47635), and re-copy the config from Settings → Agent after toggling permissions or restarting.'],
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

  const sidebar = document.querySelector('[data-docs-sidebar]')
  const backdrop = document.querySelector('[data-docs-backdrop]')
  const menuBtn = document.querySelector('[data-docs-menu]')
  const navEl = document.querySelector('[data-docs-nav]')
  const articleEl = document.querySelector('[data-docs-article]')
  const tocEl = document.querySelector('[data-docs-toc]')
  const searchInput = document.querySelector('[data-docs-search]')
  const searchBtn = document.querySelector('[data-docs-search-btn]')
  const searchResultsEl = document.querySelector('[data-docs-search-results]')
  const langToggle = document.querySelector('[data-lang-toggle]')
  const themeToggle = document.querySelector('[data-theme-toggle]')

  function resolveInitialGuide() {
    const hash = location.hash.replace(/^#/, '')
    if (GUIDES.some(g => g.id === hash)) return hash
    if (LEGACY_HASH_MAP[hash]) return LEGACY_HASH_MAP[hash]
    for (const guide of GUIDES) {
      if (guide.zh.sections.some(s => s.id === hash)) return guide.id
    }
    return GUIDES[0].id
  }

  function setDrawer(open) {
    if (!sidebar) return
    sidebar.dataset.open = String(open)
    if (backdrop) backdrop.hidden = !open
    if (menuBtn) {
      const ui = UI[currentLang]
      menuBtn.setAttribute('aria-expanded', String(open))
      menuBtn.setAttribute('aria-label', open ? ui.menuCloseAria : ui.menuOpenAria)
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
      btn.textContent = UI[currentLang].copied
      setTimeout(() => { btn.textContent = UI[currentLang].copy }, 1600)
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
          const pre = document.createElement('pre')
          const head = buildEl('div', 'docs-code-head')
          head.append(buildEl('span', '', block.lang || 'text'))
          const copyBtn = buildEl('button', 'copy-btn', ui.copy)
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
          document.getElementById(section.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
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
    renderArticle()
    try {
      const targetHash = '#' + (sectionId || guideId)
      if (location.hash !== targetHash) history.replaceState(null, '', targetHash)
    } catch {}
    if (sectionId) {
      document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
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
    menuBtn.addEventListener('click', () => setDrawer(sidebar?.dataset.open !== 'true'))
  }
  if (backdrop) {
    backdrop.addEventListener('click', () => setDrawer(false))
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

  window.addEventListener('keydown', event => {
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
        setDrawer(false)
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
        else document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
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
