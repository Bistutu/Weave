import { parseView, viewQuery } from './model.ts'
import { defaultPreferences } from './preferences.ts'
import type { Preferences } from './preferences.ts'
import type { MainWorkspaceView } from './workspaceViews.ts'

export const workspaceSessionKey = 'parallel.lastWorkspace'
const routeFields = ['view', 'project', 'branch', 'task', 'filter', 'owner', 'q']
type SessionStorage = Pick<Storage, 'getItem' | 'setItem'>

export function recallWorkspace(storage: SessionStorage, view?: MainWorkspaceView) {
  try {
    const saved = storage.getItem(view ? workspaceSessionKey + '.' + view : workspaceSessionKey)
    if (saved === null) return
    const state = parseView(saved)
    const primary: MainWorkspaceView = state.view === 'board' || state.view === 'map' ? state.view : 'mind'
    if (view && view !== primary || state.filter !== 'all' || state.owner || state.query) return
    // Older routes serialized an implicit dependency view without a view parameter.
    if (viewQuery(state, !saved.startsWith('?view=')) === saved) return { ...state, view: primary } as const
  } catch { /* An unavailable session can still open the workspace. */ }
}

export function launchWorkspace(search: string, preferred: Preferences['startupView'], storage: SessionStorage) {
  const params = new URLSearchParams(search)
  if (params.get('desktop') !== '1' || routeFields.some(field => params.has(field))) return
  let view = preferred
  if (view === 'last') {
    const state = recallWorkspace(storage)
    if (state) return { state, resumed: true }
    try {
      const legacy = storage.getItem('parallel.lastView')
      if (legacy === 'board' || legacy === 'map' || legacy === 'mind') view = legacy
    } catch { /* Restore the default workspace if storage is unavailable. */ }
  }
  return { state: { ...parseView(''), view: view === 'last' ? defaultPreferences.startupView : view }, resumed: false }
}

export function rememberWorkspace(storage: SessionStorage, query: string, view?: MainWorkspaceView) {
  try {
    for (const key of view ? [workspaceSessionKey, workspaceSessionKey + '.' + view] : [workspaceSessionKey]) {
      if (storage.getItem(key) !== query) storage.setItem(key, query)
    }
  } catch { /* The current workspace stays open when storage is unavailable. */ }
}
