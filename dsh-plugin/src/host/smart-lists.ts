/**
 * AI 清单 smart lists: normalized metadata, reads scoped by a smart list, and
 * the create/update/delete the board drives from its own dialog.
 *
 * A smart list selects tasks from two source kinds: individual lists, and whole
 * list groups. Group sources are dynamic — the server resolves them at read
 * time, so a list added to a group later shows up without editing the smart
 * list. This module keeps that contract intact: sources are sent as ids.
 *
 * @module @local/task-board/host/smart-lists
 */
import { MAX_TASKS, TODO_FRESH_MS } from './constants.ts'
import type { TaskReads } from './tasks.ts'
import type { TodoApi } from './todo.ts'
import type {
  BoardState,
  Settings,
  SmartListFilters,
  SmartListMeta,
  SmartListSaveInput,
  TaskSummary,
} from './types.ts'
import { isRecord, text } from './util.ts'

/** The smart list statuses the API accepts. */
const SMART_STATUSES = ['active', 'completed'] as const

/** The date modes the API accepts. */
const DATE_MODES = ['none', 'overdue', 'today', 'tomorrow', 'this_week', 'next_7_days', 'range'] as const

/** The priorities the API accepts. */
const PRIORITY_VALUES = [0, 1, 3, 5] as const

/** A color the API accepts. */
const COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/

/** A calendar date the API accepts in a date filter. */
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** Turn one raw smart list into the board's shape. */
export function normalizeSmartList(raw: Record<string, unknown>): SmartListMeta {
  const filters = isRecord(raw.filters) ? raw.filters : {}
  const date = isRecord(filters.date)
    ? {
        mode: text(filters.date.mode, 'none'),
        start: text(filters.date.start) || null,
        end: text(filters.date.end) || null,
      }
    : null
  const names = (value: unknown): string[] => (
    Array.isArray(value) ? value.map(entry => text(entry)).filter(entry => entry !== '') : []
  )
  return {
    id: text(raw.id),
    name: text(raw.name),
    color: text(raw.color, '#6C5CE7'),
    sourceListIds: names(raw.source_list_ids),
    sourceGroupIds: names(raw.source_group_ids),
    filters: {
      statuses: Array.isArray(filters.statuses)
        ? filters.statuses.map(entry => text(entry)).filter(entry => entry !== '')
        : ['active'],
      priorities: Array.isArray(filters.priorities)
        ? filters.priorities.map(Number).filter(value => (PRIORITY_VALUES as readonly number[]).includes(value))
        : [],
      tagIds: names(filters.tag_ids),
      date,
    },
    taskCount: Number(raw.task_count) || 0,
  }
}

/** What this module needs from the plugin. */
export interface SmartListDeps {
  settings: () => Settings
  state: BoardState
  todo: TodoApi
  tasks: TaskReads
}

/** The smart list operations the rest of the Host half calls. */
export interface SmartListOps {
  /** Re-read groups and smart lists, and the task metadata they depend on. */
  refreshMeta: () => Promise<void>
  /** Read the unfinished tasks one smart list selects. */
  tasksFor: (id: unknown) => Promise<{ tasks: TaskSummary[]; truncated: boolean }>
  /** Create or replace one smart list. */
  save: (id: unknown, input: SmartListSaveInput) => Promise<{ smartList: SmartListMeta }>
  /** Delete one smart list. */
  remove: (id: unknown) => Promise<void>
}

/**
 * Normalize and validate one filter set for the API.
 * @param input - untrusted filter set.
 * @returns the filters to store.
 */
function cleanFilters(input: unknown): SmartListFilters {
  const raw = isRecord(input) ? input : {}
  const statuses = Array.isArray(raw.statuses)
    ? raw.statuses.map(entry => text(entry)).filter(entry => (SMART_STATUSES as readonly string[]).includes(entry))
    : []
  if (statuses.length === 0) throw new Error('A smart list needs at least one task status.')
  const priorities = Array.isArray(raw.priorities)
    ? raw.priorities.map(Number).filter(value => (PRIORITY_VALUES as readonly number[]).includes(value))
    : []
  const tagIds = Array.isArray(raw.tagIds)
    ? raw.tagIds.map(entry => text(entry)).filter(entry => entry !== '')
    : []
  if (!isRecord(raw.date) || text(raw.date.mode) === 'none' || text(raw.date.mode) === '') {
    return { statuses: [...new Set(statuses)], priorities: [...new Set(priorities)], tagIds, date: null }
  }
  const mode = text(raw.date.mode)
  if (!(DATE_MODES as readonly string[]).includes(mode)) throw new Error(`Unknown date mode "${mode}".`)
  const start = text(raw.date.start)
  const end = text(raw.date.end)
  if (mode === 'range') {
    if (!DATE_PATTERN.test(start) || !DATE_PATTERN.test(end)) {
      throw new Error('A custom date range needs a start and an end date.')
    }
    if (end < start) throw new Error('The range end cannot be before its start.')
  }
  return {
    statuses: [...new Set(statuses)],
    priorities: [...new Set(priorities)],
    tagIds,
    date: { mode, start: start === '' ? null : start, end: end === '' ? null : end },
  }
}

/**
 * Build the smart list operations bound to this plugin instance.
 * @param deps - settings, cache, API seam, and task reads.
 * @returns the operations.
 */
export function createSmartListOps(deps: SmartListDeps): SmartListOps {
  const { state, todo, tasks } = deps

  /** Re-read the list, tag, group, and smart list metadata. */
  async function refreshMeta(): Promise<void> {
    const [lists, tags, groups, smartLists] = await Promise.all([
      todo.lists(),
      todo.tags(),
      todo.groups(),
      todo.smartLists(),
    ])
    state.todoLists = lists
    state.todoTags = tags
    state.listGroups = groups
    state.smartLists = smartLists.map(raw => normalizeSmartList(raw))
    state.smartMetaAt = Date.now()
  }

  /** Make sure the metadata the dialog needs exists and is not stale. */
  async function ensureMeta(): Promise<void> {
    if (state.smartMetaAt !== null && Date.now() - state.smartMetaAt < TODO_FRESH_MS) return
    await refreshMeta()
  }

  /** Resolve one smart list by id. */
  function requireSmartList(id: unknown): SmartListMeta {
    const wanted = text(id)
    const found = state.smartLists.find(list => list.id === wanted)
    if (found === undefined) {
      throw new Error('This smart list no longer exists in AI 清单; refresh the board and pick another one.')
    }
    return found
  }

  /** Read the tasks one smart list selects. */
  async function tasksFor(id: unknown): Promise<{ tasks: TaskSummary[]; truncated: boolean }> {
    await ensureMeta()
    const smartList = requireSmartList(id)
    const page = await todo.smartListTasks(smartList.id, MAX_TASKS)
    return { tasks: page.tasks.map(raw => tasks.remember(raw)), truncated: page.truncated }
  }

  /** Create or replace one smart list. */
  async function save(id: unknown, input: SmartListSaveInput): Promise<{ smartList: SmartListMeta }> {
    // Sources may have been created or moved elsewhere since the last
    // board read, so validate against a fresh metadata read.
    await refreshMeta()
    const name = text(input.name)
    if (name === '') throw new Error('A smart list needs a name.')
    if (name.length > 100) throw new Error('A smart list name cannot exceed 100 characters.')
    const color = text(input.color, '#6C5CE7')
    if (!COLOR_PATTERN.test(color)) throw new Error(`"${color}" is not a hex color.`)

    const sourceListIds = Array.isArray(input.sourceListIds)
      ? input.sourceListIds.map(entry => text(entry)).filter(entry => entry !== '')
      : []
    const sourceGroupIds = Array.isArray(input.sourceGroupIds)
      ? input.sourceGroupIds.map(entry => text(entry)).filter(entry => entry !== '')
      : []
    if (sourceListIds.length === 0 && sourceGroupIds.length === 0) {
      throw new Error('A smart list needs at least one source list or group.')
    }
    for (const listId of sourceListIds) {
      if (!state.todoLists.some(list => list.id === listId)) throw new Error(`Unknown source list "${listId}".`)
    }
    for (const groupId of sourceGroupIds) {
      if (!state.listGroups.some(group => group.id === groupId)) throw new Error(`Unknown source group "${groupId}".`)
    }

    const filters = cleanFilters(input.filters)
    for (const tagId of filters.tagIds) {
      if (!state.todoTags.some(tag => tag.id === tagId)) throw new Error(`Unknown tag "${tagId}".`)
    }
    const body = {
      name,
      color: color.toUpperCase(),
      source_list_ids: [...new Set(sourceListIds)],
      source_group_ids: [...new Set(sourceGroupIds)],
      filters: {
        statuses: filters.statuses,
        priorities: filters.priorities,
        tag_ids: filters.tagIds,
        date: filters.date,
      },
    }
    const existing = text(id)
    const raw = existing === ''
      ? await todo.smartListCreate(body)
      : await todo.smartListUpdate(existing, body)
    await refreshMeta()
    return { smartList: normalizeSmartList(raw) }
  }

  /** Delete one smart list. */
  async function remove(id: unknown): Promise<void> {
    await ensureMeta()
    const smartList = requireSmartList(id)
    await todo.smartListDelete(smartList.id)
    state.smartLists = state.smartLists.filter(entry => entry.id !== smartList.id)
  }

  return { refreshMeta, tasksFor, save, remove }
}
