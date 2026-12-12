(() => {
  const preview = document.querySelector('#preview')
  const graph = preview.querySelector('.demo-graph')
  const canvas = graph.querySelector('canvas')
  const context = canvas.getContext('2d')
  const root = graph.querySelector('.demo-root')
  const branches = [...graph.querySelectorAll('[data-demo-branch]')]
  const lists = new Map([...graph.querySelectorAll('[data-demo-list]')].map(list => [list.dataset.demoList, list]))
  const tasks = [...graph.querySelectorAll('[data-demo-task]')]
  const detail = preview.querySelector('.demo-detail')
  const title = detail.querySelector('[data-demo-title]')
  const note = detail.querySelector('[data-demo-note]')
  const destination = detail.querySelector('[data-demo-destination]')
  const complete = detail.querySelector('[data-demo-complete]')
  const progress = preview.querySelector('progress')
  const progressLabel = preview.querySelector('[data-progress-label]')
  const message = preview.querySelector('[data-demo-message]')
  const undoButton = preview.querySelector('[data-demo-undo]')
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const labels = { todo: '待开始', doing: '进行中', review: '待确认', done: '已完成' }
  let selected
  let drag
  let suppressClick
  let undo
  let frame = 0
  let animationEnd = 0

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

    function connect(from, to, color) {
      const a = from.getBoundingClientRect()
      const b = to.getBoundingClientRect()
      const x = a.right - bounds.left
      const y = a.top + a.height / 2 - bounds.top
      const endX = b.left - bounds.left
      const endY = b.top + b.height / 2 - bounds.top
      const middle = (x + endX) / 2
      context.strokeStyle = color
      context.beginPath()
      context.moveTo(x, y)
      context.bezierCurveTo(middle, y, middle, endY, endX, endY)
      context.stroke()
    }

    const styles = getComputedStyle(graph)
    const itineraryColor = styles.getPropertyValue('--page-link-itinerary').trim() || '#a6addf'
    const departureColor = styles.getPropertyValue('--page-link-departure').trim() || '#93b9b2'
    for (const branch of branches) {
      const key = branch.dataset.demoBranch
      const color = key === 'departure' ? departureColor : itineraryColor
      if (root.offsetWidth) connect(root, branch, color)
      for (const task of lists.get(key).children) connect(branch, task, color)
    }
    if (performance.now() < animationEnd) scheduleDraw()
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
      title.textContent = selected.querySelector('strong').textContent
      note.textContent = selected.dataset.note
      destination.value = selected.parentElement.dataset.demoList
      complete.textContent = selected.dataset.state === 'done' ? '重新打开' : '标记完成'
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
    setNotice('已移动到「' + name + '」', () => {
      place(task, original, before)
      task.focus({ preventScroll: true })
    })
  }

  function setState(task, state) {
    task.dataset.state = state
    task.querySelector('.demo-state').textContent = labels[state]
    const done = tasks.filter(card => card.dataset.state === 'done').length
    progress.value = done
    progressLabel.textContent = done + ' / ' + tasks.length + ' 完成'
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
    renderDetail()
  })
  detail.querySelector('[data-demo-close]').addEventListener('click', closeDetail)
  destination.addEventListener('change', () => { if (selected) move(selected, destination.value) })
  complete.addEventListener('click', () => {
    const task = selected
    if (!task) return
    const previous = task.dataset.state
    const reopen = previous === 'done'
    setState(task, reopen ? 'todo' : 'done')
    setNotice(reopen ? '任务已重新打开' : '任务已完成', () => {
      setState(task, previous)
      task.focus({ preventScroll: true })
    })
  })
  undoButton.addEventListener('click', () => {
    undo?.()
    setNotice('已撤销上一步')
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
  new ResizeObserver(scheduleDraw).observe(graph)
  renderDetail()
})()
