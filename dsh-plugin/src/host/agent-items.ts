/**
 * Agent-run checklist items: normalization and ordering shared by the API seam
 * and the Host writes.
 *
 * The AI 清单 API returns items as `checklist_items`, the same records a task
 * carries. The board shows them under the run's title, so both the read and the
 * write side need one shape and one order.
 *
 * @module @local/task-board/host/agent-items
 */
import type { AgentRunItem } from './types.ts'
import { isRecord, text } from './util.ts'

/**
 * Normalize one raw checklist item.
 * @param raw - one `checklist_items` entry from the API.
 * @returns the item, or null when it has no id.
 */
export function normalizeAgentItem(raw: Record<string, unknown>): AgentRunItem | null {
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
 * Read one raw list into items.
 * @param value - the raw `checklist_items` value.
 * @returns the items in any order.
 */
export function readAgentItems(value: unknown): AgentRunItem[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (!isRecord(entry)) return []
    const item = normalizeAgentItem(entry)
    return item === null ? [] : [item]
  })
}

/**
 * Put checklist items into display order.
 * @param items - items in any order.
 * @returns a new ordered array.
 */
export function sortAgentItems(items: AgentRunItem[]): AgentRunItem[] {
  return [...items].sort((left, right) => left.sortOrder - right.sortOrder)
}

/**
 * Put one changed item into an ordered checklist.
 * @param items - the checklist before the write.
 * @param item - the item the API answered with.
 * @returns a new ordered array.
 */
export function mergeAgentItem(items: AgentRunItem[], item: AgentRunItem): AgentRunItem[] {
  return sortAgentItems([...items.filter(entry => entry.id !== item.id), item])
}
