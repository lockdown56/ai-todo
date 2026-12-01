/**
 * The same-origin JSON API the board page calls.
 *
 * One route answers reads (`GET`/`HEAD`) and every action (`POST` with an `op`).
 * A mutation must be JSON and same-origin: a page on another origin cannot set
 * `application/json` on a simple request, and a same-origin page always reports
 * its Origin, so a cross-site form cannot edit issues through the loopback
 * listener.
 *
 * @module @local/task-board/host/http
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AgentWrites } from './agent-writes.ts'
import { MAX_BODY_BYTES } from './constants.ts'
import type { IssueFilterOps } from './issue-filters.ts'
import type { IssueReads } from './issues.ts'
import type { PromptDeps } from './prompt.ts'
import { promptFor } from './prompt.ts'
import type { SmartListOps } from './smart-lists.ts'
import type { TaskReads } from './tasks.ts'
import type { TaskWrites } from './task-writes.ts'
import type { TaskPromptResult } from './types.ts'
import type { SaveDeps } from './settings-save.ts'
import { saveSettings, validateSettingsSave } from './settings-save.ts'
import type { SnapshotDeps } from './snapshot.ts'
import { buildAgentSnapshot, buildSnapshot, requireProject } from './snapshot.ts'
import type { ActionRun, BoardState, ProjectEntry, Settings, WorkspaceOutcome } from './types.ts'
import type { IssueWrites } from './writes.ts'
import type { WorkspaceDeps } from './workspace.ts'

/** Write one JSON response. */
export function sendJson(response: ServerResponse, statusCode: number, payload: unknown): void {
  if (response.writableEnded || response.destroyed) return
  const body = JSON.stringify(payload)
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(body),
  })
  response.end(body)
}

/** Read a small JSON request body. */
export function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body is too large.'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (raw === '') {
        resolve({})
        return
      }
      try {
        const value: unknown = JSON.parse(raw)
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
          reject(new Error('Request body must be a JSON object.'))
          return
        }
        resolve(value as Record<string, unknown>)
      } catch {
        reject(new Error('Request body is not valid JSON.'))
      }
    })
    request.on('error', reject)
  })
}

/**
 * Whether one HTTP request may change GitLab data.
 * @param request - incoming request.
 * @returns true when the request is JSON and same-origin.
 */
export function isTrustedMutation(request: IncomingMessage): boolean {
  const contentType = request.headers?.['content-type']
  if (typeof contentType !== 'string' || !contentType.toLowerCase().includes('application/json')) return false
  const origin = request.headers?.origin
  if (typeof origin !== 'string' || origin === '') return true
  try {
    const host = new URL(origin).host
    const requestHost = typeof request.headers?.host === 'string' ? request.headers.host : ''
    return host === requestHost
  } catch {
    return false
  }
}

/** The action operations the page drives. */
export interface ActionOps {
  /** Start one command action in its resolved workspace. */
  start: (actionId: unknown) => ActionRun
  /** Read one run, including the log so far. */
  get: (runId: unknown) => ActionRun
  /** Release a run parked on a confirmation step. */
  proceed: (runId: unknown) => ActionRun
  /** Stop a running or waiting run. */
  cancel: (runId: unknown) => ActionRun
  /** One action's runs, newest first. */
  runs: (actionId: unknown) => ActionRun[]
}

/** Everything the route handler needs from the plugin. */
export interface ApiDeps {
  settings: () => Settings
  state: BoardState
  reads: IssueReads
  writes: IssueWrites
  tasks: TaskReads
  taskWrites: TaskWrites
  agentWrites: AgentWrites
  smartLists: SmartListOps
  issueFilters: IssueFilterOps
  snapshot: SnapshotDeps
  prompt: PromptDeps
  /** Render one task's prompt from its cached record. */
  taskPrompt: (input: Record<string, unknown>) => Promise<TaskPromptResult>
  save: SaveDeps
  actions: ActionOps
  requireProject: (path: unknown) => ProjectEntry
  ensureWorkspace: () => Promise<WorkspaceOutcome>
}

/**
 * Answer one board request.
 * @param deps - the plugin's operations.
 * @param request - incoming request.
 * @param response - response to write.
 */
export async function handleApi(
  deps: ApiDeps,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const { state, reads, writes } = deps
  const parseIid = (value: unknown): number => {
    const number = typeof value === 'number' ? value : Number(value)
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error('An issue id (iid) is required.')
    return number
  }
  try {
    if (request.method === 'GET' || request.method === 'HEAD') {
      await deps.tasks.ensureFresh()
      const snapshot = buildSnapshot(deps.snapshot)
      if (request.method === 'HEAD') {
        response.writeHead(200, { 'cache-control': 'no-store' })
        response.end()
        return
      }
      sendJson(response, 200, { ok: true, data: snapshot })
      return
    }
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, error: { message: 'Use GET for state or POST for actions.' } })
      return
    }
    if (!isTrustedMutation(request)) {
      sendJson(response, 403, {
        ok: false,
        error: { message: 'Cross-origin or non-JSON requests cannot change GitLab data.' },
      })
      return
    }
    const body = await readJsonBody(request)
    const op = typeof body.op === 'string' ? body.op : 'state'
    switch (op) {
      case 'state':
        await deps.tasks.ensureFresh()
        sendJson(response, 200, { ok: true, data: buildSnapshot(deps.snapshot) })
        return
      case 'sync': {
        // `all` scope is one global query, so a per-project sync request still
        // refreshes the whole list rather than pretending to narrow it.
        if (body.project !== undefined) requireProject(deps.snapshot, body.project)
        const targets = reads.syncTargets()
        if (targets.length === 0) throw new Error('Configure at least one GitLab project before syncing.')
        await Promise.all(targets.map(entry => reads.syncProject(entry)))
        sendJson(response, 200, { ok: true, data: buildSnapshot(deps.snapshot) })
        return
      }
      case 'detail': {
        const project = requireProject(deps.snapshot, body.project)
        const iid = parseIid(body.iid)
        const detail = await reads.detailOf(project, iid, { refresh: body.refresh === true })
        sendJson(response, 200, { ok: true, data: detail })
        return
      }
      case 'prompt': {
        const result = await promptFor(deps.prompt, body)
        sendJson(response, 200, { ok: true, data: result })
        return
      }
      case 'branches': {
        const project = requireProject(deps.snapshot, body.project)
        const branches = await reads.branchesOf(project)
        sendJson(response, 200, { ok: true, data: branches })
        return
      }
      case 'meta': {
        const project = requireProject(deps.snapshot, body.project)
        const candidates = await reads.candidatesOf(project, { refresh: body.refresh === true })
        sendJson(response, 200, { ok: true, data: candidates })
        return
      }
      case 'update': {
        const result = await writes.updateIssue(body)
        sendJson(response, 200, { ok: true, data: { ...result, snapshot: buildSnapshot(deps.snapshot) } })
        return
      }
      case 'comment': {
        const result = await writes.commentIssue(body)
        sendJson(response, 200, { ok: true, data: result })
        return
      }
      case 'workspace': {
        const outcome = await deps.ensureWorkspace()
        state.defaultWorkspaceId = outcome.workspaceId
        state.defaultWorkspaceError = outcome.error
        sendJson(response, 200, { ok: true, data: { ...outcome, snapshot: buildSnapshot(deps.snapshot) } })
        return
      }
      case 'settings': {
        sendJson(response, 200, { ok: true, data: { settings: deps.settings() } })
        return
      }
      case 'settingsSave': {
        const next = validateSettingsSave(deps.settings(), body)
        const saved = await saveSettings(deps.save, next)
        sendJson(response, 200, { ok: true, data: { settings: saved } })
        return
      }
      case 'tasks':
        await deps.tasks.refresh()
        sendJson(response, 200, { ok: true, data: buildSnapshot(deps.snapshot) })
        return
      case 'smartLists':
        await deps.smartLists.refreshMeta()
        sendJson(response, 200, { ok: true, data: buildSnapshot(deps.snapshot) })
        return
      case 'smartListTasks': {
        const result = await deps.smartLists.tasksFor(body.smartListId)
        sendJson(response, 200, { ok: true, data: result })
        return
      }
      case 'smartListSave': {
        const result = await deps.smartLists.save(body.smartListId, body)
        sendJson(response, 200, {
          ok: true,
          data: { ...result, snapshot: buildSnapshot(deps.snapshot) },
        })
        return
      }
      case 'smartListDelete': {
        await deps.smartLists.remove(body.smartListId)
        sendJson(response, 200, { ok: true, data: { snapshot: buildSnapshot(deps.snapshot) } })
        return
      }
      case 'issueFilterRun': {
        const result = await deps.issueFilters.run(body.filterId)
        sendJson(response, 200, {
          ok: true,
          data: { ...result, snapshot: buildSnapshot(deps.snapshot) },
        })
        return
      }
      case 'issueFilterSave': {
        const filter = await deps.issueFilters.save(body)
        sendJson(response, 200, {
          ok: true,
          data: { filter, snapshot: buildSnapshot(deps.snapshot) },
        })
        return
      }
      case 'issueFilterDelete': {
        await deps.issueFilters.remove(body.filterId)
        sendJson(response, 200, { ok: true, data: { snapshot: buildSnapshot(deps.snapshot) } })
        return
      }
      case 'agentRunsRefresh':
        await deps.tasks.refreshAgentRuns()
        sendJson(response, 200, { ok: true, data: buildAgentSnapshot(deps.tasks) })
        return
      case 'agentHistoryMore':
        await deps.tasks.loadAgentHistory()
        sendJson(response, 200, { ok: true, data: buildSnapshot(deps.snapshot) })
        return
      case 'agentRunComplete': {
        await deps.tasks.completeAgentRun(body.runId)
        sendJson(response, 200, { ok: true, data: { snapshot: buildSnapshot(deps.snapshot) } })
        return
      }
      case 'agentItemCreate': {
        const result = await deps.agentWrites.itemCreate(body.runId, body.title)
        sendJson(response, 200, {
          ok: true,
          data: { ...result, snapshot: buildSnapshot(deps.snapshot) },
        })
        return
      }
      case 'agentItemUpdate': {
        const result = await deps.agentWrites.itemUpdate(body)
        sendJson(response, 200, {
          ok: true,
          data: { ...result, snapshot: buildSnapshot(deps.snapshot) },
        })
        return
      }
      case 'agentItemDelete': {
        const result = await deps.agentWrites.itemDelete(body.runId, body.itemId)
        sendJson(response, 200, {
          ok: true,
          data: { ...result, snapshot: buildSnapshot(deps.snapshot) },
        })
        return
      }
      case 'taskCreate': {
        const result = await deps.taskWrites.create(body)
        sendJson(response, 200, {
          ok: true,
          data: { ...result, snapshot: buildSnapshot(deps.snapshot) },
        })
        return
      }
      case 'taskUpdate': {
        const result = await deps.taskWrites.update(body)
        sendJson(response, 200, {
          ok: true,
          data: { ...result, snapshot: buildSnapshot(deps.snapshot) },
        })
        return
      }
      case 'taskStatus': {
        const result = await deps.taskWrites.setStatus(body.taskId, body.status)
        sendJson(response, 200, {
          ok: true,
          data: { ...result, snapshot: buildSnapshot(deps.snapshot) },
        })
        return
      }
      case 'taskComplete': {
        const result = await deps.taskWrites.complete(body.taskId)
        sendJson(response, 200, {
          ok: true,
          data: { ...result, snapshot: buildSnapshot(deps.snapshot) },
        })
        return
      }
      case 'taskReopen': {
        const result = await deps.taskWrites.reopen(body.taskId)
        sendJson(response, 200, {
          ok: true,
          data: { ...result, snapshot: buildSnapshot(deps.snapshot) },
        })
        return
      }
      case 'taskLink': {
        const result = await deps.taskWrites.link(body.taskId, body.project, body.iid)
        sendJson(response, 200, {
          ok: true,
          data: { ...result, snapshot: buildSnapshot(deps.snapshot) },
        })
        return
      }
      case 'taskUnlink': {
        const result = await deps.taskWrites.unlink(body.taskId)
        sendJson(response, 200, {
          ok: true,
          data: { ...result, snapshot: buildSnapshot(deps.snapshot) },
        })
        return
      }
      case 'taskPrompt': {
        const result = await deps.taskPrompt(body)
        sendJson(response, 200, { ok: true, data: result })
        return
      }
      case 'actionRun': {
        const run = deps.actions.start(body.actionId)
        sendJson(response, 200, { ok: true, data: { run, snapshot: buildSnapshot(deps.snapshot) } })
        return
      }
      case 'actionRunGet': {
        const run = deps.actions.get(body.runId)
        sendJson(response, 200, { ok: true, data: { run } })
        return
      }
      case 'actionRunContinue': {
        const run = deps.actions.proceed(body.runId)
        sendJson(response, 200, { ok: true, data: { run } })
        return
      }
      case 'actionRunCancel': {
        const run = deps.actions.cancel(body.runId)
        sendJson(response, 200, { ok: true, data: { run } })
        return
      }
      case 'actionRuns': {
        const runs = deps.actions.runs(body.actionId)
        sendJson(response, 200, { ok: true, data: { runs } })
        return
      }
      case 'issueTasks': {
        const project = requireProject(deps.snapshot, body.project)
        const iid = parseIid(body.iid)
        const tasks = await deps.tasks.forIssue(project.path, iid, {
          includeCompleted: body.includeCompleted === true,
        })
        sendJson(response, 200, { ok: true, data: { tasks } })
        return
      }
      default:
        sendJson(response, 400, { ok: false, error: { message: `Unknown operation "${op}".` } })
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    sendJson(response, 400, { ok: false, error: { message } })
  }
}
