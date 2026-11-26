/**
 * Normalize the plugin row's configuration.
 *
 * Every invalid field falls back to its default, so one bad project entry cannot
 * make the whole row fail. Discarded values are reported through the caller's
 * `warn`, which keeps the activation diagnostics with the plugin rather than in
 * this module.
 *
 * @module @local/task-board/host/settings
 */
import {
  DEFAULT_GLAB,
  DEFAULT_HOST,
  DEFAULT_MAX_ISSUES,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_TODO_TIMEOUT_MS,
  MAX_CHAT_HISTORY,
  MAX_MAX_ISSUES,
  MAX_TIMEOUT_MS,
  MAX_TODO_TIMEOUT_MS,
  MIN_MAX_ISSUES,
  MIN_TIMEOUT_MS,
  MIN_TODO_TIMEOUT_MS,
  STATES,
  TASK_PRIORITIES,
} from './constants.ts'
import { parseActions } from './actions.ts'
import { parseIssueFilters } from './issue-filters.ts'
import type { IssueState, ProjectEntry, Settings, TaskPriorityName } from './types.ts'
import { clampInt, expandHome, text } from './util.ts'

/** A host name, optionally with a port. */
const HOST_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.-]*(:\d+)?$/

/** A GitLab group/project path: at least two non-empty segments. */
const PROJECT_PATTERN = /^[^/\s]+(\/[^/\s]+)+$/

/** Whether a value names one of the accepted issue states. */
export function isIssueState(value: unknown): value is IssueState {
  return typeof value === 'string' && (STATES as readonly string[]).includes(value)
}

/** Whether a value names one of the accepted task priorities. */
export function isTaskPriority(value: unknown): value is TaskPriorityName {
  return typeof value === 'string' && (TASK_PRIORITIES as readonly string[]).includes(value)
}

/**
 * Normalize the plugin row's configuration.
 * @param raw - row configuration.
 * @param warn - receives one diagnostic per discarded value.
 * @returns resolved settings.
 */
export function normalizeSettings(
  raw: Record<string, unknown>,
  warn: (message: string) => void,
): Settings {
  const gitlabHost = text(raw.gitlabHost, DEFAULT_HOST)
  if (!HOST_PATTERN.test(gitlabHost)) {
    warn(`gitlabHost "${gitlabHost}" does not look like a host name; using ${DEFAULT_HOST}.`)
  }
  const glabCommand = text(raw.glabCommand, DEFAULT_GLAB)
  const timeoutMs = clampInt(raw.timeoutMs, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, DEFAULT_TIMEOUT_MS)
  const maxIssues = clampInt(raw.maxIssues, MIN_MAX_ISSUES, MAX_MAX_ISSUES, DEFAULT_MAX_ISSUES)
  const autoSyncOnOpen = raw.autoSyncOnOpen !== false
  const defaultState: IssueState = isIssueState(raw.defaultState) ? raw.defaultState : 'opened'
  const template = typeof raw.template === 'string' ? raw.template : ''
  // 'me' asks GitLab for the signed-in user's own issues; '' tracks every issue.
  const assignee = raw.assignee === 'me' ? 'me' : ''
  // A fully qualified directory the board registers and starts sessions in when
  // no project-specific workspace matches. '~' is expanded against the Host home.
  const defaultWorkspacePath = expandHome(text(raw.defaultWorkspacePath))
  // Session ids of the board's own conversations, newest first.
  const chats = Array.isArray(raw.chats)
    ? raw.chats.map(entry => text(entry)).filter(entry => entry !== '').slice(0, MAX_CHAT_HISTORY)
    : []

  // `all` reads every project the signed-in user can see in one global query;
  // `list` reads the projects named below. The list still supplies the branch,
  // workspace, and project chips for those projects.
  const scope = raw.scope === 'all' ? 'all' : 'list'

  const projects: ProjectEntry[] = []
  const seen = new Set<string>()
  const rawProjects = Array.isArray(raw.projects) ? raw.projects : []
  for (const entry of rawProjects) {
    const value = entry as Record<string, unknown> | null
    const path = text(value?.path)
    if (path === '') {
      warn('Ignoring a project entry without a "path".')
      continue
    }
    if (!PROJECT_PATTERN.test(path)) {
      warn(`Ignoring project "${path}": expected a group/project path.`)
      continue
    }
    if (seen.has(path)) {
      warn(`Ignoring duplicate project "${path}".`)
      continue
    }
    seen.add(path)
    projects.push({
      path,
      branch: text(value?.branch),
      workspaceId: text(value?.workspaceId),
    })
  }
  if (scope === 'list' && projects.length === 0) warn('No GitLab projects are configured yet.')

  // AI 清单 seam. The task side stays on unless the row turns it off, so a
  // fresh profile shows tasks without any configuration.
  const todoEnabled = raw.todoEnabled !== false
  const todoApiUrl = text(raw.todoApiUrl)
  if (todoApiUrl !== '' && !/^https?:\/\//.test(todoApiUrl)) {
    warn(`todoApiUrl "${todoApiUrl}" is not an http(s) URL; the default is used instead.`)
  }
  const todoList = text(raw.todoList)
  const todoPriority: TaskPriorityName = isTaskPriority(raw.todoPriority) ? raw.todoPriority : 'none'
  const todoTimeoutMs = clampInt(
    raw.todoTimeoutMs,
    MIN_TODO_TIMEOUT_MS,
    MAX_TODO_TIMEOUT_MS,
    DEFAULT_TODO_TIMEOUT_MS,
  )
  const todoTitlePrefix = raw.todoTitlePrefix !== false
  const taskTemplate = typeof raw.taskTemplate === 'string' ? raw.taskTemplate : ''
  // Actions: one broken entry is dropped and reported, so the board still loads.
  const actions = parseActions(raw.actions, warn)
  // Filters name the projects they read. A `list`-scope row knows them now, but
  // an `all`-scope row reads whole-instance results, so its filter targets are
  // validated when the filter is saved instead of here.
  const issueFilters = parseIssueFilters(
    raw.issueFilters,
    { allowedProjects: scope === 'list' ? projects.map(entry => entry.path) : null, scope },
    warn,
  )

  return {
    gitlabHost: HOST_PATTERN.test(gitlabHost) ? gitlabHost : DEFAULT_HOST,
    glabCommand,
    timeoutMs,
    maxIssues,
    autoSyncOnOpen,
    defaultState,
    template,
    scope,
    assignee,
    defaultWorkspacePath,
    chats,
    projects,
    todoEnabled,
    todoApiUrl: /^https?:\/\//.test(todoApiUrl) ? todoApiUrl : '',
    todoList,
    todoPriority,
    todoTimeoutMs,
    todoTitlePrefix,
    taskTemplate,
    actions,
    issueFilters,
  }
}
