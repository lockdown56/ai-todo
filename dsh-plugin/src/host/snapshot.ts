/**
 * The snapshot the board page renders, and project-path resolution.
 *
 * One flat issue list serves both scopes, so the page filters by project instead
 * of switching between two shapes.
 *
 * @module @local/task-board/host/snapshot
 */
import { actionSummaries, workspaceEntries } from './actions.ts'
import type { WorkspaceSource } from './actions.ts'
import { ALL_SCOPE_KEY, API_PATH, PANEL_ID } from './constants.ts'
import type { IssueReads } from './issues.ts'
import { DEFAULT_TEMPLATE } from './prompt.ts'
import { projectRuntime, seenProjects } from './runtime.ts'
import type { TaskReads } from './tasks.ts'
import type { ActionRun, BoardSnapshot, BoardState, ProjectEntry, Settings } from './types.ts'
import { text } from './util.ts'

/** What this module needs from the plugin. */
export interface SnapshotDeps {
  settings: () => Settings
  state: BoardState
  reads: IssueReads
  tasks: TaskReads
  /** Registered workspaces, absent on a profile without the registry. */
  workspaces: () => WorkspaceSource | undefined
  /** One action's runs, newest first. */
  actionRuns: (actionId: string) => ActionRun[]
}

/**
 * Resolve one project path to the entry the board works with. A `list`-scope
 * profile only accepts its configured projects; an `all`-scope profile also
 * accepts any project the current issue list reports.
 * @param deps - settings, cache, and reads.
 * @param path - group/project path.
 * @returns the project entry.
 */
export function requireProject(deps: SnapshotDeps, path: unknown): ProjectEntry {
  const settings = deps.settings()
  const resolved = text(path)
  const configured = settings.projects.find(entry => entry.path === resolved)
  if (configured !== undefined) return configured
  if (settings.scope === 'all' && seenProjects(deps.state).includes(resolved)) {
    return { path: resolved, branch: '', workspaceId: '' }
  }
  throw new Error(
    `Project "${resolved === '' ? '(none)' : resolved}" is not part of this board.`
    + ' Configure it, or switch the board scope to "all".',
  )
}

/**
 * Build the snapshot the page renders.
 * @param deps - settings, cache, and reads.
 * @returns the snapshot.
 */
export function buildSnapshot(deps: SnapshotDeps): BoardSnapshot {
  const settings = deps.settings()
  const state = deps.state
  // A filter may read projects the row's own targets do not list (an `all`-scope
  // filter naming one project, for instance), so while one is active both sets
  // are reported. Without a filter only the row's targets count: records a
  // filter created would otherwise keep feeding a list that no longer reads them.
  const configured = new Map<string, ProjectEntry | null>(
    deps.reads.syncTargets().map(entry => [entry === null ? ALL_SCOPE_KEY : entry.path, entry]),
  )
  const keys = state.issueFilterRun === null
    ? [...configured.keys()]
    : [...new Set([...configured.keys(), ...state.projects.keys()])]
  const targets = keys.map((key) => {
    const project = configured.get(key) ?? null
    const record = projectRuntime(state, key)
    return {
      path: key === ALL_SCOPE_KEY ? '' : key,
      branch: project?.branch ?? '',
      workspaceId: project?.workspaceId ?? '',
      syncedAt: record.syncedAt,
      syncing: record.syncing !== null,
      error: record.error,
      truncated: record.truncated,
      issues: record.issues,
    }
  })
  // One flat issue list serves both scopes, so the page filters by project
  // instead of switching between two shapes.
  const issues = targets.flatMap(target => target.issues)
  const linkedTaskCounts: Record<string, number> = {}
  if (settings.todoEnabled) {
    for (const { link } of state.tasks.values()) {
      if (link === null) continue
      const key = `${link.project}#${link.iid}`
      linkedTaskCounts[key] = (linkedTaskCounts[key] ?? 0) + 1
    }
  }
  const projects = seenProjects(state)
  const branches = new Map(settings.projects.map(entry => [entry.path, entry.branch]))
  const workspaces = new Map(settings.projects.map(entry => [entry.path, entry.workspaceId]))
  return {
    panelId: PANEL_ID,
    apiPath: API_PATH,
    gitlabHost: settings.gitlabHost,
    scope: settings.scope,
    autoSyncOnOpen: settings.autoSyncOnOpen,
    defaultState: settings.defaultState,
    assignee: settings.assignee,
    defaultWorkspacePath: settings.defaultWorkspacePath,
    defaultWorkspaceId: state.defaultWorkspaceId ?? null,
    chats: settings.chats,
    defaultWorkspaceError: state.defaultWorkspaceError ?? null,
    template: settings.template === '' ? DEFAULT_TEMPLATE : settings.template,
    generatedAt: Date.now(),
    projects: projects.map(path => ({
      path,
      branch: branches.get(path) ?? '',
      workspaceId: workspaces.get(path) ?? '',
    })),
    syncedAt: targets.every(target => target.syncedAt === null)
      ? null
      : Math.min(...targets.map(target => target.syncedAt ?? Date.now())),
    syncing: targets.some(target => target.syncing),
    error: targets.find(target => target.error !== null)?.error ?? null,
    truncated: targets.some(target => target.truncated),
    issues,
    tasks: deps.tasks.tasks(),
    linkedTaskCounts,
    // Where a new issue may go: the configured projects, plus every project an
    // `all`-scope read has seen, because those are the paths `requireProject`
    // resolves for writes too.
    issueProjects: [...new Set([
      ...settings.projects.map(entry => entry.path),
      ...(settings.scope === 'all' ? projects : []),
    ])],
    lists: state.todoLists,
    tags: state.todoTags,
    smartLists: state.smartLists,
    groups: state.listGroups,
    taskSyncedAt: state.taskSyncedAt,
    taskTruncated: state.taskTruncated,
    ...buildAgentSnapshot(deps.tasks),
    todoStatus: state.todoStatus,
    todoError: state.todoError,
    todoSettings: {
      list: settings.todoList,
      priority: settings.todoPriority,
      titlePrefix: settings.todoTitlePrefix,
    },
    actions: actionSummaries(
      settings.actions,
      workspaceEntries(deps.workspaces()),
      settings.defaultWorkspacePath,
      deps.actionRuns,
    ),
    issueFilters: settings.issueFilters,
    issueFilterRun: state.issueFilterRun,
  }
}

export function buildAgentSnapshot(tasks: SnapshotDeps['tasks']): Pick<BoardSnapshot, 'agentRuns' | 'agentRunsError' | 'agentHistoryHasMore'> {
  const { items, error, nextCursor } = tasks.agentRuns()
  return { agentRuns: items, agentRunsError: error, agentHistoryHasMore: nextCursor !== null }
}
