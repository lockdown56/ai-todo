import { fileURLToPath } from 'node:url'
import { registerDshHooks } from '../hooks/dsh/index.ts'

const listeners = new Map()
const warnings = []
registerDshHooks({
  on: (event, listener) => listeners.set(event, listener),
  get: () => ({ get: () => ({ title: 'DSH 会话' }) }),
  effect: () => () => {},
}, fileURLToPath(new URL('../hooks/dsh/task-board-agent-run.sh', import.meta.url)),
() => process.env.TODOLIST_API_URL, (message) => warnings.push(message))

const session = { id: 'dsh-fixture', header: { cwd: '/work/example' } }
const event = (type, data, subject = session) => listeners.get('session/event')(subject, { type, data })
// Long enough for the hook's 300 ms wait debounce to fire.
const settle = () => new Promise(resolve => setTimeout(resolve, 400))

event('turn/start', { turn: 1 }, { id: 'child', header: { origin: 'subagent' } })
event('turn/start', { turn: 1 })

// An approval settled inside the debounce window never reaches the board.
event('approval/asked', { id: 'a0' })
event('approval/decided', { id: 'a0' })

// A question waits for the user; an approval asked meanwhile joins that wait,
// so answering the question alone must not resume the card.
event('tool/call', { turn: 1, step: 1, callId: 'q1', name: 'ask_user_question', arguments: '{}' })
await settle()
event('approval/asked', { id: 'a1' })
event('tool/result', { turn: 1, step: 1, message: { toolCallId: 'q1' } })
event('approval/decided', { id: 'a1' })

// An approval-only wait is reported on its own and resumes when decided.
event('approval/asked', { id: 'a2' })
await settle()
event('approval/decided', { id: 'a2' })

event('turn/end', { turn: 1, reason: { kind: 'interrupted' } })
event('turn/start', { turn: 2 })
event('turn/end', { turn: 2, reason: { kind: 'completed' } })
event('session/title', { title: '更新后的 DSH 标题' })
listeners.get('workspace/session-archived')({ sessionId: session.id })
event('turn/start', { turn: 3 })
process.once('beforeExit', () => {
  if (warnings.length) throw new Error(warnings.join('\n'))
})
