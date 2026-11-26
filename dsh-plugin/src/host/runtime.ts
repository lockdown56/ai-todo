/**
 * The process-lifetime runtime cache.
 *
 * A configuration edit restarts this Loader row while the Host process stays
 * alive, so fetched issues live on `globalThis` under a registered symbol: saving
 * a workspace or branch does not force a fresh GitLab read. Nothing here is
 * persisted — a process restart starts empty and the page syncs again.
 *
 * @module @local/task-board/host/runtime
 */
import { ALL_SCOPE_KEY } from './constants.ts'
import type { BoardState, IssueSummary, ProjectRuntime, Settings } from './types.ts'

/** Registry key; `Symbol.for` keeps one cache across module reloads. */
const STATE_KEY = Symbol.for('@local/task-board/runtime')

/** Read or create the process-lifetime runtime cache. */
export function runtimeState(): BoardState {
  const holder = globalThis as unknown as Record<symbol, BoardState | undefined>
  let state = holder[STATE_KEY]
  if (state === undefined) {
    state = {
      startedAt: Date.now(),
      projects: new Map(),
      details: new Map(),
      candidates: new Map(),
      writeChains: new Map(),
      defaultBranches: new Map(),
      username: undefined,
      defaultWorkspaceId: undefined,
      defaultWorkspaceError: undefined,
      tasks: new Map(),
      openTaskIds: [],
      smartLists: [],
      listGroups: [],
      smartMetaAt: null,
      taskSyncedAt: null,
      taskTruncated: false,
      todoLists: [],
      todoTags: [],
      todoError: null,
      todoStatus: 'ok',
      actionRuns: new Map(),
      actionRunOrder: [],
      issueFilterRun: null,
      seenProjectPaths: [],
    }
    holder[STATE_KEY] = state
  }
  // The symbol survives a module reload, so a cache created by an earlier build
  // of this plugin can be missing fields the current one reads. Filling them in
  // keeps an upgrade without a process restart from failing every read.
  state.actionRuns ??= new Map()
  state.actionRunOrder ??= []
  state.issueFilterRun ??= null
  state.seenProjectPaths ??= []
  return state
}

/**
 * Drop cached project state that is no longer configured.
 *
 * An `all`-scope read owns one record, so per-project records are leftovers. A
 * `list`-scope read keeps only its configured projects, and detail keys are
 * derived from the same path set.
 * @param state - the runtime cache.
 * @param settings - current settings.
 */
export function pruneRuntime(state: BoardState, settings: Settings): void {
  if (settings.scope === 'all') {
    for (const key of [...state.projects.keys()]) {
      if (key !== ALL_SCOPE_KEY) state.projects.delete(key)
    }
    return
  }
  const configured = new Set(settings.projects.map(project => project.path))
  for (const path of [...state.projects.keys()]) {
    if (!configured.has(path)) state.projects.delete(path)
  }
  for (const key of [...state.details.keys()]) {
    if (!configured.has(key.slice(0, key.lastIndexOf('#')))) state.details.delete(key)
  }
  for (const path of [...state.candidates.keys()]) {
    if (!configured.has(path)) state.candidates.delete(path)
  }
}

/** Read or create the runtime record for one project path. */
export function projectRuntime(state: BoardState, path: string): ProjectRuntime {
  let record = state.projects.get(path)
  if (record === undefined) {
    record = {
      issues: [],
      syncedAt: null,
      error: null,
      truncated: false,
      syncing: null,
    }
    state.projects.set(path, record)
  }
  return record
}

/**
 * Every project path this process has read an issue from.
 *
 * The issue cache is replaced by whatever was read last, so a narrow filter
 * would otherwise make every other project disappear from the picker and from
 * `all`-scope resolution. This set only grows, so those keep working.
 * @param state - the runtime cache.
 * @returns the paths, sorted.
 */
export function seenProjects(state: BoardState): string[] {
  const paths = new Set<string>(state.seenProjectPaths)
  for (const record of state.projects.values()) {
    for (const issue of record.issues) {
      if (issue.project !== '') paths.add(issue.project)
    }
  }
  return [...paths].sort()
}

/**
 * Remember the projects a freshly read issue list mentions.
 * @param state - the runtime cache.
 * @param issues - the issues just read.
 */
export function rememberProjects(state: BoardState, issues: IssueSummary[]): void {
  const known = new Set(state.seenProjectPaths)
  for (const issue of issues) {
    if (issue.project !== '' && !known.has(issue.project)) {
      known.add(issue.project)
      state.seenProjectPaths.push(issue.project)
    }
  }
}

/**
 * Serialize writes per issue so two edits cannot interleave.
 * @param state - the runtime cache.
 * @param key - issue key.
 * @param operation - the write to run after the previous one settles.
 * @returns the operation's own result.
 */
export function withWriteLock<T>(
  state: BoardState,
  key: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = state.writeChains.get(key) ?? Promise.resolve()
  const next = previous.then(operation, operation)
  const settled = next.then(() => undefined, () => undefined)
  state.writeChains.set(key, settled)
  void settled.then(() => {
    if (state.writeChains.get(key) === settled) state.writeChains.delete(key)
  })
  return next
}
