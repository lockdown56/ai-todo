/**
 * The glab seam: every GitLab read and write goes through one subprocess call.
 *
 * Credentials stay in glab's own store. The child process runs with a scrubbed
 * environment and this module never reads a token. Failures become one readable
 * error each, because a sync error is shown verbatim in the page banner and in
 * the tool output.
 *
 * @module @local/task-board/host/glab
 */
import {
  GLAB_GRACE_MS,
  MAX_OUTPUT_BYTES,
  MAX_PAGES,
  MAX_STDERR_BYTES,
  PAGE_SIZE,
  STATES,
} from './constants.ts'
import type { IssueFilters, Settings } from './types.ts'
import { safeParse, text } from './util.ts'

/** One collected stream of a finished subprocess. */
interface CollectedReader {
  readFrom(offset: number): { text: string; lossy?: boolean }
}

/** The subprocess handle shape this module relies on. */
export interface SubprocessHandle {
  collected?: { stdout?: CollectedReader; stderr?: CollectedReader }
  done: Promise<{ exitCode: number | null; signal: string | null }>
}

/** The subprocess service shape this module relies on. */
export interface SubprocessService {
  spawn(spec: {
    argv: string[]
    cwd: string
    stdio: Record<string, unknown>
    graceMs: number
    signal: AbortSignal
  }): SubprocessHandle
}

/** What the glab seam needs from the plugin. */
export interface GlabDeps {
  /** Current settings; read per call because a save replaces them. */
  settings: () => Settings
  /** The subprocess service, or undefined in a profile without one. */
  subprocess: () => SubprocessService
  /** Directory glab runs in; it only resolves its config. */
  cwd: () => string
}

/** The API operations the rest of the Host half calls. */
export interface GlabApi {
  get: (path: string) => Promise<unknown>
  write: (method: string, path: string, body: unknown) => Promise<unknown>
  listAll: (basePath: string, limit: number) => Promise<{ items: unknown[]; truncated: boolean }>
  buildFilterQuery: (filters: IssueFilters) => string
}

/**
 * Read one collected output stream completely.
 * @param handle - subprocess handle.
 * @param name - stream name.
 * @returns captured text.
 */
function collected(handle: SubprocessHandle, name: 'stdout' | 'stderr'): { text: string; lossy: boolean } {
  const reader = handle.collected?.[name]
  if (reader === undefined) return { text: '', lossy: false }
  const read = reader.readFrom(0)
  return { text: read.text, lossy: read.lossy === true }
}

/**
 * Turn one failed glab run into one readable error.
 * @param body - message from the JSON response, when the CLI printed one.
 * @param stderr - joined stderr lines without the CLI prefix.
 * @param outcome - process outcome.
 * @param host - the GitLab host, for the sign-in hint.
 * @returns the failure to throw.
 */
function glabFailure(
  body: string,
  stderr: string,
  outcome: { exitCode: number | null; signal: string | null },
  host: string,
): Error {
  const detail = body !== '' ? body : stderr !== '' ? stderr : ''
  if (/authentication|not logged in|401|no token/i.test(detail)) {
    return new Error(
      `glab is not authenticated for ${host}. Run \`glab auth login --hostname ${host}\` on the Host, then sync again.`
      + `${detail === '' ? '' : ` (${detail})`}`,
    )
  }
  if (/403|404/i.test(detail)) {
    return new Error(`GitLab refused the request: ${detail === '' ? 'not found or no permission' : detail}`)
  }
  if (detail === '') {
    return new Error(
      `glab exited with ${outcome.signal !== null ? `signal ${outcome.signal}` : `code ${String(outcome.exitCode)}`}.`,
    )
  }
  return new Error(detail)
}

/**
 * Build the API operations bound to this plugin instance.
 * @param deps - settings, subprocess, and working directory.
 * @returns the glab-backed API.
 */
export function createGlabApi(deps: GlabDeps): GlabApi {
  /**
   * Run one `glab api` call and return its parsed JSON body.
   * @param request - call description.
   * @returns parsed JSON.
   */
  async function runGlab({ args, input, signal }: {
    args: string[]
    input?: string
    signal?: AbortSignal
  }): Promise<unknown> {
    const settings = deps.settings()
    const service = deps.subprocess()
    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort(new Error(`glab did not answer within ${settings.timeoutMs} ms`))
    }, settings.timeoutMs)
    const forwardAbort = (): void => { controller.abort(signal?.reason) }
    if (signal !== undefined) {
      if (signal.aborted) controller.abort(signal.reason)
      else signal.addEventListener('abort', forwardAbort, { once: true })
    }
    try {
      const argv = [settings.glabCommand, '--hostname', settings.gitlabHost, ...args]
      let handle: SubprocessHandle
      try {
        handle = service.spawn({
          argv,
          cwd: deps.cwd(),
          stdio: {
            stdin: input === undefined ? 'ignore' : { data: input },
            stdout: { maxBytes: MAX_OUTPUT_BYTES },
            stderr: { maxBytes: MAX_STDERR_BYTES },
          },
          graceMs: GLAB_GRACE_MS,
          signal: controller.signal,
        })
      } catch (error) {
        throw new Error(
          `Cannot start "${settings.glabCommand}": ${error instanceof Error ? error.message : String(error)}.`
          + ' Install the GitLab CLI or set "glabCommand".',
        )
      }
      let outcome: { exitCode: number | null; signal: string | null }
      try {
        outcome = await handle.done
      } catch (error) {
        throw new Error(
          `"${settings.glabCommand}" failed: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      const stdout = collected(handle, 'stdout')
      const stderr = collected(handle, 'stderr')
      if (stdout.lossy) throw new Error(`glab output exceeded ${MAX_OUTPUT_BYTES} bytes; narrow the request.`)
      const failure = stderr.text
        .split('\n')
        .map(line => line.replace(/^glab:\s*/i, '').trim())
        .filter(line => line !== '')
      const stderrText = failure.join(' ')
      if (outcome.exitCode !== 0 || outcome.signal !== null) {
        const parsed = safeParse(stdout.text)
        const record = parsed !== null && typeof parsed === 'object' ? parsed as Record<string, unknown> : undefined
        const fromBody = typeof record?.message === 'string'
          ? record.message
          : typeof record?.error === 'string' ? record.error : ''
        throw glabFailure(fromBody, stderrText, outcome, settings.gitlabHost)
      }
      if (stdout.text.trim() === '') {
        throw new Error(`glab returned no output${stderrText === '' ? '' : `: ${stderrText}`}`)
      }
      const parsed = safeParse(stdout.text)
      if (parsed === undefined) {
        throw new Error(`glab returned output that is not JSON: ${stdout.text.slice(0, 200)}`)
      }
      return parsed
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', forwardAbort)
    }
  }

  /** One GitLab API read. */
  function get(path: string): Promise<unknown> {
    return runGlab({ args: ['api', path] })
  }

  /** One GitLab API write with a JSON body sent on stdin. */
  function write(method: string, path: string, body: unknown): Promise<unknown> {
    return runGlab({
      args: ['api', '--method', method, '--input', '-', path],
      input: JSON.stringify(body),
    })
  }

  /**
   * Walk one paginated GitLab collection until a short page or the cap.
   * @param basePath - path with its query string, without pagination.
   * @param limit - most items to keep.
   * @returns collected items.
   */
  async function listAll(basePath: string, limit: number): Promise<{ items: unknown[]; truncated: boolean }> {
    const items: unknown[] = []
    const separator = basePath.includes('?') ? '&' : '?'
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const batch = await get(`${basePath}${separator}per_page=${PAGE_SIZE}&page=${page}`)
      if (!Array.isArray(batch)) throw new Error('GitLab returned an unexpected payload for a list request.')
      items.push(...batch)
      if (items.length >= limit) return { items: items.slice(0, limit), truncated: true }
      if (batch.length < PAGE_SIZE) return { items, truncated: false }
    }
    return { items, truncated: true }
  }

  /**
   * Validate and build the GitLab-side filter string for one ad-hoc query.
   * All values are URL-encoded; time filters must carry a timezone, matching
   * glab's own requirement.
   * @param filters - tool-supplied filters.
   * @returns query fragment starting with '&'.
   */
  function buildFilterQuery(filters: IssueFilters): string {
    const settings = deps.settings()
    const query: string[] = []
    const search = text(filters.search)
    if (search !== '') query.push(`search=${encodeURIComponent(search)}`)

    const label = text(filters.label)
    if (label !== '') query.push(`labels=${encodeURIComponent(label)}`)

    const milestone = text(filters.milestone)
    if (milestone !== '') query.push(`milestone=${encodeURIComponent(milestone)}`)

    const state = typeof filters.state === 'string' && (STATES as readonly string[]).includes(filters.state)
      ? filters.state
      : ((STATES as readonly string[]).includes(settings.defaultState) ? settings.defaultState : 'opened')
    if (state !== 'all') query.push(`state=${state}`)

    const assignee = text(filters.assignee)
    if (assignee === 'me') {
      query.push('scope=assigned_to_me')
    } else if (assignee !== '') {
      query.push(`assignee_username=${encodeURIComponent(assignee)}`)
    }

    const updatedAfter = text(filters.updatedAfter)
    if (updatedAfter !== '') {
      // A date without a timezone makes glab answer "invalid time format".
      if (!/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/.test(updatedAfter)) {
        throw new Error('updatedAfter must be an ISO-8601 instant with a timezone, e.g. 2026-11-20T00:00:00+08:00.')
      }
      query.push(`updated_after=${encodeURIComponent(updatedAfter)}`)
    }
    return query.length === 0 ? '' : `&${query.join('&')}`
  }

  return { get, write, listAll, buildFilterQuery }
}
