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

interface DshEvents {
  on(name: 'session/event', listener: (session: Session, event: SessionEvent) => void): void
  on(name: 'workspace/session-archived', listener: (payload: { sessionId: string }) => void): void
}

export function registerDshHooks(
  ctx: Context,
  reporter: string,
  apiUrl: () => string | undefined,
  warn: (message: string) => void,
): void {
  const events = ctx as unknown as DshEvents
  const pending = new Map<string, Promise<void>>()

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

  events.on('session/event', (session: Session, event: SessionEvent) => {
    if (session.header.origin === 'subagent') return
    if (event.type === 'session/title') {
      enqueue(session.id, 'TitleChanged', { title: event.data.title })
      return
    }
    if (event.type !== 'turn/start' && event.type !== 'turn/end') return

    const title = (ctx.get('sessionTitle') as SessionTitleService | undefined)?.get(session)?.title
    const hook = event.type === 'turn/start' ? 'UserPromptSubmit'
      : ['aborted', 'interrupted'].includes(event.data.reason.kind) ? 'Interrupt' : 'Stop'
    enqueue(session.id, hook, { turn_id: String(event.data.turn), cwd: session.header.cwd, title })
  })

  events.on('workspace/session-archived', ({ sessionId }: { sessionId: string }) => {
    enqueue(sessionId, 'SessionEnd')
  })
}
