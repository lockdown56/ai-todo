/**
 * Workspace preparation: the directory a board-started session lives in.
 *
 * The registry refuses a missing directory and never expands `~`, so the
 * directory is created first through the subprocess seam and then registered.
 * This runs once at activation and again whenever the page asks.
 *
 * @module @local/task-board/host/workspace
 */
import { GLAB_GRACE_MS } from './constants.ts'
import type { SubprocessService } from './glab.ts'
import type { Settings, WorkspaceOutcome } from './types.ts'

/** The workspace registry shape this module relies on. */
export interface WorkspaceRegistry {
  list(): Array<{ id: string | number; path: string }>
  create(path: string): Promise<{ id: string | number; path: string }>
}

/** What this module needs from the plugin. */
export interface WorkspaceDeps {
  settings: () => Settings
  subprocess: () => SubprocessService
  cwd: () => string
  registry: () => WorkspaceRegistry | undefined
}

/**
 * Create a directory (and its parents) on the Host. Only a fully qualified path
 * is accepted, which keeps this from inventing a location under the process
 * working directory.
 * @param deps - subprocess seam and settings.
 * @param path - absolute directory path.
 */
async function makeDirectory(deps: WorkspaceDeps, path: string): Promise<void> {
  if (!path.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(path)) {
    throw new Error(`"${path}" is not an absolute path.`)
  }
  const settings = deps.settings()
  const service = deps.subprocess()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('mkdir timed out')), settings.timeoutMs)
  try {
    const windows = process.platform === 'win32'
    const argv = windows ? ['cmd', '/c', 'mkdir', path] : ['mkdir', '-p', path]
    const handle = service.spawn({
      argv,
      cwd: deps.cwd(),
      stdio: { stdin: 'ignore', stdout: { maxBytes: 64 * 1024 }, stderr: { maxBytes: 64 * 1024 } },
      graceMs: GLAB_GRACE_MS,
      signal: controller.signal,
    })
    const outcome = await handle.done
    if (outcome.exitCode !== 0) {
      const stderr = handle.collected?.stderr?.readFrom(0).text.trim() ?? ''
      throw new Error(`could not create ${path}${stderr === '' ? '' : `: ${stderr}`}`)
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Ensure the configured default workspace directory exists and is registered,
 * so sessions the board starts have a home even on a fresh profile.
 * @param deps - settings, subprocess seam, and workspace registry.
 * @returns the outcome, including the workspace id when it succeeded.
 */
export async function ensureDefaultWorkspace(deps: WorkspaceDeps): Promise<WorkspaceOutcome> {
  const path = deps.settings().defaultWorkspacePath
  if (path === '') return { path: '', workspaceId: null, created: false, error: null }
  const registry = deps.registry()
  if (registry === undefined) {
    return { path, workspaceId: null, created: false, error: 'This profile has no workspace registry.' }
  }
  // Already registered under exactly this path: nothing to do.
  const existing = registry.list().find(workspace => workspace.path === path)
  if (existing !== undefined) {
    return { path, workspaceId: String(existing.id), created: false, error: null }
  }
  let madeDirectory = false
  try {
    await makeDirectory(deps, path)
    madeDirectory = true
  } catch (error) {
    return {
      path,
      workspaceId: null,
      created: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  try {
    const workspace = await registry.create(path)
    return { path, workspaceId: String(workspace.id), created: madeDirectory, error: null }
  } catch (error) {
    return {
      path,
      workspaceId: null,
      created: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
