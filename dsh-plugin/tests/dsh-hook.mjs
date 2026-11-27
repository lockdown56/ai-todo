import { fileURLToPath } from 'node:url'
import { registerDshHooks } from '../hooks/dsh/index.ts'

const listeners = new Map()
const warnings = []
registerDshHooks({
  on: (event, listener) => listeners.set(event, listener),
  get: () => ({ get: () => ({ title: 'DSH 会话' }) }),
}, fileURLToPath(new URL('../hooks/dsh/task-board-agent-run.sh', import.meta.url)),
() => process.env.TODOLIST_API_URL, (message) => warnings.push(message))

const session = { id: 'dsh-fixture', header: { cwd: '/work/example' } }
const event = (type, data, subject = session) => listeners.get('session/event')(subject, { type, data })
event('turn/start', { turn: 1 }, { id: 'child', header: { origin: 'subagent' } })
event('turn/start', { turn: 1 })
event('turn/end', { turn: 1, reason: { kind: 'interrupted' } })
event('turn/start', { turn: 2 })
event('turn/end', { turn: 2, reason: { kind: 'completed' } })
event('session/title', { title: '更新后的 DSH 标题' })
listeners.get('workspace/session-archived')({ sessionId: session.id })
event('turn/start', { turn: 3 })
process.once('beforeExit', () => {
  if (warnings.length) throw new Error(warnings.join('\n'))
})
