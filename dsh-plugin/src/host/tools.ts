/**
 * The five model-facing tools.
 *
 * Every tool reads and writes through the same operations the page uses, so the
 * assistant and the board can never disagree about what is cached. The page
 * stays the only place an issue is edited by a human; the tools mirror those
 * capabilities rather than adding new ones.
 *
 * @module @local/task-board/host/tools
 */
import {
  parseAction,
  resolveActionWorkspace,
  slugOf,
  uniqueActionId,
} from './actions.ts'
import type { WorkspaceEntry } from './actions.ts'
import { ALL_SCOPE_KEY, MAX_ACTION_STEPS, MAX_ACTIONS, STATES, TASK_STATUSES } from './constants.ts'
import type { GlabApi } from './glab.ts'
import type { IssueReads } from './issues.ts'
import type { PromptDeps } from './prompt.ts'
import { promptFor } from './prompt.ts'
import { projectRuntime } from './runtime.ts'
import type { SmartListFilters, SmartListMeta } from './types.ts'
import { isRuleGroup } from './issue-filters.ts'
import type { IssueFilterOps } from './issue-filters.ts'
import type { SmartListOps } from './smart-lists.ts'
import type { TaskReads } from './tasks.ts'
import { orderTasks } from './tasks.ts'
import type { TaskWrites } from './task-writes.ts'
import type {
  ActionDefinition,
  ActionRun,
  BoardState,
  IssueFilterDefinition,
  IssueFilters,
  IssueRuleNode,
  IssueSummary,
  ProjectEntry,
  Settings,
  TaskPromptResult,
} from './types.ts'
import { clampInt, parseIid, text } from './util.ts'
import type { IssueWrites } from './writes.ts'

/**
 * Render one saved filter for the model, including the rule it stands for.
 * @param filter - the filter to print.
 * @returns one block of lines.
 */
function formatFilter(filter: IssueFilterDefinition): string {
  const rule = (node: IssueRuleNode, depth: number): string[] => {
    const pad = '  '.repeat(depth)
    if (isRuleGroup(node)) {
      return [
        `${pad}${node.op.toUpperCase()}`,
        ...node.items.flatMap(item => rule(item, depth + 1)),
      ]
    }
    const values = node.values.length === 0 ? '' : ` ${node.values.join(', ')}`
    const where = node.in.length > 0 && node.in.length < 2 ? ` (${node.in.join('+')})` : ''
    return [`${pad}- ${node.field} ${node.op}${values}${where}`]
  }
  const projects = filter.projects.length === 0 ? 'the board\'s own targets' : filter.projects.join(', ')
  return [
    `${filter.name} (id ${filter.id}) — reads ${projects}`,
    ...rule(filter.rule, 1),
  ].join('\n')
}

/** One text block carrying the report string. */
const textOutput = {
  schema: { type: 'string' },
  render: (_args: unknown, value: unknown) => [
    { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) },
  ],
}

/**
 * Render one issue list for the model, grouped by project.
 * @param issues - rows to print.
 * @param heading - first line describing what the list is, or null for none.
 * @param note - extra context, such as a truncation warning.
 * @returns the report.
 */
export function formatIssues(
  issues: IssueSummary[],
  heading: string | null,
  note?: string,
): string {
  const lines: string[] = heading === null ? [] : [heading]
  if (note !== undefined && note !== '') lines.push(note)
  const byProject = new Map<string, IssueSummary[]>()
  for (const issue of issues) {
    const path = issue.project === '' ? '(unknown project)' : issue.project
    const bucket = byProject.get(path)
    if (bucket === undefined) byProject.set(path, [issue])
    else bucket.push(issue)
  }
  for (const path of [...byProject.keys()].sort()) {
    const bucket = byProject.get(path) ?? []
    lines.push('', `${path} — ${bucket.length} issues`)
    for (const issue of bucket) {
      const labels = issue.labels.length > 0 ? ` [${issue.labels.join(', ')}]` : ''
      const milestone = issue.milestone === null ? '' : ` @${issue.milestone}`
      const assignees = issue.assignees.length > 0
        ? ` -> ${issue.assignees.map(person => person.username).join(', ')}`
        : ''
      lines.push(
        `- #${issue.iid} ${issue.title} (${issue.state})${labels}${milestone}${assignees} · ${issue.webUrl}`,
      )
    }
  }
  return lines.join('\n').trim()
}

/** What this module needs from the plugin. */
export interface ToolDeps {
  settings: () => Settings
  state: BoardState
  api: GlabApi
  reads: IssueReads
  writes: IssueWrites
  tasks: TaskReads
  taskWrites: TaskWrites
  smartLists: SmartListOps
  taskPrompt: (input: Record<string, unknown>) => Promise<TaskPromptResult>
  prompt: PromptDeps
  requireProject: (path: unknown) => ProjectEntry
  /** Saved issue filters: their reads and the save/delete seam. */
  issueFilters: IssueFilterOps
  /** Action definitions: their runs, the bindable workspaces, and the save seam. */
  actions: {
    runs: (actionId: string) => ActionRun[]
    workspaces: () => WorkspaceEntry[] | undefined
    save: (next: ActionDefinition[]) => Promise<ActionDefinition[]>
  }
}

/** One tool definition in the shape `ctx.tools.register` accepts. */
export interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: typeof textOutput
  execute: (args: Record<string, unknown>) => Promise<string>
}

/**
 * Build the tool definitions bound to this plugin instance.
 * @param deps - the plugin's operations.
 * @returns the definitions, in registration order.
 */
export function createTools(deps: ToolDeps): ToolDefinition[] {
  const { state, reads, writes } = deps

  /** One line describing the cache the tools read, including what produced it. */
  function cacheHeading(): string {
    const settings = deps.settings()
    const record = projectRuntime(
      state,
      settings.scope === 'all' ? ALL_SCOPE_KEY : (settings.projects[0]?.path ?? ''),
    )
    const scopeLabel = settings.scope === 'all' ? 'every project you can see' : 'the configured projects'
    const when = record.syncedAt === null ? 'never synced' : `synced ${new Date(record.syncedAt).toISOString()}`
    const parts = [`GitLab board — ${scopeLabel}`, when, `${record.issues.length} issues`]
    // The cache holds whatever read it last, so say when that was a filter: a
    // report that silently described a filtered list as the board would mislead.
    const run = deps.issueFilters.currentRun()
    if (run !== null) parts.push(`filtered by "${run.name}"`)
    if (record.truncated) parts.push('truncated at the configured cap')
    if (record.error !== null) parts.push(`error: ${record.error}`)
    return parts.join(' · ')
  }

  /**
   * All issues currently cached.
   *
   * An unfiltered board holds exactly the row's targets. A filter may name
   * projects the row does not list (an `all`-scope filter reading one project),
   * so while one is active every populated record counts — reading only the
   * row's targets would report an empty result for a filter that matched.
   */
  function cachedIssues(): IssueSummary[] {
    if (deps.issueFilters.currentRun() !== null) {
      return [...state.projects.values()].flatMap(record => record.issues)
    }
    return reads.syncTargets().flatMap((target) => {
      const key = target === null ? ALL_SCOPE_KEY : target.path
      return projectRuntime(state, key).issues
    })
  }

  /** Resolve the project a single-issue tool addresses. */
  function projectFor(args: Record<string, unknown>): ProjectEntry {
    const settings = deps.settings()
    return deps.requireProject(
      typeof args.project === 'string' && args.project.trim() !== ''
        ? args.project
        : settings.projects.length === 1 ? settings.projects[0]?.path ?? '' : '',
    )
  }

  const syncTool: ToolDefinition = {
    name: 'gitlab_board_sync',
    description: 'Sync GitLab issues through the host glab CLI. Optional filters let a natural-language request narrow the read at the source: search (title and description), project, label, milestone, assignee, state, updatedAfter. With no filters it refreshes everything the board tracks. Read-only against GitLab.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        project: { type: 'string', description: 'Configured project path, or a project seen in all scope. Omit for every project in scope.' },
        search: { type: 'string', description: 'Keyword matched by GitLab in issue titles and descriptions. Use two or more characters for Chinese terms.' },
        label: { type: 'string', description: 'Only issues carrying this exact GitLab label.' },
        milestone: { type: 'string', description: 'Only issues in this milestone, by title.' },
        assignee: { type: 'string', description: 'GitLab username, or "me" for the signed-in user. "all" overrides the configured assignee for this read.' },
        state: { type: 'string', enum: STATES, description: 'Issue state. Defaults to the board configuration.' },
        updatedAfter: { type: 'string', description: 'ISO-8601 instant with timezone, e.g. 2026-11-20T00:00:00+08:00.' },
        refresh: { type: 'boolean', description: 'Default true: replace the board cache with the result. False previews without changing the board.' },
        filterId: { type: 'string', description: 'Read one saved issue filter by id or name, and make it the board\'s current filter. Takes precedence over rule and over the ad-hoc filter arguments.' },
        rule: { type: 'object', description: 'One unsaved rule tree, read once without storing it: { op: "and"|"or", items: [...] } where a leaf is { field, op, values }. Prefer filterId when a saved filter already says what you need.' },
      },
    },
    output: textOutput,
    async execute(args) {
      // A saved filter or a rule tree replaces the whole read: forwarding the
      // single-value arguments on top of them would silently narrow the result,
      // so they are ignored and the report says the filter took over.
      const wantedFilter = text(args.filterId)
      if (wantedFilter !== '') {
        const { filter, run } = await deps.issueFilters.run(wantedFilter)
        const issues = cachedIssues()
        const heading = `Filter "${filter.name}" — ${issues.length} issues`
          + (run.truncated ? ' (truncated at the configured cap)' : '')
        if (issues.length === 0) return `${heading}\n\nThe filter matched no issue.`
        return `${heading}\n\n${formatIssues(issues, null)}`
      }
      if (args.rule !== undefined) {
        const { run } = await deps.issueFilters.runAdhoc(args.rule, args.project === undefined ? [] : [args.project])
        const issues = cachedIssues()
        const heading = `Ad-hoc rule — ${issues.length} issues`
          + (run.truncated ? ' (truncated at the configured cap)' : '')
        if (issues.length === 0) return `${heading}\n\nThe rule matched no issue.`
        return `${heading}\n\n${formatIssues(issues, null)}`
      }
      if (typeof args.project === 'string' && args.project.trim() !== '') deps.requireProject(args.project)
      const targets = reads.syncTargets()
      if (targets.length === 0) throw new Error('No GitLab project is configured in this profile.')
      const filterQuery = deps.api.buildFilterQuery(args as IssueFilters)
      const commit = args.refresh !== false
      const results = await Promise.all(targets.map(entry => reads.syncProject(entry, { filterQuery, commit })))
      const issues = results.flatMap(result => result.issues)
      const preview = !commit
      const heading = preview
        ? 'GitLab preview (board unchanged) — filtered read:'
        : `Sync finished.\n\n${cacheHeading()}`
      if (issues.length === 0 && text(args.search) !== '') {
        return 'No issue matches this keyword. GitLab searches title and description; try a longer or different phrase.'
      }
      return `${heading}\n\n${formatIssues(issues, null)}`
    },
  }

  const issuesTool: ToolDefinition = {
    name: 'gitlab_issues',
    description: 'Read the GitLab issues cached by the board, filtered by project, state, label, assignee, or title text. Call gitlab_board_sync first when the cache is empty.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        project: { type: 'string', description: 'Only issues of this group/repo path. Omit to read every project in scope.' },
        state: { type: 'string', enum: STATES, description: 'Issue state filter. Default all cached issues.' },
        label: { type: 'string', description: 'Only issues carrying this exact label.' },
        assignee: { type: 'string', description: 'Only issues assigned to this GitLab username; "me" means the signed-in user.' },
        search: { type: 'string', description: 'Case-insensitive text to look for, in the title, description, or both.' },
        searchIn: { type: 'string', enum: ['all', 'title', 'description'], description: 'Where to match search. Default all.' },
        milestone: { type: 'string', description: 'Only issues in this milestone, by title.' },
        updatedAfter: { type: 'string', description: 'ISO-8601 instant with timezone; only issues updated at or after it.' },
        limit: { type: 'integer', description: 'Most issues to list overall, 1-200. Default 50.' },
      },
    },
    output: textOutput,
    async execute(args) {
      const settings = deps.settings()
      const limit = clampInt(args.limit, 1, 200, 50)
      const project = typeof args.project === 'string' && args.project.trim() !== ''
        ? deps.requireProject(args.project).path
        : null
      const search = text(args.search).toLowerCase()
      const searchIn = ['all', 'title', 'description'].includes(String(args.searchIn)) ? String(args.searchIn) : 'all'
      const label = text(args.label)
      const milestone = text(args.milestone)
      const assignee = text(args.assignee)
      const wanted = typeof args.state === 'string' && (STATES as readonly string[]).includes(args.state)
        ? args.state
        : null
      const updatedAfter = text(args.updatedAfter)
      if (updatedAfter !== '' && !/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/.test(updatedAfter)) {
        throw new Error('updatedAfter must be an ISO-8601 instant with a timezone, e.g. 2026-11-20T00:00:00+08:00.')
      }
      const afterMs = updatedAfter === '' ? null : Date.parse(updatedAfter)
      const all = cachedIssues()
      const scopeRecord = projectRuntime(
        state,
        settings.scope === 'all' ? ALL_SCOPE_KEY : (settings.projects[0]?.path ?? ''),
      )
      if (all.length === 0 && scopeRecord.syncedAt === null) {
        return 'No GitLab issues are cached yet. Run gitlab_board_sync, or open the GitLab board page and press Sync.'
      }
      const matched = all.filter((issue) => {
        if (project !== null && issue.project !== project) return false
        if (wanted !== null && wanted !== 'all' && issue.state !== wanted) return false
        if (label !== '' && !issue.labels.includes(label)) return false
        if (milestone !== '' && issue.milestone !== milestone) return false
        if (assignee !== '') {
          const target = assignee === 'me' ? (state.username ?? '') : assignee
          if (!issue.assignees.some(person => person.username === target)) return false
        }
        if (afterMs !== null && (!issue.updatedAt || Date.parse(issue.updatedAt) < afterMs)) return false
        if (search !== '') {
          const title = issue.title.toLowerCase()
          const description = (issue.description ?? '').toLowerCase()
          if (searchIn === 'title' && !title.includes(search)) return false
          if (searchIn === 'description' && !description.includes(search)) return false
          if (searchIn === 'all' && !title.includes(search) && !description.includes(search)) return false
        }
        return true
      })
      if (matched.length === 0) {
        return 'No issue matches this filter. Sync again, or relax the state, label, assignee, milestone, or search filter.'
      }
      const shown = matched.slice(0, limit)
      const note = matched.length > shown.length
        ? `showing ${shown.length} of ${matched.length} matches`
        : undefined
      return formatIssues(shown, cacheHeading(), note)
    },
  }

  const issueTool: ToolDefinition = {
    name: 'gitlab_issue',
    description: 'Read one GitLab issue with its description and most recent comments.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['iid'],
      properties: {
        project: { type: 'string', description: 'Group/repo path of the issue, as shown by gitlab_issues.' },
        iid: { type: 'integer', description: 'Issue number as shown in GitLab (the iid).' },
      },
    },
    output: textOutput,
    async execute(args) {
      const project = projectFor(args)
      const detail = await reads.detailOf(project, parseIid(args.iid), { refresh: true })
      const issue = detail.issue
      const lines = [
        `#${issue.iid} ${issue.title}`,
        `${issue.state}${issue.confidential ? ' · confidential' : ''} · ${issue.webUrl}`,
        `milestone: ${issue.milestone ?? '—'} · labels: ${issue.labels.join(', ') || '—'} · assignees: ${issue.assignees.map(person => person.username).join(', ') || '—'}`,
        '',
        detail.descriptionTruncated ? 'Description (truncated):' : 'Description:',
        issue.description.trim() === '' ? '（空）' : issue.description,
      ]
      if (detail.notes.length > 0) {
        lines.push('', `Recent comments${detail.notesTruncated ? ` (latest ${detail.notes.length})` : ''}:`)
        for (const note of detail.notes) {
          const who = note.author === null ? 'unknown' : note.author.username
          const body = note.truncated ? `${note.body}…` : note.body
          lines.push(`- ${note.createdAt} · ${who}${note.system ? ' (system)' : ''}: ${body}`)
        }
      }
      return lines.join('\n')
    },
  }

  const promptTool: ToolDefinition = {
    name: 'gitlab_issue_prompt',
    description: 'Generate the task prompt for one GitLab issue from the board template, plus the JSON context {project, branch, issue, prompt}.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['iid'],
      properties: {
        project: { type: 'string', description: 'Group/repo path of the issue, as shown by gitlab_issues.' },
        iid: { type: 'integer', description: 'Issue number as shown in GitLab (the iid).' },
        branch: { type: 'string', description: 'Target branch. Default is the branch configured for the project.' },
        extra: { type: 'string', description: 'Extra instructions appended under "要求".' },
      },
    },
    output: textOutput,
    async execute(args) {
      const project = projectFor(args)
      const result = await promptFor(deps.prompt, {
        project: project.path,
        iid: args.iid,
        branch: args.branch,
        extra: args.extra,
      })
      return [
        result.prompt,
        '',
        '--- 上下文 JSON ---',
        JSON.stringify(result.context, null, 2),
      ].join('\n')
    },
  }

  const commentTool: ToolDefinition = {
    name: 'gitlab_issue_comment',
    description: 'Append a comment to one GitLab issue. This writes to GitLab as the signed-in user.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['iid', 'body'],
      properties: {
        project: { type: 'string', description: 'Group/repo path of the issue, as shown by gitlab_issues.' },
        iid: { type: 'integer', description: 'Issue number as shown in GitLab (the iid).' },
        body: { type: 'string', description: 'Comment text (GitLab renders Markdown).' },
      },
    },
    output: textOutput,
    async execute(args) {
      const project = projectFor(args)
      const result = await writes.commentIssue({
        project: project.path,
        iid: args.iid,
        body: args.body,
      })
      return `Comment posted${result.url === '' ? '.' : `: ${result.url}`}`
    },
  }

  /** One line describing a task, shared by the task tools. */
  function formatTask(task: ReturnType<typeof deps.tasks.tasks>[number]): string {
    const status = task.status === 1 ? '进行中' : task.status === 3 ? '待审查' : task.status === 2 ? '已完成' : '未开始'
    const priority = task.priority === 5 ? '高' : task.priority === 3 ? '中' : task.priority === 1 ? '低' : '无'
    const issue = task.link === null ? '' : ` · ${task.link.project}#${task.link.iid}`
    const due = task.dueAt === null ? '' : ` · 截止 ${task.dueAt.slice(0, 10)}`
    const items = task.itemCount === 0 ? '' : ` · 检查项 ${task.itemDone}/${task.itemCount}`
    return `- [${status}] ${task.title} (id ${task.id}${issue}${due}${items}; 优先级 ${priority}; 清单 ${task.listName || '—'})`
  }

  const tasksTool: ToolDefinition = {
    name: 'board_tasks',
    description: 'List the AI 清单 tasks the Task board tracks, with their workflow status and the GitLab issue each one came from. Read-only; use board_task_manage to change one.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        status: {
          type: 'string',
          enum: ['all', 'todo', 'doing', 'review'],
          description: 'Which open tasks to list. "all" (default) is 未开始 + 进行中 + 待审查; completed tasks are never listed here.',
        },
        query: { type: 'string', description: 'Case-insensitive text filter over titles and descriptions.' },
        list: { type: 'string', description: 'Only tasks in this AI 清单 list, by name.' },
        limit: { type: 'integer', description: 'Maximum rows to return, 1-100. Default 30.' },
      },
    },
    output: textOutput,
    async execute(args) {
      // Read the API rather than the cache: a task may have moved in AI 清单
      // while the board page was closed, and the model should see that.
      await deps.tasks.refresh()
      const limit = clampInt(args.limit, 1, 100, 30)
      const wanted = typeof args.status === 'string' ? args.status : 'all'
      const search = text(args.query).toLowerCase()
      const list = text(args.list).toLowerCase()
      const statusValue = wanted === 'todo' ? 0 : wanted === 'doing' ? 1 : wanted === 'review' ? 3 : null
      const matched = orderTasks(deps.tasks.tasks().filter((task) => {
        if (statusValue !== null && task.status !== statusValue) return false
        if (list !== '' && task.listName.toLowerCase() !== list) return false
        if (search !== '' && !`${task.title} ${task.description}`.toLowerCase().includes(search)) return false
        return true
      }))
      if (matched.length === 0) {
        return 'No task matches this filter. Open the Task board and create one, or relax the status/list/query filter.'
      }
      const shown = matched.slice(0, limit)
      const lines = [`Task board — ${matched.length} unfinished tasks`]
      if (matched.length > shown.length) lines.push(`showing ${shown.length} of ${matched.length} matches`)
      lines.push('', ...shown.map(formatTask))
      return lines.join('\n')
    },
  }

  const taskManageTool: ToolDefinition = {
    name: 'board_task_manage',
    description: 'Create or change AI 清单 tasks on the Task board: edit fields, move between 未开始/进行中/待审查, complete or reopen, link or unlink the GitLab issue a task came from, and create a GitLab issue together with a new task.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'update', 'status', 'complete', 'reopen', 'link', 'unlink'],
          description: 'Operation to perform. "complete" marks a task done; "status" moves it between 未开始, 进行中, and 待审查.',
        },
        taskId: { type: 'string', description: 'Task id (UUID). Required for every action except create.' },
        title: { type: 'string', description: 'Task title. Required for create; may be changed on update.' },
        description: { type: 'string', description: 'Free-form task description. The GitLab source block is managed automatically.' },
        listId: { type: 'string', description: 'Target list by name or UUID. Default is the configured list or 收集箱.' },
        priority: { type: 'string', enum: ['none', 'low', 'medium', 'high'], description: 'Task priority.' },
        dueAt: { type: 'string', description: 'Due date as an RFC3339 instant with timezone, or empty to clear.' },
        allDay: { type: 'boolean', description: 'Whether the due date is all-day. Default true.' },
        status: { type: 'string', enum: ['todo', 'doing', 'review'], description: 'New workflow status for action "status".' },
        project: { type: 'string', description: 'GitLab group/repo path for create-from-issue or link.' },
        iid: { type: 'integer', description: 'GitLab issue number for create-from-issue or link.' },
        createIssue: { type: 'boolean', description: 'Create a GitLab issue for a standalone task, then link it. Cannot be combined with project/iid.' },
        issueProject: { type: 'string', description: 'Project the new issue goes to, with createIssue. Default is the board\'s first configured project.' },
      },
    },
    output: textOutput,
    async execute(args) {
      const action = String(args.action)
      const payload: Record<string, unknown> = {
        taskId: args.taskId,
        title: args.title,
        description: args.description,
        listId: args.listId,
        priority: args.priority,
        dueAt: args.dueAt,
        allDay: args.allDay,
        project: args.project,
        iid: args.iid,
        createIssue: args.createIssue,
        issueProject: args.issueProject,
      }
      if (action === 'create') {
        const result = await deps.taskWrites.create(payload)
        const made = result.issue === undefined ? '' : ` Created issue ${result.issue.project}#${result.issue.iid}.`
        return `Created task "${result.task.title}" (id ${result.task.id}).${made} Board: ${deps.tasks.tasks().length} unfinished tasks.`
      }
      if (action === 'update') {
        const result = await deps.taskWrites.update(payload)
        return `Updated task "${result.task.title}" (id ${result.task.id}).`
      }
      if (action === 'status') {
        const name = text(args.status)
        const value = name === 'doing' ? 1 : name === 'review' ? 3 : name === 'todo' ? 0 : null
        if (value === null) throw new Error('"status" must be "todo", "doing", or "review".')
        const result = await deps.taskWrites.setStatus(args.taskId, value)
        return `Task "${result.task.title}" (id ${result.task.id}) is now ${name === 'doing' ? '进行中' : name === 'review' ? '待审查' : '未开始'}.`
      }
      if (action === 'complete') {
        const result = await deps.taskWrites.complete(args.taskId)
        return `Completed task "${result.task.title}" (id ${result.task.id}). Board: ${deps.tasks.tasks().length} unfinished tasks.`
      }
      if (action === 'reopen') {
        const result = await deps.taskWrites.reopen(args.taskId)
        return `Reopened task "${result.task.title}" (id ${result.task.id}).`
      }
      if (action === 'link') {
        const result = await deps.taskWrites.link(args.taskId, args.project, args.iid)
        return `Linked task "${result.task.title}" (id ${result.task.id}) to ${result.task.link?.project}#${result.task.link?.iid}.`
      }
      if (action === 'unlink') {
        const result = await deps.taskWrites.unlink(args.taskId)
        return `Unlinked task "${result.task.title}" (id ${result.task.id}).`
      }
      throw new Error(`Unknown action "${action}".`)
    },
  }

  const taskPromptTool: ToolDefinition = {
    name: 'board_task_prompt',
    description: 'Render the task prompt for one AI 清单 task, plus the context JSON. Works with and without a linked GitLab issue.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['taskId'],
      properties: {
        taskId: { type: 'string', description: 'Task id (UUID).' },
        branch: { type: 'string', description: 'Target branch. Default is the project configured for the linked issue.' },
        extra: { type: 'string', description: 'Extra instructions appended under "要求".' },
      },
    },
    output: textOutput,
    async execute(args) {
      const result = await deps.taskPrompt({ taskId: args.taskId, branch: args.branch, extra: args.extra })
      return [
        result.prompt,
        '',
        '--- 上下文 JSON ---',
        JSON.stringify(result.context, null, 2),
      ].join('\n')
    },
  }

  /** Resolve one list name or id against the cached metadata. */
  function listRef(value: unknown): string {
    const ref = text(value)
    const found = deps.state.todoLists.find(list => list.id === ref || list.name.toLowerCase() === ref.toLowerCase())
    if (found === undefined) throw new Error(`Unknown list "${ref}".`)
    return found.id
  }

  /** Resolve one group name or id against the cached metadata. */
  function groupRef(value: unknown): string {
    const ref = text(value)
    const found = deps.state.listGroups.find(group => group.id === ref || group.name.toLowerCase() === ref.toLowerCase())
    if (found === undefined) throw new Error(`Unknown group "${ref}".`)
    return found.id
  }

  /** Resolve one tag name or id against the cached metadata. */
  function tagRef(value: unknown): string {
    const ref = text(value)
    const found = deps.state.todoTags.find(tag => tag.id === ref || tag.name.toLowerCase() === ref.toLowerCase())
    if (found === undefined) throw new Error(`Unknown tag "${ref}".`)
    return found.id
  }

  /** Resolve one smart list by id or name. */
  function smartRef(value: unknown): SmartListMeta {
    const ref = text(value)
    const found = deps.state.smartLists.find(list => list.id === ref || list.name.toLowerCase() === ref.toLowerCase())
    if (found === undefined) throw new Error(`Unknown smart list "${ref}".`)
    return found
  }

  /** Render one smart list for the model. */
  function formatSmartList(list: SmartListMeta): string {
    const listNames = list.sourceListIds.map((id) => {
      const found = deps.state.todoLists.find(entry => entry.id === id)
      return found?.name ?? id
    })
    const groupNames = list.sourceGroupIds.map((id) => {
      const found = deps.state.listGroups.find(entry => entry.id === id)
      return found?.name ?? id
    })
    const sources = [
      ...listNames,
      ...groupNames.map(name => `${name}（整组）`),
    ].join('、')
    const statuses = list.filters.statuses.includes('completed')
      ? list.filters.statuses.length > 1 ? '未完成+已完成' : '已完成'
      : '未完成'
    return `- ${list.name} (id ${list.id}; 来源 ${sources === '' ? '—' : sources}; 状态 ${statuses}; ${list.taskCount} 个任务)`
  }

  const smartListsTool: ToolDefinition = {
    name: 'board_smart_lists',
    description: 'List, create, update, or delete AI 清单 smart lists. A smart list selects tasks from individual lists and whole list groups; a group source is dynamic, so lists added to it later are included automatically.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'update', 'delete'], description: 'Operation to perform.' },
        smartList: { type: 'string', description: 'Smart list id or name. Required for update and delete.' },
        name: { type: 'string', description: 'Smart list name, up to 100 characters.' },
        color: { type: 'string', description: 'Hex color such as "#6C5CE7".' },
        sourceLists: { type: 'array', items: { type: 'string' }, description: 'List names or ids. Omit on update to keep the current list sources.' },
        sourceGroups: { type: 'array', items: { type: 'string' }, description: 'Group names or ids; each includes every list in that group, now and later.' },
        statuses: { type: 'array', items: { type: 'string', enum: ['active', 'completed'] }, description: 'Task statuses the smart list admits. Default active.' },
        priorities: { type: 'array', items: { type: 'string', enum: ['none', 'low', 'medium', 'high'] }, description: 'Priorities to filter by; empty means any.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Tag names or ids to filter by.' },
        dateMode: { type: 'string', enum: ['none', 'overdue', 'today', 'tomorrow', 'this_week', 'next_7_days', 'range'], description: 'Due-date filter.' },
        dateStart: { type: 'string', description: 'YYYY-MM-DD, required with dateMode range.' },
        dateEnd: { type: 'string', description: 'YYYY-MM-DD, required with dateMode range.' },
      },
    },
    output: textOutput,
    async execute(args) {
      const action = String(args.action)
      if (action === 'list') {
        await deps.smartLists.refreshMeta()
        const lists = deps.state.smartLists
        if (lists.length === 0) return 'No smart list yet. Create one with action "create".'
        return [`Smart lists — ${lists.length}`, '', ...lists.map(formatSmartList)].join('\n')
      }
      // Resolve sources and the target against fresh metadata: the AI 清单 app
      // may have renamed or deleted anything since the board last read.
      await deps.smartLists.refreshMeta()
      if (action === 'delete') {
        const smartList = smartRef(args.smartList)
        await deps.smartLists.remove(smartList.id)
        return `Deleted smart list "${smartList.name}".`
      }
      const current = action === 'update' ? smartRef(args.smartList) : null
      const listSources = Array.isArray(args.sourceLists)
        ? args.sourceLists.map(listRef)
        : (current?.sourceListIds ?? [])
      const groupSources = Array.isArray(args.sourceGroups)
        ? args.sourceGroups.map(groupRef)
        : (current?.sourceGroupIds ?? [])
      const filterArgs = args.statuses !== undefined || args.priorities !== undefined
        || args.tags !== undefined || args.dateMode !== undefined
      let filters: SmartListFilters | undefined
      if (filterArgs || current === null) {
        const priorityMap: Record<string, number> = { none: 0, low: 1, medium: 3, high: 5 }
        filters = {
          statuses: Array.isArray(args.statuses) && args.statuses.length > 0
            ? args.statuses.map(entry => String(entry)).filter(entry => entry === 'active' || entry === 'completed')
            : [...(current?.filters.statuses ?? ['active'])],
          priorities: Array.isArray(args.priorities)
            ? args.priorities.map(name => priorityMap[String(name)] ?? 0)
            : [...(current?.filters.priorities ?? [])],
          tagIds: Array.isArray(args.tags) ? args.tags.map(tagRef) : [...(current?.filters.tagIds ?? [])],
          date: text(args.dateMode) === '' || String(args.dateMode) === 'none'
            ? null
            : {
                mode: String(args.dateMode),
                start: text(args.dateStart) || null,
                end: text(args.dateEnd) || null,
              },
        }
      }
      const result = await deps.smartLists.save(current?.id ?? '', {
        name: args.name ?? current?.name ?? '',
        color: args.color ?? current?.color ?? '#6C5CE7',
        sourceListIds: listSources,
        sourceGroupIds: groupSources,
        filters,
      })
      return `${current === null ? 'Created' : 'Updated'} smart list "${result.smartList.name}" (id ${result.smartList.id}; ${result.smartList.taskCount} tasks).`
    },
  }

  const issueFiltersTool: ToolDefinition = {
    name: 'gitlab_issue_filters',
    description: 'List, create, update, or delete the saved issue filters on the Issue view. A filter is a rule tree of "and"/"or" groups whose leaves are conditions on labels, assignee, author, milestone, state, dates, search text, and issue numbers. It is read by GitLab itself, so it can match issues the board has not synced yet.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'update', 'delete', 'run'], description: 'Operation to perform.' },
        filter: { type: 'string', description: 'Saved filter id or exact name. Required for update, delete, and run.' },
        name: { type: 'string', description: 'Filter name, unique on the board, up to 100 characters.' },
        projects: { type: 'array', items: { type: 'string' }, description: 'Projects this filter reads. Omit to read whatever the board row already reads.' },
        rule: {
          type: 'object',
          description: 'The rule tree. A group is { op: "and"|"or", items: [...] }; a leaf is { field, op, values }. Fields: state, label, assignee, author, milestone, due, updated, created, search, confidential, type, iids. Leaf ops per field: label has_all|has_any|has_none, assignee is|is_none|is_any|has_none, milestone is|is_none|is_any|has_none, author is|has_none, state/due/confidential/type is, updated/created after|before, search contains, iids has_all|has_none.',
        },
      },
    },
    output: textOutput,
    async execute(args) {
      const action = String(args.action)
      if (action === 'list') {
        const filters = deps.issueFilters.list()
        if (filters.length === 0) return 'No saved issue filter yet. Create one with action "create".'
        const current = deps.issueFilters.currentRun()
        const head = current === null
          ? 'Saved issue filters — the board currently shows the unfiltered list.'
          : `Saved issue filters — the board currently shows "${current.name}".`
        return [head, '', ...filters.map(formatFilter)].join('\n')
      }
      if (action === 'run') {
        const { filter, run } = await deps.issueFilters.run(args.filter)
        const issues = cachedIssues()
        const heading = `Filter "${filter.name}" — ${issues.length} issues`
          + (run.truncated ? ' (truncated at the configured cap)' : '')
        if (issues.length === 0) return `${heading}\n\nThe filter matched no issue.`
        return `${heading}\n\n${formatIssues(issues, null)}`
      }
      if (action === 'delete') {
        const target = deps.issueFilters.list().find(entry => entry.id === text(args.filter) || entry.name === text(args.filter))
        if (target === undefined) throw new Error(`No saved filter "${text(args.filter)}".`)
        await deps.issueFilters.remove(target.id)
        return `Deleted saved filter "${target.name}".`
      }
      const isUpdate = action === 'update'
      if (isUpdate && text(args.filter) === '') throw new Error('An update needs the filter id or name in "filter".')
      if (!isUpdate && args.rule === undefined) throw new Error('A new filter needs a "rule".')
      const existing = isUpdate
        ? deps.issueFilters.list().find(entry => entry.id === text(args.filter) || entry.name === text(args.filter))
        : undefined
      if (isUpdate && existing === undefined) throw new Error(`No saved filter "${text(args.filter)}".`)
      const saved = await deps.issueFilters.save({
        filterId: existing?.id,
        name: args.name ?? existing?.name,
        projects: args.projects ?? existing?.projects,
        rule: args.rule ?? existing?.rule,
      })
      return `${isUpdate ? 'Updated' : 'Created'} saved filter "${saved.name}" (id ${saved.id}).`
    },
  }

  const actionsTool: ToolDefinition = {
    name: 'board_actions',
    description: 'List the Task board actions: their ids, whether each is a "command" flow the Host runs or a "session" prompt opened in a workspace, the workspace each resolves to, its steps or prompt, and the last run. Also lists the workspaces an action may bind to, so a new action can name one. Read-only.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        actionId: { type: 'string', description: 'Only this action, by id or exact name.' },
        includeCommands: { type: 'boolean', description: 'Default true: include each step\'s full script and a session prompt. False lists structure only, for a large board.' },
      },
    },
    output: textOutput,
    async execute(args) {
      const settings = deps.settings()
      const entries = deps.actions.workspaces()
      const wanted = text(args.actionId).toLowerCase()
      const includeCommands = args.includeCommands !== false
      const selected = wanted === ''
        ? settings.actions
        : settings.actions.filter(action => (
            action.id.toLowerCase() === wanted || action.name.toLowerCase() === wanted
          ))
      if (selected.length === 0) {
        return settings.actions.length === 0
          ? 'No actions are defined yet. Create one with board_action_manage.'
          : `No action matches "${String(args.actionId)}". Use board_actions without an argument to see every id.`
      }
      const lines: string[] = [`Task board actions — ${settings.actions.length} defined`]
      for (const action of selected) {
        const workspace = resolveActionWorkspace(action, entries, settings.defaultWorkspacePath)
        const bound = action.workspaceId === '' ? 'default workspace' : `workspace ${action.workspaceId}`
        lines.push(
          '',
          `## ${action.id} — ${action.name} [${action.kind}]`,
          action.description === '' ? '' : action.description,
          `workspace: ${bound} → ${workspace.error ?? `${workspace.title} (${workspace.path})`}`,
        )
        if (action.kind === 'command') {
          if (action.cwd !== '') lines.push(`cwd: ${action.cwd}`)
          if (Object.keys(action.env).length > 0) {
            lines.push(`env: ${Object.entries(action.env).map(([key, value]) => `${key}=${value}`).join(' ')}`)
          }
          action.steps.forEach((step, index) => {
            if (step.kind === 'confirm') {
              lines.push(`${index + 1}. confirm: ${step.confirm}`)
              return
            }
            lines.push(`${index + 1}. run (timeout ${step.timeoutMs} ms):`)
            if (includeCommands) lines.push(step.run)
          })
        } else {
          lines.push(`agentPreset: ${action.agentPreset === '' ? '(default)' : action.agentPreset}`)
          lines.push('prompt:')
          if (includeCommands) lines.push(action.prompt)
        }
        const runs = deps.actions.runs(action.id)
        const last = runs[0]
        if (last === undefined) {
          lines.push('last run: none')
        } else {
          const when = last.endedAt === null ? 'unfinished' : new Date(last.endedAt).toISOString()
          lines.push(`last run: ${last.status} · ${when}${last.error === null ? '' : ` · ${last.error}`}`)
        }
      }
      lines.push('', 'Bindable workspaces:')
      if (entries === undefined) {
        lines.push('(this profile has no workspace registry; an action without workspaceId uses the default workspace)')
      } else if (entries.length === 0) {
        lines.push('(none registered; omit workspaceId to use the default workspace)')
      } else {
        for (const entry of entries) lines.push(`- ${entry.id} · ${entry.title} · ${entry.path}`)
      }
      lines.push(`default workspace: ${settings.defaultWorkspacePath === '' ? '(not configured)' : settings.defaultWorkspacePath}`)
      return lines.join('\n')
    },
  }

  /** Resolve a workspace selector to a workspace id the action can store. */
  function workspaceIdOf(value: string): string {
    const entries = deps.actions.workspaces()
    if (entries === undefined) {
      throw new Error(
        `This profile has no workspace registry, so "${value}" cannot be resolved. Omit "workspace" to use the default workspace.`,
      )
    }
    const lowered = value.toLowerCase()
    const matches = entries.filter(entry => (
      entry.id.toLowerCase() === lowered || entry.title.toLowerCase() === lowered
    ))
    const byTail = matches.length > 0
      ? []
      : entries.filter(entry => (entry.path.split(/[\\/]/).filter(Boolean).pop() ?? '').toLowerCase() === lowered)
    const found = matches.length > 0 ? matches : byTail
    if (found.length === 0) {
      throw new Error(
        `No workspace matches "${value}". Call board_actions to list workspace ids, or omit "workspace" for the default.`,
      )
    }
    if (found.length > 1) {
      throw new Error(`"${value}" matches ${found.length} workspaces; use an id: ${found.map(entry => entry.id).join(', ')}.`)
    }
    return (found[0] as WorkspaceEntry).id
  }

  /** Render one saved action for the model after a write. */
  function renderSaved(action: ActionDefinition): string {
    const workspace = resolveActionWorkspace(action, deps.actions.workspaces(), deps.settings().defaultWorkspacePath)
    const steps = action.kind === 'command'
      ? `, ${action.steps.length} step${action.steps.length === 1 ? '' : 's'}`
      : ', session prompt'
    return `"${action.name}" (id ${action.id}, ${action.kind}${steps}, workspace ${workspace.error ?? workspace.title})`
  }

  const actionManageTool: ToolDefinition = {
    name: 'board_action_manage',
    description:
      'Create, update, or delete a Task board action. A "command" action is a SOP the Host runs step by step (run scripts, plus "confirm" steps that stop for a click); it needs "steps". A "session" action opens a prompt as a draft in a workspace; it needs "prompt". Both take an optional "workspace" (id, title, or directory name) and fall back to the board\'s default workspace. Use dryRun first: it validates and returns the compiled action without saving. Saving restarts the plugin row, which cancels a running command action.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['create', 'update', 'delete'], description: 'What to do.' },
        actionId: { type: 'string', description: 'Required for update and delete; accepts an id or exact name. For create, an id to use instead of one derived from the name.' },
        name: { type: 'string', description: 'Display name, unique on the board. Required for create.' },
        description: { type: 'string', description: 'One line describing what the action does.' },
        kind: { type: 'string', enum: ['command', 'session'], description: 'Defaults to command on create; unchanged on update unless given.' },
        workspace: { type: 'string', description: 'Workspace id, title, or directory name. Omit for the board default workspace.' },
        cwd: { type: 'string', description: 'Command actions: working directory relative to the workspace root. Omit for the root.' },
        env: { type: 'object', description: 'Command actions: extra environment variables for every step. Replaces the whole map on update.', additionalProperties: { type: 'string' } },
        steps: {
          type: 'array',
          description: `Command actions: 1-${MAX_ACTION_STEPS} ordered steps. Each has "run" (a shell script) or "confirm" (a message), and an optional "timeoutMs". Replaces every step on update.`,
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              name: { type: 'string', description: 'Short step name.' },
              run: { type: 'string', description: 'Shell script to run in the workspace.' },
              confirm: { type: 'string', description: 'Stop and ask for a click before continuing.' },
              timeoutMs: { type: 'integer', description: 'Per-step deadline in ms; default 600000.' },
            },
          },
        },
        prompt: { type: 'string', description: 'Session actions: the SOP text prefilled into the workspace draft.' },
        agentPreset: { type: 'string', description: 'Session actions: optional agent preset id.' },
        dryRun: { type: 'boolean', description: 'Validate and describe the result without saving.' },
      },
    },
    output: textOutput,
    async execute(args) {
      const operation = text(args.action)
      if (operation !== 'create' && operation !== 'update' && operation !== 'delete') {
        throw new Error('"action" must be "create", "update", or "delete".')
      }
      const current = deps.settings().actions
      const selector = text(args.actionId)
      const find = (): ActionDefinition => {
        if (selector === '') throw new Error(`"actionId" is required to ${operation} an action.`)
        const lowered = selector.toLowerCase()
        const found = current.find(action => action.id.toLowerCase() === lowered)
          ?? current.find(action => action.name.toLowerCase() === lowered)
        if (found === undefined) {
          throw new Error(`No action matches "${selector}". Call board_actions to list ids.`)
        }
        return found
      }

      if (operation === 'delete') {
        const target = find()
        const next = current.filter(action => action.id !== target.id)
        const saved = await deps.actions.save(next)
        return `Deleted action ${renderSaved(target)}. ${saved.length} actions remain.`
      }

      /** The raw definition the parser receives. */
      let raw: Record<string, unknown>
      if (operation === 'create') {
        const name = text(args.name)
        if (name === '') throw new Error('"name" is required to create an action.')
        if (current.some(action => action.name.toLowerCase() === name.toLowerCase())) {
          throw new Error(`An action named "${name}" already exists; update it, or pick another name.`)
        }
        if (current.length >= MAX_ACTIONS) throw new Error(`At most ${MAX_ACTIONS} actions can be defined.`)
        const id = text(args.actionId) === ''
          ? uniqueActionId(slugOf(name), new Set(current.map(action => action.id)))
          : slugOf(text(args.actionId))
        raw = {
          id,
          name,
          description: args.description,
          kind: args.kind ?? 'command',
          workspaceId: text(args.workspace) === '' ? '' : workspaceIdOf(text(args.workspace)),
          cwd: args.cwd,
          env: args.env,
          steps: args.steps,
          prompt: args.prompt,
          agentPreset: args.agentPreset,
        }
      } else {
        const target = find()
        raw = { ...(target as unknown as Record<string, unknown>) }
        if (args.name !== undefined) raw.name = args.name
        if (args.description !== undefined) raw.description = args.description
        if (args.kind !== undefined) raw.kind = args.kind
        if (args.workspace !== undefined) {
          raw.workspaceId = text(args.workspace) === '' ? '' : workspaceIdOf(text(args.workspace))
        }
        if (args.cwd !== undefined) raw.cwd = args.cwd
        if (args.env !== undefined) raw.env = args.env
        if (args.steps !== undefined) raw.steps = args.steps
        if (args.prompt !== undefined) raw.prompt = args.prompt
        if (args.agentPreset !== undefined) raw.agentPreset = args.agentPreset
      }

      // The parser is the single validation point; its message names the
      // offending field or step, which is what the caller has to fix.
      const compiled = parseAction(raw)
      if (args.dryRun === true) {
        return `Validated ${renderSaved(compiled)}. Nothing was saved (dryRun).`
      }
      const next = operation === 'create'
        ? [...current, compiled]
        : current.map(action => (action.id === (raw.id as string) ? compiled : action))
      const saved = await deps.actions.save(next)
      const stored = saved.find(action => action.id === compiled.id) ?? compiled
      return `${operation === 'create' ? 'Created' : 'Updated'} action ${renderSaved(stored)}.`
        + ' The plugin row restarts to apply this, which cancels any running command action.'
    },
  }

  return [
    syncTool,
    issuesTool,
    issueTool,
    promptTool,
    commentTool,
    tasksTool,
    taskManageTool,
    taskPromptTool,
    smartListsTool,
    issueFiltersTool,
    actionsTool,
    actionManageTool,
  ]
}
