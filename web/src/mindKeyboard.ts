import { priorities } from './model.ts'
import type { Priority, Task } from './model.ts'
import type { MindNode, MindScene, Outline, TopicAction } from './outline.ts'
import { isComposing, isMac } from './shortcuts.ts'
import { findSpatialNeighbor } from './spatialNavigation.ts'
import type { SpatialDirection } from './spatialNavigation.ts'
import type { PlanFormat } from './branchClipboard.ts'
import type { TaskMarks } from './taskUndo.ts'
import type { InlineEdit } from './inlineDraft.ts'

export function moveInOutline(scene: MindScene, key: string, direction: string): string | undefined {
  const current = scene.nodes.get(key)
  if (!current) return
  const shown = (id: string) => scene.foldedTasks?.get(id) ?? id
  const parent = current.parentKey ? scene.nodes.get(shown(current.parentKey)) : undefined
  const spatialFallback = () => (
    direction === 'ArrowLeft' || direction === 'ArrowRight' || direction === 'ArrowUp' || direction === 'ArrowDown'
      ? findSpatialNeighbor(scene, key, direction as SpatialDirection)
      : undefined
  )
  const parentKey = () => (current.rank < 0 ? (parent?.width ? parent.topic.key : undefined) : parent?.topic.key)
  const firstChildKey = () => {
    if (current.rank < 0) return current.children.map(shown).find(child => scene.nodes.has(child))
    if (current.completed) return scene.outgoing.get(key)?.[0]?.to.topic.key
    return current.children[0] && shown(current.children[0])
  }
  const siblingGroup = () => {
    const raw = current.width === 0 ? current.children
      : current.rank < 0 && scene.headings.length > 1 ? scene.headings.map(node => node.topic.key)
      : parent?.children ?? current.children
    const scoped = parent?.side === 'center' && (current.side === 'left' || current.side === 'right')
      ? raw.filter(id => {
          const s = scene.nodes.get(shown(id))?.side
          return current.side === 'left' ? s === 'left' : s !== 'left'
        })
      : raw
    return scene.foldedTasks ? [...new Set(scoped.map(shown))] : scoped
  }
  const moveSibling = (step: -1 | 1 | 'home' | 'end') => {
    const group = siblingGroup()
    if (step === 'home') return group[0]
    if (step === 'end') return group.at(-1)
    const ordinal = group.indexOf(key)
    if (ordinal < 0) return step < 0 ? group.at(-1) : group[0]
    return group[ordinal + step] ?? spatialFallback()
  }

  if (current.side === 'down') {
    if (direction === 'ArrowUp') return parentKey() ?? spatialFallback()
    if (direction === 'ArrowDown') return firstChildKey() ?? spatialFallback()
    if (direction === 'Home') return moveSibling('home')
    if (direction === 'End') return moveSibling('end')
    if (direction === 'ArrowLeft') return moveSibling(-1)
    if (direction === 'ArrowRight') return moveSibling(1)
    return undefined
  }
  if (current.side === 'left') {
    if (direction === 'ArrowRight') return parentKey() ?? spatialFallback()
    if (direction === 'ArrowLeft') return firstChildKey() ?? spatialFallback()
  } else if (current.side === 'center') {
    if (direction === 'ArrowLeft') {
      const leftChild = current.children.map(shown).find(id => scene.nodes.get(id)?.side === 'left')
      return leftChild ?? parentKey() ?? spatialFallback()
    }
    if (direction === 'ArrowRight') {
      const rightChild = current.children.map(shown).find(id => {
        const s = scene.nodes.get(id)?.side
        return s !== undefined && s !== 'left'
      })
      return rightChild ?? firstChildKey() ?? spatialFallback()
    }
  } else if (direction === 'ArrowRight' || direction === 'ArrowLeft') {
    if (direction === 'ArrowLeft') return parentKey() ?? spatialFallback()
    return firstChildKey() ?? spatialFallback()
  }

  if (direction === 'Home') return moveSibling('home')
  if (direction === 'End') return moveSibling('end')
  return moveSibling(direction === 'ArrowUp' ? -1 : 1)
}

export interface MindKeyHost {
  viewport: () => HTMLElement | undefined
  scene: () => MindScene
  base: () => Outline
  display: () => Outline
  branch: () => number | null
  inspecting: () => boolean
  menuOpen?: () => boolean
  searchActive?: () => boolean
  active: () => string
  setActive: (key: string) => void
  selectedKeys: () => ReadonlySet<string> | undefined
  clearSelectedKeys: () => void
  moveRoots: () => readonly Task[]
  inline: () => InlineEdit | undefined
  inlineEditor: () => { composing: { value: boolean }; commit: () => unknown; cancel: () => void } | undefined
  openingInline: () => unknown
  invalidateInlineOpening: () => void
  busy: () => boolean
  help: () => boolean
  singleKeyShortcuts?: () => boolean
  choose: (key: string, focus?: boolean, keepSelection?: boolean) => void
  toggleSelected: (key: string, keyboard?: boolean) => void
  toggleOverview: () => void
  copyBranch: (format: PlanFormat) => void
  cloneBranch?: () => void
  showCompleted: (node: MindNode) => void
  openActions: (key: string, target: Element) => void
  closeMenu: () => void
  focusViewport: () => void
  start: (action: 'before' | 'after' | 'child', key: string) => void
  rename: (task: Task) => void
  arrange: (action: TopicAction, key: string) => void
  toggle: (key: string) => void
  toggleDone: (task: Task) => void
  openMarks: (key: string, target: Element) => void
  markTask: (task: Task, marks: TaskMarks) => void
  focusBranch: () => void
  requestDelete: (task: Task) => void
  selectNone: () => void
  returnToMap: () => void
  openDetails: (id: number) => void
  toggleDetails: (id: number) => void
}

export function handleMindKey(event: KeyboardEvent, ctx: MindKeyHost) {
  const target = event.target
  if (event.defaultPrevented || !(target instanceof Element)) return
  const { key: pressed, altKey: alt, metaKey: meta, ctrlKey: ctrl, shiftKey: shift } = event
  const composing = isComposing(event)
  const consume = () => { event.preventDefault(); event.stopPropagation() }
  if (ctx.inline()) {
    const editor = ctx.inlineEditor()
    if (!target.matches('[data-topic-editor]') || !editor) return
    if (composing || editor.composing.value) return event.stopPropagation()
    if (pressed === 'Enter' && !shift) { consume(); void editor.commit() }
    else if (pressed === 'Escape') { consume(); editor.cancel() }
    return
  }
  if (composing || ctx.busy() || ctx.help()) return
  if (ctx.openingInline()) { consume(); if (pressed === 'Escape') ctx.invalidateInlineOpening(); return }
  const item = target.closest<HTMLElement>('[data-mind-key]')
  if (!item && target !== ctx.viewport()) return
  const letter = pressed.toLowerCase(), mod = isMac ? meta : ctrl, plain = !alt && !meta && !ctrl, unmod = plain && !shift
  const allowSingleKey = ctx.singleKeyShortcuts ? ctx.singleKeyShortcuts() : ctx.viewport()?.dataset?.singleKeyShortcuts !== 'false'
  const run = (fn: () => void) => { consume(); if (event.repeat && !pressed.startsWith('Arrow')) return; ctx.invalidateInlineOpening(); fn() }
  if (letter === 'm' && unmod && allowSingleKey) return run(ctx.toggleOverview)
  if (letter === 'c' && mod && !alt && !shift && ctx.moveRoots().length) return run(() => ctx.copyBranch('markdown'))
  if (letter === 'd' && mod && !alt && !shift && ctx.moveRoots().length && ctx.cloneBranch) return run(ctx.cloneBranch)
  const scene = ctx.scene()
  const key = item?.dataset.mindKey ?? ctx.active(), node = scene.nodes.get(key)
  if (!node) return
  const task = node.topic.task, foldable = node.topic.children.length > 0 && (!task || key !== scene.root.topic.key)
  if (node.completed && (pressed === 'Enter' || pressed === ' ')) run(() => ctx.showCompleted(node))
  else if ((pressed === 'ContextMenu' || (shift && pressed === 'F10')) && item && !node.completed) run(() => ctx.openActions(key, item))
  else if (pressed === 'Escape') {
    if (ctx.menuOpen?.()) {
      run(() => ctx.closeMenu())
      return
    }
    if (ctx.inspecting()) return
    if (ctx.selectedKeys()) {
      run(() => { ctx.closeMenu(); ctx.clearSelectedKeys() })
      return
    }
    if (ctx.searchActive?.()) return
    if (!ctx.branch() && key === scene.root.topic.key && ctx.active() === scene.root.topic.key) return
    run(() => {
      ctx.closeMenu()
      if (ctx.branch()) ctx.returnToMap()
      else { ctx.setActive(scene.root.topic.key); ctx.selectNone(); ctx.focusViewport() }
    })
  } else if (pressed === 'Enter' && !alt && !shift && (meta || ctrl)) { if (task) run(() => ctx.rename(task)) }
  else if (pressed === 'Enter' && plain) {
    run(() => ctx.start(shift ? 'before' : 'after', key))
  } else if (pressed === 'Tab' && item && plain) {
    if (!shift && node.topic.projectId) run(() => ctx.start('child', key))
    else if (shift && task && node.topic.parentKey && ctx.base().topics.get(node.topic.parentKey)?.task) run(() => ctx.arrange('outdent', key))
  } else if (pressed === 'F2' && task) run(() => ctx.rename(task))
  else if (pressed === ' ' && shift && task && plain) run(() => ctx.toggleSelected(key, true))
  else if (pressed === ' ' && foldable && node.width) run(() => ctx.toggle(key))
  else if (alt && !meta && !ctrl && !shift && task && pressed.startsWith('Arrow')) {
    const dir = ({ ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'outdent', ArrowRight: 'indent' } as const)[pressed as 'ArrowUp']
    if (dir) run(() => ctx.arrange(dir, key))
  } else if (unmod && (pressed.startsWith('Arrow') || pressed === 'Home' || pressed === 'End')) {
    run(() => {
      const expandKey = node.side === 'left' ? 'ArrowLeft' : node.side === 'down' ? 'ArrowDown' : 'ArrowRight'
      if ((pressed === expandKey || (node.side === 'center' && pressed === 'ArrowLeft')) && foldable && !node.children.length && !ctx.display().filtered) ctx.toggle(key)
      else {
        const next = moveInOutline(scene, key, pressed)
        if (next) ctx.choose(next, true, Boolean(ctx.selectedKeys()))
      }
    })
  } else if (unmod && task && allowSingleKey && letter === 'd') run(() => ctx.toggleDone(task))
  else if (unmod && task && allowSingleKey && letter === 'i') run(() => ctx.toggleDetails(task.id))
  else if (unmod && task && allowSingleKey && letter === 'e' && item) run(() => ctx.openMarks(key, item))
  else if (unmod && task && allowSingleKey && pressed >= '0' && pressed <= '4') run(() => {
    const p: Priority = pressed === '0' ? '' : priorities[+pressed - 1]
    if ((task.priority ?? '') !== p) ctx.markTask(task, { priority: p })
  })
  else if (unmod && task && allowSingleKey && letter === 'f') run(ctx.focusBranch)
  else if ((pressed === 'Backspace' || pressed === 'Delete') && task && !meta && !ctrl) run(() => ctx.requestDelete(task))
}
