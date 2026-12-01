/**
 * Fixed bounds and defaults shared by the Host half.
 *
 * These are not configuration: every row-editable value lives in
 * `normalizeSettings`, which reads the row config and falls back to the
 * constants here. Keeping them in one module means a limit named in a tool
 * description and the check enforcing it cannot drift apart.
 *
 * @module @local/task-board/host/constants
 */

/** Main-panel and sidebar-entry id shared with the Client half. */
export const PANEL_ID = 'task-board'

/** Same-origin JSON API served by the web carrier for the board page. */
export const API_PATH = '/task-board/api'

/** Defaults and bounds for the run-time options. */
export const DEFAULT_HOST = 'git.inspursail.com'
export const DEFAULT_GLAB = 'glab'
export const DEFAULT_TIMEOUT_MS = 30_000
export const MIN_TIMEOUT_MS = 5_000
export const MAX_TIMEOUT_MS = 120_000
export const DEFAULT_MAX_ISSUES = 300
export const MIN_MAX_ISSUES = 1
export const MAX_MAX_ISSUES = 2_000

/** Most board conversations remembered for reconnecting. */
export const MAX_CHAT_HISTORY = 20

/** Issue-list page size; GitLab caps a page at 100. */
export const PAGE_SIZE = 100

/** Hard cap on pages one sync walks, independent of `maxIssues`. */
export const MAX_PAGES = 50

/** Retained note count and the per-field display limits. */
export const NOTES_PAGE_SIZE = 30
export const MAX_DESCRIPTION_BYTES = 200 * 1024
export const MAX_NOTE_BYTES = 20 * 1024

/** Subprocess capture limits. */
export const MAX_OUTPUT_BYTES = 8 * 1024 * 1024
export const MAX_STDERR_BYTES = 256 * 1024
export const GLAB_GRACE_MS = 2_000

/** Guard rail for request bodies. */
export const MAX_BODY_BYTES = 1024 * 1024

/** Field limits accepted by GitLab for issue edits. */
export const MAX_TITLE_LENGTH = 255
export const MAX_TEXT_LENGTH = 1_000_000

/** Accepted issue-list state filters. */
export const STATES = ['opened', 'closed', 'all'] as const

/** Candidate-list cap for labels, milestones, and members. */
export const MAX_CANDIDATES = 500

/** Most description characters kept in a list row for local filtering. */
export const MAX_LIST_DESCRIPTION = 2_000

/** The runtime key for the one global issue list, distinct from any project path. */
export const ALL_SCOPE_KEY = '*'

/** AI 清单 HTTP seam: deadline bounds. */
export const DEFAULT_TODO_TIMEOUT_MS = 15_000
export const MIN_TODO_TIMEOUT_MS = 3_000
export const MAX_TODO_TIMEOUT_MS = 60_000

/**
 * How long one task read keeps answering before the board reads again.
 *
 * The AI 清单 desktop app writes to the same server, so the board cannot treat
 * its cache as authoritative: lists, smart lists, and tasks are re-read once
 * this window elapses. A manual refresh always reads immediately. Reads are
 * cheap now that they are plain HTTP, so the window only bounds staleness.
 */
export const TODO_FRESH_MS = 30_000

/** Cache caps for tasks and their text fields. */
export const MAX_TASKS = 200
export const MAX_TASK_TITLE = 500
export const MAX_TASK_DESCRIPTION = 20_000

/** Most characters one checklist item title may carry. */
export const MAX_CHECKLIST_TITLE = 500

/** Priorities accepted by the row configuration, and what the API stores. */
export const TASK_PRIORITIES = ['none', 'low', 'medium', 'high'] as const
export const PRIORITY_VALUES: Record<(typeof TASK_PRIORITIES)[number], number> = {
  none: 0,
  low: 1,
  medium: 3,
  high: 5,
}

/** The task statuses the board renders; 2 (done) leaves the board. */
export const DONE_TASK_STATUS = 2
export const TASK_STATUSES = [0, 1, 3] as const

/** Separator and label of the source block kept at a task description's end. */
export const TODO_LINK_SEPARATOR = '---'
export const TODO_LINK_LABEL = 'GitLab: '

/** Bounds for the actions a user or the assistant defines. */
export const MAX_ACTIONS = 50
export const MAX_ACTION_NAME = 80
export const MAX_ACTION_DESCRIPTION = 300
export const MAX_ACTION_STEPS = 20
export const MAX_ACTION_STEP_NAME = 80
export const MAX_ACTION_SCRIPT_BYTES = 8 * 1024
export const MAX_ACTION_CONFIRM = 300
export const MAX_ACTION_PROMPT_BYTES = 8 * 1024
export const MAX_ACTION_ENV = 20
export const MAX_ACTION_ENV_VALUE = 1024

/** Per-step deadline the runner applies when a step names none. */
export const DEFAULT_ACTION_STEP_TIMEOUT_MS = 600_000
export const MIN_ACTION_STEP_TIMEOUT_MS = 5_000
export const MAX_ACTION_STEP_TIMEOUT_MS = 3_600_000
export const ACTION_KILL_GRACE_MS = 3_000

/** One step's log cap and the total a single run may retain. */
export const MAX_ACTION_STEP_LOG_BYTES = 512 * 1024
export const MAX_ACTION_RUN_LOG_BYTES = 2 * 1024 * 1024

/** Runs kept per action; the page shows the newest few of these. */
export const MAX_ACTION_RUNS_KEPT = 20

/** How often the runner drains a running step's collected streams. */
export const ACTION_LOG_POLL_MS = 250

/** Bounds for the saved issue filters a user or the assistant defines. */
export const MAX_ISSUE_FILTERS = 50
export const MAX_FILTER_NAME = 100
export const MAX_FILTER_DEPTH = 4
export const MAX_FILTER_NODES = 20
export const MAX_FILTER_VALUES = 20

/**
 * Most conjunctions one rule may expand to, and most GitLab reads that
 * conjunctions times targets may cost. Both are checked when a rule is saved or
 * submitted, so an over-broad rule fails at the dialog instead of when the user
 * clicks it and waits for a dozen paginated reads.
 */
export const MAX_FILTER_CLAUSES = 6
export const MAX_FILTER_READS = 12

/**
 * Shortest search GitLab answers. A shorter term matches nothing on this
 * server, so it is rejected while the rule is edited rather than returning an
 * empty board that looks like a broken filter.
 */
export const MIN_FILTER_SEARCH = 3

/** The issue fields a filter condition may address. */
export const FILTER_FIELDS = [
  'state', 'label', 'assignee', 'author', 'milestone',
  'due', 'updated', 'created', 'search', 'confidential', 'type', 'iids',
] as const

/** The operators each field accepts. */
export const FILTER_OPS: Record<(typeof FILTER_FIELDS)[number], readonly string[]> = {
  state: ['is'],
  label: ['has_all', 'has_any', 'has_none'],
  assignee: ['is', 'is_none', 'is_any', 'has_none'],
  author: ['is', 'has_none'],
  milestone: ['is', 'is_none', 'is_any', 'has_none'],
  due: ['is'],
  updated: ['after', 'before'],
  created: ['after', 'before'],
  search: ['contains'],
  confidential: ['is'],
  type: ['is'],
  iids: ['has_all', 'has_none'],
}

/** The due-date values GitLab accepts. */
export const FILTER_DUE_VALUES = [
  '0', 'any', 'today', 'tomorrow', 'overdue', 'week', 'month', 'next_month_and_previous_two_weeks',
] as const

/** The issue types GitLab accepts. */
export const FILTER_TYPE_VALUES = ['issue', 'incident', 'test_case', 'task'] as const

/** Where a search condition looks. */
export const FILTER_SEARCH_IN = ['title', 'description'] as const
