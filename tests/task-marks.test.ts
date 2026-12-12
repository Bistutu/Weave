import assert from 'node:assert/strict'
import test from 'node:test'
import { copyPlan, readPlan } from '../web/src/branchClipboard.ts'
import { cardMarkersHeight, hasCardMarkers } from '../web/src/cardWidths.ts'
import { matchesPriority, parseView, priorities, priorityLabels, taskQuery, viewQuery } from '../web/src/model.ts'
import type { Project, Task } from '../web/src/model.ts'
import { outline } from '../web/src/outline.ts'
import { changedTaskFields } from '../web/src/taskDraft.ts'
import type { TaskFormValues } from '../web/src/taskDraft.ts'
import { readTaskDraft } from '../web/src/taskDraftRecord.ts'
import { markerGroups, marksFeedback, maxTaskMarkers, normalizeMarker, quickMarkers, toggleMarker, undoForMarks } from '../web/src/taskMarks.ts'
import { undoForMutation } from '../web/src/taskUndoActions.ts'

const baseTask: Task = {
  id: 1, projectId: 1, parentId: 0, position: 100, title: '设计评审',
  status: 'todo', owner: '林', dependsOn: [], version: 2,
}

test('normalizes and toggles emoji markers with max limit', () => {
  assert.ok(quickMarkers.length >= 6)
  assert.ok(markerGroups.length >= 3)
  assert.equal(normalizeMarker('  🔥  '), '🔥')
  assert.equal(normalizeMarker(''), '')
  assert.equal(normalizeMarker('a\nb'), '')
  assert.equal(normalizeMarker('12345678901'), '')
  assert.equal(normalizeMarker('x'.repeat(33)), '')

  assert.equal(toggleMarker([], ''), undefined)
  assert.deepEqual(toggleMarker(undefined, '🔥'), ['🔥'])
  assert.deepEqual(toggleMarker(['🔥', '👍'], '🔥'), ['👍'])
  assert.deepEqual(toggleMarker(['🔥'], '⭐'), ['🔥', '⭐'])

  const full = Array.from({ length: maxTaskMarkers }, (_, i) => String(i + 1))
  assert.equal(toggleMarker(full, '🔥'), undefined)
  assert.equal(toggleMarker(full, '1')?.length, maxTaskMarkers - 1)
})

test('filters and searches tasks by priority and markers', () => {
  const urgentTask: Task = { ...baseTask, priority: 'urgent', markers: ['🔥', '💡'] }
  const plainTask: Task = { ...baseTask, id: 2 }

  assert.equal(priorities.length, 4)
  assert.equal(priorityLabels.urgent, '紧急')
  assert.equal(matchesPriority(plainTask, ''), true)
  assert.equal(matchesPriority(plainTask, 'any'), false)
  assert.equal(matchesPriority(urgentTask, 'any'), true)
  assert.equal(matchesPriority(urgentTask, 'urgent'), true)
  assert.equal(matchesPriority(urgentTask, 'high'), false)

  assert.equal(taskQuery('🔥')(urgentTask), true)
  assert.equal(taskQuery('🔥')(plainTask), false)
  assert.equal(taskQuery('紧急')(urgentTask), true)
  assert.equal(taskQuery('紧急')(plainTask), false)

  const parsed = parseView('?view=mind&priority=urgent')
  assert.equal(parsed.priority, 'urgent')
  assert.equal(viewQuery(parsed), '?view=mind&priority=urgent')
  assert.equal(parseView('?priority=any').priority, 'any')
  assert.equal(parseView('?priority=invalid').priority, '')

  assert.equal(cardMarkersHeight > 0, true)
  assert.equal(hasCardMarkers(urgentTask), true)
  assert.equal(hasCardMarkers(plainTask), false)
})

test('records undo and feedback for marks mutations and drafts', () => {
  const before: Task = { ...baseTask, priority: 'medium', markers: ['👍'] }
  const afterBoth: Task = { ...before, priority: 'urgent', markers: ['👍', '🔥'], version: 3 }
  assert.deepEqual(undoForMarks(before, { revision: 5, tasks: [afterBoth] }), {
    id: 1, version: 3, kind: 'marks', value: { priority: 'medium', markers: ['👍'] },
  })
  assert.equal(undoForMarks(before, { revision: 5, tasks: [{ ...before, version: 3 }] }), undefined)
  assert.deepEqual(undoForMarks({ ...baseTask }, { revision: 5, tasks: [{ ...baseTask, priority: 'high', version: 3 }] }), {
    id: 1, version: 3, kind: 'marks', value: { priority: '' },
  })
  assert.deepEqual(undoForMutation('details', before, { revision: 5, tasks: [afterBoth] }), {
    id: 1, version: 3, kind: 'details', value: {
      projectId: 1, title: '设计评审', status: 'todo', owner: '林', notes: undefined, link: undefined,
      dependsOn: [], priority: 'medium', markers: ['👍'],
    },
  })

  assert.equal(marksFeedback({ priority: 'urgent' }), '已更新重要等级')
  assert.equal(marksFeedback({ markers: ['🔥'] }), '已更新表情标记')
  assert.equal(marksFeedback({ priority: 'medium' }, 'undo'), '已撤销标记修改')
  assert.equal(marksFeedback({ priority: 'urgent' }, 'redo'), '已重做标记修改')

  const original: TaskFormValues = {
    title: '设计评审', location: 1, owner: '林', status: 'todo',
    priority: 'medium', markers: ['👍'], notes: '', link: '', dependsOn: [],
  }
  assert.deepEqual(changedTaskFields(original, { ...original, markers: ['👍'] }), {})
  assert.deepEqual(changedTaskFields(original, { ...original, priority: 'high', markers: ['👍', '🔥'] }), {
    priority: 'high', markers: ['👍', '🔥'],
  })

  const rawDraft = JSON.stringify({
    taskVersion: 2, branchId: 0, savedAt: 100,
    values: { priority: 'urgent', markers: ['🔥', '⭐'] },
  })
  assert.deepEqual(readTaskDraft(rawDraft, 1)?.draft.values, { priority: 'urgent', markers: ['🔥', '⭐'] })
  const invalidPriorityDraft = JSON.stringify({ taskVersion: 2, branchId: 0, values: { priority: 'bad' } })
  assert.equal(readTaskDraft(invalidPriorityDraft, 1), undefined)
  const invalidMarkersDraft = JSON.stringify({ taskVersion: 2, branchId: 0, values: { markers: [''] } })
  assert.equal(readTaskDraft(invalidMarkersDraft, 1), undefined)
})

test('preserves priority and markers in Weave JSON clipboard copy/paste', () => {
  const projects: Project[] = [{ id: 1, name: '产品', color: 'blue', version: 1 }]
  const task: Task = { ...baseTask, priority: 'high', markers: ['🔥', '🎯'] }
  const graph = outline(projects, [task])
  const json = copyPlan(graph, [task], 'json')
  const parsed = readPlan(json)
  assert.equal(parsed[0].priority, 'high')
  assert.deepEqual(parsed[0].markers, ['🔥', '🎯'])
})
