import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inheritsCompletion, taskState, toggledCompletion } from '../web/src/completion.ts'
import { indexTasks, matches, workspaceCounts } from '../web/src/model.ts'
import type { Status, Task } from '../web/src/model.ts'

function task(id: number, status: Status, dependsOn: number[] = [], parentId = 0): Task {
  return { id, title: '任务' + id, projectId: 1, parentId, position: id * 1024, status, version: 1, owner: '', dependsOn }
}

test('unblocks work only when all direct prerequisites finish and blocks it again on reopen', () => {
  const first = task(1, 'doing')
  const second = task(2, 'review')
  const downstream = task(3, 'todo', [1, 2])
  const child = task(4, 'todo', [], 1)
  const doneFirst = { ...first, status: 'done' as const }
  const doneSecond = { ...second, status: 'done' as const }
  const partial = indexTasks([doneFirst, second, downstream, child])
  assert.equal(taskState(downstream, partial), 'blocked')
  assert.equal(taskState(child, partial), 'done')
  assert.equal(inheritsCompletion(child, partial), true)
  assert.equal(child.status, 'todo')
  assert.equal(matches(downstream, 'ready', partial), false)
  const complete = indexTasks([doneFirst, doneSecond, downstream, child])
  assert.equal(taskState(downstream, complete), 'todo')
  assert.equal(matches(downstream, 'ready', complete), true)
  assert.equal(complete.completed.size, 3)
  assert.equal(workspaceCounts([doneFirst, doneSecond, downstream, child], complete).ready, 1)
  assert.equal(toggledCompletion(first.status), 'done')
  const reopened = { ...doneFirst, status: toggledCompletion(doneFirst.status) }
  const open = indexTasks([reopened, doneSecond, downstream, child])
  assert.equal(taskState(downstream, open), 'blocked')
  assert.equal(taskState(child, open), 'todo')
})

test('inherits completion across levels without replacing direct child progress', () => {
  const parent = task(1, 'done')
  const child = task(2, 'review', [], 1)
  const grandchild = task(3, 'waiting', [], 2)
  const explicit = task(4, 'done', [], 1)
  const downstream = task(5, 'todo', [3])
  const done = indexTasks([grandchild, explicit, parent, downstream, child])
  assert.equal(done.completed.get(grandchild.id), parent.id)
  assert.equal(done.completed.get(explicit.id), explicit.id)
  assert.equal(inheritsCompletion(explicit, done), true)
  assert.equal(taskState(downstream, done), 'todo')
  const reopened = indexTasks([{ ...parent, status: 'todo' }, child, grandchild, explicit, downstream])
  assert.equal(inheritsCompletion(explicit, reopened), false)
  assert.deepEqual([child, grandchild, explicit, downstream].map(t => taskState(t, reopened)),
    ['review', 'waiting', 'done', 'blocked'])
})
