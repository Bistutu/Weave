(() => {
  const preview = document.querySelector('#preview')
  if (!preview) return
  const graph = preview.querySelector('.demo-graph')
  const canvas = graph?.querySelector('canvas')
  const context = canvas?.getContext('2d')
  const root = graph?.querySelector('.demo-root')
  if (!graph || !canvas || !context || !root) return

  const rootText = root.querySelector('[data-demo-root-text]') || root
  const compactTitle = preview.querySelector('[data-demo-compact-title]')
  const branches = [...graph.querySelectorAll('[data-demo-branch]')]
  const lists = new Map([...graph.querySelectorAll('[data-demo-list]')].map(list => [list.dataset.demoList, list]))
  const tasks = [...graph.querySelectorAll('[data-demo-task]')]
  const detail = preview.querySelector('.demo-detail')
  const detailHeading = detail?.querySelector('[data-demo-detail-heading]')
  const closeButton = detail?.querySelector('[data-demo-close]')
  const branchLabel = detail?.querySelector('[data-demo-branch-label]')
  const title = detail?.querySelector('[data-demo-title]')
  const note = detail?.querySelector('[data-demo-note]')
  const destination = detail?.querySelector('[data-demo-destination]')
  const complete = detail?.querySelector('[data-demo-complete]')
  const progress = preview.querySelector('progress')
  const progressLabel = preview.querySelector('[data-progress-label]')
  const message = preview.querySelector('[data-demo-message]')
  const undoButton = preview.querySelector('[data-demo-undo]')

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const darkScheme = matchMedia('(prefers-color-scheme: dark)')

  const LOCALE = {
    zh: {
      previewAria: '可操作的任务画布演示',
      progressAria: '示例任务进度',
      rootTitle: '周末出游',
      compactTitle: ' · 周末出游',
      branches: { itinerary: '行程安排', departure: '出发准备' },
      branchGroups: { itinerary: '行程安排分支', departure: '出发准备分支' },
      tasks: {
        route: { title: '规划两天路线', note: '周六走湖边步道，周日留半天看展，晚上返程。' },
        meeting: { title: '确认集合时间', note: '暂定周六早上八点半在车站碰面，等大家确认。' },
        stay: { title: '订好住宿', note: '已确认入住时间，订单和地址留在这张卡片里。' },
        packing: { title: '整理随身用品', note: '带上充电线、雨具和洗漱用品，出门前核对一次。' },
      },
      labels: { todo: '待开始', doing: '进行中', review: '待确认', done: '已完成' },
      detailAria: '演示任务详情',
      detailHeading: '任务详情',
      closeAria: '关闭演示详情',
      branchLabel: '所属分支',
      complete: '标记完成',
      reopen: '重新打开',
      undo: '撤销',
      progress: (done, total) => `${done} / ${total} 完成`,
      pointerHint: '拖动卡片到另一条分支，或点击卡片查看详情',
      touchHint: '横向拖卡片换分支，轻点查看详情',
      moved: name => `已移动到「${name}」`,
      reopened: '任务已重新打开',
      completed: '任务已完成',
      undone: '已撤销上一步',
    },
    en: {
      previewAria: 'Interactive task canvas demo',
      progressAria: 'Sample task progress',
      rootTitle: 'Weekend Trip',
      compactTitle: ' · Weekend Trip',
      branches: { itinerary: 'Itinerary', departure: 'Packing & Prep' },
      branchGroups: { itinerary: 'Itinerary branch', departure: 'Packing & Prep branch' },
      tasks: {
        route: { title: 'Plan 2-day route', note: 'Lakeside trail on Saturday, gallery visit Sunday morning, train back by evening.' },
        meeting: { title: 'Confirm meetup time', note: 'Tentatively 8:30 AM at the station entrance — waiting for everyone to confirm.' },
        stay: { title: 'Book hotel stay', note: 'Check-in confirmed; reservation code and address live right on this card.' },
        packing: { title: 'Pack essentials', note: 'Charger, umbrella, and toiletries — do a final pass before leaving.' },
      },
      labels: { todo: 'To do', doing: 'In progress', review: 'In review', done: 'Done' },
      detailAria: 'Demo task details',
      detailHeading: 'Task Details',
      closeAria: 'Close demo details',
      branchLabel: 'Branch',
      complete: 'Mark done',
      reopen: 'Reopen',
      undo: 'Undo',
      progress: (done, total) => `${done} / ${total} done`,
      pointerHint: 'Drag a card to another branch, or click to inspect details',
      touchHint: 'Swipe card horizontally to move branch, tap for details',
      moved: name => `Moved to "${name}"`,
      reopened: 'Task reopened',
      completed: 'Task completed',
      undone: 'Undid last action',
    },
  }

  let lang = document.documentElement.dataset.lang === 'en' ? 'en' : 'zh'
  let selected
  let hoveredTask
  let drag
  let suppressClick
  let undo
  let frame = 0
  let animationEnd = 0
  let flowStart = 0
  let flowKey = ''
  const FLOW_DURATION = 920
  let hasCustomNotice = false

  function dict() { return LOCALE[lang] || LOCALE.zh }

  function isDarkMode() {
    const explicit = document.documentElement.dataset.theme
    if (explicit === 'dark') return true
    if (explicit === 'light') return false
    return darkScheme.matches
  }

  function readTokens() {
    const dark = isDarkMode()
    const styles = getComputedStyle(graph)
    const docStyles = getComputedStyle(document.documentElement)
    const pick = (name, fallback) =>
      styles.getPropertyValue(name).trim() ||
      docStyles.getPropertyValue(name).trim() ||
      fallback

    const card = pick('--surface-card', dark ? '#161a22' : '#ffffff')
    const brand = pick('--page-accent', dark ? '#7aa2e3' : '#324e78')
    const thread = pick('--page-thread', dark ? '#a898d8' : '#8171b2')
    const ink = pick('--page-ink', dark ? '#e6ebf2' : '#232a2e')
    const itinerary = pick('--page-link-itinerary', thread)
    const departure = pick('--page-link-departure', dark ? '#6ca89e' : '#6c9d95')
    const activeHierarchy = pick('--ui-ink-hierarchy-active', brand)
    const activeResolved = pick('--ui-ink-resolved-active', dark ? '#6ec498' : '#26744c')
    const pulse = pick('--ui-ink-pulse', dark ? '#dce7f7' : '#ffffff')

    return { dark, card, brand, thread, ink, itinerary, departure, activeHierarchy, activeResolved, pulse }
  }

  function bezierPoint(x0, y0, cx1, cy1, cx2, cy2, x3, y3, t) {
    const inv = 1 - t
    const inv2 = inv * inv
    const t2 = t * t
    return {
      x: inv2 * inv * x0 + 3 * inv2 * t * cx1 + 3 * inv * t2 * cx2 + t2 * t * x3,
      y: inv2 * inv * y0 + 3 * inv2 * t * cy1 + 3 * inv * t2 * cy2 + t2 * t * y3,
    }
  }

  function triggerPulse(key) {
    if (reducedMotion.matches || !key) return
    flowKey = key
    flowStart = performance.now()
    scheduleDraw()
  }

  function renderHints() {
    if (!message || hasCustomNotice) return
    const t = dict()
    message.textContent = ''
    const pointer = document.createElement('span')
    pointer.className = 'demo-pointer-hint'
    pointer.textContent = t.pointerHint
    const touch = document.createElement('span')
    touch.className = 'demo-touch-hint'
    touch.textContent = t.touchHint
    message.append(pointer, touch)
  }

  function updateProgress() {
    const done = tasks.filter(card => card.dataset.state === 'done').length
    if (progress) progress.value = done
    if (progressLabel) progressLabel.textContent = dict().progress(done, tasks.length)
  }

  function applyDemoLang(nextLang) {
    lang = nextLang === 'en' ? 'en' : 'zh'
    const t = dict()
    preview.setAttribute('aria-label', t.previewAria)
    progress?.setAttribute('aria-label', t.progressAria)
    rootText.textContent = t.rootTitle
    if (compactTitle) compactTitle.textContent = t.compactTitle
    for (const branch of branches) {
      const key = branch.dataset.demoBranch
      const label = branch.querySelector('span')
      if (label && t.branches[key]) label.textContent = t.branches[key]
      const list = lists.get(key)
      if (list && t.branchGroups[key]) list.setAttribute('aria-label', t.branchGroups[key])
    }
    if (destination) {
      for (const option of destination.options) {
        if (t.branches[option.value]) option.textContent = t.branches[option.value]
      }
    }
    for (const task of tasks) {
      const id = task.dataset.demoTask
      const copy = t.tasks[id]
      if (copy) {
        const strong = task.querySelector('strong')
        if (strong) strong.textContent = copy.title
        task.dataset.note = copy.note
      }
      const state = task.dataset.state
      const badge = task.querySelector('.demo-state')
      if (badge && t.labels[state]) badge.textContent = t.labels[state]
    }
    detail?.setAttribute('aria-label', t.detailAria)
    if (detailHeading) detailHeading.textContent = t.detailHeading
    if (closeButton) closeButton.setAttribute('aria-label', t.closeAria)
    if (branchLabel) branchLabel.textContent = t.branchLabel
    if (undoButton) undoButton.textContent = t.undo
    updateProgress()
    renderHints()
    renderDetail(false)
    scheduleDraw()
  }

  function draw() {
    frame = 0
    const bounds = graph.getBoundingClientRect()
    if (bounds.width <= 0 || bounds.height <= 0) return

    const scale = Math.min(window.devicePixelRatio || 1, 2)
    const width = Math.round(bounds.width * scale)
    const height = Math.round(bounds.height * scale)
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    context.setTransform(scale, 0, 0, scale, 0, 0)
    context.clearRect(0, 0, bounds.width, bounds.height)
    context.lineCap = 'round'
    context.lineJoin = 'round'

    const tokens = readTokens()
    const now = performance.now()
    const focusTask = selected || hoveredTask
    const focusKey = focusTask?.dataset?.demoTask || ''
    const focusBranch = focusTask?.parentElement?.dataset?.demoList || ''

    const flowElapsed = flowStart ? now - flowStart : FLOW_DURATION + 1
    const flowActive = !reducedMotion.matches && flowStart > 0 && flowElapsed >= 0 && flowElapsed < FLOW_DURATION
    const rawT = flowActive ? flowElapsed / FLOW_DURATION : 0
    const easeT = 1 - Math.pow(1 - rawT, 2.6)
    const flowAlpha = flowActive ? Math.sin(Math.PI * rawT) * (tokens.dark ? 0.62 : 0.48) : 0

    function drawAnchor(x, y, color, active) {
      context.save()
      context.beginPath()
      context.arc(x, y, active ? 3.1 : 2.3, 0, Math.PI * 2)
      context.fillStyle = active ? color : tokens.card
      context.fill()
      context.lineWidth = active ? 1.4 : 1.25
      context.strokeStyle = color
      context.stroke()
      context.restore()
    }

    function connect(from, to, color, active, pulseAlong, dashed = false) {
      const a = from.getBoundingClientRect()
      const b = to.getBoundingClientRect()
      const x0 = a.right - bounds.left
      const y0 = a.top + a.height / 2 - bounds.top
      const x3 = b.left - bounds.left
      const y3 = b.top + b.height / 2 - bounds.top
      if (x3 - x0 < 6 && Math.abs(y3 - y0) < 6) return
      const mid = (x0 + x3) / 2
      const cx1 = mid
      const cy1 = y0
      const cx2 = mid
      const cy2 = y3

      context.save()
      if (dashed) context.setLineDash([4, 4])
      context.globalAlpha = active ? 1 : (tokens.dark ? 0.72 : 0.78)
      context.lineWidth = active ? 1.85 : 1.25
      context.strokeStyle = color
      context.beginPath()
      context.moveTo(x0, y0)
      context.bezierCurveTo(cx1, cy1, cx2, cy2, x3, y3)
      context.stroke()
      context.restore()

      if (pulseAlong && flowActive && flowAlpha > 0.01) {
        const span = 0.24
        const tStart = Math.max(0, easeT - span)
        const tEnd = Math.min(1, easeT)
        if (tEnd > tStart + 0.01) {
          const steps = 10
          context.save()
          context.globalAlpha = flowAlpha
          context.strokeStyle = tokens.dark ? tokens.pulse : color
          context.lineWidth = 2.6
          context.beginPath()
          for (let i = 0; i <= steps; i++) {
            const p = bezierPoint(x0, y0, cx1, cy1, cx2, cy2, x3, y3, tStart + (tEnd - tStart) * (i / steps))
            if (i === 0) context.moveTo(p.x, p.y)
            else context.lineTo(p.x, p.y)
          }
          context.stroke()

          const head = bezierPoint(x0, y0, cx1, cy1, cx2, cy2, x3, y3, tEnd)
          context.beginPath()
          context.arc(head.x, head.y, 2.75, 0, Math.PI * 2)
          context.fillStyle = tokens.dark ? tokens.pulse : tokens.brand
          context.fill()
          context.restore()
        }
      }

      drawAnchor(x0, y0, color, active)
      drawAnchor(x3, y3, color, active)
    }

    for (const branch of branches) {
      const key = branch.dataset.demoBranch
      const baseColor = key === 'departure' ? tokens.departure : tokens.itinerary
      const activeColor = key === 'departure' ? tokens.activeResolved : tokens.activeHierarchy
      const branchHit = focusBranch === key || drag?.target === key
      const pulseBranch = flowActive && focusBranch === key && (!flowKey || flowKey === focusKey || flowKey === key)
      if (root.offsetWidth) {
        connect(root, branch, branchHit ? activeColor : baseColor, branchHit, pulseBranch)
      }
      const list = lists.get(key)
      if (!list) continue
      for (const task of list.children) {
        const taskHit = task === focusTask
        const pulseTask = flowActive && taskHit && (flowKey === task.dataset.demoTask || flowKey === key)
        connect(branch, task, taskHit ? activeColor : baseColor, taskHit, pulseTask)
      }
      // Subtle dashed preview edge when dragging a card toward this target branch
      if (drag?.ghost && drag.target === key && drag.task) {
        connect(branch, drag.task, activeColor, true, false, true)
      }
    }

    if (now < animationEnd || flowActive) scheduleDraw()
    else if (flowStart) {
      flowStart = 0
      flowKey = ''
    }
  }

  function scheduleDraw() {
    if (context && !frame) frame = requestAnimationFrame(draw)
  }

  function animatePlacement(previous) {
    const length = 340
    for (const task of tasks) {
      for (const animation of task.getAnimations()) animation.cancel()
      const from = previous.get(task)
      if (!from) continue
      const to = task.getBoundingClientRect()
      const x = from.left - to.left
      const y = from.top - to.top
      if (!reducedMotion.matches && (Math.abs(x) > 1 || Math.abs(y) > 1)) {
        task.animate(
          [{ translate: `${x}px ${y}px` }, { translate: '0 0' }],
          { duration: length, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        )
      }
    }
    animationEnd = reducedMotion.matches ? 0 : performance.now() + length
    scheduleDraw()
  }

  function animateSpringPop(task, isDone) {
    if (reducedMotion.matches || !task) return
    const tokens = readTokens()
    const ring = isDone
      ? (tokens.dark ? 'rgba(110, 196, 152, 0.42)' : 'rgba(38, 116, 76, 0.34)')
      : (tokens.dark ? 'rgba(122, 162, 227, 0.36)' : 'rgba(50, 78, 120, 0.28)')
    task.animate(
      [
        { transform: 'scale(0.96)', boxShadow: `0 0 0 0 ${ring}` },
        { transform: 'scale(1.032)', boxShadow: `0 0 0 5px ${ring}` },
        { transform: 'scale(1)', boxShadow: '0 0 0 0 transparent' },
      ],
      { duration: 300, easing: 'cubic-bezier(0.22, 1.18, 0.36, 1)' },
    )
    const badge = task.querySelector('.demo-state')
    if (badge) {
      badge.animate(
        [{ transform: 'scale(0.86)' }, { transform: 'scale(1.08)' }, { transform: 'scale(1)' }],
        { duration: 240, easing: 'cubic-bezier(0.22, 1.18, 0.36, 1)' },
      )
    }
  }

  function animateDetailOpen() {
    if (!detail || reducedMotion.matches) return
    detail.animate(
      [
        { opacity: 0.68, transform: 'translateY(6px) scale(0.99)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' },
      ],
      { duration: 210, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' },
    )
  }

  function renderDetail(animateOpen = false) {
    if (!detail) return
    const wasHidden = detail.hidden
    detail.hidden = !selected
    for (const task of tasks) task.setAttribute('aria-pressed', String(task === selected))
    if (selected) {
      const t = dict()
      if (title) title.textContent = selected.querySelector('strong')?.textContent || ''
      if (note) note.textContent = selected.dataset.note || ''
      if (destination) destination.value = selected.parentElement.dataset.demoList
      if (complete) complete.textContent = selected.dataset.state === 'done' ? t.reopen : t.complete
      if (animateOpen && wasHidden) animateDetailOpen()
    }
    scheduleDraw()
  }

  function closeDetail() {
    const task = selected
    selected = undefined
    renderDetail(false)
    task?.focus({ preventScroll: true })
  }

  function setNotice(text, reverse) {
    if (!message) return
    hasCustomNotice = true
    message.textContent = text
    undo = reverse
    if (undoButton) undoButton.hidden = !undo
  }

  function place(task, list, before = null) {
    const previous = new Map(tasks.map(card => [card, card.getBoundingClientRect()]))
    const focused = document.activeElement === task
    list.insertBefore(task, before)
    if (focused) task.focus({ preventScroll: true })
    renderDetail(false)
    animatePlacement(previous)
    triggerPulse(task.dataset.demoTask)
  }

  function move(task, key) {
    const original = task.parentElement
    const list = lists.get(key)
    if (!list || original === list) return
    const before = task.nextElementSibling
    place(task, list)
    const branchEl = branches.find(branch => branch.dataset.demoBranch === key)
    const name = branchEl?.textContent.trim() || key
    setNotice(dict().moved(name), () => {
      place(task, original, before)
      task.focus({ preventScroll: true })
    })
  }

  function setState(task, state, withSpring = true) {
    task.dataset.state = state
    const badge = task.querySelector('.demo-state')
    if (badge) badge.textContent = dict().labels[state] || state
    updateProgress()
    renderDetail(false)
    if (withSpring) animateSpringPop(task, state === 'done')
  }

  graph.addEventListener('click', event => {
    const task = event.target.closest('[data-demo-task]')
    if (!task) return
    if (task === suppressClick && event.detail > 0) {
      suppressClick = undefined
      return
    }
    const nextSelected = selected === task ? undefined : task
    selected = nextSelected
    if (selected) triggerPulse(selected.dataset.demoTask)
    renderDetail(true)
  })

  graph.addEventListener('pointerover', event => {
    const task = event.target.closest('[data-demo-task]')
    if (!task || task === hoveredTask || drag) return
    hoveredTask = task
    if (!selected) triggerPulse(task.dataset.demoTask)
    else scheduleDraw()
  })

  graph.addEventListener('pointerout', event => {
    const task = event.target.closest('[data-demo-task]')
    if (!task || task !== hoveredTask) return
    const related = event.relatedTarget?.closest?.('[data-demo-task]')
    if (related === task) return
    hoveredTask = undefined
    scheduleDraw()
  })

  closeButton?.addEventListener('click', closeDetail)
  destination?.addEventListener('change', () => {
    if (selected) move(selected, destination.value)
  })
  complete?.addEventListener('click', () => {
    const task = selected
    if (!task) return
    const previous = task.dataset.state
    const reopen = previous === 'done'
    setState(task, reopen ? 'todo' : 'done', true)
    const t = dict()
    setNotice(reopen ? t.reopened : t.completed, () => {
      setState(task, previous, true)
      task.focus({ preventScroll: true })
    })
  })
  undoButton?.addEventListener('click', () => {
    if (!undo) return
    const fn = undo
    undo = undefined
    fn()
    setNotice(dict().undone)
  })

  graph.addEventListener('pointerdown', event => {
    const task = event.target.closest('[data-demo-task]')
    if (!task || !event.isPrimary || event.button !== 0 || drag) return
    suppressClick = undefined
    const bounds = task.getBoundingClientRect()
    drag = {
      task,
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      lastX: event.clientX,
      tilt: 0,
      bounds,
    }
    task.setPointerCapture(event.pointerId)
  })

  graph.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    const stepX = event.clientX - drag.lastX
    drag.lastX = event.clientX

    if (!drag.ghost) {
      if (Math.hypot(dx, dy) < 7) return
      if (event.pointerType === 'touch' && Math.abs(dx) <= Math.abs(dy)) return
      const ghost = drag.task.cloneNode(true)
      ghost.classList.add('demo-ghost')
      ghost.removeAttribute('data-demo-task')
      ghost.setAttribute('aria-hidden', 'true')
      ghost.tabIndex = -1
      ghost.style.width = `${drag.bounds.width}px`
      ghost.style.position = 'fixed'
      ghost.style.left = '0'
      ghost.style.top = '0'
      ghost.style.margin = '0'
      ghost.style.pointerEvents = 'none'
      ghost.style.zIndex = '90'
      ghost.style.willChange = 'transform'
      ghost.style.transition = 'none'
      document.body.append(ghost)
      drag.ghost = ghost
      drag.task.setAttribute('data-dragging', '')
    }

    // Damped slight tilt for tactile drag feel (disabled under reduced motion)
    if (!reducedMotion.matches) {
      const targetTilt = Math.max(-2.6, Math.min(2.6, stepX * 0.22))
      drag.tilt = drag.tilt * 0.65 + targetTilt * 0.35
    } else {
      drag.tilt = 0
    }
    drag.ghost.style.transform =
      `translate3d(${(drag.bounds.left + dx).toFixed(1)}px, ${(drag.bounds.top + dy).toFixed(1)}px, 0) ` +
      `rotate(${drag.tilt.toFixed(2)}deg) scale(1.02)`

    const point = document.elementFromPoint(event.clientX, event.clientY)
    const key = point?.closest('[data-demo-branch]')?.dataset.demoBranch ||
      point?.closest('[data-demo-list]')?.dataset.demoList
    const prevTarget = drag.target
    drag.target = key === drag.task.parentElement.dataset.demoList ? undefined : key
    for (const branch of branches) {
      branch.toggleAttribute('data-target', branch.dataset.demoBranch === drag.target)
    }
    if (drag.target !== prevTarget) scheduleDraw()
  })

  function finishDrag(useTarget) {
    if (!drag) return
    const current = drag
    drag = undefined
    if (current.task.hasPointerCapture?.(current.id)) {
      current.task.releasePointerCapture(current.id)
    }
    if (!current.ghost) return
    current.ghost.remove()
    current.task.removeAttribute('data-dragging')
    for (const branch of branches) branch.removeAttribute('data-target')
    suppressClick = current.task
    if (useTarget && current.target) move(current.task, current.target)
    else scheduleDraw()
  }

  graph.addEventListener('pointerup', event => { if (drag?.id === event.pointerId) finishDrag(true) })
  graph.addEventListener('pointercancel', event => { if (drag?.id === event.pointerId) finishDrag(false) })
  graph.addEventListener('lostpointercapture', event => { if (drag?.id === event.pointerId) finishDrag(false) })
  window.addEventListener('blur', () => finishDrag(false))

  preview.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      if (drag) finishDrag(false)
      else if (selected) closeDetail()
      return
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'z') {
      const target = event.target
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return
      if (undo) {
        event.preventDefault()
        const fn = undo
        undo = undefined
        fn()
        setNotice(dict().undone)
      }
    }
  })

  window.addEventListener('weave:theme-change', scheduleDraw)
  window.addEventListener('weave:lang-change', event => {
    hasCustomNotice = false
    applyDemoLang(event.detail?.lang || (document.documentElement.dataset.lang === 'en' ? 'en' : 'zh'))
  })
  window.addEventListener('resize', scheduleDraw)
  darkScheme.addEventListener?.('change', scheduleDraw)
  reducedMotion.addEventListener?.('change', scheduleDraw)
  new ResizeObserver(scheduleDraw).observe(graph)

  if (lang === 'en') applyDemoLang('en')
  else renderDetail(false)

  // Paint immediately on load so canvas dimensions are ready for first frame & tests
  draw()
})()
