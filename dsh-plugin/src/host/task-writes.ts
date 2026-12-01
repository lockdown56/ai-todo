/**
 * AI 清单 task writes: create, edit, move through the workflow, complete.
 *
 * Every write validates first, then sends one request through the AI 清单 seam.
 * The response is normalized straight back into the cache, so the board and the
 * model tools read the task that was just written. Writes for one task stay
 * serialized so two overlapping edits apply in the order they were made.
 *
 * @module @local/task-board/host/task-writes
 */
import {
  DONE_TASK_STATUS,
  MAX_TASK_DESCRIPTION,
  MAX_TASK_TITLE,
  PRIORITY_VALUES,
  TASK_PRIORITIES,
} from './constants.ts'
import type { IssueReads } from './issues.ts'
import type { IssueSummary, ProjectEntry, Settings, TaskItemSummary, TaskLink, TaskSummary } from './types.ts'
import { composeDescription, normalizeItem, sortItems, splitDescription, titlePrefixFor } from './tasks.ts'
import type { TaskReads } from './tasks.ts'
import type { TodoApi } from './todo.ts'
import type { BoardState } from './types.ts'
import { isRecord, text } from './util.ts'
import type { IssueWrites } from './writes.ts'

/** What this module needs from the plugin. */
export interface TaskWriteDeps {
  settings: () => Settings
  state: BoardState
  todo: TodoApi
  reads: IssueReads
  tasks: TaskReads
  writes: IssueWrites
  requireProject: (path: unknown) => ProjectEntry
}

/** One created task, plus the issue a create-from-task made on the way. */
export interface TaskCreateResult {
  task: TaskSummary
  created: boolean
  /** The issue this call created, when it created one. */
  issue?: IssueSummary
}

/** The writes the rest of the Host half calls. */
export interface TaskWrites {
  create: (input: Record<string, unknown>) => Promise<TaskCreateResult>
  update: (input: Record<string, unknown>) => Promise<{ task: TaskSummary }>
  setStatus: (taskId: unknown, status: unknown) => Promise<{ task: TaskSummary }>
  complete: (taskId: unknown) => Promise<{ task: TaskSummary }>
  reopen: (taskId: unknown) => Promise<{ task: TaskSummary }>
  link: (taskId: unknown, project: unknown, iid: unknown) => Promise<{ task: TaskSummary }>
  unlink: (taskId: unknown) => Promise<{ task: TaskSummary }>
  /** Append one checklist item to a task. */
  itemCreate: (taskId: unknown, title: unknown) => Promise<{ task: TaskSummary }>
  /** Change one checklist item's title, completion flag, or both. */
  itemUpdate: (input: Record<string, unknown>) => Promise<{ task: TaskSummary }>
  /** Remove one checklist item. */
  itemDelete: (taskId: unknown, itemId: unknown) => Promise<{ task: TaskSummary }>
}

/** A UUID as the API expects it for list ids. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** RFC3339 with a timezone, as the API requires for due dates. */
const RFC3339_PATTERN = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/

/**
 * Stream an internal write onto the runtime's existing promise chain.
 * @param state - runtime cache.
 * @param key - write domain key.
 * @param operation - the write to run.
 * @returns the operation's result.
 */
function withTaskLock<T>(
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

/**
 * Build the task writes bound to this plugin instance.
 * @param deps - settings, runtime cache, API seam, issue reads, and lookups.
 * @returns the write operations.
 */
export function createTaskWrites(deps: TaskWriteDeps): TaskWrites {
  const { state, todo, reads, tasks } = deps

  /** Read one cached task or fail with the id the caller used. */
  function requireTask(taskId: unknown): TaskSummary {
    const id = text(taskId)
    const task = id === '' ? undefined : state.tasks.get(id)
    if (task === undefined) throw new Error('This task is not on the board; refresh the task list and retry.')
    return task
  }

  /** Trim one title down to the API's limit. */
  function cleanTitle(value: unknown, fallback: string): string {
    const raw = typeof value === 'string' ? value.trim() : ''
    const title = raw === '' ? fallback.trim() : raw
    if (title === '') throw new Error('A task needs a non-empty title.')
    return title.slice(0, MAX_TASK_TITLE)
  }

  /** Trim one description down to the board's display limit. */
  function cleanDescription(value: unknown): string {
    if (typeof value !== 'string') return ''
    return value.slice(0, MAX_TASK_DESCRIPTION)
  }

  /** Resolve a configured priority name or raw value into the API number. */
  function cleanPriority(value: unknown): number {
    if (typeof value === 'number' && (value === 0 || value === 1 || value === 3 || value === 5)) return value
    const name = text(value)
    if (name !== '' && (TASK_PRIORITIES as readonly string[]).includes(name)) {
      return PRIORITY_VALUES[name as (typeof TASK_PRIORITIES)[number]]
    }
    return 0
  }

  /** Validate one due date and return the pair the API takes. */
  function cleanDue(value: unknown, allDay: unknown): { due_at: string | null; is_all_day: boolean } | null {
    if (value === null || value === undefined || value === '') return null
    if (typeof value !== 'string' || !RFC3339_PATTERN.test(value)) {
      throw new Error('A due date must be an RFC3339 instant with a timezone.')
    }
    return { due_at: value, is_all_day: allDay !== false }
  }

  /** Trim one checklist title to the API's limit. */
  function cleanItemTitle(value: unknown): string {
    const title = typeof value === 'string' ? value.trim() : ''
    if (title === '') throw new Error('A checklist item needs a non-empty title.')
    return title.slice(0, MAX_TASK_TITLE)
  }

  /** Read one checklist item id the API can address. */
  function requireItemId(value: unknown): string {
    const id = text(value)
    if (!UUID_PATTERN.test(id)) throw new Error('A checklist item id (UUID) is required.')
    return id
  }

  /** Put one changed item into the task's current checklist. */
  function mergeItem(items: TaskItemSummary[], item: TaskItemSummary): TaskItemSummary[] {
    return sortItems([...items.filter(entry => entry.id !== item.id), item])
  }

  /** Resolve a list selector into the UUID the API takes. */
  async function cleanList(value: unknown): Promise<string | undefined> {
    const selector = text(value)
    if (selector === '') return undefined
    if (UUID_PATTERN.test(selector)) return selector
    const byId = state.todoLists.find(list => list.id === selector)
    if (byId !== undefined) return byId.id
    if (state.todoLists.length === 0) {
      try {
        state.todoLists = await todo.lists()
      } catch {
        // The create call below reports the real failure.
      }
    }
    const match = state.todoLists.find(list => list.name.toLowerCase() === selector.toLowerCase())
    if (match === undefined) {
      const known = state.todoLists.map(list => list.name).filter(name => name !== '').join('、')
      throw new Error(`Unknown list "${selector}"${known === '' ? '.' : `; known lists: ${known}.`}`)
    }
    return match.id
  }

  /**
   * Read the GitLab issue a task should be linked to.
   * @param project - group/repo path.
   * @param iid - issue number.
   * @returns the link and the issue title, for the default task title.
   */
  async function issueRef(project: unknown, iid: unknown): Promise<{ link: TaskLink; title: string }> {
    const entry = deps.requireProject(project)
    const number = Number(iid)
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error('An issue id (iid) is required.')
    const detail = await reads.detailOf(entry, number)
    const url = detail.issue.webUrl !== ''
      ? detail.issue.webUrl
      : `https://${deps.settings().gitlabHost}/${entry.path}/-/issues/${number}`
    return { link: { project: entry.path, iid: number, url }, title: detail.issue.title }
  }

  /** Compose the stored title for a task that belongs to an issue. */
  function storedTitle(title: string, link: TaskLink | null): string {
    if (link === null || !deps.settings().todoTitlePrefix) return title
    const prefix = titlePrefixFor(link.project, link.iid)
    return title.startsWith(prefix) ? title : `${prefix}${title}`
  }

  /**
   * Create one GitLab issue for a new task, then report the task's source link.
   * The issue takes the task's own title and description, before the board adds
   * a title prefix or the source block.
   * @param project - group/repo path the issue is created in.
   * @param title - the task's cleaned title.
   * @param body - the task's own description.
   * @returns the issue and the link a task records for it.
   */
  async function issueForNewTask(
    project: unknown,
    title: string,
    body: string,
  ): Promise<{ link: TaskLink; issue: IssueSummary }> {
    const entry = deps.requireProject(project)
    const created = await deps.writes.createIssue({ project: entry.path, title, description: body })
    const issue = created.issue
    const url = issue.webUrl !== ''
      ? issue.webUrl
      : `https://${deps.settings().gitlabHost}/${entry.path}/-/issues/${issue.iid}`
    return { link: { project: entry.path, iid: issue.iid, url }, issue }
  }

  /** Create one task, optionally from an issue or together with a new one. */
  async function create(input: Record<string, unknown>): Promise<TaskCreateResult> {
    const hasIssue = input.project !== undefined && input.project !== null && input.project !== ''
      && input.iid !== undefined && input.iid !== null && input.iid !== ''
    const wantsIssue = input.createIssue === true
    if (hasIssue && wantsIssue) {
      throw new Error('A task is created either from an existing issue or together with a new one, not both.')
    }
    const issueProject = text(input.issueProject) || (deps.settings().projects[0]?.path ?? '')
    if (wantsIssue && issueProject === '') {
      throw new Error('Name the project the new GitLab issue is created in; this board configures none.')
    }
    const ref = hasIssue ? await issueRef(input.project, input.iid) : null
    const title = cleanTitle(input.title, ref?.title ?? '')
    const body = cleanDescription(input.description)
    // Validate everything the task needs before anything is written, so a bad
    // list or due date cannot leave a freshly created issue behind.
    const listId = await cleanList(input.listId ?? deps.settings().todoList)
    const due = cleanDue(input.dueAt, input.allDay)
    const made = wantsIssue ? await issueForNewTask(issueProject, title, body) : null
    const link = made?.link ?? ref?.link ?? null
    const payload: Record<string, unknown> = {
      title: storedTitle(title, link),
      description: composeDescription(body, link),
      priority: cleanPriority(input.priority ?? deps.settings().todoPriority),
    }
    if (listId !== undefined) payload.list_id = listId
    if (due !== null) Object.assign(payload, due)
    let raw: Record<string, unknown>
    try {
      raw = await todo.create(payload)
    } catch (error) {
      if (made === null) throw error
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(
        `GitLab issue ${made.link.project}#${made.link.iid} was created, but the AI 清单 task failed: ${message}`,
      )
    }
    const task = tasks.absorb(raw)
    return made === null ? { task, created: true } : { task, created: true, issue: made.issue }
  }

  /** Apply one edit to a task. */
  async function update(input: Record<string, unknown>): Promise<{ task: TaskSummary }> {
    const current = requireTask(input.taskId)
    const payload: Record<string, unknown> = {}
    if (input.title !== undefined) {
      payload.title = cleanTitle(input.title, current.title)
    }
    if (input.description !== undefined) {
      payload.description = composeDescription(cleanDescription(input.description), current.link)
    }
    if (input.listId !== undefined) {
      const listId = await cleanList(input.listId)
      payload.list_id = listId ?? null
    }
    if (input.priority !== undefined) payload.priority = cleanPriority(input.priority)
    if (input.clearDue === true) {
      payload.due_at = null
      payload.is_all_day = false
    } else if (input.dueAt !== undefined) {
      const due = cleanDue(input.dueAt, input.allDay)
      if (due === null) {
        payload.due_at = null
        payload.is_all_day = false
      } else {
        Object.assign(payload, due)
      }
    }
    if (input.status !== undefined) {
      const status = Number(input.status)
      if (status !== 0 && status !== 1 && status !== 3) {
        throw new Error('Only "未开始", "进行中", and "待审查" can be set here; use complete for done.')
      }
      payload.status = status
    }
    if (Object.keys(payload).length === 0) throw new Error('Nothing to update.')
    return withTaskLock(state, `task:${current.id}`, async () => {
      const raw = await todo.update(current.id, payload)
      const task = tasks.absorb(raw)
      if (payload.status !== undefined && task.status !== payload.status) {
        throw new Error(
          'The AI 清单 server did not apply the workflow status.'
          + ' Upgrade the AI 清单 server before moving tasks to 进行中 or 待审查.',
        )
      }
      return { task }
    })
  }

  /** Move one task to 未开始 / 进行中 / 待审查. */
  async function setStatus(taskId: unknown, status: unknown): Promise<{ task: TaskSummary }> {
    return update({ taskId, status })
  }

  /** Mark one task done; the task leaves the board's open list. */
  async function complete(taskId: unknown): Promise<{ task: TaskSummary }> {
    const current = requireTask(taskId)
    return withTaskLock(state, `task:${current.id}`, async () => {
      const raw = await todo.complete(current.id)
      return { task: tasks.absorb(raw) }
    })
  }

  /** Reopen one task into 未开始. */
  async function reopen(taskId: unknown): Promise<{ task: TaskSummary }> {
    const current = requireTask(taskId)
    return withTaskLock(state, `task:${current.id}`, async () => {
      const raw = await todo.reopen(current.id)
      return { task: tasks.absorb(raw) }
    })
  }

  /** Link one task to an issue, keeping the user's description. */
  async function link(taskId: unknown, project: unknown, iid: unknown): Promise<{ task: TaskSummary }> {
    const current = requireTask(taskId)
    const ref = await issueRef(project, iid)
    return withTaskLock(state, `task:${current.id}`, async () => {
      const raw = await todo.update(current.id, {
        description: composeDescription(splitDescription(current.description).body, ref.link),
      })
      return { task: tasks.absorb(raw) }
    })
  }

  /** Remove a task's issue link, keeping the user's description. */
  async function unlink(taskId: unknown): Promise<{ task: TaskSummary }> {
    const current = requireTask(taskId)
    if (current.link === null) return { task: current }
    return withTaskLock(state, `task:${current.id}`, async () => {
      const raw = await todo.update(current.id, {
        description: composeDescription(current.description, null),
      })
      return { task: tasks.absorb(raw) }
    })
  }

  /** Append one checklist item to a task. */
  async function itemCreate(taskId: unknown, title: unknown): Promise<{ task: TaskSummary }> {
    const current = requireTask(taskId)
    const cleaned = cleanItemTitle(title)
    return withTaskLock(state, `task:${current.id}`, async () => {
      const raw = await todo.itemCreate(current.id, cleaned)
      const item = normalizeItem(raw)
      if (item === null) throw new Error('AI 清单返回的检查项格式无效。')
      const latest = state.tasks.get(current.id) ?? current
      return { task: tasks.setItems(current.id, mergeItem(latest.items, item)) }
    })
  }

  /** Change one checklist item's title, its completion flag, or both. */
  async function itemUpdate(input: Record<string, unknown>): Promise<{ task: TaskSummary }> {
    const current = requireTask(input.taskId)
    const itemId = requireItemId(input.itemId)
    const payload: Record<string, unknown> = {}
    if (input.title !== undefined) payload.title = cleanItemTitle(input.title)
    if (input.done !== undefined) {
      if (typeof input.done !== 'boolean') throw new Error('"done" must be true or false.')
      payload.is_completed = input.done
    }
    if (Object.keys(payload).length === 0) throw new Error('Nothing to update.')
    return withTaskLock(state, `task:${current.id}`, async () => {
      const raw = await todo.itemUpdate(current.id, itemId, payload)
      const item = normalizeItem(raw)
      if (item === null) throw new Error('AI 清单返回的检查项格式无效。')
      const latest = state.tasks.get(current.id) ?? current
      return { task: tasks.setItems(current.id, mergeItem(latest.items, item)) }
    })
  }

  /** Remove one checklist item. */
  async function itemDelete(taskId: unknown, itemId: unknown): Promise<{ task: TaskSummary }> {
    const current = requireTask(taskId)
    const id = requireItemId(itemId)
    return withTaskLock(state, `task:${current.id}`, async () => {
      await todo.itemDelete(current.id, id)
      const latest = state.tasks.get(current.id) ?? current
      return { task: tasks.setItems(current.id, latest.items.filter(item => item.id !== id)) }
    })
  }

  return { create, update, setStatus, complete, reopen, link, unlink, itemCreate, itemUpdate, itemDelete }
}
