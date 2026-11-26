/**
 * Persist and validate the page's settings edits.
 *
 * A save goes through the profile's config editor, and an ordinary (non
 * volatile) config edit restarts this Loader row — so the caller must treat a
 * brief unavailable window as expected and re-read state after it.
 *
 * @module @local/task-board/host/settings-save
 */
import { parseAction } from './actions.ts'
import { parseIssueFilters } from './issue-filters.ts'
import { MAX_ACTIONS, MAX_CHAT_HISTORY, STATES } from './constants.ts'
import { isIssueState, normalizeSettings } from './settings.ts'
import type { BoardState, Settings } from './types.ts'
import { isRecord, text } from './util.ts'

/** The config editor shape this module relies on. */
export interface ConfigEditor {
  edit(entry: unknown, change: (current: Record<string, unknown>) => Record<string, unknown>): Promise<void>
}

/** What this module needs from the plugin. */
export interface SaveDeps {
  rawConfig: Record<string, unknown>
  settings: () => Settings
  state: BoardState
  warn: (message: string) => void
  entry: () => unknown
  editor: () => ConfigEditor | undefined
  /** Replace the resolved settings after a save. */
  setSettings: (next: Settings) => void
  prune: () => void
}

/** The editable fields a save may replace. */
const EDITABLE = ['scope', 'projects', 'autoSyncOnOpen', 'template', 'defaultState', 'assignee', 'chats', 'actions', 'issueFilters'] as const

/**
 * Persist the editable settings through the profile's config editor.
 * @param deps - config, settings, editor, and the post-save hooks.
 * @param next - replacement editable fields.
 * @returns settings after the save.
 */
export async function saveSettings(deps: SaveDeps, next: Record<string, unknown>): Promise<Settings> {
  const entry = deps.entry()
  const editor = deps.editor()
  if (entry === undefined || editor === undefined) {
    throw new Error('This profile cannot persist plugin configuration, so the change was not saved.')
  }
  const merged: Record<string, unknown> = {
    ...deps.rawConfig,
    ...(next.scope === undefined ? {} : { scope: next.scope }),
    ...(next.projects === undefined ? {} : { projects: next.projects }),
    ...(next.autoSyncOnOpen === undefined ? {} : { autoSyncOnOpen: next.autoSyncOnOpen }),
    ...(next.template === undefined ? {} : { template: next.template }),
    ...(next.defaultState === undefined ? {} : { defaultState: next.defaultState }),
    ...(next.assignee === undefined ? {} : { assignee: next.assignee }),
    ...(next.chats === undefined ? {} : { chats: next.chats }),
    ...(next.actions === undefined ? {} : { actions: next.actions }),
    ...(next.issueFilters === undefined ? {} : { issueFilters: next.issueFilters }),
  }
  await editor.edit(entry, (current) => {
    const candidate: Record<string, unknown> = { ...current }
    for (const field of EDITABLE) {
      if (field in merged) candidate[field] = merged[field]
      else delete candidate[field]
    }
    return candidate
  })
  const resolved = normalizeSettings(merged, deps.warn)
  deps.setSettings(resolved)
  deps.prune()
  return resolved
}

/**
 * Validate and normalize one settings save request.
 * @param current - settings in effect before the save.
 * @param body - the request body.
 * @returns the fields to persist.
 */
export function validateSettingsSave(current: Settings, body: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {}
  if (body.scope !== undefined) {
    if (body.scope !== 'all' && body.scope !== 'list') throw new Error('"scope" must be "all" or "list".')
    next.scope = body.scope
  }
  if (body.projects !== undefined) {
    if (!Array.isArray(body.projects)) throw new Error('"projects" must be an array.')
    const seen = new Set<string>()
    const projects: Array<{ path: string; branch: string; workspaceId: string }> = []
    for (const entry of body.projects) {
      const record = isRecord(entry) ? entry : {}
      const path = text(record.path).replace(/^\/+|\/+$/g, '')
      if (!/^[^/\s]+(\/[^/\s]+)+$/.test(path)) throw new Error(`"${path}" is not a group/project path.`)
      if (seen.has(path)) throw new Error(`Project "${path}" is listed twice.`)
      seen.add(path)
      projects.push({
        path,
        branch: text(record.branch),
        workspaceId: text(record.workspaceId),
      })
    }
    next.projects = projects
    if (projects.length === 0 && (next.scope ?? current.scope) !== 'all') {
      throw new Error('Keep at least one project, or switch the scope to "all".')
    }
  }
  if (body.autoSyncOnOpen !== undefined) {
    if (typeof body.autoSyncOnOpen !== 'boolean') throw new Error('"autoSyncOnOpen" must be true or false.')
    next.autoSyncOnOpen = body.autoSyncOnOpen
  }
  if (body.template !== undefined) {
    if (typeof body.template !== 'string') throw new Error('"template" must be text.')
    next.template = body.template
  }
  if (body.defaultState !== undefined) {
    if (!isIssueState(body.defaultState)) throw new Error(`"defaultState" must be one of ${STATES.join(', ')}.`)
    next.defaultState = body.defaultState
  }
  if (body.assignee !== undefined) {
    if (body.assignee !== 'me' && body.assignee !== '') throw new Error('"assignee" must be "me" or empty.')
    next.assignee = body.assignee
  }
  if (body.actions !== undefined) {
    if (!Array.isArray(body.actions)) throw new Error('"actions" must be an array.')
    if (body.actions.length > MAX_ACTIONS) {
      throw new Error(`At most ${MAX_ACTIONS} actions can be defined.`)
    }
    const seen = new Set<string>()
    for (const entry of body.actions) {
      const action = parseAction(entry)
      if (seen.has(action.id)) {
        throw new Error(`Action id "${action.id}" is defined twice; use distinct ids.`)
      }
      seen.add(action.id)
    }
    next.actions = body.actions
  }
  if (body.issueFilters !== undefined) {
    if (!Array.isArray(body.issueFilters)) throw new Error('"issueFilters" must be an array.')
    // Validated against the projects this row may read; a filter that names a
    // project the board cannot read is refused here, not on first use.
    parseIssueFilters(
      body.issueFilters,
      { allowedProjects: current.scope === 'list' ? current.projects.map(entry => entry.path) : null, scope: current.scope },
      () => {},
    )
    next.issueFilters = body.issueFilters
  }
  if (body.chats !== undefined) {
    if (!Array.isArray(body.chats)) throw new Error('"chats" must be an array of session ids.')
    const ids = body.chats.map(entry => text(entry)).filter(entry => entry !== '')
    next.chats = ids.slice(0, MAX_CHAT_HISTORY)
  }
  return next
}
