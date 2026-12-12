import assert from 'node:assert/strict'
import { test } from 'node:test'
import { initialTaskDestination, taskDestination } from '../web/src/taskCreation.ts'
import type { Project, Task } from '../web/src/model.ts'

const home: Project = { id: 1, name: '工作区', color: 'blue', version: 1 }
const project: Project = { id: 7, name: '交付', color: 'violet', version: 1 }
const branch: Task = {
  id: 7, projectId: 7, parentId: 0, position: 10, title: '原分支', status: 'todo',
  owner: '', dependsOn: [], version: 1,
}

test('uses the focused branch, project or selection and captures unscoped tasks in the inbox', () => {
  assert.deepEqual(initialTaskDestination(1, branch), { projectId: 7, parentId: 7 })
  assert.deepEqual(initialTaskDestination(1, undefined, branch), { projectId: 1, parentId: 0 })
  assert.deepEqual(initialTaskDestination(null, undefined, branch), { projectId: 7, parentId: 0 })
  assert.deepEqual(initialTaskDestination(null), { projectId: 0, parentId: 0 })
})

test('keeps the selected branch identity when it moves and requires a new choice if it disappears', () => {
  const projects = [home, project]
  assert.deepEqual(taskDestination(-7, projects, branch), { projectId: 7, parentId: 7 })
  assert.deepEqual(taskDestination(-7, projects, { ...branch, projectId: 1 }), { projectId: 1, parentId: 7 })
  assert.equal(taskDestination(-7, projects), undefined)
  assert.equal(taskDestination(-6, projects, branch), undefined)
  assert.deepEqual(taskDestination(7, projects, branch), { projectId: 7, parentId: 0 })
  assert.equal(taskDestination(3, projects), undefined)
})

test('resolves a collection destination for creation without moving an edited task there', () => {
  assert.deepEqual(taskDestination(0, [], undefined, true), { projectId: 0, parentId: 0 })
  assert.deepEqual(taskDestination(0, [home], undefined, true), { projectId: 0, parentId: 0 })
  assert.equal(taskDestination(0, []), undefined)
  assert.equal(taskDestination(-7, [home], undefined, true), undefined)
})
