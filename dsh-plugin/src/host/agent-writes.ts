/**
 * Agent-run checklist writes: add, rename, check, remove.
 *
 * A checklist is the user's note on a run, not an agent report. These writes
 * never touch the run's status, timestamps, or version, so an annotation cannot
 * make an agent's next `expected_version` stale or move the card between lanes.
 * Every write validates first, runs through the run's own queue, then merges the
 * answered item back into the cached run.
 *
 * @module @local/task-board/host/agent-writes
 */
import { mergeAgentItem, normalizeAgentItem } from './agent-items.ts'
import { MAX_CHECKLIST_TITLE } from './constants.ts'
import type { TaskReads } from './tasks.ts'
import type { TodoApi } from './todo.ts'
import type { AgentRunCard, BoardState } from './types.ts'
import { text } from './util.ts'
import { withWriteLock } from './write-lock.ts'

/** What this module needs from the plugin. */
export interface AgentWriteDeps {
  state: BoardState
  todo: TodoApi
  tasks: TaskReads
}

/** The checklist writes the HTTP layer calls. */
export interface AgentWrites {
  /** Append one checklist item to a run. */
  itemCreate: (runId: unknown, title: unknown) => Promise<{ run: AgentRunCard }>
  /** Change one checklist item's title, completion flag, or both. */
  itemUpdate: (input: Record<string, unknown>) => Promise<{ run: AgentRunCard }>
  /** Remove one checklist item. */
  itemDelete: (runId: unknown, itemId: unknown) => Promise<{ run: AgentRunCard }>
}

/**
 * Read one id the API can address. Run and item ids are opaque here: the
 * server issues them and rejects anything it does not know.
 * @param value - untrusted id.
 * @param label - what the id names, for the failure message.
 * @returns the id.
 */
function requireId(value: unknown, label: string): string {
  const id = text(value)
  if (id === '') throw new Error(`A ${label} id is required.`)
  return id
}

/**
 * Trim one checklist title to the API's limit.
 * @param value - untrusted title.
 * @returns the cleaned title.
 */
function cleanTitle(value: unknown): string {
  const title = typeof value === 'string' ? value.trim() : ''
  if (title === '') throw new Error('A checklist item needs a non-empty title.')
  return title.slice(0, MAX_CHECKLIST_TITLE)
}

/**
 * Build the checklist writes bound to this plugin instance.
 * @param deps - runtime cache, the API seam, and the run reads.
 * @returns the write operations.
 */
export function createAgentWrites(deps: AgentWriteDeps): AgentWrites {
  const { state, todo, tasks } = deps

  /** Read one cached run's items, or fail with the failure the caller sees. */
  function requireItems(runId: string): AgentRunCard {
    const run = tasks.agentRun(runId)
    if (run === undefined) {
      throw new Error('This run is not on the agent board; refresh the agent board and retry.')
    }
    return run
  }

  return {
    itemCreate(runId, title) {
      const id = requireId(runId, 'run')
      const cleaned = cleanTitle(title)
      return withWriteLock(state, `run:${id}`, async () => {
        const current = requireItems(id)
        const raw = await todo.agentItemCreate(id, cleaned)
        const item = normalizeAgentItem(raw)
        if (item === null) throw new Error('AI 清单返回的检查项格式无效。')
        return { run: tasks.setAgentItems(id, mergeAgentItem(current.items, item)) }
      })
    },
    itemUpdate(input) {
      const id = requireId(input.runId, 'run')
      const itemId = requireId(input.itemId, 'checklist item')
      const payload: Record<string, unknown> = {}
      if (input.title !== undefined) payload.title = cleanTitle(input.title)
      if (input.done !== undefined) {
        if (typeof input.done !== 'boolean') throw new Error('"done" must be true or false.')
        payload.is_completed = input.done
      }
      if (Object.keys(payload).length === 0) throw new Error('Nothing to update.')
      return withWriteLock(state, `run:${id}`, async () => {
        const current = requireItems(id)
        const raw = await todo.agentItemUpdate(id, itemId, payload)
        const item = normalizeAgentItem(raw)
        if (item === null) throw new Error('AI 清单返回的检查项格式无效。')
        return { run: tasks.setAgentItems(id, mergeAgentItem(current.items, item)) }
      })
    },
    itemDelete(runId, itemId) {
      const id = requireId(runId, 'run')
      const target = requireId(itemId, 'checklist item')
      return withWriteLock(state, `run:${id}`, async () => {
        const current = requireItems(id)
        await todo.agentItemDelete(id, target)
        return { run: tasks.setAgentItems(id, current.items.filter(item => item.id !== target)) }
      })
    },
  }
}
