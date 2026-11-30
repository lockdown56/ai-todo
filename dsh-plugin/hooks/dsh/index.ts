import { spawn } from 'node:child_process'
import type { Context } from '@deepseek-ai/cordis'

interface Session {
  id: string
  header: { cwd?: string; origin?: string }
}

interface SessionTitleService {
  get(session: Session): { title: string } | undefined
}

export async function readDshSessionTitle(ctx: Context, sessionId: string): Promise<string | undefined> {
  const sessions = ctx.get('sessions') as { get(id: string): Session | undefined } | undefined
  const session = sessions?.get(sessionId)
  if (session !== undefined) {
    const titles = ctx.get('sessionTitle') as SessionTitleService | undefined
    const title = titles?.get(session)?.title
    if (title) return title
  }

  const persistence = ctx.get('sessionPersistence') as {
    stat(id: string): Promise<{ header: unknown } | undefined>
  } | undefined
  const cache = ctx.get('sessionProjectionCache') as {
    cachedSnapshot(header: unknown, keys: readonly string[]): { values: { title?: string } } | undefined
    cachedPredecessorTitle?(header: unknown): { values: { title?: string } } | undefined
  } | undefined
  if (cache === undefined) return
  const stored = await persistence?.stat(sessionId)
  if (stored === undefined) return
  return cache.cachedSnapshot(stored.header, ['title'])?.values.title
    ?? cache.cachedPredecessorTitle?.(stored.header)?.values.title
}

type SessionEvent =
  | { type: 'turn/start'; data: { turn: number } }
  | { type: 'turn/end'; data: { turn: number; reason: { kind: string } } }
  | { type: 'session/title'; data: { title: string } }
  | { type: 'tool/call'; data: { turn: number; callId: string; name: string } }
  | { type: 'tool/result'; data: { turn: number; message: { toolCallId: string } } }
  | { type: 'approval/asked'; data: { id: string } }
  | { type: 'approval/decided'; data: { id: string } }

interface DshEvents {
  on(name: 'session/event', listener: (session: Session, event: SessionEvent) => void): void
  on(name: 'workspace/session-archived', listener: (payload: { sessionId: string }) => void): void
}

/** The tool call whose execution keeps the turn open until the user answers. */
const ASK_USER_TOOL = 'ask_user_question'

/**
 * How long a wait must last before it is reported. Approval requests under an
 * automatic policy, and questions no answerer takes, settle immediately; this
 * keeps them from flashing the card into the waiting column.
 */
const WAIT_DELAY_MS = 300

interface WaitState {
  /** Outstanding wait identities: approval ids and question call ids. */
  keys: Set<string>
  /** The reason reported for each identity, so the first one can name the wait. */
  reasons: Map<string, string>
  /** Pending report timer for an unreported wait. */
  timer?: ReturnType<typeof setTimeout>
  /** Whether the wait has already been reported to the board. */
  reported: boolean
}

export function registerDshHooks(
  ctx: Context,
  reporter: string,
  apiUrl: () => string | undefined,
  warn: (message: string) => void,
): void {
  const events = ctx as unknown as DshEvents
  const pending = new Map<string, Promise<void>>()
  /** The turn currently open per session. */
  const turns = new Map<string, number>()
  /** Outstanding waits per session. */
  const waits = new Map<string, WaitState>()

  function enqueue(sessionId: string, event: string, fields: Record<string, unknown> = {}): void {
    const url = apiUrl()
    if (url === undefined) return

    const previous = pending.get(sessionId) ?? Promise.resolve()
    const operation = previous.then(() => new Promise<void>((resolve, reject) => {
      const child = spawn('/bin/sh', [reporter, url], {
        stdio: ['pipe', 'ignore', 'pipe'],
        timeout: 5000,
      })
      child.once('error', reject)
      child.stdin.once('error', reject)
      let diagnostic = ''
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        diagnostic = (diagnostic + chunk).slice(0, 240)
      })
      child.once('close', (code) => {
        if (code !== 0 || diagnostic) warn(diagnostic.trim() || 'DSH 上报进程退出')
        resolve()
      })
      child.stdin.end(JSON.stringify({ session_id: sessionId, hook_event_name: event, ...fields }))
    })).catch(() => warn('无法运行 DSH 会话上报脚本'))
    pending.set(sessionId, operation)
    void operation.then(() => {
      if (pending.get(sessionId) === operation) pending.delete(sessionId)
    })
  }

  function sessionTitle(session: Session): string | undefined {
    return (ctx.get('sessionTitle') as SessionTitleService | undefined)?.get(session)?.title
  }

  function enqueueWait(session: Session, state: WaitState): void {
    const turn = turns.get(session.id)
    if (turn === undefined) return
    const key = state.keys.values().next().value
    state.reported = true
    enqueue(session.id, 'WaitUser', {
      turn_id: String(turn),
      cwd: session.header.cwd,
      title: sessionTitle(session),
      reason: (key === undefined ? undefined : state.reasons.get(key)) ?? 'DSH 等待用户处理',
    })
  }

  function clearWaitTimer(state: WaitState): void {
    if (state.timer !== undefined) {
      clearTimeout(state.timer)
      state.timer = undefined
    }
  }

  function beginWait(session: Session, key: string, reason: string): void {
    let state = waits.get(session.id)
    if (state === undefined) {
      state = { keys: new Set(), reasons: new Map(), reported: false }
      waits.set(session.id, state)
    }
    if (state.keys.has(key)) return
    state.keys.add(key)
    state.reasons.set(key, reason)
    if (state.reported || state.timer !== undefined) return

    const started = state
    started.timer = setTimeout(() => {
      started.timer = undefined
      const current = waits.get(session.id)
      if (current !== started || started.keys.size === 0) return
      enqueueWait(session, started)
    }, WAIT_DELAY_MS)
  }

  function endWait(session: Session, key: string): void {
    const state = waits.get(session.id)
    if (state === undefined || !state.keys.delete(key)) return
    state.reasons.delete(key)
    if (state.keys.size > 0) return

    clearWaitTimer(state)
    waits.delete(session.id)
    if (!state.reported) return
    const turn = turns.get(session.id)
    if (turn === undefined) return
    enqueue(session.id, 'ResumeUser', {
      turn_id: String(turn),
      cwd: session.header.cwd,
      title: sessionTitle(session),
    })
  }

  function forget(sessionId: string): void {
    const state = waits.get(sessionId)
    if (state !== undefined) clearWaitTimer(state)
    waits.delete(sessionId)
    turns.delete(sessionId)
  }

  ctx.effect(() => () => {
    for (const state of waits.values()) clearWaitTimer(state)
    waits.clear()
    turns.clear()
  })

  events.on('session/event', (session: Session, event: SessionEvent) => {
    if (session.header.origin === 'subagent') return

    if (event.type === 'session/title') {
      enqueue(session.id, 'TitleChanged', { title: event.data.title })
      return
    }

    if (event.type === 'turn/start') {
      turns.set(session.id, event.data.turn)
      enqueue(session.id, 'UserPromptSubmit', {
        turn_id: String(event.data.turn),
        cwd: session.header.cwd,
        title: sessionTitle(session),
      })
      return
    }

    if (event.type === 'turn/end') {
      // A question or approval still outstanding is settled by the turn ending;
      // its own event may never arrive, so drop the bookkeeping with the turn.
      forget(session.id)
      const hook = ['aborted', 'interrupted'].includes(event.data.reason.kind) ? 'Interrupt' : 'Stop'
      enqueue(session.id, hook, {
        turn_id: String(event.data.turn),
        cwd: session.header.cwd,
        title: sessionTitle(session),
      })
      return
    }

    if (event.type === 'tool/call') {
      if (event.data.name !== ASK_USER_TOOL) return
      if (turns.get(session.id) !== event.data.turn) return
      beginWait(session, `question:${event.data.callId}`, 'DSH 等待用户回答')
      return
    }

    if (event.type === 'tool/result') {
      if (turns.get(session.id) !== event.data.turn) return
      endWait(session, `question:${event.data.message.toolCallId}`)
      return
    }

    if (event.type === 'approval/asked') {
      if (turns.get(session.id) === undefined) return
      beginWait(session, `approval:${event.data.id}`, 'DSH 等待用户确认')
      return
    }

    if (event.type === 'approval/decided') {
      endWait(session, `approval:${event.data.id}`)
    }
  })

  events.on('workspace/session-archived', ({ sessionId }: { sessionId: string }) => {
    forget(sessionId)
    enqueue(sessionId, 'SessionEnd')
  })
}
