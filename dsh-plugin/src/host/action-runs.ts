/**
 * The command-action runner.
 *
 * One run walks its action's steps in order, spawning each `run` script through
 * the subprocess seam in the action's workspace. The first failure ends the run
 * and leaves the remaining steps skipped; a `confirm` step parks the run until
 * the page proceeds or cancels it. Output is drained while the step runs, so the
 * page shows progress instead of a result that appears at the end.
 *
 * Runs live in the process-lifetime cache, and an activation settles whatever a
 * previous instance left unfinished: a row reload cannot keep a child process or
 * a waiting confirmation alive, so those runs report `cancelled`.
 *
 * @module @local/task-board/host/action-runs
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ACTION_KILL_GRACE_MS,
  ACTION_LOG_POLL_MS,
  MAX_ACTION_RUNS_KEPT,
  MAX_ACTION_RUN_LOG_BYTES,
  MAX_ACTION_STEP_LOG_BYTES,
} from './constants.ts'
import type {
  ActionRun,
  ActionRunStep,
  ActionWorkspace,
  BoardState,
  CommandAction,
} from './types.ts'
import { byteLength, clipBytes } from './util.ts'

/** One collected output stream of a running step. */
interface CollectedReader {
  readFrom(fromByte: number): { text: string; nextOffset: number; lossy?: boolean }
}

/** The subprocess handle shape this module relies on. */
interface ActionHandle {
  collected?: { stdout?: CollectedReader; stderr?: CollectedReader }
  done: Promise<{ exitCode: number | null; signal: string | null }>
}

/** The subprocess service shape this module relies on. */
export interface ActionSubprocess {
  spawn(spec: {
    argv: string[]
    cwd: string
    stdio: Record<string, unknown>
    graceMs: number
    signal: AbortSignal
    env?: NodeJS.ProcessEnv
  }): ActionHandle
}

/** Why a run stopped early. */
class ActionStop extends Error {
  constructor(readonly kind: 'user' | 'timeout' | 'shutdown', message: string) {
    super(message)
    this.name = 'ActionStop'
  }
}

/** What one in-flight run needs beyond its record. */
interface RunControl {
  controller: AbortController
  /** Set once the run is asked to stop, so the catch block can classify it. */
  stop: ActionStop | null
  /** The child process of the step in flight; absent between steps. */
  step: AbortController | null
  /** Resolver of the step currently waiting for confirmation. */
  confirm: { resolve: () => void; reject: (error: Error) => void } | null
  /** Bytes appended to this run's step logs so far. */
  logged: number
}

/** What this module needs from the plugin. */
export interface ActionRunDeps {
  state: BoardState
  subprocess: () => ActionSubprocess
}

/** The runner the HTTP API and the page drive. */
export interface ActionRunner {
  start: (action: CommandAction, workspace: ActionWorkspace) => ActionRun
  get: (runId: string) => ActionRun | undefined
  /** Runs of one action, newest first. */
  runsOf: (actionId: string) => ActionRun[]
  /** Release a run waiting on a confirmation step. */
  proceed: (runId: string) => ActionRun
  /** Stop a run wherever it is: a child process, or a waiting confirmation. */
  cancel: (runId: string) => ActionRun
  /** Settle every unfinished run left by a previous activation. */
  settleInterrupted: () => void
  /** Stop every child this instance started, whatever its record says. */
  dispose: () => void
}

/** Copy a run so a caller cannot observe it mutate mid-serialization. */
function cloneRun(run: ActionRun): ActionRun {
  return structuredClone(run)
}

/**
 * Prefix each complete line of one stream chunk and hand back the tail that has
 * no newline yet, so a chunk boundary never splits a prefixed line.
 * @param pending - the unfinished line from the previous read.
 * @param chunk - the newly read text.
 * @param prefix - marker for lines of this stream.
 * @returns the lines to append, with their trailing newline, and the remainder.
 */
function takeLines(
  pending: string,
  chunk: string,
  prefix: string,
): { lines: string; rest: string } {
  const buffered = pending + chunk
  if (!buffered.includes('\n')) return { lines: '', rest: buffered }
  const cut = buffered.lastIndexOf('\n') + 1
  const complete = buffered.slice(0, cut)
  const rest = buffered.slice(cut)
  const lines = complete
    .split('\n')
    .slice(0, -1)
    .map(line => (prefix === '' ? line : `${prefix}${line}`))
    .join('\n')
  return { lines: lines === '' ? '' : `${lines}\n`, rest }
}

/**
 * Build the runner bound to this plugin instance.
 * @param deps - settings, runtime cache, and the subprocess seam.
 * @returns the runner.
 */
export function createActionRunner(deps: ActionRunDeps): ActionRunner {
  const { state } = deps
  /** The live controls; a record without one is settled or from an earlier activation. */
  const controls = new Map<string, RunControl>()

  /** The workspace root of one run, so a `cwd` prefix can be checked first. */
  function stepCwd(workspace: ActionWorkspace, action: CommandAction): string {
    if (action.cwd === '') return workspace.path
    const target = join(workspace.path, action.cwd)
    if (!existsSync(target)) {
      throw new Error(`"${action.cwd}" does not exist under workspace ${workspace.path}.`)
    }
    return target
  }

  /** Remember one run, and drop the oldest once an action exceeds its history. */
  function remember(run: ActionRun): void {
    state.actionRuns.set(run.id, run)
    state.actionRunOrder.push(run.id)
    const own = state.actionRunOrder.filter(id => state.actionRuns.get(id)?.actionId === run.actionId)
    for (const staleId of own.slice(0, Math.max(0, own.length - MAX_ACTION_RUNS_KEPT))) {
      state.actionRuns.delete(staleId)
      const index = state.actionRunOrder.indexOf(staleId)
      if (index >= 0) state.actionRunOrder.splice(index, 1)
    }
  }

  /** Append text to one step, honouring the step and run byte budgets. */
  function appendLog(control: RunControl, step: ActionRunStep, text: string): void {
    if (text === '') return
    const room = Math.max(0, MAX_ACTION_RUN_LOG_BYTES - control.logged)
    const stepRoom = Math.max(0, MAX_ACTION_STEP_LOG_BYTES - byteLength(step.log))
    const budget = Math.min(room, stepRoom)
    if (budget === 0) {
      step.logTruncated = true
      return
    }
    const clipped = clipBytes(text, budget)
    if (clipped.truncated) step.logTruncated = true
    step.log += clipped.text
    control.logged += byteLength(clipped.text)
  }

  /** Drain both collected streams of one running step. */
  function drain(
    control: RunControl,
    step: ActionRunStep,
    handle: ActionHandle,
    offsets: { out: number; err: number; outRest: string; errRest: string },
    final = false,
  ): void {
    const stdout = handle.collected?.stdout?.readFrom(offsets.out)
    if (stdout !== undefined) {
      offsets.out = stdout.nextOffset
      const taken = takeLines(offsets.outRest, stdout.text, '')
      offsets.outRest = taken.rest
      appendLog(control, step, taken.lines)
    }
    const stderr = handle.collected?.stderr?.readFrom(offsets.err)
    if (stderr !== undefined) {
      offsets.err = stderr.nextOffset
      const taken = takeLines(offsets.errRest, stderr.text, '[stderr] ')
      offsets.errRest = taken.rest
      appendLog(control, step, taken.lines)
    }
    if (!final) return
    // A last line without its newline still belongs in the log once the child
    // has exited; there is nothing left to append it to.
    for (const [rest, prefix] of [[offsets.outRest, ''], [offsets.errRest, '[stderr] ']] as const) {
      if (rest !== '') appendLog(control, step, prefix === '' ? rest : `${prefix}${rest}`)
    }
    offsets.outRest = ''
    offsets.errRest = ''
  }

  /** Mark one step and every later pending step as the run settles. */
  function settleSteps(run: ActionRun, from: number, status: 'skipped' | 'cancelled'): void {
    for (let index = from; index < run.steps.length; index += 1) {
      const step = run.steps[index] as ActionRunStep
      if (step.status === 'pending' || step.status === 'running' || step.status === 'waiting') {
        step.status = status
        step.endedAt = Date.now()
      }
    }
  }

  /** Finish a run once, whatever ended it. */
  function finish(run: ActionRun, status: ActionRun['status'], error: string | null): void {
    if (run.endedAt !== null) return
    run.status = status
    run.endedAt = Date.now()
    run.error = error
  }

  /** Settle a run that is being stopped, from the step it currently occupies. */
  function applyStop(run: ActionRun, reason: ActionStop): void {
    const step = run.steps.find(entry => entry.status === 'waiting' || entry.status === 'running')
    if (step !== undefined) {
      step.status = reason.kind === 'user' ? 'cancelled' : 'failed'
      step.endedAt = Date.now()
      step.error = reason.message
    }
    settleSteps(run, (step?.index ?? 0) + 1, 'skipped')
    finish(run, reason.kind === 'user' ? 'cancelled' : 'failed', reason.message)
  }

  /** Run one `run` step to completion. */
  async function runStep(
    control: RunControl,
    step: ActionRunStep,
    definition: { run: string; timeoutMs: number },
    action: CommandAction,
    workspace: ActionWorkspace,
    run: ActionRun,
  ): Promise<void> {
    const service = deps.subprocess()
    // The directory check runs before anything is armed, so a bad `cwd` fails the
    // step without leaving a timer or a child behind.
    const cwd = stepCwd(workspace, action)
    const stepController = new AbortController()
    control.step = stepController
    if (control.controller.signal.aborted) {
      control.step = null
      throw control.stop ?? new ActionStop('shutdown', 'The run was stopped.')
    }
    const timer = setTimeout(() => {
      stepController.abort(
        new ActionStop('timeout', `Step "${step.name}" exceeded its ${definition.timeoutMs} ms deadline.`),
      )
    }, definition.timeoutMs)

    const runDir = join(tmpdir(), 'task-board-runs', run.id)
    const env: NodeJS.ProcessEnv = {
      ...action.env,
      ACTION_ID: action.id,
      ACTION_NAME: action.name,
      ACTION_RUN_ID: run.id,
      ACTION_RUN_DIR: runDir,
      ACTION_WORKSPACE: workspace.path,
      ACTION_STEP_INDEX: String(step.index + 1),
      ACTION_STEP_NAME: step.name,
    }
    const windows = process.platform === 'win32'
    const argv = windows ? ['cmd', '/c', definition.run] : ['/bin/sh', '-c', definition.run]

    let handle: ActionHandle
    try {
      mkdirSync(runDir, { recursive: true })
      handle = service.spawn({
        argv,
        cwd,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: MAX_ACTION_STEP_LOG_BYTES },
          stderr: { maxBytes: MAX_ACTION_STEP_LOG_BYTES },
        },
        graceMs: ACTION_KILL_GRACE_MS,
        signal: stepController.signal,
        env,
      })
    } catch (error) {
      // Nothing was started, so release the deadline and the step slot before
      // reporting the failure as this step's own.
      clearTimeout(timer)
      control.step = null
      throw new Error(
        `Step "${step.name}" could not start: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    const offsets = { out: 0, err: 0, outRest: '', errRest: '' }
    const poll = setInterval(() => { drain(control, step, handle, offsets) }, ACTION_LOG_POLL_MS)
    let outcome: { exitCode: number | null; signal: string | null }
    try {
      outcome = await handle.done
    } finally {
      clearInterval(poll)
      clearTimeout(timer)
      drain(control, step, handle, offsets, true)
    }
    control.step = null
    const stopped = stepController.signal.reason
    if (stopped instanceof ActionStop) throw stopped
    if (outcome.exitCode !== 0) {
      step.exitCode = outcome.exitCode
      const how = outcome.signal !== null ? `signal ${outcome.signal}` : `exit code ${String(outcome.exitCode)}`
      throw new Error(`Step "${step.name}" failed with ${how}.`)
    }
  }

  /** Walk every step of one run. */
  async function execute(run: ActionRun, action: CommandAction, workspace: ActionWorkspace): Promise<void> {
    const control: RunControl = {
      controller: new AbortController(),
      stop: null,
      step: null,
      confirm: null,
      logged: 0,
    }
    controls.set(run.id, control)
    try {
      for (const [index, definition] of action.steps.entries()) {
        if (control.controller.signal.aborted) {
          throw control.stop ?? new ActionStop('shutdown', 'The run was stopped.')
        }
        const step = run.steps[index] as ActionRunStep
        if (definition.kind === 'confirm') {
          step.status = 'waiting'
          step.startedAt = Date.now()
          run.status = 'waiting'
          await new Promise<void>((resolve, reject) => {
            control.confirm = { resolve, reject }
          })
          control.confirm = null
          step.status = 'succeeded'
          step.endedAt = Date.now()
          run.status = 'running'
          continue
        }
        step.status = 'running'
        step.startedAt = Date.now()
        await runStep(control, step, definition, action, workspace, run)
        if (control.controller.signal.aborted) {
          // A stop that landed as the step exited must not be overwritten.
          throw control.stop ?? new ActionStop('shutdown', 'The run was stopped.')
        }
        step.status = 'succeeded'
        step.endedAt = Date.now()
        step.exitCode = 0
      }
      finish(run, 'succeeded', null)
    } catch (error) {
      const stop = error instanceof ActionStop
        ? error
        : control.stop ?? new ActionStop('shutdown', error instanceof Error ? error.message : String(error))
      const current = run.steps.find(entry => entry.status === 'running' || entry.status === 'waiting')
      if (current !== undefined) {
        current.status = stop.kind === 'user' ? 'cancelled' : 'failed'
        current.endedAt = Date.now()
        current.error = stop.message
      }
      settleSteps(run, (current?.index ?? -1) + 1, 'skipped')
      if (stop.kind === 'user') finish(run, 'cancelled', stop.message)
      else finish(run, 'failed', stop.message)
      if (stop.kind !== 'user') {
        // A failed step keeps its own error; the run names the reason once.
        run.error = stop.message
      }
    } finally {
      controls.delete(run.id)
      if (control.confirm !== null) {
        control.confirm = null
      }
    }
  }

  /** The runs of one action, newest first, as clones. */
  function runsOf(actionId: string): ActionRun[] {
    return Array.from(state.actionRuns.values())
      .filter(run => run.actionId === actionId)
      .sort((left, right) => right.startedAt - left.startedAt)
      .map(cloneRun)
  }

  /**
   * The run of one action that still holds a child process or a gate, if any.
   * A cancelled record settles at once, but its child may take a moment to die;
   * counting it keeps two runs of one action from overlapping.
   */
  function activeRun(actionId: string): ActionRun | undefined {
    return runsOf(actionId).find(run => (
      run.status === 'running' || run.status === 'waiting' || controls.has(run.id)
    ))
  }

  /** One live run record, or undefined. */
  function live(runId: string): ActionRun {
    const run = state.actionRuns.get(runId)
    if (run === undefined) throw new Error('This run is no longer available; start the action again.')
    return run
  }

  return {
    start(action, workspace) {
      if (workspace.error !== null) throw new Error(workspace.error)
      if (activeRun(action.id) !== undefined) {
        throw new Error(`"${action.name}" is already running; wait for it to finish or stop it first.`)
      }
      const run: ActionRun = {
        id: randomUUID(),
        actionId: action.id,
        actionName: action.name,
        status: 'running',
        startedAt: Date.now(),
        endedAt: null,
        workspacePath: workspace.path,
        error: null,
        steps: action.steps.map((step, index) => ({
          index,
          name: step.name,
          kind: step.kind,
          status: 'pending',
          startedAt: null,
          endedAt: null,
          exitCode: null,
          error: null,
          log: '',
          logTruncated: false,
        })),
      }
      remember(run)
      void execute(run, action, workspace).catch(() => {
        // `execute` settles the run itself; nothing may escape this promise.
      })
      return cloneRun(run)
    },
    get(runId) {
      const run = state.actionRuns.get(runId)
      return run === undefined ? undefined : cloneRun(run)
    },
    runsOf,
    proceed(runId) {
      const run = live(runId)
      const control = controls.get(runId)
      if (run.status !== 'waiting' || control?.confirm == null) {
        throw new Error('This run is not waiting for confirmation.')
      }
      control.confirm.resolve()
      run.status = 'running'
      return cloneRun(run)
    },
    cancel(runId) {
      const run = live(runId)
      if (run.status !== 'running' && run.status !== 'waiting') {
        throw new Error('This run already finished.')
      }
      const stop = new ActionStop('user', 'The run was cancelled.')
      const control = controls.get(runId)
      // Settle the record first so the caller's response already reads
      // `cancelled`, then stop the child and reject a waiting confirmation.
      applyStop(run, stop)
      if (control !== undefined) {
        control.stop = stop
        // The gate is rejected first: a step waiting for a click has no child to
        // abort, and the promise is what unblocks the loop.
        control.confirm?.reject(stop)
        control.step?.abort(stop)
        control.controller.abort(stop)
      }
      return cloneRun(run)
    },
    dispose() {
      for (const control of controls.values()) {
        control.stop ??= new ActionStop('shutdown', 'The plugin reloaded, which stops a running action.')
        control.confirm?.reject(control.stop)
        control.step?.abort(control.stop)
        control.controller.abort(control.stop)
      }
      controls.clear()
    },
    settleInterrupted() {
      for (const run of state.actionRuns.values()) {
        if (run.status !== 'running' && run.status !== 'waiting') continue
        for (const step of run.steps) {
          if (step.status === 'running' || step.status === 'waiting') {
            step.status = 'cancelled'
            step.endedAt ??= Date.now()
            step.error ??= 'The plugin reloaded, which stops a running action.'
          } else if (step.status === 'pending') {
            step.status = 'skipped'
          }
        }
        finish(run, 'cancelled', 'The plugin reloaded, which stops a running action.')
      }
    },
  }
}
