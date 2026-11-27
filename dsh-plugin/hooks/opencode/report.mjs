import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const reporter = fileURLToPath(new URL('../agent-run.py', import.meta.url))

export function report(apiUrl, sessionId, event, fields = {}) {
  if (!sessionId) return
  const env = { ...process.env, TODOLIST_API_URL: apiUrl }
  if (process.env.TODOLIST_API_URL !== apiUrl) delete env.TODOLIST_API_KEY
  // A one-shot CLI can exit as soon as it observes session.idle.
  const result = spawnSync('python3', [reporter, 'opencode'], {
    input: JSON.stringify({ session_id: sessionId, hook_event_name: event, ...fields }),
    stdio: ['pipe', 'ignore', 'pipe'],
    encoding: 'utf8',
    env,
    timeout: 5000,
  })
  if (result.stderr?.trim()) console.error(result.stderr.trim())
  else if (result.error || result.status !== 0) console.error('task-board: OpenCode reporter failed')
}
