(() => {
  // Interactive HTML Showcase & Documentation Visual Components for Weave
  // Zero external dependencies, 100% ui-tokens.css theme-aware, bilingual zh/en, accessible.

  const getLang = () => (document.documentElement.dataset.lang === 'en' ? 'en' : 'zh')

  const STATUS_META = {
    todo: { zh: '待开始', en: 'To Do', descZh: '尚未启动的任务，保持轻灰纸面底色，不抢视觉焦点。', descEn: 'Queued work in calm neutral gray so active work stands out.' },
    doing: { zh: '进行中', en: 'In Progress', descZh: '当前正在推进的重点步骤，以清透海蓝标示。', descEn: 'Active work highlighted in calm slate blue.' },
    waiting: { zh: '等待中', en: 'Waiting', descZh: '等待外部确认、回复或时机，以柔和暖琥珀提示。', descEn: 'Paused on an external reply or date, tinted in warm amber.' },
    review: { zh: '待验收', en: 'In Review', descZh: '已完成主体工作、等待复核或测试确认，使用淡紫标识。', descEn: 'Ready for QA or final check, marked in muted violet.' },
    blocked: { zh: '受阻', en: 'Blocked', descZh: '存在未完成的前置依赖时自动标记为受阻，前置完成后自动解除。', descEn: 'Auto-flagged whenever an upstream prerequisite is incomplete.' },
    done: { zh: '已完成', en: 'Done', descZh: '保持清晰可读的轻绿状态，不使用删除线破坏阅读体验。', descEn: 'Soft sage green with clean typography (no strikethrough clutter).' },
  }

  const STATE_ORDER = ['todo', 'doing', 'waiting', 'review', 'done']

  function el(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  // =========================================================================
  // 1. FOUR-VIEW SYNCED WORKSPACE SHOWCASE (used on homepage & docs)
  // =========================================================================
  function mountViewsDemo(container) {
    const state = {
      view: container.dataset.initialView || 'map',
      selectedId: 'api',
      tasks: [
        { id: 'spec', zh: '确认接口与数据结构', en: 'Confirm schema & API', branchZh: '核心开发', branchEn: 'Core Build', owner: 'Me', status: 'done', leaf: false, deps: [], priority: 1 },
        { id: 'api', zh: '实现本地 SQLite 存储层', en: 'Implement SQLite store', branchZh: '核心开发', branchEn: 'Core Build', owner: 'Codex', status: 'doing', leaf: true, deps: ['spec'], priority: 1 },
        { id: 'ui', zh: '完善双主题画布动效', en: 'Polish dual-theme canvas', branchZh: '核心开发', branchEn: 'Core Build', owner: 'Claude', status: 'review', leaf: true, deps: ['spec'], priority: 2 },
        { id: 'qa', zh: '运行端到端与截图回归', en: 'Run E2E & visual checks', branchZh: '发布验收', branchEn: 'Release QA', owner: 'Me', status: 'todo', leaf: true, deps: ['api', 'ui'], priority: 2 },
        { id: 'notes', zh: '整理更新日志与文档', en: 'Write changelog & docs', branchZh: '发布验收', branchEn: 'Release QA', owner: 'Me', status: 'waiting', leaf: true, deps: ['ui'], priority: 3 },
      ],
    }

    function effectiveStatus(task) {
      if (task.status === 'done') return 'done'
      const hasUnmetDep = task.deps.some(depId => {
        const dep = state.tasks.find(t => t.id === depId)
        return dep && dep.status !== 'done'
      })
      return hasUnmetDep ? 'blocked' : task.status
    }

    function isRelated(taskId, selectedId) {
      if (!selectedId) return false
      if (taskId === selectedId) return true
      const sel = state.tasks.find(t => t.id === selectedId)
      const cur = state.tasks.find(t => t.id === taskId)
      if (!sel || !cur) return false
      return sel.deps.includes(taskId) || cur.deps.includes(selectedId)
    }

    function cycleTask(task) {
      if (effectiveStatus(task) === 'blocked' && task.status !== 'done') {
        // Clicking a blocked task selects it so the user sees its unmet prerequisite
        state.selectedId = task.id
        render()
        return
      }
      const next = task.status === 'done' ? 'doing' : task.status === 'doing' ? 'review' : task.status === 'review' ? 'done' : 'doing'
      task.status = next
      state.selectedId = task.id
      render()
    }

    function render() {
      const lang = getLang()
      const zh = lang === 'zh'
      container.textContent = ''
      container.classList.add('wv-demo')

      const views = [
        { id: 'map', label: zh ? '任务导图' : 'Task Map', key: '1' },
        { id: 'dep', label: zh ? '依赖图' : 'Dependencies', key: '2' },
        { id: 'leaves', label: zh ? '末端任务' : 'Terminal Leaves', key: 'L' },
        { id: 'board', label: zh ? '状态看板' : 'Kanban Board', key: '4' },
      ]

      // Header chrome
      const bar = el('div', 'wv-demo-bar')
      const tabs = el('div', 'wv-view-tabs')
      tabs.setAttribute('role', 'tablist')
      tabs.setAttribute('aria-label', zh ? '切换同步视图' : 'Switch synced views')
      for (const v of views) {
        const btn = el('button', 'wv-view-tab')
        btn.type = 'button'
        btn.setAttribute('role', 'tab')
        btn.setAttribute('aria-selected', String(state.view === v.id))
        btn.dataset.viewTab = v.id
        btn.append(el('span', '', v.label))
        if (v.key === 'L') btn.append(el('kbd', 'wv-mini-kbd', 'L'))
        btn.addEventListener('click', () => {
          state.view = v.id
          render()
        })
        tabs.append(btn)
      }

      const doneCount = state.tasks.filter(t => t.status === 'done').length
      const blockedCount = state.tasks.filter(t => effectiveStatus(t) === 'blocked').length
      const badge = el('div', 'wv-demo-meta')
      badge.append(
        el('span', 'wv-meta-pill', zh ? `${doneCount}/${state.tasks.length} 已完成` : `${doneCount}/${state.tasks.length} done`),
        el('span', 'wv-meta-pill wv-meta-blocked', zh ? `${blockedCount} 受阻` : `${blockedCount} blocked`)
      )
      bar.append(tabs, badge)
      container.append(bar)

      // Stage
      const stage = el('div', 'wv-demo-stage')
      stage.dataset.activeView = state.view

      if (state.view === 'map') {
        const map = el('div', 'wv-mini-map')
        const root = el('div', 'wv-map-root')
        root.append(el('strong', '', zh ? 'Weave v0.8 发布' : 'Weave v0.8 Release'), el('span', '', `${doneCount}/${state.tasks.length}`))

        const branchesWrap = el('div', 'wv-map-branches')
        const branchNames = zh ? ['核心开发', '发布验收'] : ['Core Build', 'Release QA']
        branchNames.forEach((bName, bIdx) => {
          const lane = el('div', 'wv-map-lane')
          const head = el('div', 'wv-map-branch', bName)
          head.dataset.lane = String(bIdx + 1)
          const cards = el('div', 'wv-map-cards')
          const laneTasks = state.tasks.filter(t => (zh ? t.branchZh : t.branchEn) === bName)
          for (const task of laneTasks) {
            cards.append(renderTaskCard(task, zh, true))
          }
          lane.append(head, cards)
          branchesWrap.append(lane)
        })
        map.append(root, branchesWrap)
        stage.append(map)
      } else if (state.view === 'dep') {
        const depWrap = el('div', 'wv-dep-grid')
        const cols = [
          { title: zh ? '阶段 1 · 前置' : 'Stage 1 · Prereq', ids: ['spec'] },
          { title: zh ? '阶段 2 · 并行实施' : 'Stage 2 · Parallel', ids: ['api', 'ui'] },
          { title: zh ? '阶段 3 · 下游交付' : 'Stage 3 · Downstream', ids: ['qa', 'notes'] },
        ]
        for (const col of cols) {
          const colEl = el('div', 'wv-dep-col')
          colEl.append(el('div', 'wv-dep-head', col.title))
          const list = el('div', 'wv-dep-list')
          for (const id of col.ids) {
            const task = state.tasks.find(t => t.id === id)
            const card = renderTaskCard(task, zh, false)
            if (isRelated(task.id, state.selectedId)) card.dataset.chain = 'active'
            else card.dataset.chain = 'dim'
            list.append(card)
          }
          colEl.append(list)
          depWrap.append(colEl)
        }
        stage.append(depWrap)
      } else if (state.view === 'leaves') {
        const leavesWrap = el('div', 'wv-leaves-wrap')
        const intro = el('div', 'wv-leaves-note', zh
          ? '已平铺当前范围的 4 个可执行末端任务（已自动隐藏父节点）— 点击任意卡片推进状态'
          : 'Flattened 4 actionable leaf tasks (parent nodes hidden) — click any card to advance status')
        const grid = el('div', 'wv-leaves-grid')
        for (const task of state.tasks.filter(t => t.leaf)) {
          grid.append(renderTaskCard(task, zh, true))
        }
        leavesWrap.append(intro, grid)
        stage.append(leavesWrap)
      } else if (state.view === 'board') {
        const board = el('div', 'wv-mini-board')
        const cols = [
          { key: 'todo', label: zh ? '待开始 / 受阻' : 'To Do / Blocked', match: s => s === 'todo' || s === 'blocked' },
          { key: 'doing', label: zh ? '进行中' : 'In Progress', match: s => s === 'doing' },
          { key: 'waiting', label: zh ? '等待 / 验收' : 'Waiting / Review', match: s => s === 'waiting' || s === 'review' },
          { key: 'done', label: zh ? '已完成' : 'Done', match: s => s === 'done' },
        ]
        for (const col of cols) {
          const colTasks = state.tasks.filter(t => col.match(effectiveStatus(t)))
          const colEl = el('div', 'wv-board-col')
          const head = el('div', 'wv-board-head')
          head.append(el('span', '', col.label), el('em', '', String(colTasks.length)))
          const list = el('div', 'wv-board-list')
          for (const task of colTasks) {
            list.append(renderTaskCard(task, zh, false))
          }
          colEl.append(head, list)
          board.append(colEl)
        }
        stage.append(board)
      }

      container.append(stage)

      // Footer interactive prompt
      const selTask = state.tasks.find(t => t.id === state.selectedId) || state.tasks[1]
      const selEff = effectiveStatus(selTask)
      const foot = el('div', 'wv-demo-foot')
      let tipText
      if (selEff === 'blocked') {
        const unmet = selTask.deps
          .map(id => state.tasks.find(t => t.id === id))
          .filter(t => t && t.status !== 'done')
          .map(t => (zh ? t.zh : t.en))
          .join('、')
        tipText = zh
          ? `「${selTask.zh}」因前置任务（${unmet}）未完成而自动受阻；把前置标记完成后会自动解锁。`
          : `"${selTask.en}" is auto-blocked by unfinished prerequisites (${unmet}). Complete them to unlock.`
      } else {
        tipText = zh
          ? `点击卡片可推进状态，或在上方切换四种视图——所有视图共享同一份本地 SQLite 状态。`
          : `Click any card to advance its status, or switch views above — all four share one live local state.`
      }
      const toggleBtn = el('button', 'wv-demo-action', selTask.status === 'done'
        ? (zh ? `重开「${selTask.zh}」` : `Reopen "${selTask.en}"`)
        : (zh ? `完成「${selTask.zh}」` : `Mark "${selTask.en}" done`))
      toggleBtn.type = 'button'
      toggleBtn.addEventListener('click', () => {
        selTask.status = selTask.status === 'done' ? 'doing' : 'done'
        render()
      })
      foot.append(el('span', 'wv-foot-tip', tipText), toggleBtn)
      container.append(foot)
    }

    function renderTaskCard(task, zh, showLeafBar) {
      const eff = effectiveStatus(task)
      const btn = el('button', 'wv-task-card')
      btn.type = 'button'
      btn.dataset.state = eff
      btn.dataset.selected = String(state.selectedId === task.id)
      if (showLeafBar && task.leaf) btn.dataset.leaf = 'true'

      const top = el('span', 'wv-card-top')
      const st = el('span', 'wv-card-status', STATUS_META[eff][zh ? 'zh' : 'en'])
      const meta = el('span', 'wv-card-owner', `P${task.priority} · ${task.owner}`)
      top.append(st, meta)

      const title = el('strong', 'wv-card-title', zh ? task.zh : task.en)
      btn.append(top, title)
      btn.addEventListener('click', () => cycleTask(task))
      return btn
    }

    render()
    return render
  }

  // =========================================================================
  // 2. SIX-STATUS & CARD ANATOMY INSPECTOR (docs)
  // =========================================================================
  function mountStatusAnatomy(container) {
    let active = 'doing'
    function render() {
      const zh = getLang() === 'zh'
      container.textContent = ''
      container.classList.add('wv-demo', 'wv-anatomy')

      const grid = el('div', 'wv-status-grid')
      for (const key of ['todo', 'doing', 'waiting', 'review', 'blocked', 'done']) {
        const meta = STATUS_META[key]
        const card = el('button', 'wv-task-card')
        card.type = 'button'
        card.dataset.state = key
        card.dataset.selected = String(active === key)
        card.setAttribute('aria-pressed', String(active === key))
        const top = el('span', 'wv-card-top')
        top.append(el('span', 'wv-card-status', meta[zh ? 'zh' : 'en']), el('span', 'wv-card-owner', key))
        card.append(top, el('strong', 'wv-card-title', zh ? `${meta.zh}示例卡片` : `${meta.en} Card`))
        card.addEventListener('click', () => { active = key; render() })
        grid.append(card)
      }

      const info = el('div', 'wv-anatomy-caption')
      const cur = STATUS_META[active]
      info.append(
        el('strong', '', `${cur[zh ? 'zh' : 'en']} (${active})`),
        el('span', '', zh ? cur.descZh : cur.descEn)
      )
      container.append(grid, info)
    }
    render()
    return render
  }

  // =========================================================================
  // 3. DRAG DROP-ZONE & BRANCH FOCUS INTERACTIVE VISUALIZER (docs)
  // =========================================================================
  function mountDropZoneDemo(container) {
    let mode = 'child'
    function render() {
      const zh = getLang() === 'zh'
      container.textContent = ''
      container.classList.add('wv-demo', 'wv-drop-demo')

      const modes = [
        { id: 'child', zh: '拖到卡片中央 → 建子主题', en: 'Drop on Center → Nest Child' },
        { id: 'sibling', zh: '拖到上下边缘 → 插为同级', en: 'Drop on Edge → Reorder Sibling' },
        { id: 'focus', zh: '按 F 聚焦分支 → 隔绝干扰', en: 'Press F → Focus Single Branch' },
      ]

      const bar = el('div', 'wv-demo-bar')
      const tabs = el('div', 'wv-view-tabs')
      tabs.setAttribute('role', 'tablist')
      for (const m of modes) {
        const b = el('button', 'wv-view-tab', zh ? m.zh : m.en)
        b.type = 'button'
        b.setAttribute('role', 'tab')
        b.setAttribute('aria-selected', String(mode === m.id))
        b.addEventListener('click', () => { mode = m.id; render() })
        tabs.append(b)
      }
      bar.append(tabs)
      container.append(bar)

      const stage = el('div', 'wv-drop-stage')
      stage.dataset.mode = mode

      if (mode === 'child' || mode === 'sibling') {
        const leftCard = el('div', 'wv-drop-target')
        leftCard.dataset.zone = mode
        if (mode === 'sibling') {
          leftCard.append(el('div', 'wv-edge-line wv-edge-top', zh ? '插入到上方同级' : 'Insert sibling above'))
        }
        const core = el('div', 'wv-task-card wv-drop-core')
        core.dataset.state = 'doing'
        core.append(
          el('span', 'wv-card-status', zh ? '进行中' : 'In Progress'),
          el('strong', 'wv-card-title', zh ? '发布准备' : 'Release Prep')
        )
        if (mode === 'child') {
          core.append(el('span', 'wv-drop-badge', zh ? '松手成为子主题' : 'Drop to nest as child'))
        }
        leftCard.append(core)

        const arrow = el('div', 'wv-drop-arrow', '→')

        const result = el('div', 'wv-drop-result')
        if (mode === 'child') {
          const parent = el('div', 'wv-mini-node', zh ? '发布准备' : 'Release Prep')
          const child = el('div', 'wv-mini-node wv-mini-child', zh ? '核对校验和' : 'Verify SHA-256')
          result.append(parent, el('span', 'wv-drop-connector', '↳'), child)
        } else {
          const first = el('div', 'wv-mini-node wv-mini-child', zh ? '核对校验和' : 'Verify SHA-256')
          const second = el('div', 'wv-mini-node', zh ? '发布准备' : 'Release Prep')
          result.append(first, second)
        }
        stage.append(leftCard, arrow, result)
      } else {
        const focusBox = el('div', 'wv-focus-preview')
        const crumb = el('div', 'wv-focus-crumb', zh ? '全部项目 / Weave v0.8 / ▸ 发布验收（按 F 或 Esc 退出）' : 'All Projects / Weave v0.8 / ▸ Release QA (F or Esc to exit)')
        const row = el('div', 'wv-focus-row')
        const activeBranch = el('div', 'wv-task-card')
        activeBranch.dataset.state = 'doing'
        activeBranch.append(el('span', 'wv-card-status', zh ? '聚焦分支' : 'Focused'), el('strong', 'wv-card-title', zh ? '发布验收' : 'Release QA'))
        const foldedDone = el('div', 'wv-done-summary', zh ? '✓ 3 项已完成（已自动汇总）' : '✓ 3 done (auto-folded)')
        row.append(activeBranch, foldedDone)
        focusBox.append(crumb, row)
        stage.append(focusBox)
      }

      container.append(stage)
    }
    render()
    return render
  }

  // =========================================================================
  // 4. LOCAL-FIRST ARCHITECTURE & BACKUP DATA FLOW DIAGRAM (docs)
  // =========================================================================
  function mountArchDiagram(container) {
    let selectedNode = 'sqlite'
    const nodes = [
      {
        id: 'ui',
        tagZh: '桌面窗口', tagEn: 'Desktop UI',
        titleZh: 'Vue 3 + Canvas 2D', titleEn: 'Vue 3 + Canvas 2D',
        detailZh: 'macOS WKWebView / Windows WebView2 / Linux WebKitGTK。启动包严格控制在 65 KiB gzip 内，5,000 任务仍保持 60 FPS。',
        detailEn: 'Native macOS WKWebView, Windows WebView2, or Linux WebKitGTK. Startup bundle stays under 65 KiB gzipped with 60 FPS at 5,000 tasks.',
      },
      {
        id: 'core',
        tagZh: '本地回环', tagEn: 'Loopback Only',
        titleZh: 'Go 服务 (127.0.0.1)', titleEn: 'Go Core (127.0.0.1)',
        detailZh: '仅监听 127.0.0.1 本机回环端口（正式 47633 / 演示 47634 / 预览 47635），每次启动生成独立会话凭证，零外网遥测。',
        detailEn: 'Binds strictly to 127.0.0.1 (47633 prod / 47634 demo / 47635 preview) with per-launch session tokens and zero outbound telemetry.',
      },
      {
        id: 'sqlite',
        tagZh: '单文件数据库', tagEn: 'Single-File DB',
        titleZh: 'SQLite workspace.db', titleEn: 'SQLite workspace.db',
        detailZh: '所有项目、任务、依赖、原图附件、回收站与历史版本均以事务写入本地 SQLite，关闭应用前提供 5 秒优雅落盘。',
        detailEn: 'Projects, tasks, dependencies, full-res images, Trash, and Version History live transactionally in one SQLite file.',
      },
      {
        id: 'backup',
        tagZh: '离线可迁移', tagEn: 'Portable Backup',
        titleZh: '.parallel / JSON', titleEn: '.parallel / JSON',
        detailZh: '通过 SQLite VACUUM INTO 一键导出完整 .parallel 快照（含原图），导入副本带幂等回执保护，永不覆盖现有项目。',
        detailEn: 'SQLite VACUUM INTO exports a self-contained .parallel snapshot (including images); Copy Import uses idempotent receipts.',
      },
    ]

    function render() {
      const zh = getLang() === 'zh'
      container.textContent = ''
      container.classList.add('wv-demo', 'wv-arch')

      const flow = el('div', 'wv-flow-row')
      nodes.forEach((n, idx) => {
        const btn = el('button', 'wv-flow-node')
        btn.type = 'button'
        btn.dataset.selected = String(selectedNode === n.id)
        btn.setAttribute('aria-pressed', String(selectedNode === n.id))
        btn.append(el('span', 'wv-flow-tag', zh ? n.tagZh : n.tagEn), el('strong', '', zh ? n.titleZh : n.titleEn))
        btn.addEventListener('click', () => { selectedNode = n.id; render() })
        flow.append(btn)
        if (idx < nodes.length - 1) flow.append(el('span', 'wv-flow-arrow', '→'))
      })

      const active = nodes.find(n => n.id === selectedNode) || nodes[2]
      const cap = el('div', 'wv-anatomy-caption')
      cap.append(el('strong', '', zh ? active.titleZh : active.titleEn), el('span', '', zh ? active.detailZh : active.detailEn))
      container.append(flow, cap)
    }
    render()
    return render
  }

  // =========================================================================
  // 5. MCP SECURITY BOUNDARY DIAGRAM (docs)
  // =========================================================================
  function mountMcpDiagram(container) {
    let writeEnabled = false
    function render() {
      const zh = getLang() === 'zh'
      container.textContent = ''
      container.classList.add('wv-demo', 'wv-mcp')

      const bar = el('div', 'wv-demo-bar')
      bar.append(el('span', 'wv-mcp-heading', zh ? '权限边界示意（点击切换模式）' : 'Permission Boundary (Toggle Mode)'))
      const modeBtn = el('button', 'wv-demo-action', writeEnabled
        ? (zh ? '当前：只读 + 允许写入' : 'Mode: Read + Write')
        : (zh ? '当前：默认只读（推荐）' : 'Mode: Read-Only (Default)'))
      modeBtn.type = 'button'
      modeBtn.addEventListener('click', () => { writeEnabled = !writeEnabled; render() })
      bar.append(modeBtn)

      const cols = el('div', 'wv-mcp-grid')

      const c1 = el('div', 'wv-mcp-zone')
      c1.dataset.tone = 'allow'
      c1.append(
        el('div', 'wv-mcp-zone-title', zh ? '✓ 已授权（单个项目）' : '✓ Authorized (1 Project)'),
        el('ul', 'wv-mcp-list', '')
      )
      const ul1 = c1.querySelector('ul')
      const allowed = [
        zh ? 'parallel_list_projects（只读）' : 'parallel_list_projects (read)',
        zh ? 'parallel_list_tasks（分页查询）' : 'parallel_list_tasks (read)',
        zh ? 'parallel_get_task（备注与依赖）' : 'parallel_get_task (read)',
      ]
      if (writeEnabled) {
        allowed.push(
          zh ? 'parallel_create_plan（幂等建树）' : 'parallel_create_plan (write)',
          zh ? 'parallel_update_task（写入前留存历史）' : 'parallel_update_task (write + history)'
        )
      }
      for (const item of allowed) ul1.append(el('li', '', item))

      const c2 = el('div', 'wv-mcp-zone')
      c2.dataset.tone = 'deny'
      c2.append(
        el('div', 'wv-mcp-zone-title', zh ? '✕ 永不对 Agent 开放' : '✕ Always App-Only'),
        el('ul', 'wv-mcp-list', '')
      )
      const ul2 = c2.querySelector('ul')
      const denied = zh
        ? ['工作区内的其他未授权项目', '任务图片附件原图与缩略图', '.parallel 备份与回收站', '关闭 MCP 或退出后自动失效的临时 Token']
        : ['All other projects in workspace', 'Task image attachments & thumbnails', '.parallel backups & persistent Trash', 'Token auto-revoked on close/quit']
      for (const item of denied) ul2.append(el('li', '', item))

      cols.append(c1, c2)
      container.append(bar, cols)
    }
    render()
    return render
  }

  // =========================================================================
  // 6. OS-AWARE SHORTCUT CHEAT SHEET (docs)
  // =========================================================================
  function mountShortcutsTable(container) {
    let os = (navigator.platform || navigator.userAgent || '').toLowerCase().includes('mac') ? 'mac' : 'win'
    const groups = [
      {
        zh: '创建与层级', en: 'Creation & Hierarchy',
        rows: [
          { zh: '快速新建任务（支持批量粘贴最多 200 项）', en: 'Quick create task (batch paste up to 200 items)', mac: ['⌘', 'N'], win: ['Ctrl', 'N'] },
          { zh: '在下方 / 上方添加同级任务', en: 'Add sibling below / above', mac: ['Enter', '/', '⇧', 'Enter'], win: ['Enter', '/', 'Shift', 'Enter'] },
          { zh: '添加子任务 / 提升一级', en: 'Add child / Outdent one level', mac: ['Tab', '/', '⇧', 'Tab'], win: ['Tab', '/', 'Shift', 'Tab'] },
          { zh: '调整同级顺序或升降层级', en: 'Reorder siblings or adjust depth', mac: ['⌥', '↑ ↓ ← →'], win: ['Alt', '↑ ↓ ← →'] },
        ],
      },
      {
        zh: '画布与多视图', en: 'Canvas & Synced Views',
        rows: [
          { zh: '展开或折叠当前分支', en: 'Fold or unfold branch', mac: ['Space'], win: ['Space'] },
          { zh: '聚焦当前分支 / 切换末端任务 / 切换小地图', en: 'Focus branch / Terminal leaves / Minimap', mac: ['F', '·', 'L', '·', 'M'], win: ['F', '·', 'L', '·', 'M'] },
          { zh: '展开或收起右侧任务详情', en: 'Toggle right-hand Task Inspector', mac: ['I'], win: ['I'] },
          { zh: '缩放画布 / 适应画布 / 重置 100%', en: 'Zoom / Fit canvas / Reset 100%', mac: ['⌘', '+/-', '·', '⌘', '0', '·', '⌘', '1'], win: ['Ctrl', '+/-', '·', 'Ctrl', '0', '·', 'Ctrl', '1'] },
          { zh: '多选卡片', en: 'Multi-select cards', mac: ['⌘', 'Click', '/', '⇧', 'Space'], win: ['Ctrl', 'Click', '/', 'Shift', 'Space'] },
        ],
      },
      {
        zh: '编辑、标记与全局', en: 'Editing, Marks & Global',
        rows: [
          { zh: '画布就地编辑标题', en: 'Edit card title inline', mac: ['F2', '/', '⌘', 'Enter'], win: ['F2', '/', 'Ctrl', 'Enter'] },
          { zh: '标记完成或重开（导图与看板均支持）', en: 'Toggle done or reopen (Map & Board)', mac: ['D'], win: ['D'] },
          { zh: '删除当前选中或聚焦卡片（带确认与回收站）', en: 'Delete selected/focused card (with confirm & Trash)', mac: ['Delete', '/', '⌫'], win: ['Delete', '/', 'Backspace'] },
          { zh: '重要等级（1–4，0 清除）/ 表情标记', en: 'Priority (1–4, 0 clear) / Emoji mark', mac: ['1–4', '·', '0', '/', 'E'], win: ['1–4', '·', '0', '/', 'E'] },
          { zh: '复制 Markdown / 粘贴清单为子任务', en: 'Copy as Markdown / Paste list as subtasks', mac: ['⌘', 'C', '/', '⌘', 'V'], win: ['Ctrl', 'C', '/', 'Ctrl', 'V'] },
          { zh: '统一撤销 / 重做（含删除与图片）', en: 'Unified Undo / Redo (edits, deletes & images)', mac: ['⌘', 'Z', '/', '⇧', '⌘', 'Z'], win: ['Ctrl', 'Z', '/', 'Ctrl', 'Y'] },
          { zh: '全局搜索 / 打开设置 / 快捷键面板', en: 'Search / Open Settings / Shortcut guide', mac: ['⌘', 'K', '·', '⌘', ',', '·', '?'], win: ['Ctrl', 'K', '·', 'Ctrl', ',', '·', '?'] },
        ],
      },
    ]

    function renderKeys(keys) {
      const span = el('span', 'wv-keycaps')
      for (const k of keys) {
        if (k === '/' || k === '·') span.append(el('span', 'wv-key-sep', k))
        else span.append(el('kbd', '', k))
      }
      return span
    }

    function render() {
      const zh = getLang() === 'zh'
      container.textContent = ''
      container.classList.add('wv-demo', 'wv-shortcuts')

      const bar = el('div', 'wv-demo-bar')
      bar.append(el('span', 'wv-mcp-heading', zh ? '按你的系统查看按键' : 'Select your platform'))
      const tabs = el('div', 'wv-view-tabs')
      tabs.setAttribute('role', 'tablist')
      for (const p of [{ id: 'mac', label: 'macOS' }, { id: 'win', label: 'Windows / Linux' }]) {
        const b = el('button', 'wv-view-tab', p.label)
        b.type = 'button'
        b.setAttribute('role', 'tab')
        b.setAttribute('aria-selected', String(os === p.id))
        b.addEventListener('click', () => { os = p.id; render() })
        tabs.append(b)
      }
      bar.append(tabs)
      container.append(bar)

      const body = el('div', 'wv-sc-groups')
      for (const g of groups) {
        const sec = el('div', 'wv-sc-group')
        sec.append(el('div', 'wv-sc-head', zh ? g.zh : g.en))
        for (const r of g.rows) {
          const row = el('div', 'wv-sc-row')
          row.append(el('span', 'wv-sc-action', zh ? r.zh : r.en), renderKeys(os === 'mac' ? r.mac : r.win))
          sec.append(row)
        }
        body.append(sec)
      }
      container.append(body)
    }
    render()
    return render
  }

  // Registry & Auto-mount API
  const MOUNT_MAP = {
    'views-sync': mountViewsDemo,
    'status-anatomy': mountStatusAnatomy,
    'drop-zone': mountDropZoneDemo,
    'local-arch': mountArchDiagram,
    'mcp-boundary': mountMcpDiagram,
    'shortcuts-sheet': mountShortcutsTable,
  }

  const mountedRerenders = new WeakMap()

  function mountAll(root = document) {
    const hosts = [...root.querySelectorAll('[data-weave-demo]')]
    for (const host of hosts) {
      const kind = host.dataset.weaveDemo
      const fn = MOUNT_MAP[kind]
      if (!fn) continue
      const rerender = fn(host)
      mountedRerenders.set(host, rerender)
    }
  }

  function rerenderAll() {
    for (const host of document.querySelectorAll('[data-weave-demo]')) {
      const fn = mountedRerenders.get(host)
      if (fn) fn()
    }
  }

  window.WeaveDemos = { mountAll, rerenderAll }
  window.addEventListener('weave:lang-change', rerenderAll)
  window.addEventListener('weave:theme-change', rerenderAll)

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => mountAll())
  } else {
    mountAll()
  }
})()
