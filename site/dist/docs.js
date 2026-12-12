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
      langLabel: 'EN',
      langAria: 'Switch to English',
      themeLight: '浅色',
      themeDark: '深色',
      themeLightAria: '切换浅色主题',
      themeDarkAria: '切换深色主题',
      menuOpenAria: '打开文档目录',
      menuCloseAria: '关闭文档目录',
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
      langLabel: '中文',
      langAria: '切换到简体中文',
      themeLight: 'Light',
      themeDark: 'Dark',
      themeLightAria: 'Switch to light theme',
      themeDarkAria: 'Switch to dark theme',
      menuOpenAria: 'Open navigation menu',
      menuCloseAria: 'Close navigation menu',
    },
  }

  const GUIDES = [
    {
      id: 'guide',
      zh: {
        title: '快速开始与使用指南',
        lead: '安装 Weave、熟悉四视图画布、常用快捷键、图片附件与任务历史版本。',
        sections: [
          {
            id: 'install',
            heading: '安装与启动',
            blocks: [
              { type: 'p', text: '从 GitHub Releases（https://github.com/Bistutu/weave/releases）下载对应系统安装包，无需账号，打开即用：' },
              {
                type: 'table',
                headers: ['平台', '安装方式', '数据目录与端口'],
                rows: [
                  ['macOS 14+', '解压 Universal .zip（Apple Silicon & Intel），将 Weave.app 拖入「应用程序」', '~/Library/Application Support/Parallel/ · 回环端口 47633（演示 47634 / 预览 47635）'],
                  ['Windows', '解压 x64 / ARM64 绿色包，保持 Weave.exe 与 parallel-core.exe 同目录运行', '%APPDATA%\\Parallel\\（缺少运行库时安装 Edge WebView2 Runtime）'],
                  ['Linux Debian 12', '执行 sudo apt install ./weave_<version>_<arch>.deb 后从应用菜单打开', '$XDG_CONFIG_HOME/Parallel/（依赖 GTK 3 / WebKitGTK 4.1）'],
                ],
              },
              {
                type: 'code',
                lang: 'bash',
                text: `npm ci && npm run build
go build -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open`,
              },
              { type: 'callout', title: '主题与语言', text: '在「设置 → 通用」可随时切换简体中文 / English、浅色 / 深色 / 跟随系统，以及生动 / 轻柔 / 减弱三档动效。' },
            ],
          },
          {
            id: 'views',
            heading: '四视图与画布',
            blocks: [
              {
                type: 'ul',
                items: [
                  '任务导图：拖到卡片中央建子主题，拖到边缘排同级；支持折叠分支与已完成分组汇总。',
                  '依赖图：直观呈现前置与后续依赖，选中任意任务自动高亮完整上下游链路。',
                  '末端任务（L）：只看当前真正可执行的叶节点，完成后可一键返回来源导图位置。',
                  '状态看板：按待开始、进行中、等待中、待验收、受阻、已完成六列同步推进。',
                  '分支聚焦（F）与小地图（M）：随时隔离单条分支或缩放定位；5,000 项任务下维持 60 FPS 流畅交互。',
                ],
              },
            ],
          },
          {
            id: 'shortcuts',
            heading: '快捷键与批量编辑',
            blocks: [
              {
                type: 'table',
                headers: ['快捷键', '操作'],
                rows: [
                  ['⌘N / Ctrl+N', '快速新建任务（支持多行粘贴批量创建，单次最多 200 项）'],
                  ['Enter / Shift+Enter', '在下方 / 上方添加同级主题'],
                  ['Tab / Shift+Tab', '添加子主题 / 提升一级'],
                  ['F2 或双击卡片', '在画布就地编辑标题'],
                  ['D · Space', '标记完成或重开 · 展开或折叠分支'],
                  ['方向键 · Option/Alt+方向键', '在层级间移动焦点 · 调整顺序与层级'],
                  ['F / L / M', '聚焦分支 / 末端任务 / 小地图'],
                  ['⌘C / ⌘V（Ctrl+C / V）', '将分支复制为 Markdown / 将清单粘贴为子任务'],
                  ['⌘Z / ⇧⌘Z（Ctrl+Z / Y）', '统一撤销 / 重做（含删除分支与图片操作，保留 64 步 / 256 任务 / 128 MiB）'],
                  ['⌘F / ⌘K · ⌘, · ?', '搜索工作区 · 打开设置 · 快捷键速查'],
                ],
              },
            ],
          },
          {
            id: 'images-history',
            heading: '图片附件与历史版本',
            blocks: [
              {
                type: 'ul',
                items: [
                  '图片附件：支持拖拽、粘贴截图或选择上传 PNG / JPEG / WebP / GIF（每任务最多 8 张，单张最大 10 MB / 25 MP），内置左右键画廊预览与原图下载。',
                  '任务历史版本：每次手动或 Agent 修改都会在事务内保存旧版本；在任务详情点「历史」可随时对比或恢复（原位置失效时支持「仅恢复内容」）。',
                ],
              },
            ],
          },
        ],
      },
      en: {
        title: 'User Guide',
        lead: 'Install Weave, navigate all four synced views, master keyboard editing, and work with images and task revision history.',
        sections: [
          {
            id: 'install',
            heading: 'Install & Launch',
            blocks: [
              { type: 'p', text: 'Download prebuilt packages from GitHub Releases (https://github.com/Bistutu/weave/releases). No account required:' },
              {
                type: 'table',
                headers: ['Platform', 'Installation', 'Data Path & Loopback Port'],
                rows: [
                  ['macOS 14+', 'Unzip the Universal .zip (Apple Silicon & Intel) and drag Weave.app to Applications', '~/Library/Application Support/Parallel/ · Port 47633 (Demo 47634 / Preview 47635)'],
                  ['Windows', 'Unzip the x64 / ARM64 portable archive and keep Weave.exe beside parallel-core.exe', '%APPDATA%\\Parallel\\ (install Edge WebView2 Runtime if prompted)'],
                  ['Linux Debian 12', 'Run sudo apt install ./weave_<version>_<arch>.deb and launch Weave from your menu', '$XDG_CONFIG_HOME/Parallel/ (GTK 3 / WebKitGTK 4.1)'],
                ],
              },
              {
                type: 'code',
                lang: 'bash',
                text: `npm ci && npm run build
go build -trimpath -ldflags '-s -w' -o .parallel .
./.parallel -demo -open`,
              },
              { type: 'callout', title: 'Language & Theme', text: 'Switch instantly between English and Simplified Chinese, Light / Dark / System themes, and Expressive / Quiet / Reduced motion inside Settings → General.' },
            ],
          },
          {
            id: 'views',
            heading: 'Four Synced Views & Canvas',
            blocks: [
              {
                type: 'ul',
                items: [
                  'Task Map: Drop onto a card center to nest a child, or onto an edge to reorder siblings; fold branches and stack completed groups.',
                  'Dependency Graph: Visualize prerequisites and highlight upstream/downstream chains for any selected card.',
                  'Terminal Tasks (L): Filter down to actionable leaf nodes, then jump right back to your exact map scope.',
                  'Status Board: Track Todo, Doing, Waiting, Review, Blocked, and Done columns synced in real time.',
                  'Focus (F) & Minimap (M): Isolate a single branch or pan large maps smoothly — 60 FPS even at 5,000 tasks.',
                ],
              },
            ],
          },
          {
            id: 'shortcuts',
            heading: 'Keyboard Shortcuts & Editing',
            blocks: [
              {
                type: 'table',
                headers: ['Shortcut', 'Action'],
                rows: [
                  ['⌘N / Ctrl+N', 'Quick create task (batch paste up to 200 items in one transaction)'],
                  ['Enter / Shift+Enter', 'Add sibling below / above'],
                  ['Tab / Shift+Tab', 'Add child / outdent one level'],
                  ['F2 or Double-click', 'Inline-edit card title on canvas'],
                  ['D · Space', 'Toggle done · Fold or unfold branch'],
                  ['Arrows · Option/Alt+Arrows', 'Navigate hierarchy · Reorder or indent'],
                  ['F / L / M', 'Focus branch / Terminal leaves / Minimap'],
                  ['⌘C / ⌘V (Ctrl+C / V)', 'Copy branch as Markdown / Paste list as subtasks'],
                  ['⌘Z / ⇧⌘Z (Ctrl+Z / Y)', 'Unified Undo / Redo across edits, deletes, and images (64 ops / 256 tasks / 128 MiB)'],
                  ['⌘F / ⌘K · ⌘, · ?', 'Search workspace · Open Settings · Shortcut guide'],
                ],
              },
            ],
          },
          {
            id: 'images-history',
            heading: 'Images & Version History',
            blocks: [
              {
                type: 'ul',
                items: [
                  'Image Attachments: Drag, paste screenshots, or pick PNG, JPEG, WebP, or GIF (up to 8 per task, 10 MB / 25 MP max) with keyboard gallery preview and original download.',
                  'Task Version History: Every manual or Agent update snapshots the previous revision in SQLite; open History in Task Details to inspect or restore (including content-only restore).',
                ],
              },
            ],
          },
        ],
      },
    },
    {
      id: 'agent',
      zh: {
        title: '连接 AI Agent（MCP）',
        lead: '按单个项目授权本机 stdio MCP，默认只读，支持 Codex、Claude Desktop 与 Cursor，所有写入均可一键回滚。',
        sections: [
          {
            id: 'mcp-setup',
            heading: '三步安全接入',
            blocks: [
              {
                type: 'ul',
                items: [
                  '在 Weave 打开「设置 → Agent」，选择单个项目并开启 MCP（默认只读；需要写入时再勾选「允许创建和修改」）。',
                  '展开「查看配置」，复制自动生成的 JSON 或 Codex TOML 配置到本机客户端；凭证通过 WEAVE_AGENT_TOKEN 环境变量传递。',
                  '关闭 MCP、删除所选项目或退出 Weave 时，本次会话凭证立即失效。图片、备份、回收站与其他项目均不对 Agent 开放。',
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
                  ['parallel_list_projects', '只读', '查询当前已授权项目与 ID'],
                  ['parallel_list_tasks', '只读', '分页查询任务、父节点、前置依赖与版本号'],
                  ['parallel_get_task', '只读', '查询单项任务的备注、来源链接与完整详情'],
                  ['parallel_create_plan', '需开启写入', '单事务批量创建计划分支及前置关系（使用 requestId UUID 防重）'],
                  ['parallel_update_task', '需开启写入', '按最新 version 修改字段或完成任务，修改前自动保存历史版本'],
                ],
              },
              { type: 'callout', title: '随时回滚', text: 'Agent 的每次写入都会留存任务历史快照。在任务详情点击「历史」即可对比并恢复到修改前的版本。' },
            ],
          },
        ],
      },
      en: {
        title: 'AI Agents & MCP',
        lead: 'Connect Codex, Claude Desktop, or Cursor over local stdio MCP — scoped to one project, read-only by default, with full version history rollback.',
        sections: [
          {
            id: 'mcp-setup',
            heading: 'Three-Step Opt-In Setup',
            blocks: [
              {
                type: 'ul',
                items: [
                  'Open Settings → Agent in Weave, pick one project, and enable MCP (read-only by default; check "Allow creating and editing" only when needed).',
                  'Copy the generated JSON or Codex TOML config into your client. Credentials pass via the WEAVE_AGENT_TOKEN environment variable.',
                  'Disabling MCP, deleting the project, or quitting Weave revokes the token immediately. Images, backups, Trash, and other projects stay app-only.',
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
                  ['parallel_list_projects', 'Read-only', 'Inspect the authorized project and its ID'],
                  ['parallel_list_tasks', 'Read-only', 'Paginate tasks with parent, prerequisites, and version'],
                  ['parallel_get_task', 'Read-only', 'Read notes, source link, and full task details'],
                  ['parallel_create_plan', 'Write opt-in', 'Create a task branch with dependencies in one transaction (idempotent UUID requestId)'],
                  ['parallel_update_task', 'Write opt-in', 'Update fields or complete a task using its latest version'],
                ],
              },
              { type: 'callout', title: 'Non-Destructive Rollback', text: 'Every Agent write snapshots the previous revision in SQLite. Open History inside Task Details to inspect or restore anytime.' },
            ],
          },
        ],
      },
    },
    {
      id: 'faq',
      zh: {
        title: '备份、隐私与常见问题',
        lead: '了解 .parallel 完整备份、持久化回收站、本地优先安全承诺以及常见安装排查。',
        sections: [
          {
            id: 'backup-privacy',
            heading: '备份、回收站与隐私承诺',
            blocks: [
              {
                type: 'ul',
                items: [
                  '.parallel 完整备份：在「设置 → 数据与备份」通过 SQLite VACUUM INTO 生成独立快照，完整保留任务、依赖与原图附件；导入副本采用幂等回执避免重复写入。',
                  '持久化回收站：删除的任务分支连同图片保留在「设置 → 回收站」，重启后仍可恢复到原位或收集箱。',
                  '100% 本地优先、零遥测：所有数据留在你的本机 SQLite 文件中，无需账号，内嵌服务严格绑定 127.0.0.1 并采用每次运行独立的会话凭证。',
                ],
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
                  ['macOS 提示无法验证未签名预览版', '在访达中右键点击 Weave.app 选择「打开」，或在「系统设置 → 隐私与安全性」点击「仍要打开」。'],
                  ['Windows 提示缺少运行库', '安装 Microsoft Edge WebView2 Evergreen Runtime，并保持 Weave.exe 与 parallel-core.exe 在同一目录。'],
                  ['Debian 12 安装缺少依赖', '使用 sudo apt install ./weave_*.deb（而非裸 dpkg -i）自动安装 GTK 3 / WebKitGTK 4.1 依赖。'],
                  ['端口冲突或跨设备迁移', '命令行可传 -port 0 自动分配空闲端口（默认 47631）；迁移设备推荐导出 .parallel 完整备份后导入。'],
                ],
              },
            ],
          },
        ],
      },
      en: {
        title: 'Backup, Privacy & FAQ',
        lead: 'Full .parallel backups, persistent Trash recovery, local-first privacy guarantees, and practical troubleshooting.',
        sections: [
          {
            id: 'backup-privacy',
            heading: 'Backups, Trash & Local-First Privacy',
            blocks: [
              {
                type: 'ul',
                items: [
                  'Full .parallel Backups: Export a self-contained SQLite VACUUM INTO snapshot in Settings → Data & Backup (tasks, dependencies, and original images). Copy imports use idempotent receipts to prevent duplicates.',
                  'Persistent Trash: Deleted branches and images stay recoverable across restarts in Settings → Trash (restore in place or to Inbox).',
                  '100% Local-First & Zero Telemetry: All data remains in your local SQLite file with no accounts, no analytics, strict 127.0.0.1 loopback binding, and per-launch session tokens.',
                ],
              },
            ],
          },
          {
            id: 'common-questions',
            heading: 'Frequently Asked Questions',
            blocks: [
              {
                type: 'table',
                headers: ['Question', 'Answer'],
                rows: [
                  ['macOS blocks an unsigned preview build', 'Right-click Weave.app in Finder and choose Open, or approve once in System Settings → Privacy & Security → Open Anyway.'],
                  ['Windows reports missing WebView2', 'Install Microsoft Edge WebView2 Evergreen Runtime and keep Weave.exe alongside parallel-core.exe.'],
                  ['Debian 12 .deb dependency errors', 'Use sudo apt install ./weave_*.deb instead of bare dpkg -i so GTK 3 / WebKitGTK 4.1 install automatically.'],
                  ['Port conflicts or moving machines', 'Pass -port 0 on CLI to pick a free loopback port (default 47631). To migrate machines, export and import a .parallel backup.'],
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
    'views-and-canvas': 'guide',
    'keyboard-and-editing': 'guide',
    'images-and-history': 'guide',
    'agent-mcp': 'agent',
    'backup-and-privacy': 'faq',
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
    const ul = buildEl('ul', 'docs-nav-list')
    for (const guide of GUIDES) {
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
    navEl.append(ul)
  }

  function renderArticle() {
    if (!articleEl) return
    const ui = UI[currentLang]
    const index = GUIDES.findIndex(g => g.id === activeGuideId)
    const guide = GUIDES[index] || GUIDES[0]
    const content = guide[currentLang]

    document.title = `${content.title} · ${ui.pageTitlePrefix}`
    articleEl.textContent = ''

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
        } else if (block.type === 'callout') {
          const box = buildEl('div', 'docs-callout')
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
      if (b.items) parts.push(b.items.join(' '))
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
