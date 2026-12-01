/**
 * The shapes exchanged inside the Host half.
 *
 * `IssueSummary` and `IssueNote` are also what the board page receives over
 * `/task-board/api`, so they describe the wire as much as the cache. The
 * `*Runtime` records are the process-lifetime cache entries.
 *
 * @module @local/task-board/host/types
 */

/** How the board reads GitLab: one global query, or the configured projects. */
export type Scope = 'all' | 'list'

/** Accepted issue-list state filter. */
export type IssueState = 'opened' | 'closed' | 'all'

/** One person as the board shows them. */
export interface Person {
  username: string
  name: string
}

/** One configured project entry. */
export interface ProjectEntry {
  path: string
  branch: string
  workspaceId: string
}

/** One task priority name accepted by the row configuration. */
export type TaskPriorityName = 'none' | 'low' | 'medium' | 'high'

/** A task's workflow status: 0 todo, 1 doing, 3 review, 2 done. */
export type TaskStatus = 0 | 1 | 2 | 3

/** The GitLab issue a task was created from, or later linked to. */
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
  /** The user's own description, with the source block removed. */
  description: string
  link: TaskLink | null
  status: TaskStatus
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

/** One AI 清单 list, as the picker needs it. */
export interface TodoListMeta {
  id: string
  name: string
  color: string
  systemType: string
  groupId: string | null
  taskCount: number
}

/** One AI 清单 tag, as the picker needs it. */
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

/** One AI 清单 smart list, normalized for the board. */
export interface SmartListMeta {
  id: string
  name: string
  color: string
  sourceListIds: string[]
  sourceGroupIds: string[]
  filters: SmartListFilters
  taskCount: number
}

/** Intake for one smart list save; every field is untrusted. */
export interface SmartListSaveInput {
  name?: unknown
  color?: unknown
  sourceListIds?: unknown
  sourceGroupIds?: unknown
  filters?: unknown
}

/** What an action does when it runs: a shell SOP, or a session prompt. */
export type ActionKind = 'command' | 'session'

/** One shell step of a command action. */
export interface ActionRunStepDefinition {
  name: string
  kind: 'run'
  run: string
  timeoutMs: number
}

/** One human confirmation gate of a command action. */
export interface ActionConfirmStepDefinition {
  name: string
  kind: 'confirm'
  confirm: string
}

/** One step of a command action. */
export type ActionStepDefinition = ActionRunStepDefinition | ActionConfirmStepDefinition

/** Fields both action kinds share. */
interface ActionBase {
  id: string
  name: string
  description: string
  /** Empty means the board's default workspace. */
  workspaceId: string
}

/** A deterministic SOP the Host executes step by step. */
export interface CommandAction extends ActionBase {
  kind: 'command'
  /** Working directory, relative to the workspace root; empty is its root. */
  cwd: string
  env: Record<string, string>
  steps: ActionStepDefinition[]
}

/** A prompt opened as a session draft in one workspace. */
export interface SessionAction extends ActionBase {
  kind: 'session'
  prompt: string
  agentPreset: string
}

/** One action as the row configuration defines it. */
export type ActionDefinition = CommandAction | SessionAction

/** Lifecycle of one step inside a run. */
export type ActionStepStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'cancelled'

/** Lifecycle of one run. */
export type ActionRunStatus = 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled'

/** One step's observed state and retained output. */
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

/** The workspace an action resolves to, or the reason it resolves to none. */
export interface ActionWorkspace {
  workspaceId: string
  path: string
  title: string
  error: string | null
}

/** One action as the snapshot exposes it: definition, workspace, and last run. */
export interface ActionSummary {
  id: string
  name: string
  description: string
  kind: ActionKind
  /** The configured workspace id, empty when the action uses the default. */
  workspaceId: string
  /** The workspace id the action resolves to, empty when it resolves to none. */
  resolvedWorkspaceId: string
  workspacePath: string
  workspaceTitle: string
  /** Non-null when the workspace could not be resolved. */
  workspaceError: string | null
  /** Command steps, in order; empty for a session action. */
  steps: Array<{ name: string; kind: 'run' | 'confirm' }>
  /** Session prompt; empty for a command action. */
  prompt: string
  agentPreset: string
  cwd: string
  lastRun: Pick<ActionRun, 'id' | 'status' | 'startedAt' | 'endedAt' | 'error'> | null
  /** The run in flight or waiting for confirmation, if any. */
  activeRunId: string | null
}

/** Resolved row configuration; every field is present after normalization. */
export interface Settings {
  gitlabHost: string
  glabCommand: string
  timeoutMs: number
  maxIssues: number
  autoSyncOnOpen: boolean
  defaultState: IssueState
  template: string
  scope: Scope
  assignee: '' | 'me'
  defaultWorkspacePath: string
  chats: string[]
  projects: ProjectEntry[]
  /** AI 清单 integration: false turns the task side off. */
  todoEnabled: boolean
  todoApiUrl: string
  todoList: string
  todoPriority: TaskPriorityName
  todoTimeoutMs: number
  todoTitlePrefix: boolean
  taskTemplate: string
  /** SOPs the action tab runs; each is either a shell flow or a session prompt. */
  actions: ActionDefinition[]
  /** Saved issue filters the Issue view offers, in configuration order. */
  issueFilters: IssueFilterDefinition[]
}

/** One issue as the list column and the model tools see it. */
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

/**
 * One node of a filter rule: a group, or one condition. A node is a group when
 * it carries `items`, which is also how the stored YAML stays free of a
 * discriminator field a user would have to write.
 */
export type IssueRuleNode = IssueRuleGroup | IssueCondition

/** A rule node that combines its children with one logical operator. */
export interface IssueRuleGroup {
  op: 'and' | 'or'
  items: IssueRuleNode[]
}

/** One condition of a filter rule. */
export interface IssueCondition {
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
  /** Empty means the reads the row configuration selects. */
  projects: string[]
  rule: IssueRuleGroup
}

/** Intake for one filter save; every field is untrusted. */
export interface IssueFilterSaveInput {
  filterId?: unknown
  name?: unknown
  projects?: unknown
  rule?: unknown
}

/**
 * One conjunction of a rule: the conditions one GitLab read can carry at once,
 * because GitLab has no parameter for a disjunction.
 */
export interface IssueFilterClause {
  state: string
  labels: string[]
  excludeLabels: string[]
  assignee: string
  excludeAssignee: string
  assigneeNone: boolean
  assigneeAny: boolean
  author: string
  excludeAuthor: string
  milestone: string
  excludeMilestone: string
  milestoneNone: boolean
  milestoneAny: boolean
  due: string
  updatedAfter: string
  updatedBefore: string
  createdAfter: string
  createdBefore: string
  search: string
  searchIn: string[]
  confidential: string
  type: string
  iids: string[]
  excludeIids: string[]
}

/** The parsed form of one filter: its definition plus the reads it expands to. */
export interface ParsedIssueFilter {
  definition: IssueFilterDefinition
  clauses: IssueFilterClause[]
  /** A stable digest of the rule, so a cache knows which filter produced it. */
  digest: string
}

/** The outcome of one filter read. */
export interface IssueFilterRun {
  filterId: string | null
  name: string
  digest: string
  syncedAt: number
  truncated: boolean
}

/** Cached issue list of one sync target. */
export interface ProjectRuntime {
  issues: IssueSummary[]
  syncedAt: number | null
  error: string | null
  truncated: boolean
  syncing: Promise<ProjectRuntime> | null
}

/** One issue read with its description and recent comments. */
export interface DetailRuntime {
  issue: IssueSummary
  descriptionTruncated: boolean
  notes: IssueNote[]
  notesTruncated: boolean
  fetchedAt: number
}

/** Label, milestone, and member candidates of one project. */
export interface CandidateRuntime {
  labels: Array<{ name: string; color: string }>
  milestones: Array<{ id: number; title: string; state: string }>
  members: Array<{ id: number; username: string; name: string }>
  fetchedAt: number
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
export interface BoardSnapshot {
  panelId: string
  apiPath: string
  gitlabHost: string
  scope: Scope
  autoSyncOnOpen: boolean
  defaultState: IssueState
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
  /** The AI 清单 side: every unfinished task the board tracks. */
  tasks: TaskSummary[]
  /** Linked task totals, including completed tasks, by project#iid. */
  linkedTaskCounts: Record<string, number>
  /** Configured projects a new issue can be created in. */
  issueProjects: string[]
  lists: TodoListMeta[]
  tags: TodoTagMeta[]
  taskSyncedAt: number | null
  taskTruncated: boolean
  agentRuns: AgentRunCard[]
  agentRunsError: string | null
  agentHistoryHasMore: boolean
  smartLists: SmartListMeta[]
  groups: ListGroupMeta[]
  /** `disabled` means the row config turns the task side off. */
  todoStatus: 'ok' | 'unavailable' | 'disabled'
  todoError: string | null
  todoSettings: {
    list: string
    priority: TaskPriorityName
    titlePrefix: boolean
  }
  /** Every action the row defines, with the workspace and last run it resolves to. */
  actions: ActionSummary[]
  /** Every saved issue filter, in configuration order. */
  issueFilters: IssueFilterDefinition[]
  /** The filter the cached issue list came from; null when it is unfiltered. */
  issueFilterRun: IssueFilterRun | null
}

/** Prompt text plus the context JSON the page copies. */
export interface PromptResult {
  prompt: string
  context: { project: string; branch: string; issue: string; prompt: string }
}

/** Process-lifetime cache shared across Loader restarts of this row. */
export interface BoardState {
  startedAt: number
  projects: Map<string, ProjectRuntime>
  details: Map<string, DetailRuntime>
  candidates: Map<string, CandidateRuntime>
  writeChains: Map<string, Promise<void>>
  defaultBranches: Map<string, string>
  username: string | undefined
  defaultWorkspaceId: string | null | undefined
  defaultWorkspaceError: string | null | undefined
  /** AI 清单 tasks by id, the ids the board shows, and their metadata. */
  tasks: Map<string, TaskSummary>
  openTaskIds: string[]
  smartLists: SmartListMeta[]
  listGroups: ListGroupMeta[]
  smartMetaAt: number | null
  taskSyncedAt: number | null
  taskTruncated: boolean
  todoLists: TodoListMeta[]
  todoTags: TodoTagMeta[]
  todoError: string | null
  todoStatus: 'ok' | 'unavailable' | 'disabled'
  /** Command-action runs by id, newest kept per action; a restart settles them. */
  actionRuns: Map<string, ActionRun>
  /** Run ids in creation order, oldest first. */
  actionRunOrder: string[]
  /** The filter the cached issue list came from, when it came from one. */
  issueFilterRun: IssueFilterRun | null
  /**
   * Every project path ever seen, grown by syncs and filter reads alike. The
   * issue cache itself is replaced by whatever was read last, so without this
   * set one narrow filter would hide every other project from the picker and
   * make their issue details unresolvable.
   */
  seenProjectPaths: string[]
}

/** Outcome of preparing the configured default workspace. */
export interface WorkspaceOutcome {
  path: string
  workspaceId: string | null
  created: boolean
  error: string | null
}

/** One filter set a natural-language request may forward to GitLab. */
export interface IssueFilters {
  project?: unknown
  search?: unknown
  label?: unknown
  milestone?: unknown
  assignee?: unknown
  state?: unknown
  updatedAfter?: unknown
  refresh?: unknown
}

/** One issue edit request. */
export interface UpdateInput {
  project?: unknown
  iid?: unknown
  patch?: {
    title?: unknown
    description?: unknown
    addLabels?: unknown
    removeLabels?: unknown
    assigneeIds?: unknown
    milestoneId?: unknown
    stateEvent?: unknown
  } | null
}

/** One comment request. */
export interface CommentInput {
  project?: unknown
  iid?: unknown
  body?: unknown
}

/** One issue-create request. */
export interface CreateIssueInput {
  project?: unknown
  title?: unknown
  description?: unknown
}

/** One prompt request. */
export interface PromptInput {
  project?: unknown
  iid?: unknown
  branch?: unknown
  extra?: unknown
}

/** Task prompt text plus the context JSON the page copies. */
export interface TaskPromptResult {
  prompt: string
  context: Record<string, string>
}

/** One task create request; a project/iid pair links it to an existing issue. */
export interface TaskCreateInput {
  title?: unknown
  description?: unknown
  listId?: unknown
  priority?: unknown
  dueAt?: unknown
  allDay?: unknown
  project?: unknown
  iid?: unknown
  /** Create a GitLab issue for a standalone task, in `issueProject`. */
  createIssue?: unknown
  issueProject?: unknown
}

/** One task update request. */
export interface TaskUpdateInput {
  taskId?: unknown
  title?: unknown
  description?: unknown
  listId?: unknown
  priority?: unknown
  dueAt?: unknown
  allDay?: unknown
  clearDue?: unknown
  status?: unknown
}

/** One task prompt request. */
export interface TaskPromptInput {
  taskId?: unknown
  branch?: unknown
  extra?: unknown
}

/** The GitLab JSON the normalizers accept; every field is untrusted. */
export type GitLabJson = Record<string, unknown>
