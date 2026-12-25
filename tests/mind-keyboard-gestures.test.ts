import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computed, ref, shallowRef } from 'vue'
import { createCanvasGestures, pinchMetrics, pinchZoomDelta } from '../web/src/canvasGestures.ts'
import { layoutExtraMindScene } from '../web/src/extraLayouts.ts'
import { handleMindKey, moveInOutline } from '../web/src/mindKeyboard.ts'
import type { MindKeyHost } from '../web/src/mindKeyboard.ts'
import type { Project, Task } from '../web/src/model.ts'
import { layoutOutline, outline } from '../web/src/outline.ts'

class FakeEl {
  dataset: Record<string, string> = {}
  selector?: string
  scrollLeft = 0
  scrollTop = 0
  clientHeight = 600
  constructor(selector = '', dataset: Record<string, string> = {}) {
    this.selector = selector
    this.dataset = dataset
  }
  matches(s: string) { return Boolean(this.selector && s.includes(this.selector)) }
  closest(s: string): FakeEl | null { return this.matches(s) ? this : null }
  contains(node: unknown): boolean { return node === this }
  setPointerCapture() {}
  scrollTo(x: number, y: number) { this.scrollLeft = x; this.scrollTop = y }
  getBoundingClientRect() { return { left: 100, top: 50, width: 800, height: 600, right: 900, bottom: 650 } }
}

const projects: Project[] = [{ id: 1, name: 'Plan', color: 'blue', version: 1 }]
const multiTasks: Task[] = [
  { id: 1, projectId: 1, parentId: 0, position: 1, title: 'Center', status: 'todo', owner: '', version: 1, dependsOn: [] },
  { id: 2, projectId: 1, parentId: 1, position: 2, title: 'Right 1', status: 'todo', owner: '', version: 1, dependsOn: [] },
  { id: 3, projectId: 1, parentId: 1, position: 3, title: 'Left 1', status: 'todo', owner: '', version: 1, dependsOn: [] },
  { id: 4, projectId: 1, parentId: 1, position: 4, title: 'Right 2', status: 'todo', owner: '', version: 1, dependsOn: [] },
  { id: 5, projectId: 1, parentId: 1, position: 5, title: 'Left 2', status: 'todo', owner: '', version: 1, dependsOn: [] },
  { id: 6, projectId: 1, parentId: 3, position: 6, title: 'Left Grandchild', status: 'todo', owner: '', version: 1, dependsOn: [] },
  { id: 7, projectId: 1, parentId: 2, position: 7, title: 'Right Grandchild', status: 'todo', owner: '', version: 1, dependsOn: [] },
]

test('moveInOutline respects two-sided left/center/right and org-chart down directions', () => {
  const graph = outline(projects, multiTasks, { projectId: 1 })

  // Two-sided layout
  const two = layoutOutline(graph, new Set(), { mindLayout: 'two-sided', extraLayout: layoutExtraMindScene })
  assert.equal(two.nodes.get('t1')?.side, 'center')
  assert.equal(two.nodes.get('t2')?.side, 'right')
  assert.equal(two.nodes.get('t3')?.side, 'left')
  assert.equal(two.nodes.get('t6')?.side, 'left')

  // Center node: ArrowRight -> right child, ArrowLeft -> left child
  assert.equal(moveInOutline(two, 't1', 'ArrowRight'), 't2')
  assert.equal(moveInOutline(two, 't1', 'ArrowLeft'), 't3')

  // Left-side branch swaps Left/Right: ArrowRight -> parent, ArrowLeft -> child
  assert.equal(moveInOutline(two, 't3', 'ArrowRight'), 't1')
  assert.equal(moveInOutline(two, 't3', 'ArrowLeft'), 't6')
  assert.equal(moveInOutline(two, 't6', 'ArrowRight'), 't3')
  // Siblings on left stay on left side (t3 -> t5, never jumping to right-side t4)
  assert.equal(moveInOutline(two, 't3', 'ArrowDown'), 't5')
  assert.equal(moveInOutline(two, 't5', 'ArrowUp'), 't3')

  // Right-side branch keeps Left=parent, Right=child, and stays on right side for siblings
  assert.equal(moveInOutline(two, 't2', 'ArrowLeft'), 't1')
  assert.equal(moveInOutline(two, 't2', 'ArrowRight'), 't7')
  assert.equal(moveInOutline(two, 't2', 'ArrowDown'), 't4')
  assert.equal(moveInOutline(two, 't4', 'ArrowUp'), 't2')

  // Org-chart layout: Up=parent, Down=child, Left/Right=siblings, Home/End=first/last sibling
  const org = layoutOutline(graph, new Set(), { mindLayout: 'org-chart', extraLayout: layoutExtraMindScene })
  assert.equal(org.nodes.get('t1')?.side, 'down')
  assert.equal(moveInOutline(org, 't1', 'ArrowDown'), 't2')
  assert.equal(moveInOutline(org, 't2', 'ArrowUp'), 't1')
  assert.equal(moveInOutline(org, 't2', 'ArrowRight'), 't3')
  assert.equal(moveInOutline(org, 't3', 'ArrowLeft'), 't2')
  assert.equal(moveInOutline(org, 't3', 'ArrowDown'), 't6')
  assert.equal(moveInOutline(org, 't6', 'ArrowUp'), 't3')
  assert.equal(moveInOutline(org, 't3', 'Home'), 't2')
  assert.equal(moveInOutline(org, 't3', 'End'), 't5')
})

test('handleMindKey returns after closing open menu on Escape, expands by side, and honors singleKeyShortcuts', () => {
  const prevEl = globalThis.Element
  globalThis.Element = FakeEl as unknown as typeof Element
  try {
    const graph = outline(projects, multiTasks, { projectId: 1 })
    let scene = layoutOutline(graph, new Set(['t3']), { mindLayout: 'two-sided', extraLayout: layoutExtraMindScene })
    const viewport = new FakeEl('.mind-scroll')
    const log: string[] = []
    let menuIsOpen = true
    let selectedKeys: ReadonlySet<string> | undefined = new Set(['t3'])
    let branch: number | null = 1
    let allowSingle = false
    let searchOpen = false
    let activeKey = 't3'

    const host: MindKeyHost = {
      viewport: () => viewport as unknown as HTMLElement,
      scene: () => scene,
      base: () => graph,
      display: () => graph,
      branch: () => branch,
      inspecting: () => false,
      menuOpen: () => menuIsOpen,
      searchActive: () => searchOpen,
      active: () => activeKey,
      setActive: k => { activeKey = k; log.push('active:' + k) },
      selectedKeys: () => selectedKeys,
      clearSelectedKeys: () => { selectedKeys = undefined; log.push('clearSel') },
      moveRoots: () => [multiTasks[2]],
      inline: () => undefined,
      inlineEditor: () => undefined,
      openingInline: () => false,
      invalidateInlineOpening: () => {},
      busy: () => false,
      help: () => false,
      singleKeyShortcuts: () => allowSingle,
      choose: k => log.push('choose:' + k),
      toggleSelected: () => {},
      toggleOverview: () => log.push('overview'),
      copyBranch: () => {},
      showCompleted: () => {},
      openActions: () => {},
      closeMenu: () => { menuIsOpen = false; log.push('closeMenu') },
      focusViewport: () => log.push('focusVp'),
      start: () => {},
      rename: () => {},
      arrange: () => {},
      toggle: k => log.push('toggle:' + k),
      toggleDone: t => log.push('done:' + t.id),
      openMarks: () => {},
      markTask: () => {},
      focusBranch: () => {},
      requestDelete: () => {},
      selectNone: () => log.push('selectNone'),
      returnToMap: () => { branch = null; log.push('returnToMap') },
      openDetails: () => {},
      toggleDetails: () => {},
    }

    const fire = (key: string, target: FakeEl = new FakeEl('[data-mind-key]', { mindKey: 't3' })) => {
      let stopped = false
      const ev = {
        key, altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, isComposing: false, keyCode: 0,
        repeat: false, defaultPrevented: false, target,
        preventDefault() { this.defaultPrevented = true },
        stopPropagation() { stopped = true },
      }
      handleMindKey(ev as unknown as KeyboardEvent, host)
      return { prevented: ev.defaultPrevented, stopped }
    }

    // Escape with menuOpen closes ONLY the menu and does NOT clear selectedKeys or exit branch!
    assert.deepEqual(fire('Escape'), { prevented: true, stopped: true })
    assert.deepEqual(log, ['closeMenu'])
    assert.equal(menuIsOpen, false)
    assert.equal(selectedKeys?.has('t3'), true)
    assert.equal(branch, 1)

    // Second Escape now clears selectedKeys
    log.length = 0
    assert.deepEqual(fire('Escape'), { prevented: true, stopped: true })
    assert.deepEqual(log, ['closeMenu', 'clearSel'])
    assert.equal(selectedKeys, undefined)

    // When searchActive is true (and menu/inspector/multi-select are closed), Escape MUST bubble to workspaceKeyboard!
    log.length = 0
    searchOpen = true
    assert.deepEqual(fire('Escape'), { prevented: false, stopped: false })
    assert.deepEqual(log, [])
    searchOpen = false

    // When focus is on .mind-scroll with active === root and no branch, Escape bubbles instead of trapping on .mind-scroll!
    branch = null
    activeKey = scene.root.topic.key
    log.length = 0
    assert.deepEqual(fire('Escape', viewport), { prevented: false, stopped: false })
    assert.deepEqual(log, [])
    activeKey = 't3'

    // singleKeyShortcuts=false suppresses 'm' and 'd', while singleKeyShortcuts=true allows them
    log.length = 0
    fire('m'); fire('d')
    assert.deepEqual(log, [])
    allowSingle = true
    fire('m'); fire('d')
    assert.deepEqual(log, ['overview', 'done:3'])

    // Collapsed left-side node expands on ArrowLeft (not ArrowRight)
    log.length = 0
    fire('ArrowLeft')
    assert.deepEqual(log, ['toggle:t3'])

    // Collapsed org-chart node expands on ArrowDown
    scene = layoutOutline(graph, new Set(['t3']), { mindLayout: 'org-chart', extraLayout: layoutExtraMindScene })
    log.length = 0
    fire('ArrowDown')
    assert.deepEqual(log, ['toggle:t3'])
  } finally {
    globalThis.Element = prevEl
  }
})

test('canvasGestures computes exact pinch metrics/delta and supports two-finger touch pinch and Safari gesturechange', () => {
  const m = pinchMetrics({ x: 100, y: 100 }, { x: 160, y: 180 })
  assert.equal(m.distance, 100)
  assert.deepEqual(m.center, { x: 130, y: 140 })
  assert.equal(pinchZoomDelta(0, 100), 0)
  assert.equal(pinchZoomDelta(100, 0), 0)
  const d = pinchZoomDelta(100, 150)
  assert.ok(Math.abs(Math.exp(d) - 1.5) < 1e-12)

  const prevEl = globalThis.Element
  globalThis.Element = FakeEl as unknown as typeof Element
  try {
    const vp = new FakeEl('.mind-scroll')
    const zoom = ref(1)
    const dragging = ref(false)
    const queued: { delta: number; x: number; y: number }[] = []
    const gestures = createCanvasGestures({
      viewport: ref(vp as unknown as HTMLElement),
      zoom, dragging,
      camera: shallowRef({ left: 0, top: 0, width: 800, height: 600 }),
      origin: computed(() => ({ x: 40, y: 20 })),
      extent: computed(() => ({ width: 2000, height: 1500 })),
      scope: computed(() => 'mind:p1'),
      readCamera: () => true,
      focusedCardKey: () => undefined,
      setZoomFocus: () => {},
      onFoldZoomTo: () => {},
      scrolled: () => {},
      schedule: () => {},
      navigate: () => {},
      queueZoom: (delta, x, y) => queued.push({ delta, x, y }),
    })

    // Single touch does not zoom or drag
    gestures.begin({ pointerType: 'touch', pointerId: 1, clientX: 200, clientY: 200, target: vp } as unknown as PointerEvent)
    gestures.pan({ pointerType: 'touch', pointerId: 1, clientX: 240, clientY: 200, target: vp } as unknown as PointerEvent)
    assert.equal(queued.length, 0)
    assert.equal(dragging.value, false)

    // Second touch begins two-pointer pinch (distance = 100, center = 290, 200)
    gestures.begin({ pointerType: 'touch', pointerId: 2, clientX: 340, clientY: 200, target: vp } as unknown as PointerEvent)
    let prevented = false
    // Spread fingers apart to distance = 150 (center = 315, 200) => zoom in by 1.5x
    gestures.pan({
      pointerType: 'touch', pointerId: 2, clientX: 390, clientY: 200, target: vp,
      preventDefault() { prevented = true },
    } as unknown as PointerEvent)
    assert.equal(prevented, true)
    assert.equal(queued.length, 1)
    assert.ok(Math.abs(Math.exp(queued[0].delta) - 1.5) < 1e-9)
    assert.deepEqual({ x: queued[0].x, y: queued[0].y }, { x: 315, y: 200 })

    // Pinch back together to distance = 75 => zoom out by 0.5x
    gestures.pan({ pointerType: 'touch', pointerId: 2, clientX: 315, clientY: 200, target: vp } as unknown as PointerEvent)
    assert.equal(queued.length, 2)
    assert.ok(Math.abs(Math.exp(queued[1].delta) - 0.5) < 1e-9)

    // Lift one touch -> stops pinch cleanly
    gestures.finish({ pointerType: 'touch', pointerId: 2 } as unknown as PointerEvent)
    gestures.pan({ pointerType: 'touch', pointerId: 1, clientX: 260, clientY: 200, target: vp } as unknown as PointerEvent)
    assert.equal(queued.length, 2)
    gestures.finish({ pointerType: 'touch', pointerId: 1 } as unknown as PointerEvent)

    // Safari gesturestart / gesturechange / gestureend fallback
    gestures.gestureStart({ target: vp, scale: 1, preventDefault() {} } as unknown as Event)
    gestures.gestureChange({ target: vp, scale: 1.25, clientX: 420, clientY: 310, preventDefault() {} } as unknown as Event)
    assert.equal(queued.length, 3)
    assert.ok(Math.abs(Math.exp(queued[2].delta) - 1.25) < 1e-9)
    assert.deepEqual({ x: queued[2].x, y: queued[2].y }, { x: 420, y: 310 })
    gestures.gestureEnd()
  } finally {
    globalThis.Element = prevEl
  }
})
