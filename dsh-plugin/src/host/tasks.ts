/**
 * AI 清单 task reads: the board's task cache, link parsing, and issue lookups.
 *
 * Tasks never live in the GitLab cache: they are read from the AI 清单 API and
 * normalized here, so the page and the model tools see one shape. The source
 * block at the end of a task's description is the only association carrier.
 *
 * @module @local/task-board/host/tasks
 */
import { MAX_TASKS, TODO_FRESH_MS, TODO_LINK_LABEL, TODO_LINK_SEPARATOR } from './constants.ts'
import { normalizeSmartList } from './smart-lists.ts'
import { mergeAgentRuns, type AgentRun, type TodoApi } from './todo.ts'
import type {
  AgentRunCard,
  BoardState,
  Settings,
  TaskItemSummary,
  TaskLink,
  TaskSummary,
} from './types.ts'
import { isRecord, text } from './util.ts'

/** What this module needs from the plugin. */
export interface TaskDeps {
  settings: () => Settings
  state: BoardState
  todo: TodoApi
}

/** The reads the rest of the Host half calls. */
export interface TaskReads {
  /** Re-read every unfinished task, the lists, and the tags. */
  refresh: () => Promise<void>
  /** Read the cache when it is missing or older than the freshness window. */
  ensureFresh: () => Promise<void>
  agentRuns: () => { items: AgentRunCard[]; error: string | null; nextCursor: string | null }
  refreshAgentRuns: () => Promise<void>
  loadAgentHistory: () => Promise<void>
  completeAgentRun: (id: unknown) => Promise<void>
  /** Every unfinished task, in board order. */
  tasks: () => TaskSummary[]
  byId: (id: string) => TaskSummary | undefined
  /** Tasks linked to one issue; completed ones only when asked. */
  forIssue: (project: string, iid: number, options?: { includeCompleted?: boolean }) => Promise<TaskSummary[]>
  /** Normalize one raw task without touching the board's open list. */
  normalize: (raw: Record<string, unknown>) => TaskSummary
  /** Normalize one raw task and put it in the cache, off the board. */
  remember: (raw: Record<string, unknown>) => TaskSummary
  /** Normalize one raw task and put it in the cache and the open list. */
  absorb: (raw: Record<string, unknown>) => TaskSummary
  /** Replace one cached task's checklist after an item write. */
  setItems: (taskId: string, items: TaskItemSummary[]) => TaskSummary
  /** Drop one task from the cache, e.g. after it left the board. */
  forget: (id: string) => void
}

/** The source block a linked task's description ends with. */
const LINK_PATTERN = new RegExp(
  `(?:^|\\n)${TODO_LINK_SEPARATOR}\\n${TODO_LINK_LABEL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`
  + '([^#\\n]+)#(\\d+)\\n(https?://\\S+)\\s*$',
)

/**
 * Split one task description into the user's text and its source block.
 * @param description - the stored description.
 * @returns the body without the block, and the link when one was found.
 */
export function splitDescription(description: string): { body: string; link: TaskLink | null } {
  const match = LINK_PATTERN.exec(description)
  if (match === null) return { body: description.trim(), link: null }
  const project = text(match[1])
  const iid = Number(match[2])
  const url = text(match[3])
  if (project === '' || !Number.isSafeInteger(iid) || iid <= 0) {
    return { body: description.trim(), link: null }
  }
  return {
    body: description.slice(0, match.index).trim(),
    link: { project, iid, url },
  }
}

/**
 * Compose a task description with its source block last.
 * @param body - the user's own text.
 * @param link - the issue the task belongs to, or null to clear it.
 * @returns the description to store.
 */
export function composeDescription(body: string, link: TaskLink | null): string {
  const cleaned = body.trim()
  if (link === null) return cleaned
  const block = `${TODO_LINK_SEPARATOR}\n${TODO_LINK_LABEL}${link.project}#${link.iid}\n${link.url}`
  return cleaned === '' ? block : `${cleaned}\n\n${block}`
}

/** The title prefix a task created from an issue gets. */
export function titlePrefixFor(project: string, iid: number): string {
  const short = project.split('/').filter(part => part !== '').pop() ?? project
  return `${short}#${iid} `
}

/** Turn one raw status into a known value. */
function statusOf(value: unknown): TaskSummary['status'] {
  const number = Number(value)
  return number === 1 || number === 3 || number === 2 ? number : 0
}

/** Turn one raw priority into a known value. */
function priorityOf(value: unknown): number {
  const number = Number(value)
  return number === 1 || number === 3 || number === 5 ? number : 0
}

/** Read one name list off a raw task. */
function namesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map(entry => (isRecord(entry) ? text(entry.name) : text(entry)))
    .filter(name => name !== '')
}

/**
 * Normalize one raw checklist item.
 * @param raw - one `checklist_items` entry from the API.
 * @returns the item, or null when it has no id.
 */
export function normalizeItem(raw: Record<string, unknown>): TaskItemSummary | null {
  const id = text(raw.id)
  if (id === '') return null
  const sortOrder = Number(raw.sort_order)
  return {
    id,
    title: text(raw.title),
    done: raw.is_completed === true,
    sortOrder: Number.isFinite(sortOrder) ? sortOrder : 0,
  }
}

/**
 * Put checklist items into display order.
 * @param items - items in any order.
 * @returns a new ordered array.
 */
export function sortItems(items: TaskItemSummary[]): TaskItemSummary[] {
  return [...items].sort((left, right) => left.sortOrder - right.sortOrder)
}

/**
 * Order tasks within a column: higher priority first, then the earliest due
 * date (undated last), then the most recently updated.
 * @param tasks - tasks to order.
 * @returns a new ordered array.
 */
export function orderTasks(tasks: TaskSummary[]): TaskSummary[] {
  return [...tasks].sort((left, right) => {
    if (left.priority !== right.priority) return right.priority - left.priority
    const leftDue = left.dueAt === null ? Number.POSITIVE_INFINITY : Date.parse(left.dueAt)
    const rightDue = right.dueAt === null ? Number.POSITIVE_INFINITY : Date.parse(right.dueAt)
    if (leftDue !== rightDue) return leftDue - rightDue
    return Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
  })
}

/**
 * Build the task reads bound to this plugin instance.
 * @param deps - settings, runtime cache, and the API seam.
 * @returns the read operations.
 */
export function createTaskReads(deps: TaskDeps): TaskReads {
  const { state, todo } = deps

  /** Look up a list name from the last list read. */
  function listName(id: string): string {
    return state.todoLists.find(list => list.id === id)?.name ?? ''
  }

  /** Normalize one raw task using the current list and tag metadata. */
  function normalize(raw: Record<string, unknown>): TaskSummary {
    const id = text(raw.id)
    const description = typeof raw.description === 'string' ? raw.description : ''
    const { body, link } = splitDescription(description)
    const items = sortItems(
      (Array.isArray(raw.checklist_items) ? raw.checklist_items : [])
        .filter(isRecord)
        .flatMap((entry) => {
          const item = normalizeItem(entry)
          return item === null ? [] : [item]
        }),
    )
    const task: TaskSummary = {
      id,
      listId: text(raw.list_id),
      listName: listName(text(raw.list_id)),
      title: text(raw.title, '#'),
      description: body,
      link,
      status: statusOf(raw.status),
      priority: priorityOf(raw.priority),
      dueAt: text(raw.due_at) || null,
      isAllDay: raw.is_all_day === true,
      tags: namesOf(raw.tags),
      items,
      itemCount: items.length,
      itemDone: items.filter(item => item.done).length,
      completedAt: text(raw.completed_at) || null,
      createdAt: text(raw.created_at),
      updatedAt: text(raw.updated_at),
    }
    return task
  }

  /** Store one normalized task without changing which tasks the board lists. */
  function remember(raw: Record<string, unknown>): TaskSummary {
    const task = normalize(raw)
    if (task.id !== '') state.tasks.set(task.id, task)
    return task
  }

  /** Store one normalized task and keep the open-task list in step. */
  function absorb(raw: Record<string, unknown>): TaskSummary {
    const task = remember(raw)
    const openIndex = state.openTaskIds.indexOf(task.id)
    if (task.id !== '') {
      if (task.status === 2) {
        if (openIndex >= 0) state.openTaskIds.splice(openIndex, 1)
      } else if (openIndex < 0) {
        state.openTaskIds.push(task.id)
      }
    }
    return task
  }

  /** Replace one cached task's checklist after an item write. */
  function setItems(taskId: string, items: TaskItemSummary[]): TaskSummary {
    const current = state.tasks.get(taskId)
    if (current === undefined) {
      throw new Error('This task is not on the board; refresh the task list and retry.')
    }
    const ordered = sortItems(items)
    const next: TaskSummary = {
      ...current,
      items: ordered,
      itemCount: ordered.length,
      itemDone: ordered.filter(item => item.done).length,
    }
    state.tasks.set(taskId, next)
    return next
  }

  /** The refresh in flight, so overlapping reads share one request round. */
  let inFlight: Promise<void> | null = null

  /** Re-read everything the task board shows. */
  async function refreshTasks(): Promise<void> {
    if (!deps.settings().todoEnabled) {
      state.todoStatus = 'disabled'
      state.todoError = null
      return
    }
    try {
      // One parallel round: the API key carries no rotation, so the reads share
      // the connection pool instead of queueing behind each other.
      const [lists, tags, page] = await Promise.all([
        todo.lists(),
        todo.tags(),
        todo.tasks('all', MAX_TASKS),
      ])
      // Groups and smart lists are optional metadata: a server older than them
      // must not take the whole task board down with it.
      let groups = state.listGroups
      let smartLists = state.smartLists
      try {
        const [nextGroups, nextSmartLists] = await Promise.all([todo.groups(), todo.smartLists()])
        groups = nextGroups
        smartLists = nextSmartLists.map(raw => normalizeSmartList(raw))
        state.smartMetaAt = Date.now()
      } catch {
        // Keep whatever metadata the last successful read left behind.
      }
      state.tasks = new Map()
      state.openTaskIds = []
      state.todoLists = lists
      state.todoTags = tags
      state.listGroups = groups
      state.smartLists = smartLists
      for (const raw of page.tasks) absorb(raw)
      state.taskSyncedAt = Date.now()
      state.taskTruncated = page.truncated
      state.todoError = null
      state.todoStatus = 'ok'
    } catch (error) {
      state.todoError = error instanceof Error ? error.message : String(error)
      state.todoStatus = 'unavailable'
    }
  }

  let agentRuns: { items: AgentRun[]; error: string | null; nextCursor: string | null } = { items: [], error: null, nextCursor: null }
  let historyPages = 1
  let historyInFlight: Promise<void> | null = null
  let agentReadAt = 0
  let agentInFlight: Promise<void> | null = null
  async function readAgentRuns(): Promise<void> {
    if (!deps.settings().todoEnabled) {
      agentRuns = { items: [], error: null, nextCursor: null }
      historyPages = 1
      return
    }
    try {
      agentRuns = { ...await todo.agentRuns(historyPages), error: null }
    } catch (error) {
      agentRuns = { ...agentRuns, error: error instanceof Error ? error.message : String(error) }
    } finally {
      agentReadAt = Date.now()
    }
  }

  function refreshAgentRuns(): Promise<void> {
    const pendingHistory = historyInFlight
    agentInFlight ??= Promise.resolve(pendingHistory).catch(() => {}).then(readAgentRuns)
      .finally(() => { agentInFlight = null })
    return agentInFlight
  }

  async function refresh(force = true): Promise<void> {
    if (inFlight !== null) return inFlight
    const reads: Promise<void>[] = []
    if (force || state.taskSyncedAt === null || Date.now() - state.taskSyncedAt >= TODO_FRESH_MS) reads.push(refreshTasks())
    if (force || Date.now() - agentReadAt >= TODO_FRESH_MS) reads.push(refreshAgentRuns())
    if (reads.length === 0) return
    inFlight = Promise.all(reads).then(() => undefined).finally(() => { inFlight = null })
    await inFlight
  }

  /** Reuse fresh data when the board polls. */
  async function ensureFresh(): Promise<void> {
    if (state.todoStatus === 'disabled') return
    await refresh(false)
  }

  /** Every unfinished task, grouped order left to the caller. */
  function tasks(): TaskSummary[] {
    return state.openTaskIds
      .map(id => state.tasks.get(id))
      .filter((task): task is TaskSummary => task !== undefined)
  }

  /** Tasks linked to one issue, optionally including finished ones. */
  async function forIssue(
    project: string,
    iid: number,
    { includeCompleted = false }: { includeCompleted?: boolean } = {},
  ): Promise<TaskSummary[]> {
    await ensureFresh()
    if (includeCompleted && deps.settings().todoEnabled) {
      try {
        const page = await todo.tasks('completed', MAX_TASKS)
        for (const raw of page.tasks) absorb(raw)
      } catch {
        // A finished-task lookup is best effort: the open cache still answers.
      }
    }
    const matches = [...state.tasks.values()].filter(task => (
      task.link !== null && task.link.project === project && task.link.iid === iid
      && (includeCompleted || task.status !== 2)
    ))
    return orderTasks(matches)
  }

  /** Drop one task from the cache. */
  function forget(id: string): void {
    state.tasks.delete(id)
    const index = state.openTaskIds.indexOf(id)
    if (index >= 0) state.openTaskIds.splice(index, 1)
  }

  return {
    agentRuns: () => ({
      ...agentRuns,
      items: agentRuns.items.flatMap(({ hidden, codexSessionId, createdAt, ...card }) => hidden ? [] : [card]),
    }),
    refreshAgentRuns,
    loadAgentHistory() {
      if (historyInFlight !== null) return historyInFlight
      const pendingRefresh = agentInFlight
      historyInFlight = Promise.resolve(pendingRefresh).then(async () => {
        const cursor = agentRuns.nextCursor
        if (cursor === null || !deps.settings().todoEnabled) return
        const page = await todo.agentHistory(cursor)
        agentRuns = {
          ...agentRuns,
          items: mergeAgentRuns([...agentRuns.items, ...page.items]),
          nextCursor: page.nextCursor,
        }
        historyPages += 1
      }).finally(() => { historyInFlight = null })
      return historyInFlight
    },
    async completeAgentRun(id) {
      await agentInFlight
      await historyInFlight?.catch(() => {})
      const run = agentRuns.items.find(item => item.id === id)
      if (run === undefined || run.hidden || run.status === 'completed') return
      if (run.status === 'running') throw new Error('智能体仍在执行，暂时无法完成任务。')
      run.changedAt = todo.completeAgentRun(run.id)
      run.status = 'completed'
      agentRuns = { ...agentRuns, items: mergeAgentRuns(agentRuns.items) }
    },
    refresh,
    ensureFresh,
    tasks,
    byId: id => state.tasks.get(id),
    forIssue,
    normalize,
    remember,
    absorb,
    setItems,
    forget,
  }
}
