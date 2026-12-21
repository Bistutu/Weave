import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canResetPreferences, isSettingsSection, settingsSectionById, settingsSectionGroups, settingsSections } from '../web/src/settingsSections.ts'
import { diagramViewLabels, isDailyWorkspaceView, isMainWorkspaceView, isWorkspaceView, sidebarViewEntries } from '../web/src/workspaceViews.ts'

test('settings section registry validates IDs, groups, metadata, and resettable sections', () => {
  const ids = settingsSections.map(section => section.id)
  assert.deepEqual(ids, ['general', 'canvas', 'motion', 'data', 'sync', 'trash', 'agent', 'shortcuts'])
  assert.deepEqual(settingsSectionGroups.map(group => group.id), ['preferences', 'workspace', 'integrations'])
  for (const section of settingsSections) {
    assert.equal(isSettingsSection(section.id), true)
    assert.equal(settingsSectionById(section.id), section)
    assert.ok(settingsSectionGroups.some(group => group.id === section.group))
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

test('workspace view registry exposes streamlined views and diagram ARIA labels', () => {
  assert.deepEqual(sidebarViewEntries.map(entry => entry.view), ['mind', 'outline', 'board', 'timeline', 'today'])
  for (const key of ['mind', 'outline', 'board', 'timeline', 'today', 'review'] as const) {
    assert.equal(isWorkspaceView(key), true)
  }
  assert.equal(isWorkspaceView('map'), false)
  assert.equal(isWorkspaceView('leaves'), false)
  assert.equal(isMainWorkspaceView('mind'), true)
  assert.equal(isMainWorkspaceView('outline'), true)
  assert.equal(isMainWorkspaceView('board'), true)
  assert.equal(isMainWorkspaceView('today'), true)
  assert.equal(isMainWorkspaceView('map'), false)
  assert.equal(isMainWorkspaceView('review'), false)
  assert.equal(isDailyWorkspaceView('today'), true)
  assert.equal(isDailyWorkspaceView('review'), true)
  assert.equal(isDailyWorkspaceView('mind'), false)
  assert.ok(diagramViewLabels.mind.region.length > 0)
  assert.ok(diagramViewLabels.mind.tree.length > 0)
})
