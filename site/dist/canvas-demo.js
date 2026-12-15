(() => {
  const preview = document.querySelector('#preview')
  if (!preview) return
  const graph = preview.querySelector('.demo-graph')
  const canvas = graph.querySelector('canvas')
  const context = canvas.getContext('2d')
  const root = graph.querySelector('.demo-root')
  const rootText = root.querySelector('[data-demo-root-text]') || root
  const compactTitle = preview.querySelector('[data-demo-compact-title]')
  const branches = [...graph.querySelectorAll('[data-demo-branch]')]
  const lists = new Map([...graph.querySelectorAll('[data-demo-list]')].map(list => [list.dataset.demoList, list]))
  const tasks = [...graph.querySelectorAll('[data-demo-task]')]
  const detail = preview.querySelector('.demo-detail')
  const detailHeading = detail.querySelector('[data-demo-detail-heading]')
  const closeButton = detail.querySelector('[data-demo-close]')
  const branchLabel = detail.querySelector('[data-demo-branch-label]')
  const title = detail.querySelector('[data-demo-title]')
  const note = detail.querySelector('[data-demo-note]')
  const destination = detail.querySelector('[data-demo-destination]')
  const complete = detail.querySelector('[data-demo-complete]')
  const progress = preview.querySelector('progress')
  const progressLabel = preview.querySelector('[data-progress-label]')
  const message = preview.querySelector('[data-demo-message]')
  const undoButton = preview.querySelector('[data-demo-undo]')
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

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
  let drag
  let suppressClick
  let undo
  let frame = 0
  let animationEnd = 0
  let flowStart = 0
  const FLOW_DURATION = 460
  let hasCustomNotice = false

  function dict() { return LOCALE[lang] || LOCALE.zh }

  function renderHints() {
    if (hasCustomNotice) return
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
    progress.value = done
    progressLabel.textContent = dict().progress(done, tasks.length)
  }

  function applyDemoLang(nextLang) {
    lang = nextLang === 'en' ? 'en' : 'zh'
    const t = dict()
    preview.setAttribute('aria-label', t.previewAria)
    progress.setAttribute('aria-label', t.progressAria)
    rootText.textContent = t.rootTitle
    if (compactTitle) compactTitle.textContent = t.compactTitle
    for (const branch of branches) {
      const key = branch.dataset.demoBranch
      const label = branch.querySelector('span')
      if (label && t.branches[key]) label.textContent = t.branches[key]
      const list = lists.get(key)
      if (list && t.branchGroups[key]) list.setAttribute('aria-label', t.branchGroups[key])
    }
    for (const option of destination.options) {
      if (t.branches[option.value]) option.textContent = t.branches[option.value]
    }
    for (const task of tasks) {
      const id = task.dataset.demoTask
      const copy = t.tasks[id]
      if (copy) {
        task.querySelector('strong').textContent = copy.title
        task.dataset.note = copy.note
      }
      const state = task.dataset.state
      if (t.labels[state]) task.querySelector('.demo-state').textContent = t.labels[state]
    }
    detail.setAttribute('aria-label', t.detailAria)
    if (detailHeading) detailHeading.textContent = t.detailHeading
    if (closeButton) closeButton.setAttribute('aria-label', t.closeAria)
    if (branchLabel) branchLabel.textContent = t.branchLabel
    undoButton.textContent = t.undo
    updateProgress()
    renderHints()
    renderDetail()
    scheduleDraw()
  }

  function draw() {
    frame = 0
    const bounds = graph.getBoundingClientRect()
    const scale = Math.min(devicePixelRatio || 1, 2)
    const width = Math.round(bounds.width * scale)
    const height = Math.round(bounds.height * scale)
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    context.setTransform(scale, 0, 0, scale, 0, 0)
    context.clearRect(0, 0, bounds.width, bounds.height)
    context.lineWidth = 1.3

    const styles = getComputedStyle(graph)
    const itineraryColor = styles.getPropertyValue('--page-link-itinerary').trim() || '#a6addf'
    const departureColor = styles.getPropertyValue('--page-link-departure').trim() || '#93b9b2'
    const activeHierarchy = styles.getPropertyValue('--ui-ink-hierarchy-active').trim() || '#5d76a3'
    const activeResolved = styles.getPropertyValue('--ui-ink-resolved-active').trim() || '#478578'
    const pulseInk = styles.getPropertyValue('--ui-ink-pulse').trim() || '#dce7f7'
    const now = performance.now()
    const flowElapsed = flowStart ? now - flowStart : FLOW_DURATION + 1
    const flowActive = !reducedMotion.matches && selected && flowElapsed >= 0 && flowElapsed < FLOW_DURATION
    const flowProgress = flowActive ? 1 - Math.pow(1 - flowElapsed / FLOW_DURATION, 3) : 0
    const flowAlpha = flowActive ? Math.sin(Math.PI * (flowElapsed / FLOW_DURATION)) * 0.24 : 0

    function connect(from, to, color, active, glide) {
      const a = from.getBoundingClientRect()
      const b = to.getBoundingClientRect()
      const x = a.right - bounds.left
      const y = a.top + a.height / 2 - bounds.top
      const endX = b.left - bounds.left
      const endY = b.top + b.height / 2 - bounds.top
      const middle = (x + endX) / 2
      context.save()
      context.lineWidth = active ? 1.45 : 1.15
      context.strokeStyle = color
      context.beginPath()
      context.moveTo(x, y)
      context.bezierCurveTo(middle, y, middle, endY, endX, endY)
      context.stroke()
      if (glide && flowActive && flowAlpha > 0.005) {
        const grad = context.createLinearGradient(x, y, endX, endY)
        const c = Math.max(0.06, Math.min(0.94, flowProgress))
        const span = 0.22
        grad.addColorStop(Math.max(0, c - span), 'transparent')
        grad.addColorStop(c, pulseInk)
        grad.addColorStop(Math.min(1, c + span), 'transparent')
        context.globalAlpha = flowAlpha
        context.lineWidth = 1.45
        context.strokeStyle = grad
        context.stroke()
      }
      context.restore()
    }

    const selectedBranch = selected?.parentElement?.dataset?.demoList
    for (const branch of branches) {
      const key = branch.dataset.demoBranch
      const baseColor = key === 'departure' ? departureColor : itineraryColor
      const activeColor = key === 'departure' ? activeResolved : activeHierarchy
      const branchHit = selectedBranch === key
      if (root.offsetWidth) connect(root, branch, branchHit ? activeColor : baseColor, branchHit, branchHit)
      for (const task of lists.get(key).children) {
        const taskHit = task === selected
        connect(branch, task, taskHit ? activeColor : baseColor, taskHit, taskHit)
      }
    }
    if (now < animationEnd || flowActive) scheduleDraw()
    else flowStart = 0
  }

  function scheduleDraw() {
    if (context && !frame) frame = requestAnimationFrame(draw)
  }

  function animatePlacement(previous) {
    const length = 360
    for (const task of tasks) {
      for (const animation of task.getAnimations()) animation.cancel()
      const from = previous.get(task)
      const to = task.getBoundingClientRect()
      const x = from.left - to.left
      const y = from.top - to.top
      if (!reducedMotion.matches && (Math.abs(x) > 1 || Math.abs(y) > 1)) {
        task.animate([{ translate: x + 'px ' + y + 'px' }, { translate: '0 0' }],
          { duration: length, easing: 'cubic-bezier(.18,.76,.24,1)' })
      }
    }
    animationEnd = reducedMotion.matches ? 0 : performance.now() + length
    scheduleDraw()
  }

  function renderDetail() {
    detail.hidden = !selected
    for (const task of tasks) task.setAttribute('aria-pressed', String(task === selected))
    if (selected) {
      const t = dict()
      title.textContent = selected.querySelector('strong').textContent
      note.textContent = selected.dataset.note
      destination.value = selected.parentElement.dataset.demoList
      complete.textContent = selected.dataset.state === 'done' ? t.reopen : t.complete
    }
    scheduleDraw()
  }

  function closeDetail() {
    const task = selected
    selected = undefined
    renderDetail()
    task?.focus({ preventScroll: true })
  }

  function setNotice(text, reverse) {
    hasCustomNotice = true
    message.textContent = text
    undo = reverse
    undoButton.hidden = !undo
  }

  function place(task, list, before = null) {
    const previous = new Map(tasks.map(card => [card, card.getBoundingClientRect()]))
    const focused = document.activeElement === task
    list.insertBefore(task, before)
    if (focused) task.focus({ preventScroll: true })
    renderDetail()
    animatePlacement(previous)
  }

  function move(task, key) {
    const original = task.parentElement
    const list = lists.get(key)
    if (!list || original === list) return
    const before = task.nextElementSibling
    place(task, list)
    const name = branches.find(branch => branch.dataset.demoBranch === key).textContent.trim()
    setNotice(dict().moved(name), () => {
      place(task, original, before)
      task.focus({ preventScroll: true })
    })
  }

  function setState(task, state) {
    task.dataset.state = state
    task.querySelector('.demo-state').textContent = dict().labels[state]
    updateProgress()
    renderDetail()
  }

  graph.addEventListener('click', event => {
    const task = event.target.closest('[data-demo-task]')
    if (!task) return
    if (task === suppressClick && event.detail > 0) {
      suppressClick = undefined
      return
    }
    selected = selected === task ? undefined : task
    flowStart = selected && !reducedMotion.matches ? performance.now() : 0
    renderDetail()
  })
  closeButton.addEventListener('click', closeDetail)
  destination.addEventListener('change', () => { if (selected) move(selected, destination.value) })
  complete.addEventListener('click', () => {
    const task = selected
    if (!task) return
    const previous = task.dataset.state
    const reopen = previous === 'done'
    setState(task, reopen ? 'todo' : 'done')
    const t = dict()
    setNotice(reopen ? t.reopened : t.completed, () => {
      setState(task, previous)
      task.focus({ preventScroll: true })
    })
  })
  undoButton.addEventListener('click', () => {
    undo?.()
    setNotice(dict().undone)
  })

  graph.addEventListener('pointerdown', event => {
    const task = event.target.closest('[data-demo-task]')
    if (!task || !event.isPrimary || event.button !== 0 || drag) return
    suppressClick = undefined
    const bounds = task.getBoundingClientRect()
    drag = { task, id: event.pointerId, x: event.clientX, y: event.clientY, bounds }
    task.setPointerCapture(event.pointerId)
  })
  graph.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (!drag.ghost) {
      if (Math.hypot(dx, dy) < 7) return
      if (event.pointerType === 'touch' && Math.abs(dx) <= Math.abs(dy)) return
      drag.ghost = drag.task.cloneNode(true)
      drag.ghost.classList.add('demo-ghost')
      drag.ghost.removeAttribute('data-demo-task')
      drag.ghost.setAttribute('aria-hidden', 'true')
      drag.ghost.tabIndex = -1
      drag.ghost.style.width = drag.bounds.width + 'px'
      document.body.append(drag.ghost)
      drag.task.setAttribute('data-dragging', '')
    }
    drag.ghost.style.transform = 'translate3d(' + (drag.bounds.left + dx) + 'px,' + (drag.bounds.top + dy) + 'px,0)'
    const point = document.elementFromPoint(event.clientX, event.clientY)
    const key = point?.closest('[data-demo-branch]')?.dataset.demoBranch ||
      point?.closest('[data-demo-list]')?.dataset.demoList
    drag.target = key === drag.task.parentElement.dataset.demoList ? undefined : key
    for (const branch of branches) branch.toggleAttribute('data-target', branch.dataset.demoBranch === drag.target)
  })

  function finishDrag(useTarget) {
    if (!drag) return
    const current = drag
    drag = undefined
    if (current.task.hasPointerCapture(current.id)) current.task.releasePointerCapture(current.id)
    if (!current.ghost) return
    current.ghost.remove()
    current.task.removeAttribute('data-dragging')
    for (const branch of branches) branch.removeAttribute('data-target')
    suppressClick = current.task
    if (useTarget && current.target) move(current.task, current.target)
  }

  graph.addEventListener('pointerup', event => { if (drag?.id === event.pointerId) finishDrag(true) })
  graph.addEventListener('pointercancel', event => { if (drag?.id === event.pointerId) finishDrag(false) })
  graph.addEventListener('lostpointercapture', event => { if (drag?.id === event.pointerId) finishDrag(false) })
  window.addEventListener('blur', () => finishDrag(false))
  preview.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return
    if (drag) finishDrag(false)
    else if (selected) closeDetail()
  })
  window.addEventListener('weave:theme-change', scheduleDraw)
  window.addEventListener('weave:lang-change', event => {
    hasCustomNotice = false
    applyDemoLang(event.detail?.lang || 'zh')
  })
  new ResizeObserver(scheduleDraw).observe(graph)
  if (lang === 'en') applyDemoLang('en')
  else renderDetail()
})()
