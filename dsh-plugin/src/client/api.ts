/**
 * The Host API client.
 *
 * Every action the page takes is one call here, so the wire format stays in one
 * place and a failure always arrives as a readable message rather than a bare
 * status code.
 *
 * @module @local/task-board/client/api
 */
import { API_PATH } from './types.ts'
import type { ApiEnvelope, Candidates, Detail, Snapshot } from './types.ts'

/** One operation and the payload it takes. */
export type Operation =
  | 'state'
  | 'sync'
  | 'detail'
  | 'prompt'
  | 'meta'
  | 'branches'
  | 'update'
  | 'comment'
  | 'workspace'
  | 'settings'
  | 'settingsSave'
  | 'tasks'
  | 'taskCreate'
  | 'taskUpdate'
  | 'taskStatus'
  | 'taskComplete'
  | 'agentRunComplete'
  | 'agentItemCreate'
  | 'agentItemUpdate'
  | 'agentItemDelete'
  | 'agentHistoryMore'
  | 'agentRunsRefresh'
  | 'taskReopen'
  | 'taskLink'
  | 'taskUnlink'
  | 'taskPrompt'
  | 'issueTasks'
  | 'smartLists'
  | 'smartListTasks'
  | 'smartListSave'
  | 'smartListDelete'
  | 'issueFilterRun'
  | 'issueFilterSave'
  | 'issueFilterDelete'
  | 'actionRun'
  | 'actionRunGet'
  | 'actionRunContinue'
  | 'actionRunCancel'
  | 'actionRuns'

/**
 * Call the Host board API.
 * @param op - the operation to run.
 * @param payload - operation arguments.
 * @param signal - optional abort signal.
 * @returns the operation's data.
 */
export async function callApi<T = unknown>(
  op: Operation,
  payload?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  const init: RequestInit = op === 'state'
    ? { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal }
    : {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op, ...payload }),
        signal,
      }
  let response: Response
  try {
    response = await fetch(API_PATH, init)
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error('The Host API is unreachable.')
  }
  let body: ApiEnvelope<T>
  try {
    body = await response.json() as ApiEnvelope<T>
  } catch {
    throw new Error(`The Host API returned HTTP ${response.status}.`)
  }
  if (body === null || typeof body !== 'object' || body.ok !== true) {
    throw new Error(
      typeof body?.error?.message === 'string'
        ? body.error.message
        : `The Host API returned HTTP ${response.status}.`,
    )
  }
  return body.data as T
}

/** The shapes the page asks this client for, named for readability at call sites. */
export type { Candidates, Detail, Snapshot }
