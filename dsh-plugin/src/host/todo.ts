/**
 * The AI 清单 HTTP seam: every task read and write is one request to the API.
 *
 * The `todo` CLI is not involved. Its credential store is still the only source
 * of a token: `~/.config/todolist/auth.json` keeps one entry per API address,
 * and this module uses the `api_key` of the matching entry. The store also holds
 * JWT entries, which this module leaves alone: a JWT expires and rotates its
 * refresh token on use, so serving one from here would need a write-back and
 * could race another reader. An address whose entry has no `api_key` is
 * reported as not signed in, and `todo auth login --api-key` is the fix.
 *
 * Reads are concurrent: one API key carries no rotation, so nothing here is
 * serialized and the whole board state is one round of parallel requests.
 *
 * @module @local/task-board/host/todo
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { readAgentItems } from './agent-items.ts'
import { MAX_OUTPUT_BYTES } from './constants.ts'
import type { AgentRunCard, ListGroupMeta, Settings, TodoListMeta, TodoTagMeta } from './types.ts'
import { byteLength, isRecord, text } from './util.ts'

/** The address the CLI itself defaults to, used when the row names none. */
const DEFAULT_API_URL = 'http://127.0.0.1:8000'

/** What this module needs from the plugin. */
export interface TodoDeps {
  settings: () => Settings
  dshSessionTitle?: (sessionId: string) => Promise<string | undefined>
}

export interface AgentRun extends AgentRunCard {
  codexSessionId: string
  createdAt: string
  hidden: boolean
}

interface AgentRunPage {
  items: AgentRun[]
  nextCursor: string | null
}

/** The AI 清单 operations the rest of the Host half calls. */
export interface TodoApi {
  agentRuns: (historyPages: number) => Promise<AgentRunPage>
  agentHistory: (cursor: string) => Promise<AgentRunPage>
  completeAgentRun: (id: string) => string
  lists: () => Promise<TodoListMeta[]>
  tags: () => Promise<TodoTagMeta[]>
  /** Read every list group. */
  groups: () => Promise<ListGroupMeta[]>
  /** Read every smart list, in the API's own shape. */
  smartLists: () => Promise<Record<string, unknown>[]>
  /** Read one page of tasks. `view` is the API's own view name. */
  tasks: (view: 'all' | 'completed', limit: number) => Promise<{
    tasks: Record<string, unknown>[]
    truncated: boolean
  }>
  /** Read the tasks one smart list selects. */
  smartListTasks: (id: string, limit: number) => Promise<{
    tasks: Record<string, unknown>[]
    truncated: boolean
  }>
  smartListCreate: (body: Record<string, unknown>) => Promise<Record<string, unknown>>
  smartListUpdate: (id: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>
  smartListDelete: (id: string) => Promise<void>
  create: (body: Record<string, unknown>) => Promise<Record<string, unknown>>
  update: (id: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>
  complete: (id: string) => Promise<Record<string, unknown>>
  reopen: (id: string) => Promise<Record<string, unknown>>
  /** Append one checklist item to an agent run. */
  agentItemCreate: (runId: string, title: string) => Promise<Record<string, unknown>>
  /** Change one agent-run checklist item's title, its completion flag, or both. */
  agentItemUpdate: (runId: string, itemId: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>
  /** Remove one agent-run checklist item. */
  agentItemDelete: (runId: string, itemId: string) => Promise<void>
}

/**
 * The credential store path the CLI uses, by platform.
 * @returns the absolute path of `auth.json`.
 */
function authStorePath(): string {
  if (process.platform === 'win32') {
    return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'todolist', 'auth.json')
  }
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'todolist', 'auth.json')
}

/** Shared with the Codex hook on this host. Each marker is immutable. */
function runMarkerPath(baseUrl: string, id: string, state: 'ended' | 'completed'): string {
  const name = createHash('sha256').update(JSON.stringify([baseUrl, id])).digest('hex')
  return join(dirname(authStorePath()), `task-board-${state}-runs`, name)
}

/**
 * The Codex deep link that reopens one session. Codex names a session by its
 * thread UUID, and its protocol handler ignores a link whose last segment is
 * not one, so an id of any other shape yields no link rather than a dead one.
 */
function codexSessionUrl(sessionId: string): string | null {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) return null
  return `codex://threads/${sessionId}`
}

/** Read titles for Codex sessions hosted under the same local account. */
function codexSessionTitles(): Map<string, string> {
  const titles = new Map<string, string>()
  const indexPath = join(text(process.env.CODEX_HOME) || join(homedir(), '.codex'), 'session_index.jsonl')
  let index: string
  try {
    index = readFileSync(indexPath, 'utf8')
  } catch {
    return titles
  }
  for (const line of index.split(/\r?\n/)) {
    if (line === '') continue
    let record: unknown
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(record)) continue
    const id = text(record.id)
    const title = text(record.thread_name).trim()
    if (id !== '' && title !== '') titles.set(id, title)
  }
  return titles
}

/** Merge lane and history reads into one current card per Codex session. */
export function mergeAgentRuns(runs: AgentRun[]): AgentRun[] {
  const byCard = new Map<string, AgentRun>()
  for (const run of runs) {
    const key = run.codexSessionId === '' ? `run:${run.id}` : `codex:${run.codexSessionId}`
    const previous = byCard.get(key)
    const created = (Date.parse(run.createdAt) || 0) - (Date.parse(previous?.createdAt ?? '') || 0)
    if (previous === undefined || created > 0 || (
      created === 0 && Date.parse(run.changedAt) >= Date.parse(previous.changedAt)
    )) {
      byCard.set(key, run)
    }
  }
  const sortTime = (run: AgentRun) => Date.parse(run.status === 'completed' ? run.changedAt : run.updatedAt) || 0
  return [...byCard.values()].sort((a, b) => sortTime(b) - sortTime(a) || b.id.localeCompare(a.id))
}

/** The store last read, kept until the file changes on disk. */
let storeCache: { mtimeMs: number; value: Record<string, unknown> } | null = null

/** Read the credential store, reusing the parsed copy while it is unchanged. */
function credentialStore(): Record<string, unknown> {
  const path = authStorePath()
  try {
    const mtimeMs = statSync(path).mtimeMs
    if (storeCache !== null && storeCache.mtimeMs === mtimeMs) return storeCache.value
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    const value = isRecord(parsed) ? parsed : {}
    storeCache = { mtimeMs, value }
    return value
  } catch {
    // A missing or unreadable store means "not signed in"; the caller says so.
    return {}
  }
}

/**
 * Resolve the address every request goes to.
 * @param settings - current settings.
 * @returns the base URL without a trailing slash.
 */
export function resolveApiUrl(settings: Settings): string {
  const explicit = text(process.env.TODOLIST_API_URL)
  const configured = settings.todoApiUrl
  return (explicit !== '' ? explicit : configured !== '' ? configured : DEFAULT_API_URL).replace(/\/+$/, '')
}

/**
 * Resolve the API key for one address.
 * @param baseUrl - resolved address.
 * @returns the key, or '' when this address stores no API key.
 */
function resolveApiKey(baseUrl: string): string {
  const entry = credentialStore()[baseUrl]
  if (!isRecord(entry)) return ''
  return text(entry.api_key)
}

/**
 * Turn one failed response into a readable error.
 * @param status - HTTP status.
 * @param body - parsed error envelope, when the server sent one.
 * @param baseUrl - the address that failed.
 * @param feature - the board feature the request serves, when one name helps.
 * @returns the failure to throw.
 */
function requestFailure(
  status: number,
  body: Record<string, unknown> | null,
  baseUrl: string,
  feature: string,
): Error {
  const error = body !== null && isRecord(body.error) ? body.error : null
  const message = text(error?.message, text(body?.message))
  if (status === 401 || status === 403) {
    return new Error(
      `AI 清单未认证（${baseUrl}）：${message === '' ? '凭据无效或已失效' : message}。`
      + ` 执行 \`todo auth login --api-url ${baseUrl} --api-key <key>\` 后重试。`,
    )
  }
  if (message !== '') return new Error(message)
  if (status === 404 && feature !== '') {
    return new Error(
      `AI 清单没有「${feature}」接口（HTTP 404）：请升级 AI 清单服务后重试。`,
    )
  }
  return new Error(`AI 清单返回 HTTP ${status}。`)
}

/**
 * Build the operations bound to this plugin instance.
 * @param deps - settings accessor.
 * @returns the HTTP-backed operations.
 */
export function createTodoApi(deps: TodoDeps): TodoApi {
  /**
   * Run one request and return its parsed JSON body.
   * @param method - HTTP method.
   * @param path - path below the API root, already encoded.
   * @param options - query string pairs and JSON body.
   * @returns the parsed payload.
   */
  async function request(
    method: string,
    path: string,
    options: { query?: Record<string, string | undefined>; body?: Record<string, unknown>; feature?: string } = {},
  ): Promise<unknown> {
    const settings = deps.settings()
    const baseUrl = resolveApiUrl(settings)
    const apiKey = resolveApiKey(baseUrl)
    if (apiKey === '') {
      throw new Error(
        `AI 清单未登录（${baseUrl}）：凭据库里没有这个地址的 api_key。`
        + ` 执行 \`todo auth login --api-url ${baseUrl} --api-key <key>\` 后重试。`,
      )
    }
    const url = new URL(`${baseUrl}${path}`)
    for (const [name, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== '') url.searchParams.set(name, value)
    }
    const headers: Record<string, string> = {
      authorization: `Bearer ${apiKey}`,
      accept: 'application/json',
    }
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(settings.todoTimeoutMs) }
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json'
      init.body = JSON.stringify(options.body)
    }
    let response: Response
    try {
      response = await fetch(url, init)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(
        `AI 清单 API 不可达（${baseUrl}）：${reason}。`
        + ' 检查服务是否运行，或在插件配置里设置 todoApiUrl。',
      )
    }
    const raw = await response.text()
    if (byteLength(raw) > MAX_OUTPUT_BYTES) {
      throw new Error(`AI 清单响应超过 ${MAX_OUTPUT_BYTES} 字节；请缩窄请求范围。`)
    }
    let parsed: unknown
    try {
      parsed = raw.trim() === '' ? null : JSON.parse(raw)
    } catch {
      throw new Error(`AI 清单返回的不是 JSON（HTTP ${response.status}）：${raw.slice(0, 200)}`)
    }
    if (!response.ok) {
      throw requestFailure(response.status, isRecord(parsed) ? parsed : null, baseUrl, options.feature ?? '')
    }
    return parsed
  }

  /** Read one list-shaped payload into records. */
  function records(value: unknown): Record<string, unknown>[] {
    return Array.isArray(value) ? value.filter(isRecord) : []
  }

  async function agentLane(
    lane: 'active' | 'attention' | 'history',
    titles: ReadonlyMap<string, string>,
    cursor?: string,
    maxPages = lane === 'history' ? 1 : Infinity,
  ): Promise<AgentRunPage> {
    const baseUrl = resolveApiUrl(deps.settings())
    const items: AgentRun[] = []
    const seenCursors = new Set<string>(cursor === undefined ? [] : [cursor])
    let pages = 0
    do {
      const payload = await request('GET', '/api/v1/agent-runs', {
        query: { lane, limit: lane === 'history' ? '30' : '100', cursor },
      })
      if (!isRecord(payload) || !Array.isArray(payload.items)) {
        throw new Error('AI 清单返回的智能体运行列表格式无效。')
      }
      const page = await Promise.all(records(payload.items).map(async (raw) => {
        const id = text(raw.id)
        const status = raw.status
        if (id === '' || !['running', 'waiting_user', 'succeeded', 'failed', 'cancelled'].some(value => value === status)) return undefined
        const source = text(raw.source)
        const codexSessionId = source.toLowerCase() === 'codex' ? text(raw.session_ref) : ''
        const dshSessionId = source.toLowerCase() === 'dsh' ? text(raw.session_ref) : ''
        const localTitle = dshSessionId && deps.dshSessionTitle
          ? await deps.dshSessionTitle(dshSessionId).catch(() => undefined)
          : titles.get(codexSessionId)
        const changedAt = text(raw.status_changed_at)
        const updatedAt = text(raw.updated_at)
        const completedAt = statSync(runMarkerPath(baseUrl, id, 'completed'), { throwIfNoEntry: false })?.mtime.toISOString()
        const run: AgentRun = {
          id,
          codexSessionId,
          sessionId: dshSessionId === '' ? null : dshSessionId,
          openUrl: codexSessionId === '' ? null : codexSessionUrl(codexSessionId),
          createdAt: text(raw.created_at) || changedAt,
          hidden: existsSync(runMarkerPath(baseUrl, id, 'ended')),
          title: localTitle ?? text(raw.title),
          workspaceLabel: text(raw.workspace_label) || null,
          source,
          status: completedAt === undefined && (status === 'running' || status === 'waiting_user') ? status : 'completed',
          changedAt: completedAt ?? changedAt,
          updatedAt: Number.isFinite(Date.parse(updatedAt)) ? updatedAt : changedAt,
          items: readAgentItems(raw.checklist_items),
        }
        return run
      }))
      items.push(...page.filter(item => item !== undefined))
      cursor = text(payload.next_cursor) || undefined
      pages += 1
      if (cursor !== undefined) {
        if (seenCursors.has(cursor)) throw new Error('AI 清单返回了重复的智能体运行分页游标。')
        seenCursors.add(cursor)
      }
    } while (cursor !== undefined && pages < maxPages)
    return { items, nextCursor: cursor ?? null }
  }

  return {
    completeAgentRun(id) {
      const marker = runMarkerPath(resolveApiUrl(deps.settings()), id, 'completed')
      mkdirSync(dirname(marker), { recursive: true, mode: 0o700 })
      writeFileSync(marker, '', { flag: 'a', mode: 0o600 })
      return statSync(marker).mtime.toISOString()
    },
    async agentRuns(historyPages) {
      const titles = codexSessionTitles()
      const [active, attention, history] = await Promise.all([
        agentLane('active', titles),
        agentLane('attention', titles),
        agentLane('history', titles, undefined, historyPages),
      ])
      return {
        items: mergeAgentRuns([...active.items, ...attention.items, ...history.items]),
        nextCursor: history.nextCursor,
      }
    },
    agentHistory(cursor) {
      return agentLane('history', codexSessionTitles(), cursor)
    },
    async lists() {
      const data = records(await request('GET', '/api/v1/lists'))
      return data.map(raw => ({
        id: text(raw.id),
        name: text(raw.name),
        color: text(raw.color),
        systemType: text(raw.system_type),
        groupId: text(raw.group_id) || null,
        taskCount: Number(raw.task_count) || 0,
      })).filter(list => list.id !== '')
    },
    async tags() {
      const data = records(await request('GET', '/api/v1/tags'))
      return data.map(raw => ({
        id: text(raw.id),
        name: text(raw.name),
        color: text(raw.color),
      })).filter(tag => tag.id !== '')
    },
    async groups() {
      const data = records(await request('GET', '/api/v1/list-groups'))
      return data.map(raw => ({
        id: text(raw.id),
        name: text(raw.name),
      })).filter(group => group.id !== '')
    },
    async smartLists() {
      return records(await request('GET', '/api/v1/smart-lists'))
    },
    async smartListTasks(id, limit) {
      const page = Math.min(limit, 200)
      const payload = await request('GET', '/api/v1/tasks', {
        query: { smart_list_id: id, limit: String(page) },
      })
      const data = isRecord(payload) ? records(payload.items) : []
      return { tasks: data, truncated: data.length >= page }
    },
    async smartListCreate(body) {
      const data = await request('POST', '/api/v1/smart-lists', { body })
      return isRecord(data) ? data : {}
    },
    async smartListUpdate(id, body) {
      const data = await request('PATCH', `/api/v1/smart-lists/${encodeURIComponent(id)}`, { body })
      return isRecord(data) ? data : {}
    },
    async smartListDelete(id) {
      await request('DELETE', `/api/v1/smart-lists/${encodeURIComponent(id)}`)
    },
    async tasks(view, limit) {
      // The API caps one page at 200; a larger ask would be a validation error.
      const page = Math.min(limit, 200)
      const payload = await request('GET', '/api/v1/tasks', {
        query: { view, limit: String(page) },
      })
      const data = isRecord(payload) ? records(payload.items) : []
      return { tasks: data, truncated: data.length >= page }
    },
    async create(body) {
      const data = await request('POST', '/api/v1/tasks', { body })
      return isRecord(data) ? data : {}
    },
    async update(id, body) {
      const data = await request('PATCH', `/api/v1/tasks/${encodeURIComponent(id)}`, { body })
      return isRecord(data) ? data : {}
    },
    async complete(id) {
      const data = await request('POST', `/api/v1/tasks/${encodeURIComponent(id)}/complete`)
      return isRecord(data) ? data : {}
    },
    async reopen(id) {
      const data = await request('POST', `/api/v1/tasks/${encodeURIComponent(id)}/reopen`)
      return isRecord(data) ? data : {}
    },
    async agentItemCreate(runId, title) {
      const data = await request('POST', `/api/v1/agent-runs/${encodeURIComponent(runId)}/items`, {
        body: { title },
        feature: '检查项',
      })
      return isRecord(data) ? data : {}
    },
    async agentItemUpdate(runId, itemId, body) {
      const data = await request(
        'PATCH',
        `/api/v1/agent-runs/${encodeURIComponent(runId)}/items/${encodeURIComponent(itemId)}`,
        { body, feature: '检查项' },
      )
      return isRecord(data) ? data : {}
    },
    async agentItemDelete(runId, itemId) {
      await request(
        'DELETE',
        `/api/v1/agent-runs/${encodeURIComponent(runId)}/items/${encodeURIComponent(itemId)}`,
        { feature: '检查项' },
      )
    },
  }
}
