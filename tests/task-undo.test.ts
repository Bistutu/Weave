import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Change, Task } from '../web/src/model.ts'
import { createTaskUndoHistory, isCreationUndo } from '../web/src/taskUndo.ts'
import { undoForCreation, undoForGroupPlacement, undoForMutation } from '../web/src/taskUndoActions.ts'
import { undoForCreationReplay, undoForRestore } from '../web/src/taskHistoryReplay.ts'
import { taskFeedback } from '../web/src/taskWrites.ts'

const moved: Task = {
  id: 3, version: 4, projectId: 2, parentId: 10, position: 100,
  title: '原主题', status: 'doing', owner: '', dependsOn: [1],
}
const previousPlacement = { projectId: 1, parentId: 0, beforeId: 4 }
const previousStatus = { kind: 'status' as const, id: 3, version: 4, value: 'review' as const }

test('reports the action that was applied across direct writes, undo and redo', () => {
  const position = { kind: 'placement', value: previousPlacement } as const
  const rename = { kind: 'title', value: '新主题' } as const
  assert.equal(taskFeedback(moved, { kind: 'delete' }), '已删除任务')
  assert.equal(taskFeedback(moved, position), '已移动主题')
  assert.equal(taskFeedback(moved, position, 'undo'), '已恢复原位置')
  assert.equal(taskFeedback(moved, position, 'redo'), '已重做移动')
  assert.equal(taskFeedback(moved, rename), '已保存')
  assert.equal(taskFeedback(moved, rename, 'redo'), '已重做任务修改')
  assert.equal(taskFeedback(moved, previousStatus, 'undo'), '已撤销状态变更')
  assert.equal(taskFeedback(moved, previousStatus), '改为待验收')
  assert.equal(taskFeedback(moved, { kind: 'status', value: 'done' }), '已标记完成')
  assert.equal(taskFeedback({ ...moved, status: 'done' }, previousStatus), '已重新打开')
})

test('keeps a late image acknowledgement in history without advancing task versions', () => {
  const history = createTaskUndoHistory()
  const earlier = history.record({ revision: 10 }, previousStatus)!
  const inverse = { kind: 'images' as const, id: moved.id, imageIds: [7, 8], attach: false }
  const added = history.record({ revision: 9 }, inverse)!
  assert.equal(history.get('undo'), added)
  const redone = history.record({ revision: 11 }, { ...inverse, attach: true }, added)
  assert.equal(history.get('redo'), redone)
  assert.equal(history.get('undo'), earlier)
  assert.equal(history.matches(earlier, moved), true)
  history.cut(12)
  assert.equal(history.record({ revision: 11 }, inverse), undefined)
  assert.equal(history.get('undo'), undefined)
})

test('honors a workspace history reset even before history is created', () => {
  const history = createTaskUndoHistory(10)
  const image = { kind: 'images' as const, id: moved.id, imageIds: [7], attach: false }
  assert.equal(history.record({ revision: 9 }, image), undefined)
  assert.equal(history.record({ revision: 10 }, previousStatus), undefined)
  assert.equal(history.get('undo'), undefined)
  const action = history.record({ revision: 11 }, image)
  assert.ok(action)
  assert.equal(history.get('undo'), action)
})

test('replays creation as one step and verifies every member after local edits', () => {
  const history = createTaskUndoHistory()
  const earlier = history.record({ revision: 10 }, previousStatus)!
  const a = { ...moved, id: 8, version: 1 }
  const b = { ...a, id: 9 }
  const create = { revision: 11, tasks: [a, b] }
  const action = undoForCreation(create, 'receipt')!
  assert.ok(action)
  assert.equal(undoForCreation({ ...create, replayed: true }, 'receipt'), undefined)
  assert.equal(undoForCreation({ revision: 11 }, 'receipt'), undefined)
  assert.equal(undoForCreation(create), undefined)
  const step = history.record(create, action)!
  if (!isCreationUndo(step)) assert.fail('expected a creation step')
  const title = history.record({ revision: 12 }, { kind: 'title', id: b.id, version: 2, value: b.title })!
  history.record({ revision: 13 }, { kind: 'title', id: b.id, version: 3, value: '已撤回的编辑' }, title)
  const live = new Map([[a.id, a], [b.id, { ...b, version: 3 }]])
  const versions = history.replayCreation(step, live)!
  assert.deepEqual(versions, [{ id: 8, version: 1 }, { id: 9, version: 3 }])
  assert.equal(history.replayCreation(step, new Map([[a.id, a], [b.id, { ...b, version: 4 }]])), undefined)
  const removal = { revision: 14, removedTasks: [8, 9] }
  assert.equal(undoForCreationReplay(step, versions, { ...removal, removedTasks: [8] }), undefined)
  assert.equal(undoForCreationReplay(step, versions, { ...removal, removedTasks: [9, 8] }), undefined)
  const redo = history.record(removal, undoForCreationReplay(step, versions, removal)!, step)!
  if (!isCreationUndo(redo)) assert.fail('expected a creation restore step')
  assert.equal(history.get('undo'), earlier)
  assert.equal(history.replayCreation(redo, live), undefined)
  const archived = history.replayCreation(redo, new Map())!
  assert.deepEqual(archived, [{ id: 8, version: 2 }, { id: 9, version: 4 }])
  const restored = { revision: 15, tasks: [{ ...a, version: 3 }, { ...b, version: 5 }] }
  assert.equal(undoForCreationReplay(redo, archived, create), undefined)
  const returned = history.record(restored, undoForCreationReplay(redo, archived, restored)!, redo)!
  if (!isCreationUndo(returned)) assert.fail('expected a created batch to be reversible again')
  assert.deepEqual(history.replayCreation(returned, new Map(restored.tasks.map(task => [task.id, task]))), [
    { id: 8, version: 3 }, { id: 9, version: 5 },
  ])
})

test('replays a whole group against the committed versions and preserves earlier edits', () => {
  const history = createTaskUndoHistory()
  const status = history.record({ revision: 10 }, { ...previousStatus, id: 4, version: 2 })!
  const change: Change = {
    revision: 11, tasks: [{ ...moved, version: 5 }, { ...moved, id: 4, version: 3 }],
    previousMoves: [
      { ...previousPlacement, tasks: [{ id: 3, version: 5 }] },
      { projectId: 3, parentId: 32, tasks: [{ id: 4, version: 3 }] },
    ],
  }
  const inverse = undoForGroupPlacement(moved.id, change)!
  assert.equal(undoForGroupPlacement(999, change), undefined)
  assert.equal(undoForGroupPlacement(moved.id, { revision: 11, tasks: change.tasks }), undefined)
  const step = history.record(change, inverse)!
  assert.equal(step.kind, 'group-placement')
  if (step.kind !== 'group-placement') assert.fail('expected a move group')
  assert.equal(history.matches(step, moved), false)
  const tasks = new Map(change.tasks!.map(task => [task.id, task]))
  assert.deepEqual(history.replayMoves(step, tasks), change.previousMoves)
  assert.equal(history.replayMoves(step, new Map([[3, tasks.get(3)!]])), undefined)
  const changed = new Map(tasks)
  changed.set(4, { ...tasks.get(4)!, version: 4 })
  assert.equal(history.replayMoves(step, changed), undefined)
  const restored = change.tasks!.map(task => ({ ...task, version: task.version + 1 }))
  const restoredReceipt: Change = {
    revision: 12, tasks: restored,
    previousMoves: [{ projectId: 2, parentId: 10, tasks: restored.map(({ id, version }) => ({ id, version })) }],
  }
  const redo = history.record(restoredReceipt, undoForGroupPlacement(moved.id, restoredReceipt)!, step)!
  assert.equal(redo.kind, 'group-placement')
  if (redo.kind !== 'group-placement') assert.fail('expected a redo move group')
  assert.deepEqual(history.replayMoves(redo, new Map(restored.map(task => [task.id, task]))), restoredReceipt.previousMoves)
  assert.equal(history.get('undo'), status)
  assert.equal(history.matches(status, restored[1]), true)
})

test('creates an inverse from the committed version and original sibling position', () => {
  const change: Change = { revision: 12, reload: true, tasks: [moved], previousPlacement }
  const before = { ...moved, ...previousPlacement, version: 3 }
  assert.deepEqual(undoForMutation('placement', before, change),
    { kind: 'placement', id: moved.id, version: moved.version, value: previousPlacement })
  assert.equal(undoForMutation('placement', { ...before, id: 99 }, change), undefined)
  assert.equal(undoForMutation('placement', before, { revision: 12, tasks: [moved] }), undefined)
  assert.equal(undoForMutation('placement', before, { revision: 12, previousPlacement }), undefined)
})

test('stores the previous status only for a confirmed change', () => {
  const before = { ...moved, version: 3, status: 'review' as const }
  const inverse = (task: Task) => undoForMutation('status', before, { revision: 12, tasks: [task] })
  assert.deepEqual(inverse(moved), previousStatus)
  assert.equal(inverse({ ...moved, id: 2 }), undefined)
  assert.equal(inverse({ ...moved, version: 3 }), undefined)
  assert.equal(inverse({ ...moved, version: 5 }), undefined)
  assert.equal(inverse({ ...moved, status: 'review' }), undefined)
})

test('retains a saved title and ignores an unchanged title receipt', () => {
  const before = { ...moved, version: 3, title: '改名前' }
  assert.deepEqual(undoForMutation('title', before, { revision: 12, tasks: [moved] }),
    { kind: 'title', id: 3, version: 4, value: '改名前' })
  assert.equal(undoForMutation('title', before, { revision: 12, tasks: [{ ...moved, title: before.title }] }), undefined)
})

test('carries the original task details and restores a recorded position when available', () => {
  const before = { ...moved, version: 3, title: '原任务', owner: '组员', notes: '原备注',
    link: 'https://example.com', status: 'review' as const, dependsOn: [7] }
  const value = { projectId: 2, title: '原任务', owner: '组员', notes: '原备注', link: 'https://example.com',
    status: 'review', dependsOn: [7] }
  const inverse = { kind: 'details', id: 3, version: 4, value }
  assert.deepEqual(undoForMutation('details', before, { revision: 12, tasks: [moved] }), inverse)
  const moving = { revision: 12, tasks: [moved], previousPlacement }
  assert.deepEqual(undoForMutation('details', { ...before, projectId: 1 }, moving), {
    ...inverse, value: { ...value, projectId: 1, placement: { parentId: 0, beforeId: 4, afterId: undefined } },
  })
  assert.equal(undoForMutation('details', { ...before, projectId: 1 }, { revision: 12, tasks: [moved] }), undefined)
})

test('replays consecutive writes to one card in both directions', () => {
  const history = createTaskUndoHistory()
  const first = history.record({ revision: 12 }, previousStatus)!
  const placement = { kind: 'placement' as const, id: moved.id, version: 5, value: previousPlacement }
  const second = history.record({ revision: 13 }, placement)!
  assert.equal(history.get('undo'), second)
  assert.equal(history.get('redo'), undefined)
  assert.equal(history.matches(second, { ...moved, version: 5 }), true)

  const undoMove = history.record({ revision: 14 }, { ...placement, version: 6 }, second)!
  assert.equal(history.get('undo'), first)
  assert.equal(history.get('redo'), undoMove)
  assert.equal(history.matches(first, { ...moved, version: 6 }), true)
  const undoStatus = history.record({ revision: 15 }, { ...previousStatus, version: 7, value: 'doing' }, first)!
  assert.equal(history.get('undo'), undefined)
  assert.equal(history.matches(undoStatus, { ...moved, version: 7, status: 'review' }), true)
  const redoStatus = history.record({ revision: 16 }, { ...previousStatus, version: 8 }, undoStatus)!
  assert.equal(history.get('redo'), undoMove)
  assert.equal(history.matches(undoMove, { ...moved, version: 8 }), true)
  const redoMove = history.record({ revision: 17 }, { ...placement, version: 9 }, undoMove)!
  assert.equal(history.get('undo'), redoMove)
  assert.equal(history.get('redo'), undefined)
  assert.equal(history.matches(redoStatus, { ...moved, version: 9 }), true)
})

test('uses each deletion receipt and preserves the earlier edits after restoring', () => {
  const history = createTaskUndoHistory()
  const status = history.record({ revision: 12 }, previousStatus)!
  const deletion: Change = { revision: 13, removedTask: moved.id }
  assert.equal(undoForMutation('delete', moved, { ...deletion, removedTask: 99 }), undefined)
  const restore = history.record(deletion, undoForMutation('delete', moved, deletion)!)!
  assert.deepEqual(restore, { kind: 'restore', command: 'undo', id: moved.id, version: 5, revision: 13 })
  assert.equal(undoForRestore(restore, { revision: 14 }), undefined)
  assert.equal(undoForRestore(restore, { revision: 14, tasks: [{ ...moved, id: 99, version: 6 }] }), undefined)
  assert.equal(undoForRestore(restore, { revision: 14, tasks: [moved] }), undefined)

  const task = { ...moved, version: 6 }
  const returned: Change = { revision: 14, tasks: [task] }
  const redo = history.record(returned, undoForRestore(restore, returned)!, restore)!
  assert.equal(redo.kind, 'delete')
  assert.equal(history.get('undo'), status)
  assert.equal(history.matches(status, task), true)
  assert.equal(history.matches(redo, task), true)
  assert.equal(history.matches(redo, { ...task, version: 7 }), false)

  const removedAgain: Change = { revision: 15, removedTask: moved.id }
  const restoreAgain = history.record(removedAgain, undoForMutation('delete', task, removedAgain)!, redo)!
  assert.equal(restoreAgain.version, 7)
  assert.equal(history.get('undo'), restoreAgain)
  assert.equal(history.get('redo'), undefined)
})

test('counts a moved descendant while rejecting any unaccounted write to it', () => {
  const history = createTaskUndoHistory()
  const child = history.record({ revision: 12 }, previousStatus)!
  const move = { kind: 'placement' as const, id: 10, version: 2, value: previousPlacement }
  const branch = history.record({ revision: 13, movedDescendants: [3] }, move)!
  history.record({ revision: 14, movedDescendants: [3] }, { ...move, version: 3 }, branch)
  assert.equal(history.matches(child, { ...moved, version: 6 }), true)
  assert.equal(history.matches(child, { ...moved, version: 7 }), false)
  assert.equal(history.matches(child, { ...moved, id: 7, version: 6 }), false)
  assert.equal(history.matches(child, { ...moved, status: 'review', version: 6 }), false)
  assert.equal(history.matches(child), false)
  assert.equal(history.discard(child), true)
  assert.equal(history.discard(child), false)
  assert.equal(history.get('undo'), undefined)
  assert.ok(history.get('redo'))
})

test('tracks restored descendants for earlier edits and rejects a stale branch redo', () => {
  const history = createTaskUndoHistory()
  const earlier = history.record({ revision: 12 }, previousStatus)!
  const parent = { ...moved, id: 10, parentId: 0, version: 1 }
  const members = [{ id: moved.id, version: moved.version }]
  const deletion: Change = { revision: 13, removedTask: parent.id, removedTasks: [parent.id, moved.id] }
  assert.equal(undoForMutation('delete', parent, { ...deletion, removedTasks: [parent.id] }, members), undefined)
  const undo = history.record(deletion, undoForMutation('delete', parent, deletion, members)!)!
  if (undo.kind !== 'restore') assert.fail('expected a branch restoration')
  assert.deepEqual(undo.descendants, [{ id: moved.id, version: moved.version + 1 }])
  const restored = { ...moved, version: moved.version + 2 }
  const receipt: Change = { revision: 14, tasks: [{ ...parent, version: 3 }, restored] }
  assert.equal(undoForRestore(undo, { ...receipt, tasks: receipt.tasks!.slice(0, 1) }), undefined)
  const redo = history.record(receipt, undoForRestore(undo, receipt)!, undo)!
  if (redo.kind !== 'delete') assert.fail('expected a branch deletion')
  assert.equal(history.matches(earlier, restored), true)
  assert.deepEqual(history.replayDeletion(redo.descendants!, new Map([[moved.id, restored]])),
    [{ id: moved.id, version: moved.version + 2 }])
  assert.equal(history.replayDeletion(redo.descendants!, new Map([[moved.id, { ...restored, version: restored.version + 1 }]])),
    undefined)
})

test('keeps newer changes across an out-of-order edit receipt and expires discarded redo', () => {
  const history = createTaskUndoHistory()
  history.record({ revision: 11 }, previousStatus)
  const last = history.record({ revision: 13 }, { kind: 'title', id: 4, version: 4, value: '原标题' })!
  assert.equal(history.record({ revision: 12 }, previousStatus), undefined)
  assert.equal(history.record({ revision: 13 }, previousStatus), undefined)
  history.cut(12)
  assert.equal(history.get('undo'), last)
  const undone = history.record({ revision: 14 }, { kind: 'title', id: 4, version: 5, value: '恢复标题' }, last)!
  assert.equal(history.get('undo'), undefined)
  assert.equal(history.get('redo'), undone)
  history.cut(12)
  assert.equal(history.get('redo'), undone)
  const replacement = history.record({ revision: 15 }, { ...previousStatus, id: 5 })!
  assert.equal(history.get('undo'), replacement)
  assert.equal(history.get('redo'), undefined)
  assert.equal(history.record({ revision: 16 }, previousStatus, undone), undefined)
  history.cut(17)
  assert.equal(history.get('undo'), undefined)
  assert.equal(history.get('redo'), undefined)
  assert.equal(history.matches(replacement, { ...moved, id: 5 }), false)
})

test('records and replays project deletion undo/redo without colliding with task localWrites', () => {
  const history = createTaskUndoHistory()
  const archived = history.record({ revision: 20, removedProject: 1, reload: true }, {
    kind: 'restore-project', id: 1, version: 3, taskCount: 5,
  })!
  assert.deepEqual(archived, { kind: 'restore-project', id: 1, version: 3, taskCount: 5, command: 'undo', revision: 20 })
  const restored = history.record({ revision: 21, reload: true }, {
    kind: 'archive-project', id: 1, version: 4, taskCount: 5,
  }, archived)!
  assert.deepEqual(restored, { kind: 'archive-project', id: 1, version: 4, taskCount: 5, command: 'redo', revision: 20 })
  assert.equal(history.get('undo'), undefined)
  assert.equal(history.get('redo'), restored)
  const rearchived = history.record({ revision: 22, removedProject: 1, reload: true }, {
    kind: 'restore-project', id: 1, version: 5, taskCount: 5,
  }, restored)!
  assert.equal(rearchived.version, 5)
  assert.equal(history.get('undo'), rearchived)
})
