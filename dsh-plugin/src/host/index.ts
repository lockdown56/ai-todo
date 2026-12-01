/**
 * Task board — the Host half of the `@local/task-board` bundle.
 *
 * The board is built on AI 清单 tasks, with GitLab issues as their source. The
 * Host half reads GitLab through the `glab` CLI on `ctx.subprocess` and talks to
 * the AI 清单 API over plain HTTP. It keeps the issue cache, the task cache, and
 * the link between them in memory, performs the edits a user asks for, renders
 * prompts for issues and tasks, and serves both the board page and the model
 * tools from the same operations.
 *
 * This module only assembles: every operation lives in its own file under
 * `src/host/`, and `apply` wires them to the Loader with one shared runtime
 * cache and the row's settings. GitLab credentials stay in glab's own store, so
 * the scrubbed child environment never carries them and nothing here reads a
 * GitLab token. The AI 清单 request carries the `api_key` the credential store
 * holds for the configured address; see `todo.ts` for why only that credential
 * kind is used.
 *
 * @module @local/task-board
 */
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { readDshSessionTitle, registerDshHooks } from '../../hooks/dsh/index.ts'
import { createActionRunner } from './action-runs.ts'
import type { ActionSubprocess } from './action-runs.ts'
import { resolveActionWorkspace, workspaceEntries } from './actions.ts'
import type { WorkspaceSource } from './actions.ts'
import { createAgentWrites } from './agent-writes.ts'
import { API_PATH } from './constants.ts'
import type { SubprocessService } from './glab.ts'
import { createGlabApi } from './glab.ts'
import { handleApi } from './http.ts'
import { createIssueFilterOps } from './issue-filters.ts'
import { createIssueReads } from './issues.ts'
import { promptFor } from './prompt.ts'
import { pruneRuntime, runtimeState, seenProjects } from './runtime.ts'
import type { ConfigEditor } from './settings-save.ts'
import { saveSettings } from './settings-save.ts'
import type { SaveDeps } from './settings-save.ts'
import { normalizeSettings } from './settings.ts'
import { buildSnapshot, requireProject } from './snapshot.ts'
import { createSmartListOps } from './smart-lists.ts'
import { buildTaskPrompt } from './task-prompt.ts'
import { createTaskReads } from './tasks.ts'
import { createTaskWrites } from './task-writes.ts'
import { createTodoApi, resolveApiUrl } from './todo.ts'
import { createTools } from './tools.ts'
import type { ActionDefinition, Settings, TaskPromptResult } from './types.ts'
import { text } from './util.ts'
import { ensureDefaultWorkspace } from './workspace.ts'
import type { WorkspaceRegistry } from './workspace.ts'
import { createIssueWrites } from './writes.ts'

/**
 * Unwrap the live references a volatile config field arrives as.
 *
 * `apply` receives the parsed config, where `issueFilters` is a reference whose
 * `.get()` holds the current snapshot. Everything downstream works with plain
 * values, so the reference is replaced here once, at the boundary.
 * @param raw - the row configuration `apply` received.
 * @returns the same fields with every reference replaced by its value.
 */
function unwrapVolatile(raw: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = { ...raw }
  for (const [key, value] of Object.entries(raw)) {
    if (value !== null && typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function') {
      try {
        result[key] = (value as { get(): unknown }).get()
      } catch {
        // An unreadable reference leaves the field absent, which each normalizer
        // already treats as "not configured".
        delete result[key]
      }
    }
  }
  return result
}

/** Loader row name (matches `cordis.patch.yml`). */
export const name = 'task-board'

/**
 * Row configuration schema.
 *
 * Only `issueFilters` is declared, and only as a volatile field: the filter
 * dialog saves through the config editor, and a volatile field commits into the
 * running instance instead of remounting the row, so saving a filter never
 * interrupts a running action or conversation. The value is typed `any` on
 * purpose — a bad hand-written entry is dropped by `parseIssueFilters` with one
 * diagnostic, where a strict schema would fail the whole plugin's activation.
 * Every other field stays out of the schema and keeps its existing handling.
 */
export const Config = Schema.object({
  issueFilters: Schema.array(Schema.any()).default([]).volatile(),
})

/**
 * Required Host services. `tools` always exists in an agent-capable Host; the
 * subprocess seam, the web server, and the workspace registry are optional so
 * the plugin stays inert instead of throwing in a profile composed without them.
 */
export const inject = ['tools']

/**
 * Mount the Task board Host half.
 * @param ctx - plugin context.
 * @param config - row configuration.
 */
export function apply(ctx: Context, config: Record<string, unknown>): void {
  const warn = (message: string): void => {
    try {
      ctx.logger?.warn?.(`task-board: ${message}`)
    } catch {
      // A missing logger must never fail activation.
    }
  }

  // `issueFilters` arrives as a live reference rather than a value, because the
  // schema declares it volatile. Read it once so the rest of the Host half works
  // with plain data, the same way it treats every other configuration field.
  let settings: Settings = normalizeSettings(unwrapVolatile(config), warn)
  const state = runtimeState()

  /** Settings in effect; a save replaces them, so readers ask each time. */
  const current = (): Settings => settings
  registerDshHooks(
    ctx,
    fileURLToPath(new URL('../hooks/dsh/task-board-agent-run.sh', import.meta.url)),
    () => current().todoEnabled ? resolveApiUrl(current()) : undefined,
    warn,
  )

  /** The subprocess seam, resolved lazily so a profile without one still loads. */
  const subprocess = (): SubprocessService => {
    const service = ctx.get('subprocess') as SubprocessService | undefined
    if (service === undefined) {
      throw new Error('This profile has no subprocess service, so the Task board cannot run glab.')
    }
    return service
  }

  /** The directory glab runs in; it only resolves its config, so any existing one works. */
  const cwd = (): string => process.env.HOME ?? process.cwd()

  pruneRuntime(state, settings)

  const api = createGlabApi({ settings: current, subprocess, cwd })

  /** The signed-in GitLab username, cached for the process. */
  const currentUsername = async (): Promise<string> => {
    if (state.username !== undefined) return state.username
    const self = await api.get('/user')
    const username = self !== null && typeof self === 'object'
      ? String((self as Record<string, unknown>).username ?? '').trim()
      : ''
    if (username === '') throw new Error('GitLab did not report the signed-in user.')
    state.username = username
    return username
  }

  const reads = createIssueReads({ settings: current, state, api, currentUsername })
  const todo = createTodoApi({ settings: current, dshSessionTitle: (id) => readDshSessionTitle(ctx, id) })
  const tasks = createTaskReads({ settings: current, state, todo })
  const smartLists = createSmartListOps({ settings: current, state, todo, tasks })
  /* ---------------- actions ---------------- */

  const workspaceSource = (): WorkspaceSource | undefined => (
    ctx.get('workspaceRegistry') as WorkspaceSource | undefined
  )
  const actionRunner = createActionRunner({
    state,
    subprocess: () => subprocess() as unknown as ActionSubprocess,
  })
  // A row reload stops the process but keeps the cache: whatever the previous
  // instance was running can no longer be observed, so it reports cancelled.
  actionRunner.settleInterrupted()

  /** One configured action by id, or a readable failure. */
  const findAction = (actionId: unknown): ActionDefinition => {
    const id = text(actionId)
    if (id === '') throw new Error('An action id is required.')
    const action = settings.actions.find(entry => entry.id === id)
    if (action === undefined) throw new Error(`No action "${id}" is defined; reload the board and retry.`)
    return action
  }
  const entryList = () => workspaceEntries(workspaceSource())
  const actionOps = {
    start(actionId: unknown) {
      const action = findAction(actionId)
      if (action.kind !== 'command') {
        throw new Error(`"${action.name}" is a session action; open it from the board instead of running it.`)
      }
      const workspace = resolveActionWorkspace(action, entryList(), settings.defaultWorkspacePath)
      return actionRunner.start(action, workspace)
    },
    get(runId: unknown) {
      const run = actionRunner.get(text(runId))
      if (run === undefined) throw new Error('This run is no longer available; start the action again.')
      return run
    },
    proceed(runId: unknown) { return actionRunner.proceed(text(runId)) },
    cancel(runId: unknown) { return actionRunner.cancel(text(runId)) },
    runs(actionId: unknown) {
      findAction(actionId)
      return actionRunner.runsOf(text(actionId))
    },
  }

  const snapshotDeps = {
    settings: current,
    state,
    reads,
    tasks,
    workspaces: workspaceSource,
    actionRuns: (actionId: string) => actionRunner.runsOf(actionId),
  }
  const requireProjectFor = (path: unknown) => requireProject(snapshotDeps, path)
  const writes = createIssueWrites({
    settings: current,
    state,
    api,
    reads,
    requireProject: requireProjectFor,
  })
  const promptDeps = { settings: current, state, api, reads, requireProject: requireProjectFor }
  const taskWrites = createTaskWrites({
    settings: current,
    state,
    todo,
    reads,
    tasks,
    writes,
    requireProject: requireProjectFor,
  })
  const agentWrites = createAgentWrites({ state, todo, tasks })

  /** Render one cached task's prompt; a fresh read is attempted once. */
  const taskPrompt = async (input: Record<string, unknown>): Promise<TaskPromptResult> => {
    const id = text(input.taskId)
    if (id === '') throw new Error('A task id is required.')
    if (state.tasks.get(id) === undefined) await tasks.ensureFresh()
    const task = state.tasks.get(id)
    if (task === undefined) {
      throw new Error('This task is not on the board; refresh the task list and retry.')
    }
    return buildTaskPrompt(
      {
        settings: current,
        projectEntry: path => settings.projects.find(entry => entry.path === path) ?? null,
      },
      task,
      { branch: input.branch, extra: input.extra },
    )
  }
  const workspaceDeps = {
    settings: current,
    subprocess,
    cwd,
    registry: () => ctx.get('workspaceRegistry') as WorkspaceRegistry | undefined,
  }
  const ensureWorkspace = () => ensureDefaultWorkspace(workspaceDeps)

  /* ---------------- HTTP API ---------------- */

  const saveDeps: SaveDeps = {
    // Unwrapped, not the raw object: `issueFilters` arrives as a live reference
    // and writing that reference back to the profile would corrupt the file.
    rawConfig: unwrapVolatile(config ?? {}),
    settings: current,
    state,
    warn,
    // `fiber.entry` comes from the Loader's own augmentation of the Cordis
    // Fiber, which this package does not depend on; the config editor is what
    // ultimately interprets it.
    entry: () => (ctx.fiber as unknown as { entry?: unknown } | undefined)?.entry,
    editor: () => ctx.get('configEditor') as ConfigEditor | undefined,
    setSettings: (next: Settings) => { settings = next },
    prune: () => pruneRuntime(state, settings),
  }

  const filterOps = createIssueFilterOps({
    settings: current,
    state,
    readClauses: reads.readClauses,
    // Dropping a filter returns the board to its unfiltered list, which is the
    // same read a plain sync performs.
    readUnfiltered: async () => {
      await Promise.all(reads.syncTargets().map(target => reads.syncProject(target)))
    },
    saveFilters: async (next) => {
      const saved = await saveSettings(saveDeps, { issueFilters: next })
      return saved.issueFilters
    },
    seenProjects: () => seenProjects(state),
  })

  const apiDeps = {
    settings: current,
    state,
    reads,
    writes,
    tasks,
    taskWrites,
    agentWrites,
    smartLists,
    taskPrompt,
    snapshot: snapshotDeps,
    prompt: promptDeps,
    issueFilters: filterOps,
    save: saveDeps,
    actions: actionOps,
    requireProject: requireProjectFor,
    ensureWorkspace,
  }

  /*
   * Serve the board API on the Web carrier. `webServer` must be injected, not
   * read once: profile rows activate concurrently, so a sibling webserver row
   * is usually still initializing here and an eager lookup comes back empty,
   * silently leaving the page without a route. Profiles without a Web GUI keep
   * the child pending, and the model tools still work.
   */
  ctx.inject(['webServer'], (webCtx) => {
    const server = (webCtx as unknown as { webServer: { register(route: unknown): () => void } }).webServer
    webCtx.effect(() => server.register({
      kind: 'exact',
      path: API_PATH,
      handler: (request: Parameters<typeof handleApi>[1], response: Parameters<typeof handleApi>[2]) => {
        void handleApi(apiDeps, request, response)
      },
    }), 'task-board: board API')
  })

  /*
   * A volatile save commits the new value into the running reference and emits
   * `loader/volatile-update` instead of remounting this row. That is what makes
   * an in-page filter save non-disruptive, but it also means this instance has
   * to pick the new value up itself: without this listener the saved filter
   * would exist on disk and in the config but not in `settings` yet.
   */
  // The event belongs to the Loader's own augmentation of the Cordis Context,
  // which this package does not depend on; the handler signature is the whole
  // contract it needs, so it is declared locally rather than pulled in.
  const volatileHost = ctx as unknown as {
    on(event: 'loader/volatile-update', listener: (paths: readonly (readonly string[])[]) => void): void
  }
  volatileHost.on('loader/volatile-update', (paths) => {
    if (!paths.some(path => path[0] === 'issueFilters')) return
    // The reference was committed before this event fired, so reading the same
    // config object again yields the new value.
    try {
      settings = normalizeSettings(unwrapVolatile(config ?? {}), warn)
    } catch (error) {
      warn(`could not reload the saved filters: ${error instanceof Error ? error.message : String(error)}`)
    }
  })

  /* ---------------- model-facing tools ---------------- */

  const tools = ctx.get('tools') as { register(tool: unknown): () => void } | undefined
  if (tools !== undefined) {
    const definitions = createTools({
      settings: current,
      state,
      api,
      reads,
      writes,
      tasks,
      taskWrites,
      smartLists,
      taskPrompt,
      prompt: promptDeps,
      requireProject: requireProjectFor,
      issueFilters: filterOps,
      actions: {
        runs: (actionId: string) => actionRunner.runsOf(actionId),
        workspaces: entryList,
        save: async (next: ActionDefinition[]) => {
          const saved = await saveSettings(apiDeps.save, { actions: next })
          return saved.actions
        },
      },
    })
    for (const definition of definitions) {
      ctx.effect(() => tools.register(definition), `task-board: ${definition.name}`)
    }
  }

  // Disposal stops whatever this instance still owns: a row reload must not
  // leave a child process running with nobody able to observe or stop it.
  ctx.effect(() => () => { actionRunner.dispose() }, 'task-board: action runs')

  /*
   * Prepare the configured default workspace once at activation. It is the
   * fallback a board-started session uses, so a fresh profile needs neither a
   * manual directory nor a registration before "Ask assistant" works.
   */
  ctx.effect(() => {
    let cancelled = false
    void ensureWorkspace().then((outcome) => {
      if (cancelled) return
      state.defaultWorkspaceId = outcome.workspaceId
      state.defaultWorkspaceError = outcome.error
      if (outcome.error !== null) warn(`default workspace: ${outcome.error}`)
    })
    return () => { cancelled = true }
  }, 'task-board: default workspace')
}

/** Re-exported so the page-facing snapshot type stays reachable from the entry. */
export { buildSnapshot }
export { promptFor }
