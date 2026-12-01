/**
 * One in-process write queue shared by the Host's writers.
 *
 * Writes that touch the same record stay in call order, so two clicks cannot
 * apply out of order or read a record another write is still changing. The
 * queue is keyed by a domain prefix (`task:<id>`, `run:<id>`) and drops its
 * entry once the last queued write settles.
 *
 * @module @local/task-board/host/write-lock
 */
import type { BoardState } from './types.ts'

/**
 * Stream one write onto the queue of its key.
 * @param state - runtime cache that owns the queues.
 * @param key - write domain key.
 * @param operation - the write to run.
 * @returns the operation's result.
 */
export function withWriteLock<T>(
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
