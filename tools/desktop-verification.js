const driver = (action, value) => window.webkit.messageHandlers.parallelVerification.postMessage({ action, value })
const assert = (condition, message) => { if (!condition) throw new Error(message) }
const query = selector => document.querySelector(selector)
const task = (id) => query('.mind-node[data-task="' + id + '"]')
const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
const workspaceFetch = (path, options) => {
  const headers = new Headers(options?.headers)
  headers.set('X-Weave-UI-Session', sessionStorage.getItem('weave.ui-session')?.slice(0, 64) ?? '')
  return fetch('/api/' + path, { ...options, headers })
}
const response = async (path, options) => {
  const reply = await workspaceFetch(path, options)
  assert(reply.ok, path + ' returned ' + reply.status)
  return reply.json()
}
const write = (path, method, data) => response(path, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
})

async function waitFor(condition, label) {
  const deadline = performance.now() + 6000
  while (performance.now() < deadline) {
    const value = await condition()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('Timed out waiting for ' + label)
}

const dialog = () => query('dialog[open]')
const dialogTitle = () => dialog()?.querySelector('h2')?.textContent
const closeDialog = () => dialog().querySelector('.editor-header button').click()
const press = key => driver('canvasKey', key)
const projectButton = name => query('.project-item [title="' + name + '"]')?.closest('button')
const allTasksButton = () => [...document.querySelectorAll('.nav-group .nav-item')]
  .find(button => button.querySelector('span')?.textContent === '全部任务')

async function workspaceOptions() {
  const trigger = query('.workspace-tools [aria-label="工作区选项"]')
  if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click()
  return waitFor(() => query('.workspace-options:not([aria-hidden])'), 'workspace options panel')
}

async function minimapShortcut(view, open) {
  const input = []
  const record = event => input.push(event)
  document.addEventListener('keydown', record, true)
  try {
    await press('m')
    await waitFor(() => open ? document.activeElement.matches('.overview-surface')
      : !query('.canvas-overview') && document.activeElement === view, 'native M ' + (open ? 'opens' : 'closes') + ' the minimap')
  } catch (error) {
    const keys = input.map(event => ({
      key: event.key, code: event.code, target: event.target?.className, prevented: event.defaultPrevented,
      composing: event.isComposing, modifiers: [event.metaKey, event.ctrlKey, event.altKey, event.shiftKey],
    }))
    throw new Error(error.message + ' ' + JSON.stringify({
      keys, focus: document.activeElement?.className, mounted: Boolean(query('.canvas-overview')),
    }))
  } finally {
    document.removeEventListener('keydown', record, true)
  }
}

function dragEvents() {
  const dataTransfer = new DataTransfer()
  return (type, card, options = {}) => {
    const { left, top, width, height } = card.getBoundingClientRect()
    card.dispatchEvent(new DragEvent(type, {
      bubbles: true, cancelable: true, dataTransfer, clientX: left + width / 2, clientY: top + height / 2, ...options,
    }))
  }
}

async function edgePanCheck(view, tools) {
  const source = await waitFor(() => task(3), 'native edge drag source')
  const original = await response('tasks/3')
  const send = dragEvents()
  const bounds = view.getBoundingClientRect()
  const initial = { left: view.scrollLeft, top: view.scrollTop }
  send('dragstart', source)
  send('dragover', view, { clientX: bounds.left + bounds.width * .62, clientY: bounds.bottom - 10 })
  await waitFor(() => view.scrollTop >= initial.top + 200, 'WebKit scroll while holding at the canvas edge')
  await driver('snapshot', 'native-edge-drag')
  send('dragleave', view, { relatedTarget: tools })
  const stopped = view.scrollTop
  for (let i = 0; i < 4; i++) await frame()
  assert(view.scrollTop === stopped && view.scrollLeft === initial.left && !view.dataset.dragPreview,
    'Leaving the edge stops the native drag pan and clears the preview')
  send('dragend', source)
  const latest = await response('tasks/3')
  assert(latest.version === original.version, 'Canceling an edge drag does not write the task')
  view.scrollTo(initial.left, initial.top)
  return stopped - initial.top
}

async function keyboardCheck(view) {
  const diagram = () => view.matches('[data-ready="true"]')
  const namedTask = title => [...view.querySelectorAll('.mind-node[data-task]')].find(el => el.title === title)
  const select = async card => {
    card.click()
    await waitFor(() => document.activeElement === card, 'selected card focus')
  }
  const create = async (key, title) => {
    await press(key)
    const input = await waitFor(() => document.activeElement.matches('[data-topic-editor]') && document.activeElement, key + ' title editor')
    input.value = title
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await press('return')
    return waitFor(() => document.activeElement === namedTask(title) && namedTask(title), 'saved and focused ' + title)
  }

  query('.document-trigger')?.click()
  const project = await waitFor(() => projectButton('FluentRead'), 'project in workspace menu')
  project.click()
  await waitFor(() => query('.document-scope')?.textContent.trim() === 'FluentRead' && diagram(), 'focused project view')
  const seed = await waitFor(() => task(2), 'seed task')
  await select(seed)
  await press('question')
  await waitFor(() => dialogTitle() === '导图快捷键', 'keyboard guide from Question Mark')
  await waitFor(() => dialog()?.querySelector('.shortcut-map'), 'keyboard guide content loaded')
  for (const [name, label] of [['Shift + Return', '⇧ ↩'], ['Shift + Tab', '⇧ ⇥'], ['Control + 滚动', '⌃ 滚动'],
    ['Option + →', '⌥ →'], ['Command + Z', '⌘ Z'], ['Shift + Command + Z', '⇧ ⌘ Z']]) {
    const cap = [...dialog().querySelectorAll('kbd')].find(key => key.getAttribute('aria-label') === name)
    assert(cap?.textContent === label, 'Mac keycap mismatch for ' + name)
  }
  await driver('snapshot', 'native-shortcuts')
  await press('escape')
  await waitFor(() => !dialog() && document.activeElement === seed, 'focus back on card after closing guide')

  const after = await create('return', '记录复评结论')
  const before = await create('shift-return', '复核键盘操作')
  await press('down')
  await waitFor(() => document.activeElement === after, 'next sibling')
  await press('up')
  await waitFor(() => document.activeElement === before, 'previous sibling')
  const child = await create('tab', '检查层级连线')
  const depth = Number(before.getAttribute('aria-level'))
  await waitFor(() => view.dataset.moving === 'false', 'nested card placement')
  const parentBox = before.getBoundingClientRect()
  const childBox = child.getBoundingClientRect()
  assert(childBox.left > parentBox.right && Math.abs(childBox.top - parentBox.top) < 1, 'Child aligns on its parent row in the next column')
  await press('left')
  await waitFor(() => document.activeElement === before, 'left to parent')
  await press('right')
  await waitFor(() => document.activeElement === child, 'right to child')
  const move = async (key, level) => {
    await press(key)
    await waitFor(() => document.activeElement === child && Number(child.getAttribute('aria-level')) === level, key + ' persisted depth')
  }
  await move('shift-tab', depth)
  await move('option-right', depth + 1)
  await move('option-left', depth)
  await driver('shortcut', 'z')
  await waitFor(() => document.activeElement === child && Number(child.getAttribute('aria-level')) === depth + 1,
    'Command + Z restores the previous level')
  await driver('shortcut', 'z')
  await waitFor(() => document.activeElement === child && Number(child.getAttribute('aria-level')) === depth,
    'a second Command + Z restores the earlier level')
  await driver('shortcut', 'shift-z')
  await waitFor(() => document.activeElement === child && Number(child.getAttribute('aria-level')) === depth + 1,
    'Command + Shift + Z repeats the earlier move')
  await driver('shortcut', 'shift-z')
  await waitFor(() => document.activeElement === child && Number(child.getAttribute('aria-level')) === depth, 'Command + Shift + Z repeats the move')
  await driver('shortcut', 'z')
  await waitFor(() => document.activeElement === child && Number(child.getAttribute('aria-level')) === depth + 1, 'repeated move is undoable')
  await waitFor(() => view.dataset.moving === 'false', 'settled hierarchy')
  const workspace = await response('workspace')
  const stored = workspace.tasks.find(item => item.id === Number(child.dataset.task))
  assert(stored?.parentId === Number(before.dataset.task) && !stored.dependsOn.length, 'Hierarchy and dependency are stored independently')
  await driver('snapshot', 'native-hierarchy')
  const foldControl = () => task(2).parentElement.querySelector('.mind-fold')
  const fold = () => foldControl().click()
  const expanded = () => task(2)?.getAttribute('aria-expanded')
  const foldStyle = getComputedStyle(foldControl())
  assert(foldStyle.visibility === 'visible' && Number(foldStyle.opacity) >= .9, 'Expanded branches show their fold control')
  fold()
  await waitFor(() => expanded() === 'false' && view.dataset.moving === 'true' && view.querySelector('.mind-ghost'),
    'native branch collapse moves visible cards')
  await waitFor(() => view.dataset.moving === 'false' && !task(3), 'folded drag destination settles')
  const position = task(2).getBoundingClientRect().top
  for (let i = 0; i < 8; i++) {
    await frame()
    assert(Math.abs(task(2).getBoundingClientRect().top-position) < 1, 'The collapsed branch stays still')
  }
  const savedFolds = localStorage.getItem('parallel.outline.folded')
  const dragSource = await waitFor(() => task(1)?.draggable && task(1), 'source ready for the folded branch preview')
  const send = dragEvents()
  send('dragstart', dragSource)
  await waitFor(() => dragSource.classList.contains('being-dragged'), 'native branch drag started')
  send('dragover', task(2))
  await waitFor(() => task(2)?.dataset.drop === 'child', 'native drag highlights the folded branch')
  try {
    await waitFor(() => expanded() === 'true' && task(3) && view.dataset.moving === 'false', 'folded branch opened temporarily')
  } catch (error) {
    throw new Error(error.message + ' ' + JSON.stringify({
      expanded: expanded(), childMounted: Boolean(task(3)), moving: view.dataset.moving, drop: task(2)?.dataset.drop,
    }))
  }
  assert(localStorage.getItem('parallel.outline.folded') === savedFolds, 'The drag preview leaves saved folds intact')
  await driver('snapshot', 'native-fold-preview')
  send('dragend', dragSource)
  await waitFor(() => expanded() === 'false' && !task(3), 'canceled drag restores the fold')
  await driver('shortcut', 'f')
  const search = await waitFor(() => document.activeElement?.matches('.document-search input') && document.activeElement,
    'native search while the branch is folded')
  search.value = (await response('tasks/3')).title
  search.dispatchEvent(new Event('input', { bubbles: true }))
  await press('return')
  await waitFor(() => task(3) && document.activeElement === task(3), 'find a task inside the folded branch')
  assert(localStorage.getItem('parallel.outline.folded') === savedFolds, 'Finding a task preserves the saved fold')
  query('.document-search button').click()
  await waitFor(() => expanded() === 'false' && !task(3), 'closing search restores the fold')
  fold()
  await waitFor(() => expanded() === 'true' && task(3), 'branch reopened for subsequent checks')

  query('.document-trigger')?.click()
  const all = await waitFor(allTasksButton, 'all tasks in workspace menu')
  all.click()
  await waitFor(() => !query('.document-scope') && diagram(), 'all projects restored')
  return stored.id
}

async function groupMoveCheck(view) {
  query('.document-trigger')?.click()
  await waitFor(() => projectButton('FluentRead'), 'projects before native group move')
  projectButton('FluentRead').click()
  const first = await waitFor(() => query('.document-scope')?.textContent.trim() === 'FluentRead' && task(1), 'first card for native group move')
  first.click()
  await waitFor(() => document.activeElement === first, 'first card focused')
  await press('shift-space')
  await press('down')
  const second = await waitFor(() => document.activeElement?.dataset.task &&
    document.activeElement !== first && document.activeElement, 'second card focused independently')
  await press('shift-space')
  assert(first.getAttribute('aria-selected') === 'true' && second.getAttribute('aria-selected') === 'true',
    'Shift + Space selects both cards')
  const ids = [Number(first.dataset.task), Number(second.dataset.task)]
  const taskLocations = async () => {
    const data = await response('workspace')
    return ids.map(id => {
      const task = data.tasks.find(item => item.id === id)
      return [task.projectId, task.parentId]
    })
  }
  const original = await taskLocations()
  await press('shift-f10')
  const move = await waitFor(() => [...view.parentElement.querySelectorAll('.mind-menu-list button')]
    .find(button => button.textContent.includes('移动所选分支')), 'native context menu for the selected branches')
  move.click()
  const search = await waitFor(() => dialogTitle() === '移动 2 个分支' && dialog().querySelector('input'), 'batch destination dialog')
  search.value = 'gomusic 准备发布包'
  search.dispatchEvent(new Event('input', { bubbles: true }))
  await waitFor(() => dialog().querySelector('.move-targets button[aria-label="准备发布包"]'), 'branch path search result')
  await press('down')
  await waitFor(() => document.activeElement.getAttribute('aria-label') === '准备发布包', 'keyboard focus on destination row')
  await press('return')
  await waitFor(() => !dialog()?.querySelector('button[type=submit]')?.disabled, 'batch destination selected')
  assert(document.activeElement === dialog().querySelector('button[type=submit]'), 'Keyboard selection stops at confirmation')
  assert(JSON.stringify(await taskLocations()) === JSON.stringify(original), 'Picking a destination preserves the original branches')
  await press('return')
  await waitFor(() => !dialog() && query('.toast-body span')?.textContent === '已移动 2 个分支', 'native group commit')
  const moved = await taskLocations()
  assert(moved.every(([project, parent]) => project === 2 && parent === 7), 'one native commit moves both branches under the chosen target')
  await driver('shortcut', 'z')
  await waitFor(() => query('.toast-body span')?.textContent === '已恢复原位置', 'native undo of both branches')
  assert(JSON.stringify(await taskLocations()) === JSON.stringify(original), 'native undo restores the original branches')
  query('.document-trigger')?.click()
  await waitFor(allTasksButton, 'workspace menu after native group move')
  allTasksButton().click()
  await waitFor(() => !query('.document-scope') && view.dataset.ready === 'true', 'all projects after native group move')
  return true
}

async function terminalReviewCheck(view) {
  query('.document-trigger')?.click()
  const project = await waitFor(() => projectButton('FluentRead'), 'project before terminal review')
  project.click()
  const parent = await waitFor(() => query('.document-scope')?.textContent.trim() === 'FluentRead' && task(2),
    'original hierarchy before terminal review')
  parent.click()
  await waitFor(() => document.activeElement === parent, 'parent task focus')
  assert(!parent.hasAttribute('data-terminal') && task(3)?.querySelector('.terminal-mark'), 'Only leaves get the terminal mark')
  const before = (await response('workspace')).revision
  await press('l')
  await waitFor(() => view.dataset.layout === 'leaves' && view.dataset.moving === 'false' &&
    task(3)?.querySelector('.terminal-origin'), 'terminal review and branch origin')
  assert(!task(2) && task(1)?.getAttribute('aria-level') === task(3).getAttribute('aria-level'), 'Mixed-depth leaves share one level')
  await driver('snapshot', 'native-terminal-review')
  await press('escape')
  await waitFor(() => view.dataset.layout === 'mind' && task(2)?.getAttribute('aria-selected') === 'true', 'restored hierarchy and selection')
  assert((await response('workspace')).revision === before, 'Switching views leaves the original task graph intact')
  query('.document-trigger')?.click()
  const all = await waitFor(allTasksButton, 'workspace menu after terminal review')
  all.click()
  await waitFor(() => !query('.document-scope') && view.dataset.layout === 'mind', 'all projects after terminal review')
  return true
}

async function projectConflictCheck() {
  const originalRoute = location.search
  const { projects: [project] } = await write('projects', 'POST', { name: '项目冲突验收', color: 'violet' })
  const path = 'projects/' + project.id
  window.dispatchEvent(new Event('focus'))
  query('.document-trigger')?.click()
  const item = await waitFor(() => projectButton(project.name), 'isolated project for conflict verification')
  item.click()
  const heading = await waitFor(() => query('[data-mind-key="p' + project.id + '"]'), 'temporary project heading')
  heading.click()
  await waitFor(() => document.activeElement === heading, 'project heading receives focus')
  await press('shift-f10')
  const edit = await waitFor(() => [...document.querySelectorAll('.mind-menu-list button')]
    .find(button => button.textContent.trim() === '编辑当前项目'), 'project edit command')
  edit.click()
  const input = await waitFor(() => dialogTitle() === '编辑项目' && dialog().querySelector('input'), 'native project editor')
  input.value = '保留本窗口的名称'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await write(path, 'PUT', { version: project.version, name: project.name, color: 'amber' })
  const submit = () => dialog()?.querySelector('button[type="submit"]')
  submit().click()
  const keep = await waitFor(() => document.activeElement?.textContent.trim() === '保留我的修改' && document.activeElement,
    'focus on native conflict recovery')
  await driver('snapshot', 'native-project-conflict')
  keep.click()
  await waitFor(() => document.activeElement === input && input.value === '保留本窗口的名称' &&
    dialog()?.querySelector('.swatch[data-color="amber"][aria-pressed="true"]'), 'native project draft rebased onto the latest color')
  submit().click()
  await waitFor(() => !dialog(), 'native project saved explicitly after recovery')
  const current = (await response('workspace')).projects.find(item => item.id === project.id)
  assert(current?.name === '保留本窗口的名称' && current.color === 'amber' && current.version === project.version + 2,
    'Project recovery preserved both windows’ edits')
  await write(path, 'DELETE', { version: current.version })
  window.dispatchEvent(new Event('focus'))
  history.replaceState(null, '', originalRoute || location.pathname)
  window.dispatchEvent(new PopStateEvent('popstate'))
  await waitFor(() => !query('.document-scope'), 'back to all projects after conflict check')
  return true
}

function setTestRoute(search) {
  history.replaceState(null, '', search || location.pathname)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

async function filteredCompletionCheck() {
  const originalRoute = location.search
  const { projects: [project] } = await write('projects', 'POST', { name: '周末出游验收', color: 'blue' })
  const { tasks: [ticket] } = await write('tasks', 'POST', { projectId: project.id, titles: ['预订车票'], status: 'todo' })
  const path = 'tasks/' + ticket.id
  window.dispatchEvent(new Event('focus'))
  await waitFor(() => projectButton(project.name), 'isolated project for ready filter verification')
  setTestRoute('?view=mind&project=' + project.id + '&filter=ready')
  const available = () => task(ticket.id)?.dataset.state === 'todo' && task(ticket.id)
  const empty = () => query('.empty-view h2')?.textContent === '没有匹配的任务' &&
    new URLSearchParams(location.search).get('filter') === 'ready' &&
    document.activeElement === query('[data-sidebar-toggle]')
  const card = await waitFor(available, 'ready task in the filtered outline')
  card.click()
  await waitFor(() => document.activeElement === card, 'focus on the ready task')
  await press('d')
  await waitFor(empty, 'completing the last result leaves the filter and navigation focused')
  assert((await response(path)).status === 'done', 'Completion was saved for the last ready task')
  await driver('shortcut', 'z')
  await waitFor(() => available() === document.activeElement, 'undo restores the filtered task and its focus')
  await driver('shortcut', 'shift-z')
  await waitFor(empty, 'redo keeps the same empty filter')
  await driver('shortcut', 'z')
  await waitFor(() => available() === document.activeElement, 'undo restores the ready task after redo')
  const restored = await response(path)
  assert(restored.status === 'todo', 'Undo restored the saved status of the ready task')
  await driver('snapshot', 'native-filtered-completion')
  setTestRoute(originalRoute)
  await write(path, 'DELETE', { version: restored.version })
  await write('projects/' + project.id, 'DELETE', { version: project.version })
  window.dispatchEvent(new Event('focus'))
  await waitFor(() => !projectButton(project.name) && location.search === originalRoute, 'restored the workspace after filter verification')
  return true
}

async function branchSearchCheck() {
  const originalRoute = location.search
  const otherTask = await response('tasks/5')
  const branch = await response('tasks/7')
  const route = () => new URLSearchParams(location.search)
  setTestRoute('?view=mind&project=2&branch=7')
  await waitFor(() => query('.mind-back') && task(branch.id), 'focused branch before searching')
  await driver('shortcut', 'f')
  const input = await waitFor(() => document.activeElement === query('.document-search input') && document.activeElement,
    'native search focus inside the branch')
  input.value = otherTask.title
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await waitFor(() => query('.empty-view h2')?.textContent === '没有匹配的任务' &&
    query('.document-scope')?.textContent.trim() === branch.title && route().get('branch') === String(branch.id),
    'search keeps the branch and excludes its sibling')
  await driver('snapshot', 'native-branch-search')
  query('.mind-back').click()
  await waitFor(() => task(otherTask.id) && !route().has('branch') && route().get('q') === otherTask.title,
    'returning to the project reveals the result and preserves the search')
  query('.document-search button').click()
  setTestRoute(originalRoute)
  return true
}

async function branchDeletionFocusCheck() {
  const originalRoute = location.search
  const { projects: [project] } = await write('projects', 'POST', { name: '周末聚餐', color: 'blue' })
  const { tasks: [first, branch, next] } = await write('tasks', 'POST', {
    projectId: project.id, titles: ['约时间', '联系餐厅', '确认人数'], status: 'todo',
  })
  const { tasks: children } = await write('tasks', 'POST', {
    projectId: project.id, parentId: branch.id, titles: ['查看菜单', '确认取消政策'], status: 'todo',
  })
  const scope = '?view=mind&project=' + project.id
  const focused = id => task(id) && document.activeElement === task(id) && task(id).getAttribute('aria-selected') === 'true'
  const confirmDelete = async count => {
    await press('delete')
    const submit = await waitFor(() => dialogTitle() === (count ? '删除分支' : '删除主题') && dialog().querySelector('button[type="submit"]'),
      'native Delete opens the branch confirmation')
    if (count) assert(dialog().querySelector('.delete-topic-title').textContent.includes('及其 ' + count + ' 项子任务'),
      'Deletion confirmation includes the folded descendants')
    submit.focus()
    await press('return')
  }
  window.dispatchEvent(new Event('focus'))
  await waitFor(() => projectButton(project.name), 'isolated project for branch deletion')
  setTestRoute(scope)
  const fold = await waitFor(() => task(branch.id)?.parentElement.querySelector('.mind-fold'), 'branch fold control')
  const view = fold.closest('[data-testid="mind-scroll"]')
  const settled = () => view.dataset.moving === 'false' && !view.querySelector('.mind-ghost')
  fold.click()
  await waitFor(() => focused(branch.id) && task(branch.id).getAttribute('aria-expanded') === 'false' && settled(),
    'selection on the settled folded branch')
  await confirmDelete(children.length)
  await waitFor(() => !dialog() && !task(branch.id), 'native Return confirms the branch deletion')
  const deleted = new Set((await response('workspace')).tasks.map(item => item.id))
  assert([branch, ...children].every(item => !deleted.has(item.id)), 'Deletion persisted for the branch and every descendant')
  await waitFor(() => focused(next.id), 'keyboard focus on the next sibling after deleting the branch')
  const ink = view.querySelector('.mind-ink')
  await waitFor(() => settled() && ink.width === 0 && ink.height === 0, 'deleted cards and connectors leave the settled canvas')
  assert(focused(next.id), 'Selection stays on the next sibling when deletion animation ends')
  await driver('snapshot', 'native-branch-delete-focus')

  await driver('shortcut', 'z')
  await waitFor(() => focused(branch.id) && task(branch.id).getAttribute('aria-expanded') === 'false',
    'native Undo restores the folded branch and its keyboard focus')
  const restored = await Promise.all(children.map(item => response('tasks/' + item.id)))
  assert(restored.every(item => item.parentId === branch.id), 'Undo restored the original descendants under their parent')
  await driver('shortcut', 'shift-z')
  await waitFor(() => !task(branch.id) && focused(next.id), 'native Redo resumes on the next sibling')
  await press('up')
  await waitFor(() => focused(first.id), 'native Arrow Up continues from the next sibling')

  const filter = scope + '&q=' + encodeURIComponent(next.title) + '&task=' + next.id
  setTestRoute(filter)
  const last = await waitFor(() => task(next.id), 'last matching task')
  last.click()
  await waitFor(() => focused(next.id), 'focus on the last search result')
  await confirmDelete(0)
  await waitFor(() => query('.empty-view h2')?.textContent === '没有匹配的任务' &&
    document.activeElement === query('[data-sidebar-toggle]'), 'last deletion returns keyboard focus to the workspace')
  assert(new URLSearchParams(location.search).get('q') === next.title, 'Deleting the last result keeps the search term')

  setTestRoute(originalRoute)
  await write('tasks/' + first.id, 'DELETE', { version: first.version })
  await write('projects/' + project.id, 'DELETE', { version: project.version })
  window.dispatchEvent(new Event('focus'))
  await waitFor(() => !projectButton(project.name) && location.search === originalRoute, 'workspace restored after native deletion check')
  return { deletedBranch: branch.id, restoredChildren: restored.map(item => item.id), focusedAfterDelete: next.id,
    focusedAfterRedo: next.id, focusedAfterArrowUp: first.id, cleanCanvasAfterDelete: true, filterRetained: true }
}

async function experience() {
  const diagramSelector = '[data-testid="mind-scroll"]'
  const view = await waitFor(() => query(diagramSelector + '[data-ready="true"]'), 'initial diagram').catch(error => {
    const viewport = query(diagramSelector)
    const status = {
      visibility: document.visibilityState, mounted: Boolean(query('.app-shell')),
      canvas: viewport ? [viewport.clientWidth, viewport.clientHeight] : null,
      loadedTasks: document.querySelectorAll('.mind-node[data-task]').length,
      workspaceRead: performance.getEntriesByName(location.origin + '/api/workspace').length,
    }
    throw new Error(error.message + ' ' + JSON.stringify(status))
  })
  const wordmark = query('.brand strong') ?? query('.document-trigger > span')
  assert(wordmark?.textContent === 'Weave' && document.title === 'Weave', 'Fresh desktop uses the Weave name')
  assert(view.dataset.layout === 'mind', 'Fresh desktop opens the outline')
  assert(query('.mind-stage').dataset.background === 'plain', 'Fresh desktop opens on plain white')
  assert(getComputedStyle(query('.mind-shell')).borderTopWidth === '0px', 'White canvas reaches the window edge')
  assert(task(2).getBoundingClientRect().width < 200, 'Task is compact on first launch')
  if (matchMedia('(min-width: 820px)').matches) {
    const toggles = () => [...document.querySelectorAll('[data-sidebar-toggle]')].filter(el => getComputedStyle(el).visibility === 'visible')
    assert(toggles().length === 1 && toggles()[0].closest('.sidebar'), 'Fresh desktop has one toggle in its docked sidebar')
    toggles()[0].click()
    const opener = await waitFor(() => query('.document-trigger') && toggles().length === 1 && query('.document-trigger'),
      'folded sidebar leaves a single opener')
    await waitFor(() => document.activeElement === opener, 'unpinning restores navigation focus')
    opener.click()
    await waitFor(() => toggles().length === 1 && toggles()[0].closest('.sidebar'), 'the same control restores the dock')
  }
  const nestedTask = await keyboardCheck(view)
  const nativeGroupMove = await groupMoveCheck(view)
  const nativeTerminalReview = await terminalReviewCheck(view)
  const nativeProjectConflict = await projectConflictCheck()
  await driver('shortcut', ',')
  const inSettings = script => driver('settingsScript', script)
  await waitFor(() => inSettings(`return document.querySelector('.preferences-window')?.getAttribute('aria-label') === 'Weave 设置' &&
    document.querySelectorAll('.settings-tabs [role=tab]').length === 6;`),
    'six tabs in separate native settings window')
  assert(!dialog(), 'Settings leaves the canvas unobscured')
  await inSettings("document.querySelector('#settings-tab-agent').click(); return true;")
  const connection = await response('agent/v1/connection')
  const configuration = await waitFor(() => inSettings("return document.querySelector('.agent-config')?.value || ''"),
    'local Agent configuration in native settings')
  assert(configuration.startsWith(`[mcp_servers.${connection.name}]`) &&
    configuration.includes(`command = ${JSON.stringify(connection.command)}`) &&
    configuration.includes(`args = [${connection.args.map(value => JSON.stringify(value)).join(', ')}]`),
    'Agent settings target the executable and port of this workspace')
  await inSettings("document.querySelector('#settings-tab-general').click(); return true;")
  await waitFor(() => inSettings("return Boolean(document.querySelector('#startup-view'))"), 'general settings after Agent')
  await inSettings(`
    const startup = document.querySelector('#startup-view');
    startup.value = 'map';
    startup.dispatchEvent(new Event('change', { bubbles: true }));
    const pin = document.querySelector('.settings-field input[type=checkbox]');
    if (!pin.checked) pin.click();
    document.querySelector('#settings-tab-canvas').click();
    return true;
  `)
  await waitFor(() => inSettings(`
    const pane = document.querySelector('#settings-pane-canvas');
    return !!pane && getComputedStyle(pane).opacity === '1';
  `), 'canvas settings page after the transition')
  await driver('snapshot', 'native-settings')
  await inSettings(`
    for (const [selector, value] of [['#canvas-paper', 'dots'], ['#card-size', 'roomy']]) {
      const field = document.querySelector(selector);
      field.value = value;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    }
    document.querySelector('#settings-tab-motion').click();
    return true;
  `)
  await waitFor(() => inSettings(`
    const pane = document.querySelector('#settings-pane-motion');
    return !!pane?.querySelector('.settings-preview') && getComputedStyle(pane).opacity === '1';
  `), 'motion settings page and preview')
  const motionPreview = await inSettings(`
    const style = document.querySelector('.settings-layout').dataset.motion;
    document.querySelector('.settings-play').click();
    await Promise.resolve();
    const preview = document.querySelector('.settings-preview[data-play]');
    const parts = ['.preview-link', '.preview-child', '.preview-done'].map(selector => preview?.querySelector(selector));
    if (parts.some(part => !part)) return { style, mounted: false };
    const opacity = () => parts.map(part => Number(getComputedStyle(part).opacity));
    const durations = parts.map(part => getComputedStyle(part).animationDuration);
    const animations = parts.map(part => part.getAnimations()[0]);
    const over = performance.now() + 2500;
    let frames = 0;
    let intermediateFrames = 0;
    let end = opacity();
    while (!end.every(value => value === 1) && performance.now() < over) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      end = opacity();
      frames++;
      if (end[1] > .05 && end[1] < .95) intermediateFrames++;
    }
    if (style === 'reduced' || animations.some(animation => !animation)) {
      return { style, durations, end, frames, intermediateFrames };
    }

    // Sample the rendered CSS timeline independently of the background window's frame cadence.
    for (const animation of animations) animation.pause();
    const checkpoints = [0, .21, .36, .78, 1].map(progress => {
      for (const animation of animations) animation.currentTime = animation.effect.getComputedTiming().endTime * progress;
      return opacity();
    });
    return { style, durations, end, frames, intermediateFrames, checkpoints };
  `)
  assert(motionPreview?.end?.every(value => value === 1),
    'Motion preview completes naturally: ' + JSON.stringify(motionPreview))
  if (motionPreview.style === 'reduced') {
    assert(motionPreview.durations.every(value => value === '0s'), 'Reduced motion shows the example immediately')
  } else {
    const intermediate = value => value > .05 && value < .95
    const [start, link, child, done, end] = motionPreview.checkpoints ?? []
    assert(start?.every(value => value === 0) && intermediate(link[0]) && link[1] === 0 &&
      intermediate(child[1]) && child[2] === 0 && done[0] === 1 && done[1] === 1 &&
      intermediate(done[2]) && end.every(value => value === 1),
      'WebKit preview animates the link, branch and completion in order: ' + JSON.stringify(motionPreview))
  }
  await driver('snapshot', 'native-motion-preview')
  await inSettings(`
    const field = document.querySelector('#motion-style');
    field.value = 'reduced';
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  `)
  await waitFor(() => query('.mind-stage')?.dataset.background === 'dots', 'canvas background')
  await waitFor(() => query('.app-shell.sidebar-docked') && task(2)?.getBoundingClientRect().width >= 206, 'cross-window settings live on canvas')
  assert(query('.app-shell').dataset.motion === 'reduced', 'Motion preference was applied')
  assert(view.dataset.layout === 'mind', 'Startup preference should not change current view')
  assert(!query('.nav-scrim') && !query('main[inert]'), 'Docked sidebar leaves the canvas interactive')
  assert(await driver('closeSettings'), 'Native settings closes independently')
  const tools = await waitFor(() => query('.workspace-tools [aria-label="工作区选项"]'), 'tools next to the canvas')
  assert(!query('.sidebar [aria-label="按状态筛选"]'), 'Pinned navigation keeps the options outside the sidebar')
  tools.focus()
  tools.click()
  await waitFor(() => query('.workspace-options [aria-label="按负责人筛选"]'), 'native options panel')
  await frame()
  await frame()
  await driver('snapshot', 'native-workspace-options')
  await press('escape')
  await waitFor(() => !query('.workspace-options') && document.activeElement === tools, 'native options dismiss and return focus')
  const minimapOptions = await workspaceOptions()
  const minimapToggle = minimapOptions.querySelector('button[aria-label="小地图"]')
  assert(minimapToggle, 'Native minimap command is available')
  minimapToggle.click()
  const miniSurface = await waitFor(() => document.activeElement.matches('.overview-surface') && document.activeElement, 'native minimap focus')
  const minimap = miniSurface.closest('.canvas-overview')
  assert(minimap && !minimap.querySelector('button') && miniSurface.querySelector('.overview-viewport')?.offsetHeight > 0,
    'Native minimap contains a draggable viewport frame')
  const miniCanvas = miniSurface.querySelector('canvas')
  const first = task(1).getBoundingClientRect()
  const ratio = (first.left - view.getBoundingClientRect().left + first.width / 2 + view.scrollLeft) / view.scrollWidth
  const pixels = miniCanvas.getContext('2d').getImageData(Math.floor(miniCanvas.width * ratio), 0, 1, miniCanvas.height).data
  let nativeMinimapBands = 0
  let painted = false
  for (let i = 3; i < pixels.length; i += 4) {
    const active = pixels[i] > 36
    if (active && !painted) nativeMinimapBands++
    painted = active
  }
  assert(nativeMinimapBands >= 10, 'Native minimap separates dense project sections')
  await waitFor(() => getComputedStyle(minimap).opacity === '1', 'native minimap settles before capture')
  await driver('snapshot', 'native-minimap')
  const beforeMiniPan = view.scrollTop
  await press('down')
  await waitFor(() => view.scrollTop > beforeMiniPan + 100, 'native arrow pans through the minimap')
  await press('up')
  await waitFor(() => Math.abs(view.scrollTop - beforeMiniPan) <= 1, 'native minimap returns the viewport')
  await press('escape')
  await waitFor(() => !query('.canvas-overview') && document.activeElement === view, 'native minimap close')
  await minimapShortcut(view, true)
  await minimapShortcut(view, false)
  const nativeEdgeDragScroll = await edgePanCheck(view, tools)
  await driver('snapshot', 'native-pinned-sidebar')
  await driver('shortcut', 'f')
  const search = await waitFor(() => query('.document-search input'), 'Mac search shortcut')
  assert(document.activeElement === search, 'Search receives keyboard focus')
  query('.document-search button').click()
  projectButton('GoMusic').click()
  const branch = await waitFor(() => task(7), 'release branch in GoMusic')
  branch.click()
  await waitFor(() => document.activeElement === branch, 'release card receives focus')
  await press('f')
  await waitFor(() => query('.mind-back') && location.search.includes('branch=7'), 'focused release branch')
  await driver('shortcut', 'n')
  const title = await waitFor(() => dialogTitle() === '新建任务' && dialog().querySelector('textarea'), 'Mac new-task shortcut')
  assert(document.activeElement === title, 'New-task shortcut focuses the title')
  assert(dialog().querySelector('select option:checked')?.textContent === 'GoMusic › 准备发布包', 'New task inherits the focused branch')
  title.value = '原生安装包复评'
  title.dispatchEvent(new Event('input', { bubbles: true }))
  await waitFor(() => !dialog().querySelector('button[type=submit]').disabled, 'create task enabled')
  assert(dialog().querySelector('button[type=submit] kbd').textContent === '⌘ ↩', 'Mac save shortcut uses native key labels')
  await driver('snapshot', 'native-branch-task-form')
  await press('command-return')
  const created = await waitFor(() => !dialog() && document.activeElement?.title === '原生安装包复评' && document.activeElement,
    'Command + Return saves and focuses the child')
  const child = await response('tasks/' + created.dataset.task)
  assert(child.parentId === 7 && child.projectId === 2 && location.search.includes('branch=7'), 'Save keeps the task and view in the branch')
  await driver('snapshot', 'native-branch-task-saved')
  await driver('shortcut', 'z')
  await waitFor(() => !task(child.id) && document.activeElement === task(7), 'Command + Z removes the created card and focuses its parent')
  await driver('shortcut', 'shift-z')
  await waitFor(() => task(child.id) && document.activeElement === task(child.id), 'Command + Shift + Z restores and focuses the same card')
  const restoredChild = await response('tasks/' + child.id)
  assert(restoredChild.version === child.version + 2 && restoredChild.parentId === child.parentId && restoredChild.title === child.title,
    'Redo preserves the task ID, branch, and title')
  allTasksButton().click()
  await waitFor(() => !query('.document-scope') && !query('.mind-back'), 'workspace map after branch creation')
  const scale = () => new DOMMatrixReadOnly(getComputedStyle(query('.mind-plane')).transform).a
  await driver('shortcut', '-')
  await waitFor(() => scale() === .85, 'manual zoom before fitting')
  view.scrollTo(0, view.scrollHeight / 2)
  const inView = (card, inset = 0) => {
    if (!card) return false
    const rect = card.getBoundingClientRect()
    const bounds = view.getBoundingClientRect()
    return rect.top >= bounds.top + inset && rect.bottom <= bounds.bottom - inset
  }
  const fittingTask = await waitFor(() => [...view.querySelectorAll('.mind-node[data-task]')]
    .find(card => inView(card, view.clientHeight / 3)),
    'a task in the middle of the large outline')
  const fittingId = fittingTask.dataset.task
  fittingTask.click()
  await waitFor(() => document.activeElement === fittingTask, 'focused task before fitting')
  await driver('shortcut', '0')
  await waitFor(() => scale() >= .9 && view.scrollTop > view.clientHeight && inView(task(fittingId)) &&
    document.activeElement === task(fittingId), 'Mac fit shortcut retains the focused task at a readable scale')
  const readableFitScale = scale()
  await driver('snapshot', 'native-fit-selection')
  const workingTop = view.scrollTop
  projectButton('GoMusic').click()
  await waitFor(() => query('.document-scope')?.textContent.trim() === 'GoMusic' && view.scrollTop === 0,
    'separate project canvas')
  await driver('shortcut', '-')
  await waitFor(() => Math.round(scale()*100) === Math.round(readableFitScale*100) - 15, 'zoom changed in the other project')
  await driver('shortcut', '1')
  await waitFor(() => scale() === 1 && query('[aria-label="导图缩放比例"]')?.textContent === '100%', 'Mac actual size shortcut shows 100%')
  allTasksButton().click()
  await waitFor(() => !query('.document-scope') && view.scrollTop === workingTop && scale() === readableFitScale,
    'restored canvas position and zoom after switching projects')
  const nativeMagnification = await canvasMagnificationCheck(view, fittingId)
  view.scrollTo(0, 0)

  const parent = await waitFor(() => task(2), 'prerequisite card')
  parent.click()
  await waitFor(() => document.activeElement === parent, 'task focus for completion')
  await waitFor(() => parent.querySelector('use[href$="#doing"]')?.getBBox().width > 0, 'shared status icon rendered in WebKit')
  await driver('snapshot', 'native-completion-before')
  const originalChild = await response('tasks/3')
  assert(originalChild.parentId === 2 && originalChild.status === 'todo' && task(3)?.dataset.state === 'blocked',
    'The child starts blocked with its own saved status')
  const checkChildRecord = async () => {
    const child = await response('tasks/3')
    assert(child.status === originalChild.status && child.version === originalChild.version,
      'Inherited completion preserves the child status and version')
  }
  await press('d')
  await waitFor(() => task(2)?.dataset.state === 'done' && task(3)?.dataset.state === 'done', 'parent and inherited child completion')
  await checkChildRecord()
  const completedTitle = getComputedStyle(task(2).querySelector('.mind-label'))
  assert(completedTitle.color === 'rgb(49, 86, 65)' && completedTitle.textDecorationLine === 'none',
    'Completed title uses the green completion color')
  const statusIs = (id, state) => {
    const labels = task(id)?.querySelectorAll('.mind-state')
    return labels?.length === 1 && labels[0].dataset.state === state
  }
  await waitFor(() => statusIs(2, 'done') && statusIs(3, 'done'), 'visible parent and inherited child completion')
  await frame()
  await frame()
  await driver('snapshot', 'native-completion-after')
  await press('f2')
  const editor = await waitFor(() => document.activeElement.matches('[data-topic-editor]') && document.activeElement, 'inline title editor')
  const originalTitle = editor.value
  await press('x')
  await waitFor(() => editor.value === 'x', 'typed title change')
  await driver('shortcut', 'z')
  await waitFor(() => editor.value === originalTitle, 'Command + Z undoes the text entry')
  assert((await response('tasks/2')).status === 'done', 'Text undo preserves task completion')
  await press('escape')
  await waitFor(() => document.activeElement === task(2), 'focus returns to the completed task')
  await driver('shortcut', 'z')
  await waitFor(() => task(2)?.dataset.state === 'doing' && task(3)?.dataset.state === 'blocked', 'Command + Z restores doing and blocker')
  await checkChildRecord()
  await press('f2')
  const redoEditor = await waitFor(() => document.activeElement.matches('[data-topic-editor]') && document.activeElement, 'title editor with pending task redo')
  await press('x')
  await waitFor(() => redoEditor.value === 'x', 'typed text for redo')
  await driver('shortcut', 'z')
  await waitFor(() => redoEditor.value === originalTitle, 'native text undo before redo')
  await driver('shortcut', 'shift-z')
  await waitFor(() => redoEditor.value === 'x', 'Command + Shift + Z redoes the text entry')
  assert((await response('tasks/2')).status === 'doing', 'Text redo leaves the workspace action available')
  await press('escape')
  await waitFor(() => document.activeElement === task(2), 'focus returns to the task before redo')
  await driver('shortcut', 'shift-z')
  await waitFor(() => task(2)?.dataset.state === 'done' && task(3)?.dataset.state === 'done', 'Command + Shift + Z restores inherited completion')
  await checkChildRecord()

  await press('f2')
  const savedTitle = await waitFor(() => document.activeElement.matches('[data-topic-editor]') && document.activeElement, 'editor for a saved title')
  await press('x')
  await waitFor(() => savedTitle.value === 'x', 'title typed before save')
  await press('return')
  await waitFor(() => task(2)?.title === 'x' && document.activeElement === task(2), 'committed title with focus')
  await driver('shortcut', 'z')
  await waitFor(() => task(2)?.title === originalTitle && task(2)?.dataset.state === 'done', 'undo restores the saved title')
  await driver('shortcut', 'z')
  await waitFor(() => task(2)?.dataset.state === 'doing', 'second undo restores the earlier state')
  await driver('shortcut', 'shift-z')
  await waitFor(() => task(2)?.dataset.state === 'done', 'redo completes the task before renaming')
  await driver('shortcut', 'shift-z')
  await waitFor(() => task(2)?.title === 'x', 'redo restores the committed title')
  await driver('shortcut', 'z')
  await waitFor(() => task(2)?.title === originalTitle, 'title restored for subsequent checks')

  task(2).click()
  await waitFor(() => document.activeElement === task(2), 'task focus for context menu')
  await press('shift-f10')
  const detail = await waitFor(() => [...document.querySelectorAll('.mind-menu-list button')]
    .find(button => button.textContent.includes('打开任务详情')), 'task details command')
  detail.click()
  const sideBySide = matchMedia('(min-width: 761px)').matches
  if (sideBySide) {
    await waitFor(() => {
      const details = query('.inspector')?.getBoundingClientRect()
      const card = task(2)?.getBoundingClientRect()
      return details && card && Math.abs(view.getBoundingClientRect().right - details.left) < 1 &&
        card.right <= details.left && card.left >= view.getBoundingClientRect().left
    }, 'task card and details occupy separate space')
    task(1).click()
    await waitFor(() => query('.inspector h2')?.textContent === task(1)?.title, 'details follow the newly selected card')
    task(2).click()
    await waitFor(() => query('.inspector h2')?.textContent === task(2)?.title, 'details return to the original task')
    await driver('snapshot', 'native-side-by-side')
  }
  assert(query('.inspector-bar h2')?.textContent === task(2).title, 'The native detail opens with the task title')
  const detailRoute = location.search
  const canvasPosition = [view.scrollLeft, view.scrollTop, view.clientWidth]
  const upstream = await waitFor(() => query('.inspector [data-related-task="1"]'), 'related task in the detail')
  upstream.click()
  await waitFor(() => query('.inspector-bar h2')?.textContent === task(1)?.title &&
    document.activeElement === query('.inspector-bar h2'), 'related detail receives focus in place')
  assert(location.search === detailRoute && task(2)?.getAttribute('aria-selected') === 'true' &&
    [view.scrollLeft, view.scrollTop, view.clientWidth].every((value, index) => value === canvasPosition[index]),
    'Reading a related task leaves the canvas in place')
  await driver('snapshot', 'native-related-detail')
  query('.inspector [aria-label="返回上一项任务"]').click()
  await waitFor(() => document.activeElement === query('.inspector [data-related-task="1"]') &&
    query('.inspector-bar h2')?.textContent === task(2)?.title, 'returning to the original related entry')
  const area = await waitFor(() => query('.inspector .task-images'), 'native task images')
  query('.inspector [aria-label="关闭任务详情"]').focus({ preventScroll: true })
  await driver('snapshot', 'native-task-detail')
  const canvas = document.createElement('canvas')
  canvas.width = 80
  canvas.height = 50
  const draw = canvas.getContext('2d')
  draw.fillStyle = '#629a7c'
  draw.fillRect(0, 0, canvas.width, canvas.height)
  const image = await new Promise(resolve => canvas.toBlob(resolve))
  canvas.width = 50
  canvas.height = 80
  draw.fillStyle = '#6e8cc7'
  draw.fillRect(0, 0, canvas.width, canvas.height)
  const secondImage = await new Promise(resolve => canvas.toBlob(resolve))
  const clipboard = new DataTransfer()
  clipboard.items.add(new File([image], 'desktop-image.png', { type: 'image/png' }))
  area.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }))
  await waitFor(() => area.querySelectorAll('.image-tile').length === 1, 'pasted image saved')
  const files = new DataTransfer()
  files.items.add(new File([secondImage], 'desktop-detail-image.png', { type: 'image/png' }))
  task(2).dispatchEvent(new DragEvent('dragover', { dataTransfer: files, bubbles: true, cancelable: true }))
  assert(task(2).hasAttribute('data-image-drop'), 'File drag highlights the native card')
  task(2).dispatchEvent(new DragEvent('drop', { dataTransfer: files, bubbles: true, cancelable: true }))
  assert(!task(2).hasAttribute('data-image-drop'), 'Dropping clears the native card highlight')
  const tile = await waitFor(() => area.querySelectorAll('.image-tile').length === 2 && area.querySelector('.image-tile'),
    'both attachments saved to local workspace')
  tile.click()
  const previewTitle = () => dialog()?.querySelector('.editor-header h2')?.textContent
  await waitFor(() => previewTitle() === 'desktop-image.png' && query('.image-position')?.textContent.includes('1 / 2'),
    'first original with gallery navigation')
  await press('right')
  const secondLink = await waitFor(() => previewTitle() === 'desktop-detail-image.png' && query('.image-original')?.naturalWidth === 50 &&
    query('.image-preview a[download]'), 'native Arrow Right previews the next attachment')
  assert(secondLink.download === 'desktop-detail-image.png', 'Download follows the selected attachment')
  secondLink.click()
  const secondDownload = await waitFor(() => driver('exported', 'native-detail-image.png'), 'selected image download')
  assert(secondDownload === btoa(String.fromCharCode(...new Uint8Array(await secondImage.arrayBuffer()))),
    'Downloaded selection matches the second original')
  await press('left')
  const original = await waitFor(() => query('.image-original')?.naturalWidth === 80 && query('.image-preview a[download]'), 'original image preview')
  original.click()
  const downloaded = await waitFor(async () => await driver('exported', 'native-image.png'), 'WebKit image download')
  assert(downloaded === btoa(String.fromCharCode(...new Uint8Array(await image.arrayBuffer()))), 'Downloaded image matches original')
  closeDialog()
  await waitFor(() => !dialog(), 'image preview closed')
  await waitFor(() => document.activeElement === tile, 'native image preview returns to the current tile')
  await driver('shortcut', 'z')
  await waitFor(() => area.querySelectorAll('.image-tile').length === 1, 'undo removes the attached image')
  await driver('shortcut', 'shift-z')
  await waitFor(() => area.querySelectorAll('.image-tile').length === 2, 'redo restores the attached image')
  query('.inspector-bar button').click()
  await waitFor(() => !query('.inspector'), 'task details closed')
  await waitFor(() => document.activeElement === task(2), 'closing details returns focus to the card')

  const leaf = await response('tasks/3')
  task(3).click()
  await waitFor(() => document.activeElement === task(3), 'leaf focused for deletion')
  await press('delete')
  await waitFor(() => dialogTitle() === '删除主题', 'native Delete opens confirmation')
  dialog().querySelector('button[type=submit]').click()
  await waitFor(() => !task(3) && query('.toast-body .toast-undo')?.textContent === '撤销', 'deleted leaf and undo')
  await driver('snapshot', 'native-deleted-topic')
  await driver('shortcut', 'z')
  await waitFor(() => task(3) && document.activeElement === task(3), 'native Undo restores and focuses the leaf')
  const restored = await response('tasks/3')
  assert(restored.version === leaf.version + 2 && restored.parentId === leaf.parentId && restored.notes === leaf.notes,
    'Undo restores the original hierarchy and details')
  await driver('shortcut', 'shift-z')
  await waitFor(() => !task(3), 'native Redo deletes the leaf again')
  await driver('shortcut', 'z')
  await waitFor(() => task(3) && document.activeElement === task(3), 'native Undo restores the leaf again')
  await driver('snapshot', 'native-restored-topic')

  const exportLink = (await workspaceOptions()).querySelector('.export-link')
  exportLink.click()
  const exported = JSON.parse(atob(await waitFor(async () => await driver('exported', 'native-export.json'), 'native JSON export')))
  assert(exported.tasks.find(item => item.id === 2).status === 'done', 'Export keeps the committed status')
  assert(exported.tasks.find(item => item.id === 3).status === 'todo', 'Export keeps the child status for reopening the parent')
  assert(exported.tasks.find(item => item.id === nestedTask)?.parentId > 0, 'Export keeps the saved hierarchy')

  await driver('shortcut', ',')
  await waitFor(() => inSettings(`
    const tab = document.querySelector('#settings-tab-data');
    if (!tab) return false;
    tab.click();
    return true;
  `), 'open the data tab in native settings')
  await waitFor(() => inSettings(`
    const pane = document.querySelector('#settings-pane-data');
    return !!pane && getComputedStyle(pane).opacity === '1';
  `), 'backup controls')
  await driver('snapshot', 'native-backup-settings')
  await inSettings("document.querySelector('#settings-pane-data .settings-data-button').click(); return true;")
  await waitFor(() => driver('backupSaved'), 'workspace backup download from native settings')
  assert(await driver('closeSettings'), 'close native backup settings')
  const nativeFilteredCompletion = await filteredCompletionCheck()
  const nativeBranchSearch = await branchSearchCheck()
  const nativeBranchDeletion = await branchDeletionFocusCheck()

  return { nativeMenu: ['Command+,', 'Command+F', 'Command+N', 'Command+0', 'Command+Z', 'Command+Shift+Z'], completion: true,
    canvasKeys: ['Return', 'Shift+Return', 'Tab', 'Shift+Tab', '↑ ↓ ← →', 'Option+←', 'Option+→', '?', 'Escape', 'Delete', 'D', 'M', 'Shift+F10'],
    keyboardHierarchy: true, webKitFoldPreview: true, webKitSearchFolds: true, webKitIcons: true, undo: true, redo: true, orderedHistory: true,
    savedTitleHistory: true, nativeInheritedCompletion: true, nativeDeletionHistory: true, nativeBranchCreation: true, nativeFormShortcut: 'Command+Return',
    nativeTextUndo: true, nativeTextRedo: true, blockerUpdate: true, separateSettingsWindow: true, livePreferences: true, motionPreview: true,
    nativeMotionPreview: motionPreview,
    nativeFitScale: readableFitScale, nativeProjectPositionRestored: true, nativeSideBySide: sideBySide, nativeMagnification, nativeGroupMove,
    nativeTerminalReview, nativeProjectConflict, nativeFilteredCompletion, nativeBranchSearch, nativeBranchDeletion, nativeWorkspaceTools: true,
    nativeMinimapBands, nativeMinimapShortcut: true, nativeEdgeDragScroll, nativeCreationUndo: true,
    nativeImagePreviewAndDownload: true, nativeImageNavigation: true, nativeImageDrop: true, nativeImageHistory: true,
    nativeJsonDownload: true, nativeWorkspaceBackup: true }
}

async function canvasMagnificationCheck(view, id) {
  const card = await waitFor(() => task(id), 'zoom anchor card in the restored canvas')
  card.click()
  await waitFor(() => document.activeElement === card, 'zoom anchor card focused')
  const start = viewportPosition(view)
  const rect = card.getBoundingClientRect()
  const x = rect.left + rect.width / 2
  const y = rect.top + rect.height / 2
  const amounts = [.06, .03, .02, .04]
  const target = amounts.reduce((zoom, amount) => zoom * (1 + amount), start.zoom)
  const pageMagnification = await driver('canvasMagnify', { x, y, amounts })
  await waitFor(() => Math.abs(viewportPosition(view).zoom - target) < .001, 'native magnification reached the canvas')
  await frame()
  await frame()
  const after = task(id).getBoundingClientRect()
  const drift = Math.abs(y - after.top - after.height / 2)
  await driver('snapshot', 'native-canvas-magnification')
  assert(drift < 2 && document.activeElement === task(id), 'Magnification keeps the focused card under the pointer ' +
    JSON.stringify({ start, finish: viewportPosition(view), x, y, after: after.toJSON(), drift,
      focused: document.activeElement?.dataset.task, expected: id, maximumScroll: view.scrollHeight - view.clientHeight }))
  assert(pageMagnification === 1, 'Magnification leaves the native page scale intact')
  await driver('canvasMagnify', { x, y, amounts: [start.zoom / target - 1] })
  await waitFor(() => Math.abs(viewportPosition(view).zoom - start.zoom) < .001, 'native pinch back to the reading scale')
  return { start: start.zoom, zoom: Number(target.toFixed(3)), drift: Number(drift.toFixed(2)), pageMagnification }
}

async function performanceCheck() {
  const view = await waitFor(() => query('[data-testid="mind-scroll"][data-ready="true"]'), 'startup preference and first paint')
  assert(view.dataset.layout === 'map', 'Next launch uses the stored view')
  assert(query('.mind-stage').dataset.background === 'dots', 'Background survives reload')
  assert(query('.app-shell.sidebar-docked'), 'Pinned sidebar survives reload')
  assert(task(2)?.dataset.state === 'done', 'Completion survives reload')
  assert(task(3)?.dataset.state === 'done', 'Inherited child completion survives reload')
  const renderedAt = performance.getEntriesByName('parallel-mind-ready').at(-1)?.startTime
  assert(renderedAt > 0 && renderedAt < 1400, 'Native first-paint budget exceeded: ' + renderedAt)

  const samples = []
  let last = await frame()
  let maxCards = 0
  for (let i = 0; i < 98; i++) {
    view.scrollTo(i * 8, i * 140)
    const now = await frame()
    if (i >= 8) samples.push(now - last)
    last = now
    if (i % 6 === 0) maxCards = Math.max(maxCards, view.querySelectorAll('.mind-node[data-task]').length)
  }
  const p95 = samples.sort((a, b) => a - b)[Math.ceil(samples.length * .95) - 1]
  const workspace = await response('workspace')
  assert(workspace.tasks.length === 5016, 'Native performance fixture is incomplete')
  assert(workspace.tasks.find(task => task.id === 3)?.status === 'todo', 'The child still has its own saved status after reload')
  const unchanged = await workspaceFetch('workspace?knownRevision=' + workspace.revision)
  const unchangedBytes = (await unchanged.arrayBuffer()).byteLength
  assert(unchanged.status === 204 && unchangedBytes === 0, 'An unchanged workspace returned data')
  assert(p95 < 45, 'Native scroll frame budget exceeded: ' + p95)
  assert(maxCards < 100, 'Native viewport mounted too many task cards: ' + maxCards)
  assert(view.scrollTop > 8000, 'Native performance test did not scroll')
  await offscreenDropCheck(view)
  const restartExpected = await prepareWorkspaceRestart(view, workspace, '性能测试项目 1')
  return { nativeReload: true, nativeTasks: workspace.tasks.length, nativeUnchangedReadBytes: unchangedBytes, nativeReadyMs: Math.round(renderedAt),
    nativeScrollP95Ms: Number(p95.toFixed(1)), nativeMaxMountedCards: maxCards, webKitOffscreenDrop: true, restartExpected }
}

function viewportPosition(view) {
  return {
    left: view.scrollLeft, top: view.scrollTop,
    zoom: new DOMMatrixReadOnly(getComputedStyle(view.querySelector('.mind-plane')).transform).a,
  }
}

async function prepareWorkspaceRestart(view, workspace, projectName) {
  await driver('shortcut', ',')
  await waitFor(() => driver('settingsScript', `
    const startup = document.querySelector('#startup-view');
    if (!startup) return false;
    startup.value = 'last';
    startup.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  `), 'choose to reopen the last workspace in native settings')
  await waitFor(() => JSON.parse(localStorage.getItem('parallel.preferences') || '{}').startupView === 'last',
    'last workspace preference is saved')
  assert(await driver('closeSettings'), 'close native settings before preparing restart')

  const project = workspace.projects.find(project => project.name === projectName)
  assert(project, 'Missing restart project ' + projectName)
  const [selected, ...completed] = workspace.tasks.filter(task => task.projectId === project.id).slice(0, 3)
  const route = '?view=mind&project=' + project.id + '&task=' + selected.id
  setTestRoute(route)
  await waitFor(() => view.dataset.layout === 'mind' && document.querySelector('.document-scope')?.textContent.trim() === project.name &&
    task(selected.id)?.getAttribute('aria-selected') === 'true', 'selected project and card before restart')
  for (const item of completed) {
    const card = await waitFor(() => task(item.id), 'nearby task to complete')
    card.click()
    await waitFor(() => document.activeElement === card, 'focused task to complete')
    await press('d')
    await waitFor(() => task(item.id)?.dataset.state === 'done', 'task completed before restart')
  }
  await press('shift-f10')
  const fold = await waitFor(() => [...document.querySelectorAll('.mind-menu-list button')]
    .find(button => button.textContent.trim() === '收起同级已完成'), 'completed column action')
  fold.click()
  await waitFor(() => query('.mind-completed-group')?.getAttribute('aria-label') === '展开 2 项已完成' &&
    completed.every(item => !task(item.id)), 'completed rows grouped before quitting')
  task(selected.id).click()
  await waitFor(() => location.search === route, 'selection restored before quitting')
  const inline = {
    route: '?view=mind&branch=' + selected.id + '&project=' + project.id + '&task=' + selected.id,
    parent: selected.id, title: '重开后继续的子主题',
  }
  setTestRoute(inline.route)
  await waitFor(() => task(selected.id)?.getAttribute('aria-selected') === 'true', 'active branch for the inline draft')
  task(selected.id).click()
  await waitFor(() => document.activeElement === task(selected.id), 'focused branch parent')
  await press('tab')
  const inlineInput = await waitFor(() => document.activeElement.matches('[data-topic-editor]') && document.activeElement,
    'inline child to keep across native quit')
  inlineInput.value = inline.title
  inlineInput.dispatchEvent(new Event('input', { bubbles: true }))
  setTestRoute(route)
  await waitFor(() => !query('[data-topic-editor]'), 'draft parked in its branch')

  const startingPercent = Math.round(viewportPosition(view).zoom * 100)
  for (const [shortcut, percent] of [['+', startingPercent + 15], ['-', startingPercent], ['+', startingPercent + 15]]) {
    await driver('shortcut', shortcut)
    await waitFor(() => Math.round(viewportPosition(view).zoom * 100) === percent &&
      query('.mind-zoom output')?.textContent === percent + '%', 'Mac zoom shortcut ' + shortcut + ' displays ' + percent + '%')
  }
  await driver('shortcut', 'n')
  const title = await waitFor(() => dialogTitle() === '新建任务' && dialog().querySelector('textarea'), 'task draft before quit')
  const draft = { title: '退出前的验收记录', notes: '重开 App 后继续填写。' }
  title.value = '离开前的临时标题'
  title.dispatchEvent(new Event('input', { bubbles: true }))
  const more = dialog().querySelector('.task-add-detail')
  more.click()
  const noteOption = await waitFor(() => [...dialog().querySelectorAll('.task-detail-options button')]
    .find(button => button.textContent.trim() === '备注'), 'native optional field choices')
  await waitFor(() => document.activeElement === noteOption, 'optional fields receive keyboard focus')
  noteOption.click()
  const notes = await waitFor(() => dialog().querySelector('.field textarea[maxlength="4000"]'), 'draft notes')
  await waitFor(() => document.activeElement === notes, 'new note receives keyboard focus')
  assert(!dialog().querySelector('input[type=url], input[type=search]'), 'Adding a note keeps other empty fields hidden')
  view.scrollTo(0, 1450)
  const position = viewportPosition(view)
  assert(position.top === 1450, 'Test canvas did not pan before quitting')
  const schedule = window.setTimeout
  let deferredDraftTimers = 0
  window.setTimeout = (callback, delay, ...args) => {
    if (delay === 200) {
      deferredDraftTimers++
      return schedule.call(window, callback, 60_000, ...args)
    }
    return schedule.call(window, callback, delay, ...args)
  }
  try {
    title.value = draft.title
    title.dispatchEvent(new Event('input', { bubbles: true }))
    notes.value = draft.notes
    notes.dispatchEvent(new Event('input', { bubbles: true }))
  } finally {
    window.setTimeout = schedule
  }
  const bookmark = sessionStorage.getItem('parallel.taskDraft.new')
  const beforeQuit = bookmark && JSON.parse(localStorage.getItem(bookmark) ?? '{}').values
  assert(deferredDraftTimers >= 2 && beforeQuit?.title !== draft.title && beforeQuit?.notes !== draft.notes,
    'The last title and note still need the native quit checkpoint')
  return { route, ...position, draft, inline, deferredDraftTimers, completed: completed.map(item => item.id) }
}

async function workspaceRestart(expected) {
  const view = await waitFor(() => query('[data-testid="mind-scroll"][data-ready="true"]'), 'workspace relaunched')
  const ink = view.querySelector('.mind-ink')
  assert(location.search === expected.route, 'Relaunch did not restore the same project and card: ' + location.search)
  await waitFor(() => {
    const actual = viewportPosition(view)
    return actual.left === expected.left && actual.top === expected.top && actual.zoom === expected.zoom
  }, 'same zoom and pan after relaunch (expected top ' + expected.top + ', current top ' + viewportPosition(view).top + ')')
  await frame()
  await frame()
  assert(!query('.mind-zoom'), 'Restoring the saved zoom must leave the zoom controls hidden')
  assert(ink.width === 0 && ink.height === 0, 'The reopened flat project keeps its connector bitmap released')
  await driver('snapshot', 'native-workspace-restart')
  const position = viewportPosition(view)
  view.scrollTo(0, 0)
  await waitFor(() => query('.mind-completed-group')?.getAttribute('aria-label') === '展开 2 项已完成' &&
    expected.completed.every(id => !task(id)), 'completed rows still grouped after native quit')
  view.scrollTo(position.left, position.top)
  const data = await response('workspace')
  assert(expected.completed.every(id => data.tasks.find(item => item.id === id)?.status === 'done'),
    'Grouped tasks retain their saved completion after native quit')
  assert(!data.tasks.some(item => item.title === expected.draft.title), 'Quitting did not create a task from its draft')
  await driver('shortcut', 'n')
  await waitFor(() => {
    const form = dialog()
    return form?.querySelector('textarea')?.value === expected.draft.title &&
      form.querySelector('textarea[maxlength="4000"]')?.value === expected.draft.notes && getComputedStyle(form).opacity === '1'
  }, 'task draft and its notes are visible after native quit')
  await frame()
  await frame()
  await driver('snapshot', 'native-recovered-draft')
  await press('escape')
  const discard = await waitFor(() => dialog()?.querySelector('.editor-footer .danger'), 'confirm discarding the restored draft')
  discard.click()
  await waitFor(() => !dialog(), 'discarded draft closes')
  await driver('shortcut', 'n')
  await waitFor(() => dialogTitle() === '新建任务' && dialog().querySelector('textarea')?.value === '', 'discarded draft stays cleared')
  const originalTask = await retryCommittedCreation()
  const inline = expected.inline
  assert(!(await response('workspace')).tasks.some(item => item.title === inline.title), 'Quitting did not create the inline child')
  setTestRoute(inline.route)
  await waitFor(() => {
    const editor = document.activeElement
    if (!editor.matches('[data-topic-editor]') || editor.value !== inline.title || view.dataset.moving !== 'false') return false
    if (getComputedStyle(editor.closest('form')).opacity !== '1') return false
    const bounds = view.getBoundingClientRect()
    const field = editor.getBoundingClientRect()
    return field.width > 0 && field.height > 0 && field.left >= bounds.left && field.right <= bounds.right &&
      field.top >= bounds.top && field.bottom <= bounds.bottom
  }, 'the restored inline child is focused and visible in its branch')
  await frame()
  await frame()
  const inlineInkPixels = await waitFor(() => {
    const pixels = ink.width * ink.height
    return view.dataset.pulsing === 'false' && pixels > 0 && pixels < view.clientWidth * view.clientHeight && pixels
  }, 'the restored child paints only its connector area')
  await driver('snapshot', 'native-restored-inline')
  await press('return')
  await waitFor(() => document.activeElement.matches('.mind-node[data-task]') && document.activeElement.title === inline.title,
    'restored child saved and focused')
  const children = (await response('workspace')).tasks.filter(item => item.title === inline.title)
  assert(children.length === 1 && children[0].parentId === inline.parent, 'Restored child kept its branch and was saved once')
  return { nativeWorkspaceRestart: true, nativeCompletedGroupsRestart: true, nativeDraftRestart: true,
    nativeDraftCheckpoint: expected.deferredDraftTimers >= 2,
    nativeCreationReceipt: originalTask, nativeInlineDraftRestart: true, nativeFlatInkPixels: 0, nativeInlineInkPixels: inlineInkPixels,
    route: expected.route, ...position }
}

async function retryCommittedCreation() {
  const title = dialog().querySelector('textarea')
  const name = '已提交的验收记录'
  title.value = name
  title.dispatchEvent(new Event('input', { bubbles: true }))
  const fetchOriginal = window.fetch
  const submit = () => dialog()?.querySelector('.editor-footer button[type="submit"]')
  await waitFor(() => submit() && !submit().disabled, 'native draft can be submitted')
  let originalTask
  window.fetch = async (path, options) => {
    const reply = await fetchOriginal.call(window, path, options)
    if (path !== '/api/tasks' || options?.method !== 'POST' || reply.status !== 201 || originalTask) return reply
    originalTask = (await reply.json()).tasks[0].id
    return Response.json({ error: '提交结果未收到' }, { status: 502 })
  }
  try {
    submit().click()
    await waitFor(() => originalTask && submit()?.textContent.trim().startsWith('核对并重试') &&
      document.activeElement === submit(), 'native retry button after a committed response is lost')
    await driver('snapshot', 'native-creation-retry')
  } finally {
    window.fetch = fetchOriginal
  }
  submit().click()
  await waitFor(() => !dialog() && document.activeElement?.dataset.task === String(originalTask), 'original task focused after retry')
  const saved = (await response('workspace')).tasks.filter(item => item.title === name)
  assert(saved.length === 1 && saved[0].id === originalTask, 'Retry returns the original task without creating another card')
  return originalTask
}

async function offscreenDropCheck(view) {
  const original = await response('tasks/3')
  const begin = async () => {
    view.scrollTo(0, 0)
    const source = await waitFor(() => task(3), 'drag source after returning to the top')
    const send = dragEvents()
    send('dragstart', source)
    view.scrollTo(0, view.scrollHeight)
    const destination = await waitFor(() => [...view.querySelectorAll('.mind-node[data-task]')].find(card => {
      const box = card.getBoundingClientRect()
      const bounds = view.getBoundingClientRect()
      return box.top >= bounds.top + 36 && box.bottom <= bounds.bottom && box.right <= bounds.right && box.left >= bounds.left
    }), 'destination after scrolling during drag')
    assert(source.isConnected && source.matches('.being-dragged'), 'WebKit keeps the source attached while scrolling')
    return { source, destination, send }
  }

  const canceled = await begin()
  canceled.send('dragend', canceled.source)
  await waitFor(() => !canceled.source.isConnected && !query('[data-drop]'), 'canceled drag releases the source')
  const placed = await begin()
  placed.send('dragover', placed.destination)
  await waitFor(() => placed.destination.dataset.drop === 'child', 'highlighted offscreen drop target')
  const parentId = Number(placed.destination.dataset.task)
  placed.send('drop', placed.destination)
  await waitFor(async () => (await response('tasks/3')).parentId === parentId && task(3) === document.activeElement,
    'dropped task follows its new parent')
  await driver('shortcut', 'z')
  await waitFor(async () => {
    const restored = await response('tasks/3')
    return restored.parentId === original.parentId && restored.projectId === original.projectId &&
      restored.dependsOn.join() === original.dependsOn.join() && task(3) === document.activeElement
  }, 'Mac undo restores branch, dependency, and focus')
}

async function checkPasteMenu(target, enabled, handled, label) {
  target.focus({ preventScroll: true })
  assert(document.activeElement === target, label + ' has focus')
  let validation
  const observe = event => { if (event.isTrusted) validation = event }
  window.addEventListener('beforepaste', observe)
  try {
    const itemEnabled = await driver('validatePaste')
    assert(validation?.target === target, label + ' receives a native beforepaste event')
    assert(itemEnabled === enabled, label + ': expected Edit → Paste enabled=' + enabled + ', received ' + itemEnabled)
    assert(validation.defaultPrevented === handled, label + ' handles beforepaste only when needed')
  } finally {
    window.removeEventListener('beforepaste', observe)
  }
}

function pasteFixture(target, clipboardData) {
  return !target.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
}

function pasteChecklist(target, text) {
  const clipboard = new DataTransfer()
  clipboard.setData('text/plain', text)
  return pasteFixture(target, clipboard)
}

async function clipboardCheck() {
  await waitFor(() => query('.empty-view h2')?.textContent === '还没有任务', 'empty native workspace')
  const checklist = '- [ ] 周末出游\n  - [x] 预订车票'

  await checkPasteMenu(document.body, true, true, 'Empty workspace')
  assert(pasteChecklist(document.body, checklist), 'The workspace accepts the checklist')
  const saved = await waitFor(async () => {
    const workspace = await response('workspace')
    if (workspace.tasks.length === 2 && document.activeElement === task(workspace.tasks[0].id)) return workspace
  }, 'pasted checklist receives focus in the inbox')
  const [trip, ticket] = saved.tasks
  assert(saved.projects.length === 1 && saved.projects[0].name === '收集箱' &&
    trip.projectId === saved.projects[0].id && trip.title === '周末出游' &&
    ticket.parentId === trip.id && ticket.title === '预订车票' && ticket.status === 'done',
    'The inbox preserves the imported hierarchy and checked item')

  await checkPasteMenu(task(trip.id), true, true, 'Selected branch')
  assert(pasteChecklist(task(trip.id), '- 收拾行李'), 'The selected branch accepts another item')
  const luggage = await waitFor(async () => {
    const added = (await response('workspace')).tasks.find(item => item.title === '收拾行李')
    if (added && task(added.id) === document.activeElement) return added
  }, 'pasted child receives focus')
  assert(luggage.parentId === trip.id && luggage.projectId === trip.projectId, 'The item is saved under the selected branch')

  task(luggage.id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  const details = await waitFor(() => [...document.querySelectorAll('.mind-menu-list button')]
    .find(button => button.textContent.includes('打开任务详情')), 'context menu for the pasted task')
  details.click()
  const gallery = await waitFor(() => query('.inspector .task-images'), 'loaded task attachments')
  const close = query('.inspector [aria-label="关闭任务详情"]')
  await checkPasteMenu(query('.inspector select'), true, true, 'Status control in task details')
  await checkPasteMenu(close, true, true, 'Task details')
  assert(!pasteChecklist(close, checklist), 'Task details leave text paste alone')
  const canvas = document.createElement('canvas')
  canvas.width = 32
  canvas.height = 24
  canvas.getContext('2d').fillRect(0, 0, 32, 24)
  const image = await new Promise(resolve => canvas.toBlob(resolve))
  assert(image, 'WebKit generated the PNG fixture')
  const clipboard = new DataTransfer()
  clipboard.items.add(new File([image], '行李清单.png', { type: 'image/png' }))
  assert(pasteFixture(close, clipboard), 'Task details accept the image fixture')
  await waitFor(() => gallery.querySelector('.image-tile'), 'pasted image preview')
  const updated = await response('tasks/' + luggage.id)
  assert(updated.images?.length === 1 && updated.images[0].name === '行李清单.png',
    'The image is saved to the task in view')

  close.click()
  await waitFor(() => !query('.inspector:not([aria-hidden="true"])'), 'task details begin closing')
  query('.tool-add').click()
  const title = await waitFor(() => query('dialog[open] .task-editor-title textarea'), 'task title field')
  await checkPasteMenu(title, true, false, 'Task title field')
  assert(!pasteChecklist(title, checklist), 'The task title keeps native text paste')
  await checkPasteMenu(query('dialog[open] .editor-header button'), false, false, 'Non-editable form control')
  assert((await response('workspace')).tasks.length === 3, 'Text pasted in the form created no tasks')

  return {
    nativePasteMenu: { emptyWorkspace: true, selectedBranch: true, taskDetails: true, taskStatus: true, titleField: true, formControl: false },
    clipboardData: 'fixtures',
  }
}

async function nativeProjectOrder() {
  const { projects: [original] } = await response('workspace')
  const { projects: [middle] } = await write('projects', 'POST', { name: '交通安排', color: 'green' })
  const { projects: [moving] } = await write('projects', 'POST', { name: '出游清单', color: 'blue' })
  window.dispatchEvent(new Event('focus'))
  query('.document-trigger')?.click()
  const entry = await waitFor(() => projectButton(moving.name), 'project available for sorting')
  const names = () => [...document.querySelectorAll('.project-item span[title]')].map(item => item.textContent)
  let keys = 0
  function recordKey(event) {
    if (event.altKey && event.key === 'ArrowUp') keys++
  }
  entry.addEventListener('keydown', recordKey)
  const fetchOrder = window.fetch
  const writes = []
  let release
  window.fetch = async (url, options) => {
    if (url === '/api/projects/order' && options?.method === 'PATCH') {
      writes.push(JSON.parse(options.body))
      if (writes.length === 1) await new Promise(resolve => { release = resolve })
    }
    return fetchOrder.call(window, url, options)
  }
  try {
    entry.focus()
    await press('option-up')
    await waitFor(() => release, 'first project order request held')
    await press('option-up')
    await waitFor(() => keys === 2, 'received two native Option-Up events')
    assert(writes.length === 1, 'Only the first project move was sent before its reply')
    release()
    const expected = [moving.name, original.name, middle.name]
    await waitFor(() => names().join('|') === expected.join('|') && document.activeElement === entry,
      'both project moves saved with keyboard focus')
    const after = (await response('workspace')).projects.map(project => project.id)
    assert(after.join(',') === [moving.id, original.id, middle.id].join(','), 'Database has both project moves')
    assert(writes.length === 2 && writes[1].before.join(',') === writes[0].order.join(','),
      'The second project move starts from the confirmed first order')
    return { writes, order: names(), focused: moving.name }
  } finally {
    release?.()
    window.fetch = fetchOrder
    entry.removeEventListener('keydown', recordKey)
  }
}

async function hiddenKeyboardCheck() {
  await waitFor(() => query('.empty-view h2')?.textContent === '还没有任务', 'empty native workspace')
  const originalTitle = '确认出行'
  assert(pasteChecklist(document.body, '- ' + originalTitle), 'The empty canvas accepts the task fixture')
  const original = await waitFor(async () => {
    const { tasks } = await response('workspace')
    const item = tasks.find(item => item.title === originalTitle)
    if (item && document.activeElement === task(item.id)) return item
  }, 'fixture task with card focus')
  const card = () => task(original.id)
  const readTask = () => response('tasks/' + original.id)
  const editing = () => document.activeElement.matches('[data-topic-editor]') && document.activeElement

  await press('f2')
  const input = await waitFor(editing, 'F2 puts focus in the title editor')
  await press('x')
  await waitFor(() => input.value === 'x', 'AppKit enters text in the title editor')
  await driver('shortcut', 'z')
  await waitFor(() => input.value === originalTitle, 'Command + Z restores the title text')
  await driver('shortcut', 'shift-z')
  await waitFor(() => input.value === 'x', 'Command + Shift + Z redoes the title text')
  assert((await readTask()).version === original.version, 'Text history leaves the stored task version alone')
  await press('escape')
  await waitFor(() => document.activeElement === card() && card().title === originalTitle, 'Escape focuses the original card')

  await press('f2')
  const secondInput = await waitFor(editing, 'title editor reopens')
  await press('x')
  await waitFor(() => secondInput.value === 'x', 'title changed before saving')
  await press('return')
  await waitFor(() => document.activeElement === card() && card().title === 'x', 'Return saves the title and focuses the card')
  const renamed = await readTask()
  assert(renamed.title === 'x' && renamed.version === original.version + 1, 'Saving creates one version')
  await driver('shortcut', 'z')
  await waitFor(() => document.activeElement === card() && card().title === originalTitle, 'task undo restores the saved title and focus')
  await driver('shortcut', 'shift-z')
  await waitFor(() => document.activeElement === card() && card().title === 'x', 'task redo restores the renamed card and focus')
  const redone = await readTask()
  assert(redone.title === 'x' && redone.version === renamed.version + 2, 'Undo and redo commit separate task versions')
  const projectOrder = await nativeProjectOrder()
  await driver('shortcut', 'z')
  await waitFor(() => document.activeElement === card() && card().title === originalTitle,
    'task undo after project sorting restores the title and focus')
  const afterProjectOrder = await readTask()
  assert(afterProjectOrder.version === redone.version + 1, 'Undo after project sorting commits the task version')
  await driver('shortcut', ',')
  await waitFor(async () => await driver('settingsRequests') === 1, 'Command + comma reaches the native settings handler')
  assert(!dialog(), 'Native settings leaves the canvas unobscured')
  card().querySelector('.mind-complete').click()
  const status = await waitFor(() => query('.mind-status-menu button[aria-pressed="true"]'), 'current task status in the picker')
  assert(document.activeElement === status && status.textContent.trim() === '待开始', 'Status picker focuses the current choice')
  await press('down')
  await waitFor(() => document.activeElement.textContent.trim() === '进行中', 'Down Arrow selects the next task status')
  await press('return')
  await waitFor(() => document.activeElement === card() && card().dataset.state === 'doing', 'Return saves the task status and restores focus')
  const progress = await readTask()
  assert(progress.status === 'doing' && progress.version === afterProjectOrder.version + 1, 'Status picker committed one task version')
  return { nativeTextHistory: true, nativeTaskHistory: true, focusedAfterSaveAndReplay: true, projectOrder,
    nativeSettingsBridge: true, taskProgress: progress.status,
    taskUndoAfterProjectOrder: { title: afterProjectOrder.title, version: afterProjectOrder.version },
    taskVersions: [original.version, renamed.version, redone.version] }
}

async function hiddenCanvasCheck() {
  await waitFor(() => query('.empty-view h2')?.textContent === '还没有任务', 'empty native workspace')
  const titles = Array.from({ length: 7 }, (_, i) => '路线 ' + (i + 1))
  const longTitle = '整理出发前资料并核对跨城交通、备用路线和入住日期'
  const plan = [...titles.map((title, depth) => '  '.repeat(depth) + '- ' + title), '- ' + longTitle].join('\n')
  assert(pasteChecklist(document.body, plan), 'The workspace accepts the canvas fixture')
  const diagram = '[data-testid="mind-scroll"]'
  let frameReceived = false
  const frameRequest = requestAnimationFrame(() => { frameReceived = true })
  const view = await waitFor(() => query(diagram + '[data-ready="true"]'), 'native canvas first paint').catch(async error => {
    const viewport = query(diagram)
    const { tasks } = await response('workspace')
    throw new Error(error.message + ' ' + JSON.stringify({
      visibility: document.visibilityState, frameReceived,
      canvas: viewport ? [viewport.clientWidth, viewport.clientHeight] : null,
      mountedCards: document.querySelectorAll('.mind-node[data-task]').length, savedTasks: tasks.length,
      workspaceError: query('.workspace-error span')?.textContent,
    }))
  }).finally(() => cancelAnimationFrame(frameRequest))
  const { tasks } = await response('workspace')
  const route = titles.map(title => tasks.find(task => task.title === title).id)
  const parent = () => task(route.at(-2))
  const child = () => task(route.at(-1))
  const short = task(route[0])
  const long = task(tasks.find(task => task.title === longTitle).id)
  const widths = () => [...view.querySelectorAll('.mind-node[data-task]')].map(card => card.offsetWidth)
  const hasWidth = width => widths().length >= 2 && widths().every(value => value === width)
  assert(hasWidth(176) && Math.abs(short.getBoundingClientRect().right - long.getBoundingClientRect().right) < 1,
    'Default cards share an aligned 176 px width')
  const range = document.createRange()
  range.selectNodeContents(long.querySelector('.mind-label'))
  const text = [...range.getClientRects()]
  const longBox = long.getBoundingClientRect()
  assert(text.some(line => line.top > text[0].top + 2) && text.every(line => line.right <= longBox.right && line.bottom <= longBox.bottom),
    'The long title wraps inside its card')
  await driver('canvasCheckpoint', 'default width and wrapping')

  short.click()
  await waitFor(() => document.activeElement === short, 'first card focus')
  await driver('shortcut', '-')
  await waitFor(() => viewportPosition(view).zoom === .85, 'native zoom before dragging')
  for (const id of route.slice(1, -1)) {
    await press('right')
    await waitFor(() => task(id) && document.activeElement === task(id), 'keyboard navigation to route ' + id)
  }
  const parentVisible = () => {
    const box = parent()?.getBoundingClientRect()
    const bounds = view.getBoundingClientRect()
    return box && box.left >= bounds.left - 1 && box.right <= bounds.right + 1 &&
      box.top >= bounds.top && box.bottom <= bounds.bottom && document.activeElement === parent()
  }
  const scrollRight = () => view.scrollTo(view.scrollWidth, view.scrollTop)
  scrollRight()
  await waitFor(() => parentVisible() && child(), 'both deep cards at the canvas edge')
  const handle = parent().parentElement.querySelector('.mind-resize')
  const grip = handle.getBoundingClientRect()
  const x = grip.left + grip.width / 2
  const y = grip.top + grip.height / 2
  const hit = document.elementFromPoint(x, y)
  assert(hit === handle, 'The card width handle is the pointer target: ' + hit?.className)
  const pointer = (phase, clientX) => driver('canvasPointer', { phase, x: clientX, y })
  const preview = () => view.querySelector('.mind-width-preview')?.textContent.trim()
  const childLeft = child().getBoundingClientRect().left
  let down
  const receiveDown = event => {
    down = { trusted: event.isTrusted, onGrip: event.target === handle, button: event.button, buttons: event.buttons,
      x: event.clientX, y: event.clientY }
  }
  document.addEventListener('pointerdown', receiveDown, { once: true, capture: true })
  try {
    await pointer('down', x)
    await waitFor(() => preview() === '176 px', 'native pointer starts a width preview')
  } catch (error) {
    throw new Error(error.message + ' ' + JSON.stringify({ down, requested: [x, y] }))
  } finally {
    document.removeEventListener('pointerdown', receiveDown, true)
  }
  assert(down?.trusted && down.onGrip, 'The width preview begins with a trusted pointer on the grip')
  await pointer('move', x + 85)
  await waitFor(() => preview() === '276 px', 'native drag uses logical width at 85% zoom')
  assert(hasWidth(176) && child().getBoundingClientRect().left === childLeft, 'Preview leaves the columns in place')
  await driver('canvasCheckpoint', 'drag preview')
  await pointer('up', x + 85)
  await waitFor(() => !preview() && hasWidth(276) && parentVisible(), 'committed width keeps the deep card visible and focused')

  scrollRight()
  const hasConnector = () => {
    const ink = view.querySelector('.mind-ink')
    const box = child()?.getBoundingClientRect()
    const raster = ink.getBoundingClientRect()
    if (!box || !raster.width) return false
    const density = ink.width / raster.width
    const left = Math.round((box.left - raster.left) * density)
    const middle = Math.round((box.top + box.height / 2 - raster.top) * density)
    return ink.getContext('2d').getImageData(left - 12, middle - 4, 12, 8).data
      .some((value, i) => i % 4 === 3 && value > 50)
  }
  await waitFor(() => parentVisible() && hasConnector(), 'arrow reaches the child at the resized column')
  await driver('canvasCheckpoint', 'width and connector alignment')
  const foldPoint = time => {
    const card = parent()
    const box = card?.getBoundingClientRect()
    return { time, x: box?.x, y: box?.y, focused: card === document.activeElement,
      scroll: [view.scrollLeft, view.scrollTop], extent: [view.scrollWidth, view.scrollHeight],
      moving: view.dataset.moving === 'true' }
  }
  const beforeFold = foldPoint(performance.now())
  const foldFrames = []
  const sampleFold = time => {
    foldFrames.push(foldPoint(time))
    foldRequest = requestAnimationFrame(sampleFold)
  }
  let foldRequest = requestAnimationFrame(sampleFold)
  try {
    await press('space')
    await waitFor(() => parent()?.getAttribute('aria-expanded') === 'false' && !child() && view.dataset.moving === 'false',
      'deep branch collapses and settles')
    for (let i = 0; i < 4; i++) await frame()
  } finally {
    cancelAnimationFrame(foldRequest)
  }
  const foldDrift = Math.max(...foldFrames.map(point =>
    Math.max(Math.abs(point.x - beforeFold.x), Math.abs(point.y - beforeFold.y))))
  const foldTrace = { before: beforeFold, frames: foldFrames }
  assert(foldFrames.length >= 4 && foldDrift < 1 && foldFrames.every(point => point.focused) && parentVisible(),
    'Collapsing at the edge holds the card and focus in place ' + JSON.stringify(foldTrace))
  await press('space')
  await waitFor(() => parent()?.getAttribute('aria-expanded') === 'true' && view.dataset.moving === 'false' && hasConnector(),
    'expanding restores the child and its arrow')
  await driver('canvasCheckpoint', 'fold and focus')

  await driver('shortcut', '0')
  await waitFor(() => viewportPosition(view).zoom === .9 && parentVisible(), 'fit keeps the chosen deep card at a readable scale')
  await driver('canvasCheckpoint', 'readable fit')
  await press('shift-f10')
  const reset = await waitFor(() => [...document.querySelectorAll('.mind-menu-list:not([aria-hidden]) button')]
    .find(button => button.textContent.trim() === '恢复默认卡片宽度'), 'canvas width reset in the context menu')
  reset.click()
  await waitFor(() => hasWidth(176) && parentVisible(), 'reset restores the width and card focus')
  await driver('canvasCheckpoint', 'width reset')
  return { frameSource: 'hidden-window timer', defaultWidth: 176, wrappedTitle: true, resizeScale: .85, committedWidth: 276,
    fitScale: .9, foldDrift, foldTrace, alignedArrow: true, focusedAfterReset: true }
}

if (hiddenStage === 'example') {
  const view = await waitFor(() => query('[data-testid="mind-scroll"][data-ready="true"]'), 'example canvas on first launch')
    .catch(error => {
      throw new Error(error.message + ' ' + JSON.stringify({
        applicationMounted: Boolean(query('.app-shell')),
        sessionStored: sessionStorage.getItem('weave.ui-session')?.length === 128,
        launchFragmentPresent: location.hash.startsWith('#weave-session='),
        workspaceError: query('.workspace-error span')?.textContent,
      }))
    })
  const data = await response('workspace')
  assert(data.projects.length === 1 && data.projects[0].name === '周末去看海' && data.tasks.length === 9,
    'Native first launch should contain one example project')
  const named = name => data.tasks.find(item => item.title === name)
  const travel = named('安排交通和住宿')
  const lodging = named('预订一晚住宿')
  const checkIn = named('确认入住时间')
  assert(travel?.status === 'doing' && lodging?.parentId === travel.id &&
    lodging.dependsOn?.includes(named('比较两班动车')?.id) && checkIn?.parentId === lodging.id, 'Example relationships should be persisted')
  assert(view.contains(task(travel.id)) && view.contains(task(lodging.id)), 'The example is visible on the native canvas')
  assert((await fetch('/api/workspace')).status === 401, 'Native data API requires the App request key')
  assert(!location.hash && !location.search.includes('weave-session'), 'The native page removed its launch keys from the URL')
  const access = await response('agent/v1/connection')
  assert(!access.enabled && !access.token, 'Agent access starts closed')
  const original = location.search
  const options = await workspaceOptions()
  const review = [...options.querySelectorAll('button')].find(button => button.querySelector('span')?.textContent === '末端任务')
  assert(review, 'The native canvas offers a terminal review')
  review.focus({ preventScroll: true })
  review.click()
  const currentLayout = () => query('[data-testid="mind-scroll"]')?.dataset.layout
  try {
    await waitFor(() => currentLayout() === 'leaves', 'open the native terminal review')
    await waitFor(() => !task(travel.id) && !task(lodging.id) &&
      task(checkIn.id)?.querySelector('.terminal-origin')?.textContent === lodging.title, 'true example leaves and their direct parent')
  } catch (error) {
    const focus = document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName
    throw new Error(error.message + ' ' + JSON.stringify({ layout: currentLayout(), route: location.search, focus,
      parent: !!task(travel.id), checkIn: task(checkIn.id)?.querySelector('.terminal-origin')?.textContent }))
  }
  query('.mind-back').click()
  await waitFor(() => currentLayout() === 'mind' && location.search === original, 'terminal review returns to the example')
  if (!query('.view-switch')) query('.document-trigger')?.click()
  const views = await waitFor(() => query('.view-switch'), 'native workspace views')
  const board = [...views.querySelectorAll('button')].find(button => button.textContent.trim() === '看板')
  assert(views.querySelectorAll('button').length === 2 && board, 'Native navigation offers hierarchy and board')
  board.click()
  const card = await waitFor(() => query('.board-card[data-task="' + lodging.id + '"]'), 'same task in the native board')
  card.click()
  const locate = await waitFor(() => query('.inspector button[aria-label="在导图中定位"]'), 'locate task from the native board')
  locate.click()
  await waitFor(() => task(lodging.id)?.getAttribute('aria-selected') === 'true' &&
    query('[data-testid="mind-scroll"]')?.dataset.layout === 'mind', 'native board locates the original task')
  query('.document-trigger')?.click()
  const project = await waitFor(() => projectButton(data.projects[0].name), 'example project in native navigation')
  project.click()
  const editProject = await waitFor(() => query('.document-project'), 'editable project name in the native toolbar')
  editProject.focus({ preventScroll: true })
  editProject.click()
  await waitFor(() => dialogTitle() === '编辑项目' && dialog()?.querySelector('input')?.value === data.projects[0].name,
    'project editor from the native toolbar')
  closeDialog()
  await waitFor(() => !dialog() && document.activeElement === editProject, 'focus returns to the project name')
  return { project: data.projects[0].name, tasks: data.tasks.length, nativeCanvas: true, appRequestKey: true,
    launchKeysRemoved: true, agentOff: true, terminalReturn: true, boardLocation: true, toolbarProjectEditor: true }
}
if (hiddenStage === 'paste') return await clipboardCheck()
if (hiddenStage === 'keyboard') return await hiddenKeyboardCheck()
if (hiddenStage === 'canvas') return await hiddenCanvasCheck()
if (phase === 3) {
  const readyView = () => query('[data-testid="mind-scroll"][data-ready="true"]')
  await waitFor(readyView, 'native canvas before deletion')
  const nativeBranchDeletion = await branchDeletionFocusCheck()
  const view = await waitFor(readyView, 'native canvas before restart')
  const workspace = await response('workspace')
  return { nativeBranchDeletion, restartExpected: await prepareWorkspaceRestart(view, workspace, '周末出游') }
}
return await (phase === 0 ? experience() : phase === 1 ? performanceCheck() : workspaceRestart(expectedRestart))
