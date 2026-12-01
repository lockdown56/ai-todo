/**
 * The board's small browser-local preferences.
 *
 * The view, the scope, and the issue filter a user picks are view state, not
 * configuration: they change often and a save through the plugin configuration
 * would restart the Host row on every click. `localStorage` survives a page
 * refresh and a browser restart, and it is per browser rather than per profile.
 *
 * Every access is guarded: private modes and a disabled storage API throw on
 * read as well as on write, and a board that cannot remember its view state
 * must still work.
 *
 * @module @local/task-board/client/preferences
 */

/** Storage key of the last board scope. */
const SCOPE_KEY = 'task-board.scope'

/** Storage key of the last issue filter the Issue view showed. */
const FILTER_KEY = 'task-board.issueFilter'

/** Storage key of the view the board showed last time. */
const VIEW_KEY = 'task-board.view'

/** Storage key of the agent cards whose checklist the user collapsed. */
const CHECKLIST_COLLAPSED_KEY = 'task-board.checklistCollapsed'

/** Most collapsed agent card ids remembered, so the entry cannot grow forever. */
const MAX_CHECKLIST_COLLAPSED = 200

/** The storage, when this browser exposes one. */
function storage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

/**
 * Read the scope the board showed last time.
 * @returns the stored scope, or an empty string when there is none.
 */
export function readScope(): string {
  try {
    const value = storage()?.getItem(SCOPE_KEY)
    return typeof value === 'string' ? value : ''
  } catch {
    return ''
  }
}

/**
 * Remember the scope the board is showing.
 * @param scope - the picker value; an empty string forgets it.
 */
export function writeScope(scope: string): void {
  try {
    if (scope === '') storage()?.removeItem(SCOPE_KEY)
    else storage()?.setItem(SCOPE_KEY, scope)
  } catch {
    // A browser that refuses to persist still works for this page view.
  }
}

/**
 * Read the issue filter the Issue view showed last time.
 * @returns a `filter:<id>` value, or an empty string for the unfiltered list.
 */
export function readIssueFilter(): string {
  try {
    const value = storage()?.getItem(FILTER_KEY)
    return typeof value === 'string' ? value : ''
  } catch {
    return ''
  }
}

/**
 * Remember the issue filter the Issue view is showing.
 * @param value - the picker value; an empty string forgets it.
 */
export function writeIssueFilter(value: string): void {
  try {
    if (value === '') storage()?.removeItem(FILTER_KEY)
    else storage()?.setItem(FILTER_KEY, value)
  } catch {
    // A browser that refuses to persist still works for this page view.
  }
}

/** Every board view, in header order. */
const VIEWS = ['tasks', 'agents', 'issues', 'actions'] as const
export type BoardView = typeof VIEWS[number]

/**
 * Read the view the board showed last time.
 * @returns the stored view, or `tasks` when there is none or it is unknown.
 */
export function readView(): BoardView {
  try {
    const value = storage()?.getItem(VIEW_KEY)
    return value !== null && value !== undefined && (VIEWS as readonly string[]).includes(value)
      ? value as BoardView
      : 'tasks'
  } catch {
    return 'tasks'
  }
}

/**
 * Remember the view the board is showing.
 * @param view - the view the header switched to.
 */
export function writeView(view: BoardView): void {
  try {
    storage()?.setItem(VIEW_KEY, view)
  } catch {
    // A browser that refuses to persist still works for this page view.
  }
}

/**
 * Read the agent cards whose checklist was left collapsed.
 * @returns run ids, most recently collapsed last.
 */
export function readChecklistCollapsed(): string[] {
  try {
    const raw = storage()?.getItem(CHECKLIST_COLLAPSED_KEY)
    if (typeof raw !== 'string' || raw === '') return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((value): value is string => typeof value === 'string' && value !== '')
  } catch {
    return []
  }
}

/**
 * Remember whether one agent card's checklist is collapsed.
 * @param runId - the run whose card changed.
 * @param collapsed - true after the user collapses it, false after expanding.
 */
export function rememberChecklistCollapsed(runId: string, collapsed: boolean): void {
  if (runId === '') return
  try {
    const next = readChecklistCollapsed().filter(id => id !== runId)
    if (collapsed) next.push(runId)
    const kept = next.slice(Math.max(0, next.length - MAX_CHECKLIST_COLLAPSED))
    if (kept.length === 0) storage()?.removeItem(CHECKLIST_COLLAPSED_KEY)
    else storage()?.setItem(CHECKLIST_COLLAPSED_KEY, JSON.stringify(kept))
  } catch {
    // A browser that refuses to persist still works for this page view.
  }
}
