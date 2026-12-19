import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canResetPreferences, isSettingsSection, settingsSectionById, settingsSections } from '../web/src/settingsSections.ts'
import { diagramViewLabels, isWorkspaceView } from '../web/src/workspaceViews.ts'

test('settings section registry validates IDs, metadata, and resettable sections', () => {
  const ids = settingsSections.map(section => section.id)
  assert.deepEqual(ids, ['general', 'canvas', 'motion', 'data', 'sync', 'trash', 'agent', 'shortcuts'])
  for (const section of settingsSections) {
    assert.equal(isSettingsSection(section.id), true)
    assert.equal(settingsSectionById(section.id), section)
  }
  assert.equal(isSettingsSection('unknown'), false)
  assert.equal(isSettingsSection(123), false)
  assert.equal(canResetPreferences('general'), true)
  assert.equal(canResetPreferences('canvas'), true)
  assert.equal(canResetPreferences('motion'), true)
  assert.equal(canResetPreferences('shortcuts'), false)
  assert.equal(canResetPreferences('data'), false)
  assert.equal(canResetPreferences('sync'), false)
  assert.equal(canResetPreferences('trash'), false)
  assert.equal(canResetPreferences('agent'), false)
})

test('workspace view registry exposes diagram ARIA labels for every non-board view', () => {
  for (const key of ['mind', 'map', 'leaves'] as const) {
    assert.equal(isWorkspaceView(key), true)
    assert.ok(diagramViewLabels[key].region.length > 0)
    assert.ok(diagramViewLabels[key].tree.length > 0)
  }
})
