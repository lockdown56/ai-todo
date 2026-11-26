/**
 * Action definitions: validation, workspace resolution, and the snapshot shape.
 *
 * One action is either a **command** flow the Host executes step by step, or a
 * **session** prompt opened as a draft in a workspace. Both kinds name a
 * workspace; an empty `workspaceId` means the board's default workspace, so a
 * fresh profile can run an action without binding one first.
 *
 * Parsing is strict — every rejection names the field and, for a step, its
 * position — because the same parser serves the row configuration (where one
 * bad entry must not take the board down) and the assistant's write tool (where
 * the message is the model's only way to fix its own input).
 *
 * @module @local/task-board/host/actions
 */
import {
  DEFAULT_ACTION_STEP_TIMEOUT_MS,
  MAX_ACTION_CONFIRM,
  MAX_ACTION_DESCRIPTION,
  MAX_ACTION_ENV,
  MAX_ACTION_ENV_VALUE,
  MAX_ACTION_NAME,
  MAX_ACTION_PROMPT_BYTES,
  MAX_ACTION_SCRIPT_BYTES,
  MAX_ACTION_STEP_NAME,
  MAX_ACTION_STEP_TIMEOUT_MS,
  MAX_ACTION_STEPS,
  MIN_ACTION_STEP_TIMEOUT_MS,
} from './constants.ts'
import type {
  ActionDefinition,
  ActionRun,
  ActionStepDefinition,
  ActionSummary,
  ActionWorkspace,
  CommandAction,
  SessionAction,
} from './types.ts'
import { byteLength, clampInt, isRecord, text } from './util.ts'

/** One registered workspace, as the resolver needs it. */
export interface WorkspaceEntry {
  id: string
  path: string
  title: string
}

/** The registry shape this module reads. */
export interface WorkspaceSource {
  list(): Array<{ id: string | number; path: string; title?: string }>
}

/** The id shape an action carries: a slug, so it is stable in a URL or a tool call. */
const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/

/** An environment variable name the shell accepts. */
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Variables an action may not override: the runner owns them. */
const RESERVED_ENV = new Set([
  'ACTION_ID',
  'ACTION_NAME',
  'ACTION_RUN_ID',
  'ACTION_RUN_DIR',
  'ACTION_WORKSPACE',
  'ACTION_STEP_INDEX',
  'ACTION_STEP_NAME',
])

/**
 * Turn free text into an action id.
 * @param value - candidate name or explicit id.
 * @returns a slug, or '' when nothing usable remains.
 */
export function slugOf(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

/**
 * Pick an id no existing action uses.
 * @param base - preferred id.
 * @param taken - ids already defined.
 * @returns `base`, or `base-2`, `base-3`, … when it is taken.
 */
export function uniqueActionId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${base}-${suffix}`
    if (!taken.has(candidate)) return candidate
  }
  throw new Error(`Cannot derive a free id from "${base}".`)
}

/** Read one step of a command action. */
function parseStep(raw: unknown, index: number): ActionStepDefinition {
  const position = `step ${index + 1}`
  if (!isRecord(raw)) throw new Error(`${position} must be an object with a "run" script or a "confirm" message.`)
  const name = text(raw.name) === '' ? `Step ${index + 1}` : text(raw.name)
  if (name.length > MAX_ACTION_STEP_NAME) {
    throw new Error(`${position}: "name" is longer than ${MAX_ACTION_STEP_NAME} characters.`)
  }
  const run = typeof raw.run === 'string' ? raw.run.trim() : ''
  const confirm = typeof raw.confirm === 'string' ? raw.confirm.trim() : ''
  if (run !== '' && confirm !== '') {
    throw new Error(`${position} ("${name}") must use either "run" or "confirm", not both.`)
  }
  if (run === '' && confirm === '') {
    throw new Error(`${position} ("${name}") needs a "run" script or a "confirm" message.`)
  }
  if (run !== '') {
    if (byteLength(run) > MAX_ACTION_SCRIPT_BYTES) {
      throw new Error(`${position} ("${name}"): the script exceeds ${MAX_ACTION_SCRIPT_BYTES} bytes.`)
    }
    const timeoutMs = raw.timeoutMs === undefined
      ? DEFAULT_ACTION_STEP_TIMEOUT_MS
      : clampInt(
          raw.timeoutMs,
          MIN_ACTION_STEP_TIMEOUT_MS,
          MAX_ACTION_STEP_TIMEOUT_MS,
          DEFAULT_ACTION_STEP_TIMEOUT_MS,
        )
    return { name, kind: 'run', run, timeoutMs }
  }
  if (confirm.length > MAX_ACTION_CONFIRM) {
    throw new Error(`${position} ("${name}"): the confirmation text is longer than ${MAX_ACTION_CONFIRM} characters.`)
  }
  return { name, kind: 'confirm', confirm }
}

/** Read the environment map of a command action. */
function parseEnv(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) return {}
  if (!isRecord(raw)) throw new Error('"env" must be an object of variable names and values.')
  const entries = Object.entries(raw)
  if (entries.length > MAX_ACTION_ENV) {
    throw new Error(`"env" holds ${entries.length} variables; at most ${MAX_ACTION_ENV} are accepted.`)
  }
  const env: Record<string, string> = {}
  for (const [name, value] of entries) {
    if (!ENV_NAME_PATTERN.test(name)) throw new Error(`"env" key "${name}" is not a valid variable name.`)
    if (RESERVED_ENV.has(name.toUpperCase())) {
      throw new Error(`"env" key "${name}" is reserved by the runner and cannot be set.`)
    }
    const resolved = typeof value === 'string' ? value : String(value ?? '')
    if (resolved.length > MAX_ACTION_ENV_VALUE) {
      throw new Error(`"env" value for "${name}" exceeds ${MAX_ACTION_ENV_VALUE} characters.`)
    }
    env[name] = resolved
  }
  return env
}

/**
 * Validate one action definition.
 *
 * `kind` decides which body fields apply: a command action takes `steps`, a
 * session action takes `prompt`. Supplying the other body is an error rather
 * than a silent discard, so a caller that mixed the two kinds learns why.
 * @param raw - untrusted definition.
 * @returns the normalized action.
 */
export function parseAction(raw: unknown): ActionDefinition {
  if (!isRecord(raw)) throw new Error('Each action must be an object.')
  const name = text(raw.name)
  if (name === '') throw new Error('An action needs a "name".')
  if (name.length > MAX_ACTION_NAME) throw new Error(`"name" is longer than ${MAX_ACTION_NAME} characters.`)
  const explicitId = text(raw.id)
  const id = explicitId === '' ? slugOf(name) : slugOf(explicitId)
  if (!ID_PATTERN.test(id)) {
    throw new Error(`"${explicitId === '' ? name : explicitId}" does not produce a usable action id; set "id" explicitly.`)
  }
  const description = text(raw.description)
  if (description.length > MAX_ACTION_DESCRIPTION) {
    throw new Error(`"description" is longer than ${MAX_ACTION_DESCRIPTION} characters.`)
  }
  const workspaceId = text(raw.workspaceId)
  const kind = raw.kind === undefined ? 'command' : text(raw.kind)
  if (kind !== 'command' && kind !== 'session') {
    throw new Error(`"kind" must be "command" or "session" for action "${name}".`)
  }
  if (kind === 'session') {
    for (const field of ['steps', 'cwd', 'env'] as const) {
      if (raw[field] !== undefined) {
        throw new Error(`Action "${name}" is a session action; it takes "prompt", not "${field}".`)
      }
    }
    const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : ''
    if (prompt === '') throw new Error(`Session action "${name}" needs a "prompt".`)
    if (byteLength(prompt) > MAX_ACTION_PROMPT_BYTES) {
      throw new Error(`Session action "${name}": the prompt exceeds ${MAX_ACTION_PROMPT_BYTES} bytes.`)
    }
    const action: SessionAction = {
      kind: 'session',
      id,
      name,
      description,
      workspaceId,
      prompt,
      agentPreset: text(raw.agentPreset),
    }
    return action
  }
  if (raw.prompt !== undefined) throw new Error(`Action "${name}" is a command action; it takes "steps", not "prompt".`)
  if (raw.agentPreset !== undefined) {
    throw new Error(`Action "${name}" is a command action; it takes "steps", not "agentPreset".`)
  }
  const rawSteps = Array.isArray(raw.steps) ? raw.steps : []
  if (rawSteps.length === 0) throw new Error(`Command action "${name}" needs at least one step.`)
  if (rawSteps.length > MAX_ACTION_STEPS) {
    throw new Error(`Action "${name}" has ${rawSteps.length} steps; at most ${MAX_ACTION_STEPS} are accepted.`)
  }
  const action: CommandAction = {
    kind: 'command',
    id,
    name,
    description,
    workspaceId,
    cwd: text(raw.cwd).replace(/^[/\\]+/, ''),
    env: parseEnv(raw.env),
    steps: rawSteps.map((step, index) => parseStep(step, index)),
  }
  return action
}

/**
 * Parse every configured action, dropping the ones that fail.
 *
 * Used at activation: one broken entry is reported and skipped, so the rest of
 * the board keeps working. Duplicate ids are dropped rather than renamed,
 * because a hand-written configuration should be fixed instead of guessed at.
 * @param raw - the `actions` configuration value.
 * @param warn - receives one diagnostic per discarded action.
 * @returns the accepted actions, in configuration order.
 */
export function parseActions(raw: unknown, warn: (message: string) => void): ActionDefinition[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    warn('Ignoring "actions": expected a list of action definitions.')
    return []
  }
  const actions: ActionDefinition[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    let action: ActionDefinition
    try {
      action = parseAction(entry)
    } catch (error) {
      warn(`Ignoring an action: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    if (seen.has(action.id)) {
      warn(`Ignoring action "${action.name}": id "${action.id}" is already defined.`)
      continue
    }
    seen.add(action.id)
    actions.push(action)
  }
  return actions
}

/**
 * Resolve the workspace one action runs in.
 *
 * A named workspace that no longer exists is an error rather than a fallback to
 * the default one: running a release flow in the wrong directory is worse than
 * refusing to run it.
 * @param action - the action definition.
 * @param entries - registered workspaces, or undefined when the profile has no registry.
 * @param defaultPath - the board's configured default workspace path.
 * @returns the resolved workspace, or the reason it could not be resolved.
 */
export function resolveActionWorkspace(
  action: ActionDefinition,
  entries: WorkspaceEntry[] | undefined,
  defaultPath: string,
): ActionWorkspace {
  const unresolved = (error: string): ActionWorkspace => ({ workspaceId: '', path: '', title: '', error })
  if (action.workspaceId !== '') {
    if (entries === undefined) {
      return unresolved('This profile has no workspace registry, so the bound workspace cannot be resolved.')
    }
    const found = entries.find(entry => entry.id === action.workspaceId)
    if (found === undefined) {
      return unresolved(
        `Workspace "${action.workspaceId}" is not registered. Bind the action to an existing workspace.`,
      )
    }
    return { workspaceId: found.id, path: found.path, title: found.title, error: null }
  }
  if (defaultPath === '') {
    return unresolved('This action names no workspace and the board has no default workspace (defaultWorkspacePath).')
  }
  if (entries === undefined) {
    return unresolved('This profile has no workspace registry, so the default workspace cannot be resolved.')
  }
  const fallback = entries.find(entry => entry.path === defaultPath)
  if (fallback === undefined) {
    return unresolved(`The default workspace "${defaultPath}" is not registered yet.`)
  }
  return { workspaceId: fallback.id, path: fallback.path, title: fallback.title, error: null }
}

/**
 * Read the workspaces a plan may bind to.
 * @param source - the registry, when this profile has one.
 * @returns entries in registry order; an empty list without a registry.
 */
export function workspaceEntries(source: WorkspaceSource | undefined): WorkspaceEntry[] | undefined {
  if (source === undefined) return undefined
  try {
    return source.list().map(workspace => ({
      id: String(workspace.id),
      path: workspace.path,
      title: typeof workspace.title === 'string' && workspace.title !== '' ? workspace.title : workspace.path,
    }))
  } catch {
    // The registry refuses reads before its storage is ready. A snapshot must
    // still render, so an unreadable registry reads as "none right now".
    return undefined
  }
}

/**
 * Project every action for the snapshot.
 * @param actions - the accepted definitions.
 * @param entries - registered workspaces, or undefined.
 * @param defaultPath - the board's default workspace path.
 * @param runsOf - a list of run summaries per action, newest first.
 * @returns the snapshot rows, in configuration order.
 */
export function actionSummaries(
  actions: ActionDefinition[],
  entries: WorkspaceEntry[] | undefined,
  defaultPath: string,
  runsOf: (actionId: string) => ActionRun[],
): ActionSummary[] {
  return actions.map((action) => {
    const workspace = resolveActionWorkspace(action, entries, defaultPath)
    const runs = runsOf(action.id)
    const last = runs[0]
    const active = runs.find(run => run.status === 'running' || run.status === 'waiting')
    return {
      id: action.id,
      name: action.name,
      description: action.description,
      kind: action.kind,
      workspaceId: action.workspaceId,
      resolvedWorkspaceId: workspace.workspaceId,
      workspacePath: workspace.path,
      workspaceTitle: workspace.title,
      workspaceError: workspace.error,
      steps: action.kind === 'command'
        ? action.steps.map(step => ({ name: step.name, kind: step.kind }))
        : [],
      prompt: action.kind === 'session' ? action.prompt : '',
      agentPreset: action.kind === 'session' ? action.agentPreset : '',
      cwd: action.kind === 'command' ? action.cwd : '',
      lastRun: last === undefined
        ? null
        : {
            id: last.id,
            status: last.status,
            startedAt: last.startedAt,
            endedAt: last.endedAt,
            error: last.error,
          },
      activeRunId: active?.id ?? null,
    }
  })
}
