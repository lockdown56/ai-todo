/**
 * The types the board page works with.
 *
 * These mirror what `/task-board/api` returns. The page never derives them
 * itself: the Host normalizes GitLab's JSON, so both faces read the same shape.
 *
 * @module @local/task-board/client/types
 */

/** Same-origin JSON API served by the web carrier. */
export const API_PATH = '/task-board/api'

/** Main-panel and sidebar-entry id shared with the Host half. */
export const PANEL_ID = 'task-board'

/** One person as the board shows them. */
export interface Person {
  username: string
  name: string
}

/** One issue row. */
export interface IssueSummary {
  project: string
  iid: number
  title: string
  state: string
  description: string
  labels: string[]
  milestone: string | null
  assignees: Person[]
  author: Person | null
  createdAt: string
  updatedAt: string
  webUrl: string
  userNotesCount: number
  weight: number | null
  dueDate: string | null
  confidential: boolean
}

/** One comment on an issue. */
export interface IssueNote {
  id: number
  body: string
  truncated: boolean
  author: Person | null
  createdAt: string
  system: boolean
}

/** The GitLab issue one task came from. */
export interface TaskLink {
  project: string
  iid: number
  url: string
}

/** One AI 清单 task as the board renders it. */
export interface TaskSummary {
  id: string
  listId: string
  listName: string
  title: string
  description: string
  link: TaskLink | null
  status: 0 | 1 | 2 | 3
  priority: number
  dueAt: string | null
  isAllDay: boolean
  tags: string[]
  itemCount: number
  itemDone: number
  completedAt: string | null
  createdAt: string
  updatedAt: string
}

/** One AI 清单 list. */
export interface TodoListMeta {
  id: string
  name: string
  color: string
  systemType: string
  groupId: string | null
  taskCount: number
}

/** One AI 清单 tag. */
export interface TodoTagMeta {
  id: string
  name: string
  color: string
}

/** One AI 清单 list group. */
export interface ListGroupMeta {
  id: string
  name: string
}

/** The filter set one smart list applies on top of its sources. */
export interface SmartListFilters {
  statuses: string[]
  priorities: number[]
  tagIds: string[]
  date: { mode: string; start: string | null; end: string | null } | null
}

/** One AI 清单 smart list. */
export interface SmartListMeta {
  id: string
  name: string
  color: string
  sourceListIds: string[]
  sourceGroupIds: string[]
  filters: SmartListFilters
  taskCount: number
}

/** The smart list the dialog submits. */
export interface SmartListDraft {
  name: string
  color: string
  sourceListIds: string[]
  sourceGroupIds: string[]
  filters: SmartListFilters
}

/** What an action does: a Host-run flow, or a session prompt. */
export type ActionKind = 'command' | 'session'

/** One step's lifecycle inside a run. */
export type ActionStepStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'cancelled'

/** One run's lifecycle. */
export type ActionRunStatus = 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled'

/** One step of a run, with the output retained so far. */
export interface ActionRunStep {
  index: number
  name: string
  kind: 'run' | 'confirm'
  status: ActionStepStatus
  startedAt: number | null
  endedAt: number | null
  exitCode: number | null
  error: string | null
  log: string
  logTruncated: boolean
}

/** One execution of a command action. */
export interface ActionRun {
  id: string
  actionId: string
  actionName: string
  status: ActionRunStatus
  startedAt: number
  endedAt: number | null
  workspacePath: string
  steps: ActionRunStep[]
  error: string | null
}

/** One action as the snapshot lists it. */
export interface ActionSummary {
  id: string
  name: string
  description: string
  kind: ActionKind
  workspaceId: string
  resolvedWorkspaceId: string
  workspacePath: string
  workspaceTitle: string
  workspaceError: string | null
  steps: Array<{ name: string; kind: 'run' | 'confirm' }>
  prompt: string
  agentPreset: string
  cwd: string
  lastRun: { id: string; status: ActionRunStatus; startedAt: number; endedAt: number | null; error: string | null } | null
  activeRunId: string | null
}

/** One node of a filter rule: a group carries `items`, a condition a `field`. */
export type RuleNode = RuleGroup | RuleCondition

/** A rule node that combines its children with one logical operator. */
export interface RuleGroup {
  op: 'and' | 'or'
  items: RuleNode[]
}

/** One condition of a filter rule. */
export interface RuleCondition {
  field: string
  op: string
  values: string[]
  /** Where a search looks; empty means the title and the description. */
  in: string[]
}

/** One saved issue filter. */
export interface IssueFilterDefinition {
  id: string
  name: string
  projects: string[]
  rule: RuleGroup
}

/** The filter the cached issue list came from. */
export interface IssueFilterRun {
  filterId: string | null
  name: string
  digest: string
  syncedAt: number
  truncated: boolean
}

/** The draft the filter dialog submits. */
export interface IssueFilterDraft {
  filterId?: string
  name: string
  projects: string[]
  rule: RuleGroup
}

/** One checklist item on an agent run, ordered by `sortOrder`. */
export interface AgentRunItem {
  id: string
  title: string
  done: boolean
  sortOrder: number
}

/** One run as displayed in the agent group. */
export interface AgentRunCard {
  id: string
  title: string
  workspaceLabel: string | null
  source: string
  /** The local DSH session this card belongs to; null when the source has none. */
  sessionId: string | null
  /** The link that opens this card's session in another app; null when it has none. */
  openUrl: string | null
  status: 'running' | 'waiting_user' | 'completed'
  changedAt: string
  updatedAt: string
  /** The run's user checklist, already in display order. */
  items: AgentRunItem[]
}

/** The snapshot the page renders. */
export interface Snapshot {
  panelId: string
  apiPath: string
  gitlabHost: string
  scope: 'all' | 'list'
  autoSyncOnOpen: boolean
  defaultState: string
  assignee: '' | 'me'
  defaultWorkspacePath: string
  defaultWorkspaceId: string | null
  chats: string[]
  defaultWorkspaceError: string | null
  template: string
  generatedAt: number
  projects: Array<{ path: string; branch: string; workspaceId: string }>
  syncedAt: number | null
  syncing: boolean
  error: string | null
  truncated: boolean
  issues: IssueSummary[]
  tasks: TaskSummary[]
  linkedTaskCounts?: Record<string, number>
  /** Configured projects a new issue can be created in. */
  issueProjects: string[]
  lists: TodoListMeta[]
  tags: TodoTagMeta[]
  smartLists: SmartListMeta[]
  groups: ListGroupMeta[]
  taskSyncedAt: number | null
  taskTruncated: boolean
  agentRuns: AgentRunCard[]
  agentRunsError: string | null
  agentHistoryHasMore: boolean
  todoStatus: 'ok' | 'unavailable' | 'disabled'
  todoError: string | null
  todoSettings: { list: string; priority: string; titlePrefix: boolean }
  actions: ActionSummary[]
  issueFilters: IssueFilterDefinition[]
  issueFilterRun: IssueFilterRun | null
}

/** One issue read with its description and comments. */
export interface Detail {
  issue: IssueSummary
  descriptionTruncated: boolean
  notes: IssueNote[]
  notesTruncated: boolean
  fetchedAt: number
}

/** Label, milestone, and member candidates of the project an issue belongs to. */
export interface Candidates {
  labels: Array<{ name: string; color: string }>
  milestones: Array<{ id: number; title: string; state: string }>
  members: Array<{ id: number; username: string; name: string }>
  fetchedAt: number
}

/** Local form state for the prompt section. */
export interface PromptState {
  branch: string
  extra: string
  prompt: string
  context: { project: string; branch: string; issue: string; prompt: string } | null
}

/** Local filter state for the list column. */
export interface Filters {
  state: string
  search: string
  assignee: string
  project: string
}

/** Which busy flag a prompt action is showing. */
export interface PromptBusy {
  generating: boolean
  starting: boolean
}

/** The workspace picker's inputs and callback. */
export interface WorkspacePicker {
  choices: Array<{ workspaceId: string; label: string }>
  value: string
  onChange: (workspaceId: string) => void
}

/** One conversation this panel opened. */
export interface ChatEntry {
  sessionId: string
  title: string
  openedAt: number
}

/** A retained Session reference, released when the panel stops showing it. */
export interface SessionReference {
  release?: () => void
}

/** The board's binding to one conversation. */
export interface BoardSession {
  sessionId: string
  reference: SessionReference
}

/** One conversation-workspace source the page reads. */
export interface WorkspaceItem {
  workspaceId: string
  title: string
  path: string
}

/** Task prompt text plus the context JSON the page copies. */
export interface TaskPromptResult {
  prompt: string
  context: Record<string, string>
}

/** A task create/update payload the page submits. */
export interface TaskDraft {
  title: string
  description: string
  listId: string
  priority: string
  dueDate: string
  dueAllDay: boolean
  /** Create a GitLab issue alongside a standalone task. */
  createIssue: boolean
  /** The project a new issue goes to; empty means the board's default. */
  issueProject: string
}

/** The API result envelope. */
export interface ApiEnvelope<T> {
  ok: boolean
  data?: T
  error?: { message?: string }
}
