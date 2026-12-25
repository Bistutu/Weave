(() => {
  // Interactive HTML Showcase & Documentation Visual Components for Weave
  // Zero external dependencies, 100% XSS-safe (createElement/textContent),
  // theme-token aware, bilingual zh/en, accessible, reduced-motion compliant.

  const getLang = () => (document.documentElement.dataset.lang === 'en' ? 'en' : 'zh')
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const darkScheme = matchMedia('(prefers-color-scheme: dark)')

  function isDarkMode() {
    const explicit = document.documentElement.dataset.theme
    if (explicit === 'dark') return true
    if (explicit === 'light') return false
    return darkScheme.matches
  }

  const STATUS_META = {
    todo: {
      zh: '待开始', en: 'To Do', criteria: '0/3', criteriaDone: 0, criteriaTotal: 3,
      descZh: '默认态保持纸面安静：标题旁以语义圆圈按钮呈现，悬停或选中时展开状态选单；父卡片自动汇总子孙进度。',
      descEn: 'Decluttered calm default: shows a quiet semantic circle beside the title and reveals the full status menu on hover or focus; parent cards roll up progress.',
    },
    doing: {
      zh: '进行中', en: 'In Progress', criteria: '2/3', criteriaDone: 2, criteriaTotal: 3,
      descZh: '当前推进的重点步骤，以清透海蓝标示；被 AI Agent 租约认领时附加克制运行圆点，支持 ⇧F 专注计时与验收清单进度（2/3）。',
      descEn: 'Active work tinted in calm slate blue, with a quiet live dot when claimed by an AI Agent lease, ⇧F Focus Timer logging, and acceptance criteria progress (2/3).',
    },
    waiting: {
      zh: '等待中', en: 'Waiting', criteria: '1/3', criteriaDone: 1, criteriaTotal: 3,
      descZh: '等待外部确认、回复或延后日期（defer_until），以柔和暖琥珀提示。',
      descEn: 'Paused on an external reply or defer date, tinted in warm amber.',
    },
    review: {
      zh: '待验收', en: 'In Review', criteria: '3/3', criteriaDone: 3, criteriaTotal: 3,
      descZh: '已完成主体工作或由 Agent 经 15 个核心 weave_* 工具提交 Diff/测试与验收证据，在 Agent 指挥台按 J/K/A/R 一键验收解锁下游。',
      descEn: 'Ready for QA or HITL Agent review (with branch, commit, diff/tests, and criteria) — triage in Agent Cockpit with J/K/A/R to unblock downstream tasks.',
    },
    blocked: {
      zh: '受阻', en: 'Blocked', criteria: '1/3', criteriaDone: 1, criteriaTotal: 3,
      descZh: '存在未完成的前置依赖（blocks）时自动标记为受阻，前置通过或完成后自动解除并高亮提醒。',
      descEn: 'Auto-flagged whenever an upstream prerequisite is incomplete; clears automatically once resolved with a brief unlock highlight.',
    },
    done: {
      zh: '已完成', en: 'Done', criteria: '3/3', criteriaDone: 3, criteriaTotal: 3,
      descZh: '保持清晰可读的轻绿状态与清晰选中描边，不使用删除线破坏阅读体验；同步计入 14 天推进节奏统计。',
      descEn: 'Soft sage green with crisp selection outline and clean typography (no strikethrough clutter), logged into 14-day velocity stats.',
    },
  }

  const IS_MAC = (navigator.platform || navigator.userAgent || '').toLowerCase().includes('mac')

  function el(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  // Shared sliding segmented pill helper (compositor-only transform FLIP, zero forced reflow)
  function attachSlidingThumb(tablist, activeSelector, thumbState) {
    if (!tablist) return
    const activeBtn = tablist.querySelector(activeSelector)
    if (!activeBtn) return

    tablist.style.position = 'relative'
    const buttons = [...tablist.querySelectorAll('button')]
    for (const btn of buttons) {
      btn.style.position = 'relative'
      btn.style.zIndex = '1'
    }

    let thumb = tablist.querySelector('.wv-seg-thumb')
    if (!thumb) {
      thumb = el('span', 'wv-seg-thumb')
      thumb.setAttribute('aria-hidden', 'true')
      tablist.prepend(thumb)
    }

    function applyGeometry(instant) {
      if (!activeBtn.isConnected || !tablist.isConnected) return
      const w = activeBtn.offsetWidth
      const h = activeBtn.offsetHeight
      if (w === 0 || h === 0) {
        thumb.style.opacity = '0'
        return
      }
      const next = { x: activeBtn.offsetLeft, y: activeBtn.offsetTop, w, h }
      const prev = thumbState.rect

      if (typeof thumb.getAnimations === 'function') {
        for (const anim of thumb.getAnimations()) anim.cancel()
      }
      thumb.style.opacity = '1'
      thumb.style.width = `${next.w}px`
      thumb.style.height = `${next.h}px`
      thumb.style.transformOrigin = '0 0'
      thumb.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)`

      if (
        !instant &&
        !reducedMotion.matches &&
        prev &&
        (prev.x !== next.x || prev.y !== next.y || prev.w !== next.w || prev.h !== next.h) &&
        typeof thumb.animate === 'function'
      ) {
        const sx = next.w > 0 ? prev.w / next.w : 1
        const sy = next.h > 0 ? prev.h / next.h : 1
        thumb.animate(
          [
            { transform: `translate3d(${prev.x}px, ${prev.y}px, 0) scale(${sx}, ${sy})` },
            { transform: `translate3d(${next.x}px, ${next.y}px, 0) scale(1, 1)` },
          ],
          { duration: 220, easing: 'cubic-bezier(0.77, 0, 0.175, 1)' },
        )
      }

      thumbState.rect = next
      tablist.dataset.hasThumb = 'true'
      for (const btn of buttons) {
        if (btn === activeBtn) {
          btn.dataset.segActive = 'true'
          btn.style.background = 'transparent'
          btn.style.boxShadow = 'none'
        } else {
          delete btn.dataset.segActive
        }
      }
    }

    requestAnimationFrame(() => applyGeometry(false))
    if (typeof ResizeObserver === 'function') {
      if (thumbState.ro) thumbState.ro.disconnect()
      const ro = new ResizeObserver(() => applyGeometry(true))
      ro.observe(tablist)
      thumbState.ro = ro
    }
  }

  function animateStageEnter(elNode) {
    if (!elNode || reducedMotion.matches) return
    elNode.classList.add('wv-stage-enter')
  }

  function createCriteriaIndicator(done, total, zh) {
    const wrap = el('span', 'wv-card-criteria')
    wrap.dataset.criteria = `${done}/${total}`
    wrap.setAttribute('aria-label', zh ? `验收清单 ${done}/${total}` : `Acceptance criteria ${done}/${total}`)
    wrap.style.display = 'inline-flex'
    wrap.style.alignItems = 'center'
    wrap.style.gap = '6px'
    wrap.style.marginTop = '2px'
    wrap.style.fontSize = '0.7rem'
    wrap.style.fontWeight = '600'
    wrap.style.fontVariantNumeric = 'tabular-nums'
    wrap.style.color = 'var(--page-muted, #5c6870)'

    const track = el('span', 'wv-criteria-track')
    track.setAttribute('aria-hidden', 'true')
    track.style.display = 'inline-flex'
    track.style.gap = '2px'
    for (let i = 0; i < total; i++) {
      const seg = el('span', 'wv-criteria-seg')
      seg.style.width = '10px'
      seg.style.height = '3px'
      seg.style.borderRadius = '999px'
      seg.style.background = i < done
        ? 'var(--card-fg, var(--page-accent, #324e78))'
        : (isDarkMode() ? 'rgba(255, 255, 255, 0.14)' : 'rgba(35, 42, 46, 0.12)')
      track.append(seg)
    }

    const label = el('span', 'wv-criteria-count', `${done}/${total}`)
    wrap.append(track, label)
    return wrap
  }

  // Bind keyboard ArrowLeft/ArrowRight navigation for accessible tablists
  function bindTablistArrows(tablist, onMove) {
    tablist.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return
      const btns = [...tablist.querySelectorAll('[role="tab"]')]
      const curIdx = btns.indexOf(document.activeElement)
      if (curIdx < 0 || btns.length < 2) return
      event.preventDefault()
      let nextIdx = curIdx
      if (event.key === 'ArrowRight') nextIdx = (curIdx + 1) % btns.length
      else if (event.key === 'ArrowLeft') nextIdx = (curIdx - 1 + btns.length) % btns.length
      else if (event.key === 'Home') nextIdx = 0
      else if (event.key === 'End') nextIdx = btns.length - 1
      onMove(nextIdx)
    })
  }

  // =========================================================================
  // 1. SYNCED WORKSPACE SHOWCASE (used on homepage & docs)
  //    Mainline capabilities:
  //    - Map (Flextree / Two-Sided / Org-Chart), Dependency Graph, Leaves,
  //      Kanban Board, AND 14-day interactive Timeline (overdue + unscheduled)
  //    - Live HITL Agent Review (Approve -> real-time downstream unlock pulse)
  //    - ⌘K / Ctrl+K Quick Command Bar
  // =========================================================================
  const viewsDemoControllers = new WeakMap()

  function createInitialTasks() {
    return [
      {
        id: 'spec', zh: '确认接口与数据结构', en: 'Confirm schema & API',
        branchZh: '核心开发', branchEn: 'Core Build', owner: 'Me', status: 'done', leaf: false, deps: [], priority: 1,
        criteria: [3, 3], startDay: 1, endDay: 3, overdue: false, unscheduled: false,
      },
      {
        id: 'api', zh: '实现本地 SQLite 存储层', en: 'Implement SQLite store',
        branchZh: '核心开发', branchEn: 'Core Build', owner: 'Codex', status: 'doing', leaf: true, deps: ['spec'], priority: 1,
        criteria: [2, 3], startDay: 3, endDay: 8, overdue: false, unscheduled: false,
        agentRun: { agent: 'Codex', branch: 'feat/wal-pool', commit: '8f2c10a', diff: '+214 -41', tests: '36/36 PASS', ttl: '14:28' },
      },
      {
        id: 'ui', zh: '完善双主题画布动效', en: 'Polish dual-theme canvas',
        branchZh: '核心开发', branchEn: 'Core Build', owner: 'Claude', status: 'review', leaf: true, deps: ['spec'], priority: 2,
        criteria: [3, 3], startDay: 2, endDay: 4, overdue: true, unscheduled: false,
        agentRun: { agent: 'Claude', branch: 'feat/canvas-lod', commit: 'a4c91e2', diff: '+148 -32', tests: '42/42 PASS', ttl: 'Ready' },
      },
      {
        id: 'qa', zh: '运行端到端与截图回归', en: 'Run E2E & visual checks',
        branchZh: '发布验收', branchEn: 'Release QA', owner: 'Me', status: 'todo', leaf: true, deps: ['api', 'ui'], priority: 2,
        criteria: [0, 3], startDay: null, endDay: null, overdue: false, unscheduled: true,
      },
      {
        id: 'notes', zh: '整理更新日志与文档', en: 'Write changelog & docs',
        branchZh: '发布验收', branchEn: 'Release QA', owner: 'Me', status: 'waiting', leaf: true, deps: ['ui'], priority: 3,
        criteria: [1, 3], startDay: 6, endDay: 10, overdue: false, unscheduled: false,
      },
    ]
  }

  function mountViewsDemo(container) {
    const state = {
      view: container.dataset.initialView || 'map',
      layout: 'flextree',
      selectedId: 'ui',
      tasks: createInitialTasks(),
      justUnlockedIds: new Set(),
      viewChangeSeq: 0,
      appliedViewSeq: 0,
      notice: null,
      dirty: false,
      cmdkOpen: false,
      cmdkQuery: '',
      cmdkIndex: 0,
      tabThumb: { rect: null, ro: null },
      layoutThumb: { rect: null, ro: null },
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

    function downstreamBlockedBy(taskId) {
      return state.tasks.filter(t => t.deps.includes(taskId) && effectiveStatus(t) === 'blocked')
    }

    function applyStatusMutation(task, nextStatus, reason) {
      const blockedBefore = new Set(state.tasks.filter(t => effectiveStatus(t) === 'blocked').map(t => t.id))
      task.status = nextStatus
      state.selectedId = task.id
      state.dirty = true
      const newlyUnlocked = state.tasks.filter(t => blockedBefore.has(t.id) && effectiveStatus(t) !== 'blocked')
      state.justUnlockedIds = new Set(newlyUnlocked.map(t => t.id))
      if (newlyUnlocked.length > 0) {
        const namesZh = newlyUnlocked.map(t => `「${t.zh}」`).join('、')
        const namesEn = newlyUnlocked.map(t => `"${t.en}"`).join(', ')
        state.notice = {
          tone: 'unlock',
          zh: reason === 'approve'
            ? `已通过「${task.zh}」HITL 验收 — 下游受阻任务 ${namesZh} 已实时解锁！`
            : `已完成「${task.zh}」— 下游受阻任务 ${namesZh} 已实时解锁！`,
          en: reason === 'approve'
            ? `Approved "${task.en}" (HITL) — downstream blocked task ${namesEn} unlocked in real time!`
            : `Completed "${task.en}" — downstream blocked task ${namesEn} unlocked in real time!`,
        }
      } else if (reason === 'approve') {
        state.notice = {
          tone: 'unlock',
          zh: `已通过「${task.zh}」HITL 验收并标记为已完成。`,
          en: `Approved "${task.en}" via HITL review and marked Done.`,
        }
      } else if (reason === 'reject') {
        state.notice = {
          tone: 'info',
          zh: `已将「${task.zh}」打回进行中，等待 Agent 修订后重新提交。`,
          en: `Sent "${task.en}" back to In Progress for Agent revision.`,
        }
      } else {
        state.notice = null
      }
      render()
    }

    function cycleTask(task) {
      if (effectiveStatus(task) === 'blocked' && task.status !== 'done') {
        state.selectedId = task.id
        state.notice = null
        render()
        return
      }
      const next = task.status === 'done' ? 'doing' : task.status === 'doing' ? 'review' : task.status === 'review' ? 'done' : 'doing'
      applyStatusMutation(task, next, next === 'done' && task.status === 'review' ? 'approve' : 'cycle')
    }

    function switchView(nextView) {
      if (state.view === nextView) return
      state.view = nextView
      state.viewChangeSeq += 1
      render()
    }

    function switchLayout(nextLayout) {
      if (state.layout === nextLayout && state.view === 'map') return
      state.view = 'map'
      state.layout = nextLayout
      state.dirty = true
      state.viewChangeSeq += 1
      render()
    }

    function resetDemo() {
      state.tasks = createInitialTasks()
      state.selectedId = 'ui'
      state.layout = 'flextree'
      state.justUnlockedIds = new Set()
      state.notice = null
      state.dirty = false
      state.viewChangeSeq += 1
      render()
    }

    function getCommands(zh) {
      const reviewTask = state.tasks.find(t => t.status === 'review')
      const cmds = [
        {
          id: 'view-map',
          cat: zh ? '视图' : 'View',
          label: zh ? '切换到任务导图' : 'Switch to Task Map',
          shortcut: '1',
          keywords: 'map mind 导图 视图 view',
          run: () => { state.view = 'map'; state.viewChangeSeq += 1 },
        },
        {
          id: 'view-dep',
          cat: zh ? '视图' : 'View',
          label: zh ? '切换到 Sugiyama 依赖图' : 'Switch to Dependency Graph',
          shortcut: 'G',
          keywords: 'dep dependency graph sugiyama 依赖 图',
          run: () => { state.view = 'dep'; state.viewChangeSeq += 1 },
        },
        {
          id: 'view-leaves',
          cat: zh ? '视图' : 'View',
          label: zh ? '切换到末端可执行任务' : 'Switch to Terminal Leaves',
          shortcut: 'L',
          keywords: 'leaves leaf 末端 叶子 任务',
          run: () => { state.view = 'leaves'; state.viewChangeSeq += 1 },
        },
        {
          id: 'view-board',
          cat: zh ? '视图' : 'View',
          label: zh ? '切换到状态看板' : 'Switch to Kanban Board',
          shortcut: '4',
          keywords: 'board kanban 看板 状态',
          run: () => { state.view = 'board'; state.viewChangeSeq += 1 },
        },
        {
          id: 'view-timeline',
          cat: zh ? '视图' : 'View',
          label: zh ? '切换到 14 天时间轴' : 'Switch to 14-Day Timeline',
          shortcut: '',
          keywords: 'timeline 14 天 时间轴 排期 逾期 schedule overdue',
          run: () => { state.view = 'timeline'; state.viewChangeSeq += 1 },
        },
        {
          id: 'layout-flextree',
          cat: zh ? '布局' : 'Layout',
          label: zh ? '导图布局：Flextree 紧凑树' : 'Map Layout: Flextree Compact',
          shortcut: '',
          keywords: 'flextree compact layout 布局 紧凑',
          run: () => { state.view = 'map'; state.layout = 'flextree'; state.dirty = true; state.viewChangeSeq += 1 },
        },
        {
          id: 'layout-two-sided',
          cat: zh ? '布局' : 'Layout',
          label: zh ? '导图布局：双向导图' : 'Map Layout: Two-Sided',
          shortcut: '',
          keywords: 'two-sided balanced layout 双向 布局',
          run: () => { state.view = 'map'; state.layout = 'two-sided'; state.dirty = true; state.viewChangeSeq += 1 },
        },
        {
          id: 'layout-org',
          cat: zh ? '布局' : 'Layout',
          label: zh ? '导图布局：组织架构图' : 'Map Layout: Org-Chart',
          shortcut: '',
          keywords: 'org org-chart tree layout 组织 架构 布局',
          run: () => { state.view = 'map'; state.layout = 'org'; state.dirty = true; state.viewChangeSeq += 1 },
        },
      ]
      if (reviewTask) {
        cmds.push({
          id: 'hitl-approve',
          cat: 'HITL',
          label: zh ? `通过 AI Agent 验收：「${reviewTask.zh}」` : `Approve AI Agent Review: "${reviewTask.en}"`,
          shortcut: '↵',
          keywords: 'approve review hitl agent mcp 审批 验收 通过 解锁',
          run: () => {
            applyStatusMutation(reviewTask, 'done', 'approve')
          },
        })
      }
      cmds.push({
        id: 'demo-reset',
        cat: zh ? '演示' : 'Demo',
        label: zh ? '重置演示数据' : 'Reset Demo State',
        shortcut: '',
        keywords: 'reset 重置 恢复',
        run: () => { resetDemo() },
      })
      return cmds
    }

    function openCmdk() {
      state.cmdkOpen = true
      state.cmdkQuery = ''
      state.cmdkIndex = 0
      render()
      const input = container.querySelector('[data-demo-cmdk-input]')
      if (input) input.focus()
    }

    function closeCmdk(restoreFocus = true) {
      if (!state.cmdkOpen) return
      state.cmdkOpen = false
      state.cmdkQuery = ''
      state.cmdkIndex = 0
      render()
      if (restoreFocus) {
        container.querySelector('[data-demo-cmdk-trigger]')?.focus()
      }
    }

    function executeCmdkItem(cmd) {
      state.cmdkOpen = false
      state.cmdkQuery = ''
      state.cmdkIndex = 0
      cmd.run()
      render()
    }

    function renderCmdkOverlay(zh) {
      const backdrop = el('div', 'wv-cmdk-backdrop')
      backdrop.addEventListener('click', event => {
        if (event.target === backdrop) closeCmdk(true)
      })

      const dialog = el('div', 'wv-cmdk-dialog')
      dialog.setAttribute('role', 'dialog')
      dialog.setAttribute('aria-modal', 'true')
      dialog.setAttribute('aria-label', zh ? 'Weave 演示命令面板' : 'Weave demo command palette')
      dialog.dataset.demoCmdkDialog = 'true'

      const listId = 'wv-cmdk-listbox'
      const head = el('div', 'wv-cmdk-head')
      const input = document.createElement('input')
      input.type = 'search'
      input.className = 'wv-cmdk-input'
      input.dataset.demoCmdkInput = 'true'
      input.placeholder = zh ? '输入视图（看板/时间轴）、布局（org）或审批指令…' : 'Jump to board, timeline, org layout, or HITL action…'
      input.value = state.cmdkQuery
      input.setAttribute('role', 'combobox')
      input.setAttribute('aria-expanded', 'true')
      input.setAttribute('aria-autocomplete', 'list')
      input.setAttribute('aria-controls', listId)
      input.setAttribute('aria-label', zh ? '搜索命令' : 'Filter commands')
      const escHint = el('kbd', 'wv-mini-kbd', 'Esc')
      head.append(input, escHint)

      const list = el('div', 'wv-cmdk-list')
      list.id = listId
      list.setAttribute('role', 'listbox')

      function getFiltered() {
        const q = state.cmdkQuery.trim().toLowerCase()
        const all = getCommands(zh)
        if (!q) return all
        return all.filter(c => `${c.label} ${c.cat} ${c.keywords}`.toLowerCase().includes(q))
      }

      function syncSelectionAttrs() {
        const optionBtns = [...list.querySelectorAll('[role="option"]')]
        let activeId = ''
        optionBtns.forEach((btn, idx) => {
          const selected = idx === state.cmdkIndex
          btn.setAttribute('aria-selected', String(selected))
          if (selected) activeId = btn.id
        })
        if (activeId) input.setAttribute('aria-activedescendant', activeId)
        else input.removeAttribute('aria-activedescendant')
      }

      function paintList() {
        list.textContent = ''
        const items = getFiltered()
        if (state.cmdkIndex >= items.length) state.cmdkIndex = Math.max(0, items.length - 1)
        if (items.length === 0) {
          input.removeAttribute('aria-activedescendant')
          list.append(el('div', 'wv-cmdk-empty', zh ? '没有匹配的命令' : 'No matching commands'))
          return
        }
        items.forEach((cmd, idx) => {
          const btn = el('button', 'wv-cmdk-item')
          btn.type = 'button'
          btn.id = `wv-cmdk-opt-${idx}`
          btn.tabIndex = -1
          btn.setAttribute('role', 'option')
          btn.setAttribute('aria-selected', String(idx === state.cmdkIndex))
          btn.dataset.cmdkId = cmd.id
          const left = el('span', 'wv-cmdk-item-left')
          left.append(el('span', 'wv-cmdk-cat', cmd.cat), el('span', 'wv-cmdk-label', cmd.label))
          btn.append(left)
          if (cmd.shortcut) btn.append(el('kbd', 'wv-mini-kbd', cmd.shortcut))
          btn.addEventListener('mouseenter', () => {
            if (state.cmdkIndex !== idx) {
              state.cmdkIndex = idx
              syncSelectionAttrs()
            }
          })
          btn.addEventListener('click', () => executeCmdkItem(cmd))
          list.append(btn)
        })
        syncSelectionAttrs()
      }

      input.addEventListener('input', () => {
        state.cmdkQuery = input.value
        state.cmdkIndex = 0
        paintList()
      })

      input.addEventListener('keydown', event => {
        const items = getFiltered()
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          if (items.length) {
            state.cmdkIndex = (state.cmdkIndex + 1) % items.length
            syncSelectionAttrs()
            list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
          }
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          if (items.length) {
            state.cmdkIndex = (state.cmdkIndex - 1 + items.length) % items.length
            syncSelectionAttrs()
            list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
          }
        } else if (event.key === 'Enter') {
          event.preventDefault()
          if (items[state.cmdkIndex]) executeCmdkItem(items[state.cmdkIndex])
        }
      })

      dialog.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closeCmdk(true)
          return
        }
        if (event.key === 'Tab') {
          const focusables = [...dialog.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]')]
            .filter(node => node.tabIndex >= 0 && node.offsetParent !== null)
          if (!focusables.length) {
            event.preventDefault()
            return
          }
          const first = focusables[0]
          const last = focusables[focusables.length - 1]
          if (focusables.length === 1) {
            event.preventDefault()
            first.focus()
          } else if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
            event.preventDefault()
            last.focus()
          } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
            event.preventDefault()
            first.focus()
          }
        }
      })

      paintList()
      dialog.append(head, list)
      backdrop.append(dialog)
      return backdrop
    }

    function renderTaskCard(task, zh, showLeafBar) {
      const eff = effectiveStatus(task)
      const unlocked = state.justUnlockedIds.has(task.id)
      const btn = el('button', unlocked ? 'wv-task-card wv-just-unlocked' : 'wv-task-card')
      btn.type = 'button'
      btn.dataset.taskId = task.id
      btn.dataset.state = eff
      btn.dataset.selected = String(state.selectedId === task.id)
      if (showLeafBar && task.leaf) btn.dataset.leaf = 'true'
      if (unlocked) btn.dataset.justUnlocked = 'true'

      const top = el('span', 'wv-card-top')
      const stWrap = el('span', 'wv-card-status-wrap')
      stWrap.append(el('span', 'wv-card-status', STATUS_META[eff][zh ? 'zh' : 'en']))
      if (unlocked) {
        const unlockedTag = el('span', 'wv-unlocked-badge', zh ? '已解锁' : 'Unlocked')
        unlockedTag.dataset.unlockedBadge = task.id
        stWrap.append(unlockedTag)
      }
      const meta = el('span', 'wv-card-owner', `P${task.priority} · ${task.owner}`)
      top.append(stWrap, meta)

      const title = el('strong', 'wv-card-title', zh ? task.zh : task.en)
      btn.append(top, title)
      btn.addEventListener('click', () => cycleTask(task))
      return btn
    }

    function renderTimelineView(zh) {
      const dark = isDarkMode()
      const compact = container.clientWidth > 0 && container.clientWidth < 620
      const lineSubtle = dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(35, 42, 46, 0.08)'
      const panelBg = 'var(--surface-canvas-alt, var(--page-surface-soft, #f4f6f9))'
      const todayCol = 5 // Day 5 of 14

      const wrap = el('div', 'wv-timeline-grid')
      wrap.dataset.compact = String(compact)
      wrap.style.display = 'grid'
      wrap.style.gap = '10px'

      // Header row with 14-day scale
      const head = el('div', 'wv-tl-header')
      head.style.display = 'grid'
      head.style.gridTemplateColumns = compact ? 'minmax(0, 1fr)' : '118px minmax(0, 1fr)'
      head.style.gap = compact ? '6px' : '10px'
      head.style.alignItems = 'center'

      const scaleLabel = el('span', 'wv-tl-scale-label', zh ? '14 天窗口' : '14-day window')
      scaleLabel.style.fontSize = '0.73rem'
      scaleLabel.style.fontWeight = '660'
      scaleLabel.style.color = 'var(--page-muted, #5c6870)'
      scaleLabel.style.fontVariantNumeric = 'tabular-nums'

      const days = el('div', 'wv-tl-days')
      days.style.display = 'grid'
      days.style.gridTemplateColumns = 'repeat(14, minmax(0, 1fr))'
      days.style.gap = '2px'
      days.style.fontSize = compact ? '0.62rem' : '0.67rem'
      days.style.fontVariantNumeric = 'tabular-nums'
      days.style.textAlign = 'center'
      days.style.color = 'var(--page-muted, #5c6870)'

      for (let d = 1; d <= 14; d++) {
        const tick = el('span', d === todayCol ? 'wv-tl-day is-today' : 'wv-tl-day', d === todayCol ? (zh ? '今' : 'T') : String(d))
        tick.style.padding = '2px 0'
        tick.style.borderRadius = '4px'
        if (d === todayCol) {
          tick.style.background = 'var(--page-accent, var(--ui-brand, #324e78))'
          tick.style.color = 'var(--page-on-accent, #ffffff)'
          tick.style.fontWeight = '700'
        }
        days.append(tick)
      }
      head.append(scaleLabel, days)
      wrap.append(head)

      // Overdue lane
      const overdueTasks = state.tasks.filter(t => t.overdue && effectiveStatus(t) !== 'done')
      const overdueLane = el('div', 'wv-tl-lane wv-tl-overdue')
      overdueLane.style.display = 'grid'
      overdueLane.style.gridTemplateColumns = compact ? 'minmax(0, 1fr)' : '118px minmax(0, 1fr)'
      overdueLane.style.gap = compact ? '6px' : '10px'
      overdueLane.style.alignItems = 'center'
      overdueLane.style.padding = '8px 10px'
      overdueLane.style.borderRadius = 'var(--ui-radius-card, 8px)'
      overdueLane.style.border = overdueTasks.length
        ? '1px solid color-mix(in srgb, var(--ui-blocked, #b54333) 34%, transparent)'
        : `1px solid ${lineSubtle}`
      overdueLane.style.background = overdueTasks.length
        ? 'var(--ui-card-blocked, #fdf2f0)'
        : panelBg

      const ovLabel = el('span', 'wv-tl-lane-label', zh ? `已逾期 · ${overdueTasks.length}` : `Overdue · ${overdueTasks.length}`)
      ovLabel.style.fontSize = '0.74rem'
      ovLabel.style.fontWeight = '680'
      ovLabel.style.fontVariantNumeric = 'tabular-nums'
      ovLabel.style.color = overdueTasks.length ? 'var(--ui-blocked, #b54333)' : 'var(--page-muted, #5c6870)'

      const ovTrack = el('div', 'wv-tl-overdue-items')
      ovTrack.style.display = 'flex'
      ovTrack.style.flexWrap = 'wrap'
      ovTrack.style.gap = '6px'
      if (overdueTasks.length === 0) {
        const empty = el('span', 'wv-tl-empty', zh ? '无逾期任务 — 排期状态健康' : 'No overdue tasks — schedule clear')
        empty.style.fontSize = '0.78rem'
        empty.style.color = 'var(--ui-done, #26744c)'
        empty.style.fontWeight = '600'
        ovTrack.append(empty)
      } else {
        for (const task of overdueTasks) {
          const eff = effectiveStatus(task)
          const chip = el('button', 'wv-tl-bar wv-task-bar-overdue')
          chip.type = 'button'
          chip.dataset.taskId = task.id
          chip.dataset.state = eff
          chip.style.display = 'inline-flex'
          chip.style.alignItems = 'center'
          chip.style.gap = '6px'
          chip.style.padding = '5px 10px'
          chip.style.borderRadius = '6px'
          chip.style.border = state.selectedId === task.id
            ? '1px solid var(--ui-brand, #324e78)'
            : '1px solid color-mix(in srgb, var(--ui-review, #67509d) 36%, transparent)'
          chip.style.background = `var(--ui-card-${eff}, #f6f3fb)`
          chip.style.color = 'var(--page-ink, #232a2e)'
          chip.style.fontSize = '0.78rem'
          chip.style.fontWeight = '620'
          chip.style.cursor = 'pointer'
          const tag = el('span', '', zh ? '逾期 1d' : '1d late')
          tag.style.color = 'var(--ui-blocked, #b54333)'
          tag.style.fontSize = '0.68rem'
          tag.style.fontWeight = '700'
          chip.append(tag, el('span', '', zh ? task.zh : task.en))
          chip.addEventListener('click', () => cycleTask(task))
          ovTrack.append(chip)
        }
      }
      overdueLane.append(ovLabel, ovTrack)
      wrap.append(overdueLane)

      // Scheduled task bar rows
      const scheduled = state.tasks.filter(t => !t.unscheduled && t.startDay && t.endDay)
      const barsPanel = el('div', 'wv-tl-bars-panel')
      barsPanel.style.display = 'grid'
      barsPanel.style.gap = compact ? '10px' : '6px'
      barsPanel.style.padding = '10px'
      barsPanel.style.borderRadius = 'var(--ui-radius-card, 8px)'
      barsPanel.style.border = `1px solid ${lineSubtle}`
      barsPanel.style.background = panelBg

      let prevBranchLabel = ''
      for (const task of scheduled) {
        const eff = effectiveStatus(task)
        const unlocked = state.justUnlockedIds.has(task.id)
        const taskTitle = zh ? task.zh : task.en
        const branchLabel = zh ? task.branchZh : task.branchEn
        const isRepeatBranch = !compact && branchLabel === prevBranchLabel
        prevBranchLabel = branchLabel
        const statusText = unlocked ? (zh ? '已解锁' : 'Unlocked') : STATUS_META[eff][zh ? 'zh' : 'en']
        const row = el('div', 'wv-tl-lane')
        row.style.display = 'grid'
        row.style.gridTemplateColumns = compact ? 'minmax(0, 1fr)' : '118px minmax(0, 1fr)'
        row.style.gap = compact ? '4px' : '10px'
        row.style.alignItems = 'center'

        const nameCol = el('div', 'wv-tl-lane-label')
        nameCol.style.display = 'flex'
        nameCol.style.alignItems = 'center'
        nameCol.style.justifyContent = compact ? 'space-between' : 'flex-start'
        nameCol.style.gap = '6px'
        nameCol.style.minWidth = '0'
        nameCol.style.fontSize = '0.73rem'
        nameCol.style.fontWeight = compact ? '620' : (isRepeatBranch ? '500' : '620')
        nameCol.style.color = compact ? 'var(--page-ink, #232a2e)' : 'var(--page-muted, #5c6870)'

        if (compact) {
          const tLabel = el('span', '', taskTitle)
          tLabel.style.whiteSpace = 'nowrap'
          tLabel.style.overflow = 'hidden'
          tLabel.style.textOverflow = 'ellipsis'
          const sLabel = el('span', '', statusText)
          sLabel.style.fontSize = '0.68rem'
          sLabel.style.fontWeight = '700'
          sLabel.style.color = unlocked ? 'var(--ui-done, #26744c)' : `var(--ui-${eff}, #324e78)`
          sLabel.style.flexShrink = '0'
          nameCol.append(tLabel, sLabel)
        } else {
          const dot = el('span', 'wv-tl-branch-dot')
          dot.setAttribute('aria-hidden', 'true')
          dot.style.width = '6px'
          dot.style.height = '6px'
          dot.style.borderRadius = '999px'
          dot.style.flexShrink = '0'
          dot.style.background = isRepeatBranch
            ? 'transparent'
            : (task.branchEn === 'Release QA'
              ? 'var(--page-link-departure, #6c9d95)'
              : 'var(--page-thread, #8171b2)')
          const bText = el('span', '', branchLabel)
          bText.style.whiteSpace = 'nowrap'
          bText.style.overflow = 'hidden'
          bText.style.textOverflow = 'ellipsis'
          if (isRepeatBranch) bText.style.opacity = '0.38'
          nameCol.append(dot, bText)
        }

        const track = el('div', 'wv-tl-track')
        track.style.position = 'relative'
        track.style.display = 'grid'
        track.style.gridTemplateColumns = 'repeat(14, minmax(0, 1fr))'
        track.style.alignItems = 'center'
        track.style.minHeight = compact ? '22px' : '32px'

        // Subtle Today vertical line guide
        const guide = el('span', 'wv-tl-today')
        guide.setAttribute('aria-hidden', 'true')
        guide.style.position = 'absolute'
        guide.style.top = '-3px'
        guide.style.bottom = '-3px'
        guide.style.left = `${((todayCol - 0.5) / 14) * 100}%`
        guide.style.width = '1.5px'
        guide.style.background = 'color-mix(in srgb, var(--page-accent, #324e78) 42%, transparent)'
        guide.style.pointerEvents = 'none'
        track.append(guide)

        const bar = el('button', unlocked ? 'wv-tl-bar wv-just-unlocked' : 'wv-tl-bar')
        bar.type = 'button'
        bar.dataset.taskId = task.id
        bar.dataset.state = eff
        bar.dataset.selected = String(state.selectedId === task.id)
        bar.setAttribute('aria-label', `${taskTitle} (${statusText}, D${task.startDay}-D${task.endDay})`)
        if (unlocked) bar.dataset.justUnlocked = 'true'
        bar.style.position = 'relative'
        bar.style.zIndex = '1'
        bar.style.gridColumn = `${task.startDay} / ${task.endDay + 1}`
        bar.style.display = 'flex'
        bar.style.alignItems = 'center'
        bar.style.justifyContent = 'space-between'
        bar.style.gap = '6px'
        bar.style.minWidth = '0'
        bar.style.minHeight = compact ? '16px' : '28px'
        bar.style.padding = compact ? '0 4px' : '5px 9px'
        bar.style.borderRadius = '6px'
        bar.style.border = state.selectedId === task.id
          ? '1px solid var(--ui-brand, #324e78)'
          : unlocked
            ? '1px solid var(--ui-done, #26744c)'
            : `1px solid color-mix(in srgb, var(--ui-${eff}, #324e78) 38%, transparent)`
        bar.style.background = `var(--ui-card-${eff}, #eef2f8)`
        bar.style.color = 'var(--page-ink, #232a2e)'
        bar.style.fontSize = '0.76rem'
        bar.style.fontWeight = '620'
        bar.style.textAlign = 'start'
        bar.style.cursor = 'pointer'
        bar.style.overflow = 'hidden'

        if (compact) {
          const dayRange = el('span', 'wv-tl-bar-title', `D${task.startDay}–${task.endDay}`)
          dayRange.style.fontSize = '0.62rem'
          dayRange.style.fontWeight = '700'
          dayRange.style.fontVariantNumeric = 'tabular-nums'
          dayRange.style.color = unlocked ? 'var(--ui-done, #26744c)' : `var(--ui-${eff}, #324e78)`
          dayRange.style.whiteSpace = 'nowrap'
          dayRange.style.overflow = 'hidden'
          bar.append(dayRange)
        } else {
          const titleSpan = el('span', 'wv-tl-bar-title', taskTitle)
          titleSpan.style.whiteSpace = 'nowrap'
          titleSpan.style.overflow = 'hidden'
          titleSpan.style.textOverflow = 'ellipsis'

          const stBadge = el('span', 'wv-tl-bar-status', statusText)
          stBadge.style.fontSize = '0.67rem'
          stBadge.style.fontWeight = '700'
          stBadge.style.color = unlocked ? 'var(--ui-done, #26744c)' : `var(--ui-${eff}, #324e78)`
          stBadge.style.flexShrink = '0'

          bar.append(titleSpan, stBadge)
        }
        bar.addEventListener('click', () => cycleTask(task))
        track.append(bar)
        row.append(nameCol, track)
        barsPanel.append(row)
      }
      wrap.append(barsPanel)

      // Unscheduled queue summary
      const unscheduled = state.tasks.filter(t => t.unscheduled)
      const footRow = el('div', 'wv-tl-footer')
      footRow.style.display = 'flex'
      footRow.style.alignItems = 'center'
      footRow.style.flexWrap = 'wrap'
      footRow.style.gap = '8px'
      footRow.style.fontSize = '0.76rem'
      footRow.style.color = 'var(--page-muted, #5c6870)'

      const unschLabel = el('span', 'wv-tl-unscheduled', zh ? `${unscheduled.length} 待排期：` : `${unscheduled.length} unscheduled:`)
      unschLabel.style.fontWeight = '660'
      unschLabel.style.fontVariantNumeric = 'tabular-nums'
      footRow.append(unschLabel)

      for (const task of unscheduled) {
        const eff = effectiveStatus(task)
        const chip = el('button', 'wv-tl-unscheduled-chip')
        chip.type = 'button'
        chip.dataset.taskId = task.id
        chip.dataset.state = eff
        chip.style.display = 'inline-flex'
        chip.style.alignItems = 'center'
        chip.style.gap = '5px'
        chip.style.padding = '3px 9px'
        chip.style.borderRadius = '6px'
        chip.style.border = `1px dashed ${lineSubtle}`
        chip.style.background = `var(--ui-card-${eff}, #fdf2f0)`
        chip.style.color = 'var(--page-ink, #232a2e)'
        chip.style.fontSize = '0.74rem'
        chip.style.fontWeight = '580'
        chip.style.cursor = 'pointer'
        chip.append(el('span', '', zh ? task.zh : task.en), el('span', '', `· ${STATUS_META[eff][zh ? 'zh' : 'en']}`))
        chip.addEventListener('click', () => cycleTask(task))
        footRow.append(chip)
      }
      wrap.append(footRow)

      return wrap
    }

    function render() {
      const lang = getLang()
      const zh = lang === 'zh'
      const stageChanged = state.viewChangeSeq !== state.appliedViewSeq
      state.appliedViewSeq = state.viewChangeSeq

      // Preserve search input focus if re-rendered while ⌘K is open
      const wasCmdkInputFocused = document.activeElement?.hasAttribute?.('data-demo-cmdk-input')

      container.textContent = ''
      container.classList.add('wv-demo')

      const views = [
        { id: 'map', label: zh ? '任务导图' : 'Task Map', key: '1' },
        { id: 'dep', label: zh ? '依赖图' : 'Dependencies', key: 'G' },
        { id: 'leaves', label: zh ? '末端任务' : 'Terminal Leaves', key: 'L' },
        { id: 'board', label: zh ? '状态看板' : 'Kanban Board', key: '4' },
        { id: 'timeline', label: zh ? '时间轴' : 'Timeline', key: '' },
      ]

      // Header chrome
      const bar = el('div', 'wv-demo-bar')
      const tabs = el('div', 'wv-view-tabs')
      tabs.setAttribute('role', 'tablist')
      tabs.setAttribute('aria-label', zh ? '切换同步视图' : 'Switch synced views')
      tabs.dataset.activeViewTab = state.view
      for (const v of views) {
        const btn = el('button', 'wv-view-tab')
        btn.type = 'button'
        btn.setAttribute('role', 'tab')
        btn.setAttribute('aria-selected', String(state.view === v.id))
        btn.dataset.viewTab = v.id
        btn.append(el('span', '', v.label))
        if (v.key === 'L' || v.key === 'G') btn.append(el('kbd', 'wv-mini-kbd', v.key))
        btn.addEventListener('click', () => switchView(v.id))
        tabs.append(btn)
      }
      bindTablistArrows(tabs, idx => {
        switchView(views[idx].id)
        tabs.querySelectorAll('[role="tab"]')[idx]?.focus()
      })

      const tools = el('div', 'wv-demo-tools')

      // Multi-layout toggle when in Task Map view
      let layoutGroup = null
      if (state.view === 'map') {
        layoutGroup = el('div', 'wv-layout-switch')
        layoutGroup.setAttribute('role', 'group')
        layoutGroup.setAttribute('aria-label', zh ? '导图布局' : 'Map layout')
        layoutGroup.dataset.layoutSwitcher = 'true'
        const layouts = [
          { id: 'flextree', label: zh ? 'Flextree 紧凑' : 'Flextree' },
          { id: 'two-sided', label: zh ? '双向导图' : 'Two-Sided' },
          { id: 'org', label: zh ? '组织架构图' : 'Org-Chart' },
        ]
        for (const item of layouts) {
          const b = el('button', 'wv-layout-btn', item.label)
          b.type = 'button'
          b.dataset.layoutMode = item.id
          b.setAttribute('aria-pressed', String(state.layout === item.id))
          b.addEventListener('click', () => switchLayout(item.id))
          layoutGroup.append(b)
        }
        tools.append(layoutGroup)
      }

      // ⌘K Quick Command trigger
      const cmdkBtn = el('button', 'wv-cmdk-btn')
      cmdkBtn.type = 'button'
      cmdkBtn.dataset.demoCmdkTrigger = 'true'
      cmdkBtn.setAttribute('aria-haspopup', 'dialog')
      cmdkBtn.setAttribute('aria-expanded', String(state.cmdkOpen))
      cmdkBtn.append(
        el('span', '', zh ? '命令面板' : 'Jump'),
        el('kbd', 'wv-mini-kbd', IS_MAC ? '⌘K' : 'Ctrl K'),
      )
      cmdkBtn.addEventListener('click', () => openCmdk())
      tools.append(cmdkBtn)

      const doneCount = state.tasks.filter(t => t.status === 'done').length
      const blockedCount = state.tasks.filter(t => effectiveStatus(t) === 'blocked').length
      const reviewTasks = state.tasks.filter(t => t.status === 'review')
      const badge = el('div', 'wv-demo-meta')
      badge.append(el('span', 'wv-meta-pill', zh ? `${doneCount}/${state.tasks.length} 已完成` : `${doneCount}/${state.tasks.length} done`))
      const blockedPill = el('span', 'wv-meta-pill wv-meta-blocked', zh ? `${blockedCount} 受阻` : `${blockedCount} blocked`)
      blockedPill.dataset.blockedCount = String(blockedCount)
      badge.append(blockedPill)
      if (reviewTasks.length > 0) {
        const revPill = el('button', 'wv-meta-pill wv-meta-review', zh ? `${reviewTasks.length} 待验收` : `${reviewTasks.length} In Review`)
        revPill.type = 'button'
        revPill.dataset.reviewPill = 'true'
        revPill.addEventListener('click', () => {
          state.selectedId = reviewTasks[0].id
          render()
        })
        badge.append(revPill)
      }
      tools.append(badge)

      bar.append(tabs, tools)
      container.append(bar)

      // Attach smooth sliding segmented thumbs after appending to DOM
      attachSlidingThumb(tabs, '[aria-selected="true"]', state.tabThumb)
      if (layoutGroup) {
        attachSlidingThumb(layoutGroup, '[aria-pressed="true"]', state.layoutThumb)
      }

      // Stage
      const stage = el('div', 'wv-demo-stage')
      stage.dataset.activeView = state.view

      if (state.view === 'map') {
        const map = el('div', 'wv-mini-map')
        map.dataset.layout = state.layout
        const root = el('div', 'wv-map-root')
        root.append(el('strong', '', zh ? 'Weave 发布计划' : 'Weave Release Plan'), el('span', '', `${doneCount}/${state.tasks.length}`))

        const branchNames = zh ? ['核心开发', '发布验收'] : ['Core Build', 'Release QA']
        const makeLane = (bName, bIdx, extraClass = '') => {
          const lane = el('div', extraClass ? `wv-map-lane ${extraClass}` : 'wv-map-lane')
          lane.dataset.lane = String(bIdx + 1)
          const head = el('div', 'wv-map-branch', bName)
          head.dataset.lane = String(bIdx + 1)
          const cards = el('div', 'wv-map-cards')
          const laneTasks = state.tasks.filter(t => (zh ? t.branchZh : t.branchEn) === bName)
          for (const task of laneTasks) {
            cards.append(renderTaskCard(task, zh, true))
          }
          lane.append(head, cards)
          return lane
        }

        if (state.layout === 'two-sided') {
          map.append(
            makeLane(branchNames[0], 0, 'wv-lane-left'),
            root,
            makeLane(branchNames[1], 1, 'wv-lane-right'),
          )
        } else {
          const branchesWrap = el('div', 'wv-map-branches')
          branchNames.forEach((bName, bIdx) => {
            branchesWrap.append(makeLane(bName, bIdx))
          })
          map.append(root, branchesWrap)
        }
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
            card.dataset.chain = isRelated(task.id, state.selectedId) ? 'active' : 'dim'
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
      } else if (state.view === 'timeline') {
        stage.append(renderTimelineView(zh))
      }

      container.append(stage)
      if (stageChanged) animateStageEnter(stage)

      // Live HITL Agent Review bar whenever the selected task is in 'review'
      const selTask = state.tasks.find(t => t.id === state.selectedId) || state.tasks[2]
      const selEff = effectiveStatus(selTask)
      if (selTask.status === 'review') {
        const hitl = el('div', 'wv-hitl-panel')
        hitl.dataset.hitlPanel = selTask.id
        const run = selTask.agentRun || { agent: selTask.owner, branch: 'feat/task-update', commit: 'c1e90ab', diff: '+64 -12', tests: '18/18 PASS', ttl: 'Ready' }
        const crit = selTask.criteria || [3, 3]
        const info = el('div', 'wv-hitl-info')
        const headLine = el('div', 'wv-hitl-head')
        headLine.append(
          el('span', 'wv-hitl-badge', 'Agent Standard · HITL'),
          el('strong', 'wv-hitl-title', zh ? `${run.agent} 已提交「${selTask.zh}」待验收` : `${run.agent} submitted "${selTask.en}" for review`),
        )
        const chips = el('div', 'wv-hitl-chips')
        chips.append(
          el('span', 'wv-hitl-chip', run.branch),
          el('span', 'wv-hitl-chip', run.commit),
          el('span', 'wv-hitl-chip', run.diff),
          el('span', 'wv-hitl-chip wv-hitl-pass', run.tests),
          el('span', 'wv-hitl-chip', zh ? `验收 ${crit[0]}/${crit[1]}` : `Criteria ${crit[0]}/${crit[1]}`),
        )
        const blockedDown = downstreamBlockedBy(selTask.id)
        const impact = el('div', 'wv-hitl-impact')
        if (blockedDown.length > 0) {
          const singleUnblock = blockedDown.filter(t => t.deps.every(d => d === selTask.id || state.tasks.find(x => x.id === d)?.status === 'done'))
          const targetList = singleUnblock.length > 0 ? singleUnblock : blockedDown
          const names = targetList.map(t => (zh ? `「${t.zh}」` : `"${t.en}"`)).join(zh ? '、' : ', ')
          impact.textContent = singleUnblock.length > 0
            ? (zh ? `点击「通过验收」将实时解锁下游受阻任务：${names}` : `Click Approve to immediately unlock downstream blocked task: ${names}`)
            : (zh ? `关联下游受阻任务：${names}` : `Unblocks prerequisite for downstream task: ${names}`)
        } else {
          impact.textContent = zh ? '确认无误后点击「通过验收」完成交付，或「打回修改」退回 Agent。' : 'Approve to mark complete, or Reject to return to the Agent.'
        }
        info.append(headLine, chips, impact)

        const actions = el('div', 'wv-hitl-actions')
        const approveBtn = el('button', 'wv-hitl-approve', zh ? '通过验收' : 'Approve')
        approveBtn.type = 'button'
        approveBtn.dataset.hitlApprove = selTask.id
        approveBtn.addEventListener('click', () => applyStatusMutation(selTask, 'done', 'approve'))

        const rejectBtn = el('button', 'wv-hitl-reject', zh ? '打回修改' : 'Reject')
        rejectBtn.type = 'button'
        rejectBtn.dataset.hitlReject = selTask.id
        rejectBtn.addEventListener('click', () => applyStatusMutation(selTask, 'doing', 'reject'))

        actions.append(approveBtn, rejectBtn)
        hitl.append(info, actions)
        container.append(hitl)
      }

      // Footer interactive prompt
      const foot = el('div', 'wv-demo-foot')
      let tipText
      if (state.notice) {
        tipText = zh ? state.notice.zh : state.notice.en
      } else if (selEff === 'blocked') {
        const unmet = selTask.deps
          .map(id => state.tasks.find(t => t.id === id))
          .filter(t => t && t.status !== 'done')
          .map(t => (zh ? t.zh : t.en))
          .join(zh ? '、' : ', ')
        tipText = zh
          ? `「${selTask.zh}」因前置任务（${unmet}）未完成而自动受阻；把前置标记完成或通过验收后会自动解锁。`
          : `"${selTask.en}" is auto-blocked by unfinished prerequisites (${unmet}). Approve or complete them to unlock.`
      } else {
        tipText = zh
          ? `试试切换 Flextree / 双向 / 组织图布局、点击「时间轴」查看逾期栏，或按 ${IS_MAC ? '⌘K' : 'Ctrl+K'} 跳转视图。`
          : `Try switching Flextree / Two-Sided / Org-Chart layouts, open Timeline for the overdue lane, or press ${IS_MAC ? '⌘K' : 'Ctrl+K'}.`
      }

      const footTip = el('span', state.notice?.tone === 'unlock' ? 'wv-foot-tip wv-foot-unlock' : 'wv-foot-tip', tipText)
      footTip.setAttribute('role', 'status')

      const footActions = el('div', 'wv-foot-actions')
      if (state.dirty) {
        const resetBtn = el('button', 'wv-demo-action', zh ? '重置演示' : 'Reset')
        resetBtn.type = 'button'
        resetBtn.dataset.demoReset = 'true'
        resetBtn.addEventListener('click', () => resetDemo())
        footActions.append(resetBtn)
      }
      if (selTask.status !== 'review') {
        const toggleBtn = el('button', 'wv-demo-action', selTask.status === 'done'
          ? (zh ? `重开「${selTask.zh}」` : `Reopen "${selTask.en}"`)
          : (zh ? `完成「${selTask.zh}」` : `Mark "${selTask.en}" done`))
        toggleBtn.type = 'button'
        toggleBtn.addEventListener('click', () => {
          applyStatusMutation(selTask, selTask.status === 'done' ? 'doing' : 'done', 'toggle')
        })
        footActions.append(toggleBtn)
      }
      foot.append(footTip, footActions)
      container.append(foot)

      if (state.cmdkOpen) {
        container.append(renderCmdkOverlay(zh))
        if (wasCmdkInputFocused) {
          container.querySelector('[data-demo-cmdk-input]')?.focus()
        }
      }
    }

    let lastCompact = container.clientWidth > 0 && container.clientWidth < 620
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => {
        const nextCompact = container.clientWidth > 0 && container.clientWidth < 620
        if (nextCompact !== lastCompact) {
          lastCompact = nextCompact
          if (state.view === 'timeline') render()
        }
      }).observe(container)
    }

    viewsDemoControllers.set(container, { openCmdk, closeCmdk, isCmdkOpen: () => state.cmdkOpen })
    render()
    return render
  }

  // Single document-level ⌘K / Ctrl+K handler targeting the visible views-sync demo
  document.addEventListener('keydown', event => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
    if (event.key.toLowerCase() !== 'k') return
    const activeEl = document.activeElement
    const insideOtherInput = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable)
      && !activeEl.hasAttribute('data-demo-cmdk-input')
    if (insideOtherInput) return
    const host = [...document.querySelectorAll('[data-weave-demo="views-sync"]')].find(node => node.offsetParent !== null)
    if (!host) return
    const ctrl = viewsDemoControllers.get(host)
    if (!ctrl) return
    event.preventDefault()
    if (ctrl.isCmdkOpen()) ctrl.closeCmdk(true)
    else ctrl.openCmdk()
  })

  // =========================================================================
  // 2. SIX-STATUS & CARD ANATOMY INSPECTOR (docs)
  //    Preserves exact 6 .wv-task-card elements + adds acceptance criteria (2/3)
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
        card.append(
          top,
          el('strong', 'wv-card-title', zh ? `${meta.zh}示例卡片` : `${meta.en} Card`),
          createCriteriaIndicator(meta.criteriaDone, meta.criteriaTotal, zh),
        )
        card.addEventListener('click', () => { active = key; render() })
        grid.append(card)
      }

      const info = el('div', 'wv-anatomy-caption')
      const cur = STATUS_META[active]
      info.append(
        el('strong', '', `${cur[zh ? 'zh' : 'en']} (${active}) · ${zh ? '验收' : 'Criteria'} ${cur.criteria}`),
        el('span', '', zh ? cur.descZh : cur.descEn),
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
    let hoveredResult = false
    const thumbState = { rect: null, ro: null }

    function render(animate = false) {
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
      tabs.setAttribute('aria-label', zh ? '拖拽与聚焦模式' : 'Drag and focus modes')
      for (const m of modes) {
        const b = el('button', 'wv-view-tab', zh ? m.zh : m.en)
        b.type = 'button'
        b.setAttribute('role', 'tab')
        b.setAttribute('aria-selected', String(mode === m.id))
        b.addEventListener('click', () => {
          if (mode === m.id) return
          mode = m.id
          hoveredResult = false
          render(true)
        })
        tabs.append(b)
      }
      bindTablistArrows(tabs, idx => {
        mode = modes[idx].id
        hoveredResult = false
        render(true)
        tabs.querySelectorAll('[role="tab"]')[idx]?.focus()
      })
      bar.append(tabs)
      container.append(bar)
      attachSlidingThumb(tabs, '[aria-selected="true"]', thumbState)

      const stage = el('div', 'wv-drop-stage')
      stage.dataset.mode = mode

      if (mode === 'child' || mode === 'sibling') {
        const leftCard = el('div', 'wv-drop-target')
        leftCard.dataset.zone = mode
        if (mode === 'sibling') {
          leftCard.append(el('div', 'wv-edge-line wv-edge-top', zh ? '插入到上方同级' : 'Insert sibling above'))
        }
        const core = el('button', 'wv-task-card wv-drop-core')
        core.type = 'button'
        core.dataset.state = hoveredResult ? 'done' : 'doing'
        core.setAttribute('aria-pressed', String(hoveredResult))
        core.append(
          el('span', 'wv-card-status', hoveredResult ? (zh ? '已落位' : 'Dropped') : (zh ? '进行中' : 'In Progress')),
          el('strong', 'wv-card-title', zh ? '发布准备' : 'Release Prep'),
        )
        if (mode === 'child') {
          core.append(el('span', 'wv-drop-badge', zh ? '松手成为子主题' : 'Drop to nest as child'))
        }
        core.addEventListener('click', () => {
          hoveredResult = !hoveredResult
          render(false)
        })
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
        const crumb = el('div', 'wv-focus-crumb', zh ? '全部项目 / Weave 发布计划 / ▸ 发布验收（按 F 或 Esc 退出）' : 'All Projects / Weave Release Plan / ▸ Release QA (F or Esc to exit)')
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
      if (animate) animateStageEnter(stage)
    }
    render(false)
    return () => render(false)
  }

  // =========================================================================
  // 4. LOCAL-FIRST ARCHITECTURE & BACKUP DATA FLOW DIAGRAM (docs)
  //    Preserves exact 4 .wv-flow-node elements; unified Agent Standard v1.0.0 · Schema v14
  // =========================================================================
  function mountArchDiagram(container) {
    let selectedNode = 'sqlite'
    const nodes = [
      {
        id: 'ui',
        tagZh: '桌面外壳与画布', tagEn: 'Desktop & Hybrid LOD',
        titleZh: 'Vue 3 + Canvas 2D LOD', titleEn: 'Vue 3 + Canvas 2D LOD',
        detailZh: 'macOS WKWebView / Windows WebView2 / Linux WebKitGTK，支持 ⇧⌘N 全局速记、⇧F 专注计时胶囊与 weave:// 深链；启动包 < 65 KiB gzip，低于 55% 缩放自动切换 Canvas 2D LOD，25% 全览 5,000 任务流畅跟手。',
        detailEn: 'Native WKWebView, WebView2, or WebKitGTK with ⇧⌘N Quick Capture, ⇧F Focus Timer pill & weave:// deep links. Startup stays < 65 KiB gzipped, switching to Canvas 2D LOD below 55% zoom for smooth 25% overview of 5,000 tasks.',
      },
      {
        id: 'core',
        tagZh: '本地回环核心', tagEn: 'Loopback Go Core',
        titleZh: 'Go 核心 (127.0.0.1)', titleEn: 'Go Core (127.0.0.1)',
        detailZh: '严格绑定 127.0.0.1，内置 4096 步 SSE 环形 Delta 缓冲、CJK 混合 FTS5 检索引擎、双向反链解析与 Markdown/XMind/OPML/Mermaid 双向转换；本机凭证与同步密钥独立存于 0600 文件，绝不写入数据库。',
        detailEn: 'Binds strictly to 127.0.0.1 with a 4096-step SSE ring buffer, CJK hybrid FTS5 search, backlinks parser, and stdlib Markdown/XMind/OPML/Mermaid interop; auth & sync secrets stay in 0600 files outside the DB.',
      },
      {
        id: 'sqlite',
        tagZh: 'Schema v14 · WAL 双池', tagEn: 'Schema v14 · WAL Dual-Pool',
        titleZh: 'SQLite workspace.db', titleEn: 'SQLite workspace.db',
        detailZh: 'Schema v14（PRAGMA user_version = 14）采用读写分离 WAL 双连接池，退出自动 TRUNCATE 检查点；事务存储任务、sort_key、acceptanceCriteria、focusSeconds、tasks_fts、task_runs、op_log、原图附件、回收站与历史版本。',
        detailEn: 'Schema v14 (PRAGMA user_version = 14) uses separate WAL write/read pools with auto TRUNCATE checkpoint on exit, storing tasks, sort_key, acceptanceCriteria, focusSeconds, tasks_fts, task_runs, op_log, full-res images, Trash, and Version History.',
      },
      {
        id: 'backup',
        tagZh: '同步与备份', tagEn: 'Sync & Backups',
        titleZh: 'Op-Log 同步 / .parallel', titleEn: 'Op-Log Sync / .parallel',
        detailZh: '通过 Base-62 分数索引 + Op-Log + 20 节点向量时钟经由本地目录 / WebDAV / S3（可选 AES-256-GCM 加密）或 Git JSONL 同步（严禁裸同步 .db）；同时支持 SQLite VACUUM INTO .parallel 完整快照。',
        detailEn: 'Syncs safely via Base-62 fractional indexing + Op-Log + 20-peer Vector Clock over LocalDir, WebDAV, S3 (optional AES-256-GCM E2EE), or Git JSONL (never raw .db), alongside VACUUM INTO .parallel backups.',
      },
    ]

    function render() {
      const zh = getLang() === 'zh'
      container.textContent = ''
      container.classList.add('wv-demo', 'wv-arch')

      const bar = el('div', 'wv-demo-bar')
      bar.append(
        el('span', 'wv-mcp-heading', zh ? '本地优先数据流（点击节点查看详情）' : 'Local-First Data Flow (Click a Node)'),
        el('span', 'wv-meta-pill', 'Agent Standard v1.0 · Schema v14'),
      )

      const flow = el('div', 'wv-flow-row')
      flow.setAttribute('role', 'group')
      flow.setAttribute('aria-label', zh ? 'Weave 架构数据流节点' : 'Weave architecture nodes')
      nodes.forEach((n, idx) => {
        const btn = el('button', 'wv-flow-node')
        btn.type = 'button'
        btn.dataset.selected = String(selectedNode === n.id)
        btn.setAttribute('aria-pressed', String(selectedNode === n.id))
        btn.append(el('span', 'wv-flow-tag', zh ? n.tagZh : n.tagEn), el('strong', '', zh ? n.titleZh : n.titleEn))
        btn.addEventListener('click', () => { selectedNode = n.id; render() })
        btn.addEventListener('keydown', event => {
          if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
          event.preventDefault()
          const nextIdx = event.key === 'ArrowRight'
            ? (idx + 1) % nodes.length
            : (idx - 1 + nodes.length) % nodes.length
          selectedNode = nodes[nextIdx].id
          render()
          flow.querySelectorAll('.wv-flow-node')[nextIdx]?.focus()
        })
        flow.append(btn)
        if (idx < nodes.length - 1) flow.append(el('span', 'wv-flow-arrow', '→'))
      })

      const active = nodes.find(n => n.id === selectedNode) || nodes[2]
      const cap = el('div', 'wv-anatomy-caption')
      cap.append(el('strong', '', zh ? active.titleZh : active.titleEn), el('span', '', zh ? active.detailZh : active.detailEn))
      container.append(bar, flow, cap)
    }
    render()
    return render
  }

  // =========================================================================
  // 5. MCP SECURITY BOUNDARY DIAGRAM (docs)
  //    Synced to Weave Agent Standard v1.0.0 (15 core weave_* tools, 6 resources,
  //    4 prompts, 6 clients, doctor/schema/print/uninstall CLI)
  // =========================================================================
  function mountMcpDiagram(container) {
    let writeEnabled = false
    function render() {
      const zh = getLang() === 'zh'
      container.textContent = ''
      container.classList.add('wv-demo', 'wv-mcp')

      const bar = el('div', 'wv-demo-bar')
      bar.append(el('span', 'wv-mcp-heading', zh ? '权限边界示意（15 个核心 weave_* 工具）' : 'Permission Boundary (15 Core weave_* Tools)'))
      const modeBtn = el('button', 'wv-demo-action', writeEnabled
        ? (zh ? '当前：只读 + 允许写入（15/15）' : 'Mode: Read + Write (15/15)')
        : (zh ? '当前：默认只读（7/15 · 推荐）' : 'Mode: Read-Only (7/15 · Default)'))
      modeBtn.type = 'button'
      modeBtn.setAttribute('aria-pressed', String(writeEnabled))
      modeBtn.addEventListener('click', () => { writeEnabled = !writeEnabled; render() })
      bar.append(modeBtn)

      const cols = el('div', 'wv-mcp-grid')

      const c1 = el('div', 'wv-mcp-zone')
      c1.dataset.tone = 'allow'
      c1.append(
        el('div', 'wv-mcp-zone-title', zh ? '✓ 已授权（15 core · 6 资源 · 4 提示模板）' : '✓ Authorized (15 core · 6 resources · 4 prompts)'),
        el('ul', 'wv-mcp-list', ''),
      )
      const ul1 = c1.querySelector('ul')
      const allowed = [
        zh ? 'weave_get_capabilities / weave_list_projects（契约能力与项目白名单）' : 'weave_get_capabilities / weave_list_projects (contract & allowlist)',
        zh ? 'weave_search_tasks / weave_ready_leaves（全文筛选与可执行叶子）' : 'weave_search_tasks / weave_ready_leaves (filters & ready leaves)',
        zh ? 'weave_get_task / weave_get_backlinks / weave_list_runs（详情、反链与运行记录）' : 'weave_get_task / weave_get_backlinks / weave_list_runs (details, backlinks & runs)',
      ]
      if (writeEnabled) {
        allowed.push(
          zh ? 'weave_update_task / weave_log_focus（局部更新、验收清单与专注计时）' : 'weave_update_task / weave_log_focus (patch, criteria & focus timer)',
          zh ? 'weave_claim_task / weave_heartbeat_task / weave_release_lease（CAS + TTL 租约）' : 'weave_claim_task / weave_heartbeat_task / weave_release_lease (CAS + TTL leases)',
          zh ? 'weave_submit_for_review（提交 Diff/测试摘要至 HITL 待验收）' : 'weave_submit_for_review (submit diff/tests to HITL Review)',
          zh ? 'weave_report_discovered_task / weave_batch_mutate（幂等建树与重排）' : 'weave_report_discovered_task / weave_batch_mutate (idempotent batch)',
        )
      }
      for (const item of allowed) ul1.append(el('li', '', item))

      const c2 = el('div', 'wv-mcp-zone')
      c2.dataset.tone = 'deny'
      c2.append(
        el('div', 'wv-mcp-zone-title', zh ? '✕ 隔离边界（永不对 Agent 开放）' : '✕ Strictly App-Only Boundary'),
        el('ul', 'wv-mcp-list', ''),
      )
      const ul2 = c2.querySelector('ul')
      const denied = zh
        ? [
          '工作区内的未授权项目',
          '2 个图片工具默认关闭（仅显式加 --images / allowImages 后开放 media 档位）',
          '.parallel 备份、回收站与同步加密口令',
          '0600 本机授权文件绝不写入 workspace.db，可一键轮换或释放租约',
        ]
        : [
          'All unapproved projects in workspace',
          '2 media tools off by default (opt-in --images / allowImages required)',
          '.parallel backups, Trash & sync encryption secrets',
          '0600 local auth file never enters workspace.db; rotate or release leases anytime',
        ]
      for (const item of denied) ul2.append(el('li', '', item))

      cols.append(c1, c2)

      const foot = el('div', 'wv-demo-foot')
      const cliHint = el('span', 'wv-foot-tip')
      cliHint.append(
        el('span', '', zh ? '6 客户端 CLI：' : '6-client CLI: '),
        el('code', 'wv-mcp-cli', 'weave mcp install --client claude|claude-code|cursor|codex|vscode|antigravity'),
      )
      const statusBadge = el('span', 'wv-meta-pill', 'status · doctor · schema · print · uninstall')
      foot.append(cliHint, statusBadge)

      container.append(bar, cols, foot)
    }
    render()
    return render
  }

  // =========================================================================
  // 6. OS-AWARE SHORTCUT CHEAT SHEET (docs)
  //    Includes ⇧F Focus Timer and Agent Cockpit (J/K/A/R); Timeline has no T hotkey
  // =========================================================================
  function mountShortcutsTable(container) {
    let os = (navigator.platform || navigator.userAgent || '').toLowerCase().includes('mac') ? 'mac' : 'win'
    const thumbState = { rect: null, ro: null }
    const groups = [
      {
        zh: '创建、速记与层级', en: 'Creation, Capture & Hierarchy',
        rows: [
          { zh: '全局速记浮窗（Quick Capture）', en: 'Quick Capture floating dialog', mac: ['⇧', '⌘', 'N'], win: ['Ctrl', 'Shift', 'N'] },
          { zh: '快速新建任务（支持批量粘贴最多 200 项）', en: 'Quick create task (batch paste up to 200 items)', mac: ['⌘', 'N'], win: ['Ctrl', 'N'] },
          { zh: '在下方 / 上方添加同级任务', en: 'Add sibling below / above', mac: ['Enter', '/', '⇧', 'Enter'], win: ['Enter', '/', 'Shift', 'Enter'] },
          { zh: '添加子任务 / 提升一级', en: 'Add child / Outdent one level', mac: ['Tab', '/', '⇧', 'Tab'], win: ['Tab', '/', 'Shift', 'Tab'] },
          { zh: '调整同级顺序或升降层级 / 克隆分支', en: 'Reorder siblings or depth / Clone branch', mac: ['⌥', '↑ ↓ ← →', '·', '⌘', 'D'], win: ['Alt', '↑ ↓ ← →', '·', 'Ctrl', 'D'] },
        ],
      },
      {
        zh: '画布、多视图与专注计时', en: 'Canvas, Synced Views & Focus Timer',
        rows: [
          { zh: '专注计时胶囊（25m / 50m / 正计时）', en: 'Focus Timer pill (25m / 50m / stopwatch)', mac: ['⇧', 'F'], win: ['Shift', 'F'] },
          { zh: '展开或折叠当前分支', en: 'Fold or unfold branch', mac: ['Space'], win: ['Space'] },
          { zh: '聚焦分支 / 依赖图 / 末端任务 / 小地图（时间轴由侧栏或 ⌘K 打开）', en: 'Focus / Dependency Graph / Leaves / Minimap (Timeline via sidebar or ⌘K)', mac: ['F', '·', 'G', '·', 'L', '·', 'M'], win: ['F', '·', 'G', '·', 'L', '·', 'M'] },
          { zh: '展开或收起右侧任务详情', en: 'Toggle right-hand Task Inspector', mac: ['I'], win: ['I'] },
          { zh: '缩放画布（<55% 切 LOD 至 25%）/ 适应 / 100%', en: 'Zoom (<55% Canvas LOD to 25%) / Fit / 100%', mac: ['⌘', '+/-', '·', '⌘', '0', '·', '⌘', '1'], win: ['Ctrl', '+/-', '·', 'Ctrl', '0', '·', 'Ctrl', '1'] },
          { zh: '多选卡片（或在空白画布拖拽框选）', en: 'Multi-select cards (or drag marquee)', mac: ['⌘', 'Click', '/', '⇧', 'Space'], win: ['Ctrl', 'Click', '/', 'Shift', 'Space'] },
        ],
      },
      {
        zh: '编辑、命令面板、检索与 Agent 验收', en: 'Editing, Palette, Search & Agent Review',
        rows: [
          { zh: '画布就地编辑（Shift+Enter 拆入备注）', en: 'Edit inline (Shift+Enter splits trailing text to notes)', mac: ['F2', '/', '⌘', 'Enter'], win: ['F2', '/', 'Ctrl', 'Enter'] },
          { zh: 'Agent 指挥台切换 / 通过解锁 / 打回修改', en: 'Agent Cockpit next/prev / Approve / Reject', mac: ['J', '/', 'K', '·', 'A', '·', 'R'], win: ['J', '/', 'K', '·', 'A', '·', 'R'] },
          { zh: '标记完成或重开（导图、大纲与看板）', en: 'Toggle done or reopen (Map, Outline & Board)', mac: ['D'], win: ['D'] },
          { zh: '删除当前选中或聚焦卡片（带确认与回收站）', en: 'Delete selected/focused card (with confirm & Trash)', mac: ['Delete', '/', '⌫'], win: ['Delete', '/', 'Backspace'] },
          { zh: '重要等级（1–4，0 清除）/ 表情标记', en: 'Priority (1–4, 0 clear) / Emoji mark', mac: ['1–4', '·', '0', '/', 'E'], win: ['1–4', '·', '0', '/', 'E'] },
          { zh: '复制 Markdown / 粘贴清单为子任务', en: 'Copy as Markdown / Paste list as subtasks', mac: ['⌘', 'C', '/', '⌘', 'V'], win: ['Ctrl', 'C', '/', 'Ctrl', 'V'] },
          { zh: '统一撤销 / 重做（跨视图、删除与图片）', en: 'Unified Undo / Redo (cross-view, deletes & images)', mac: ['⌘', 'Z', '/', '⇧', '⌘', 'Z'], win: ['Ctrl', 'Z', '/', 'Ctrl', 'Y'] },
          { zh: '命令面板 / FTS5 全文搜备注 / 设置 / 快捷键', en: 'Command Palette / FTS5 Note Search / Settings / Help', mac: ['⌘', 'K', '·', '⌘', 'F', '·', '⌘', ',', '·', '?'], win: ['Ctrl', 'K', '·', 'Ctrl', 'F', '·', 'Ctrl', ',', '·', '?'] },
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

      const platforms = [{ id: 'mac', label: 'macOS' }, { id: 'win', label: 'Windows / Linux' }]
      const bar = el('div', 'wv-demo-bar')
      bar.append(el('span', 'wv-mcp-heading', zh ? '按你的系统查看按键' : 'Select your platform'))
      const tabs = el('div', 'wv-view-tabs')
      tabs.setAttribute('role', 'tablist')
      for (const p of platforms) {
        const b = el('button', 'wv-view-tab', p.label)
        b.type = 'button'
        b.setAttribute('role', 'tab')
        b.setAttribute('aria-selected', String(os === p.id))
        b.addEventListener('click', () => {
          if (os === p.id) return
          os = p.id
          render()
        })
        tabs.append(b)
      }
      bindTablistArrows(tabs, idx => {
        os = platforms[idx].id
        render()
        tabs.querySelectorAll('[role="tab"]')[idx]?.focus()
      })
      bar.append(tabs)
      container.append(bar)
      attachSlidingThumb(tabs, '[aria-selected="true"]', thumbState)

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
  darkScheme.addEventListener?.('change', () => {
    if (!document.documentElement.dataset.theme) rerenderAll()
  })

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => mountAll())
  } else {
    mountAll()
  }
})()
