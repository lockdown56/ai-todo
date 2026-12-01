/**
 * Local acceptance test for the task-board bundle (not shipped).
 *
 * Loads the real Host half against fake Cordis services — a tool registry, an
 * HTTP carrier, a configuration editor, a subprocess seam that answers each
 * glab argv from the fixtures, and a stubbed `fetch` that answers the AI 清单
 * API — and the real Client half with a stubbed browser module table, fake
 * React hooks, and fake locale/slot services. It also checks the bundle's
 * display resources.
 *
 * Run: node tests/smoke.mjs
 * Live reads: GLAB_LIVE=1 node tests/smoke.mjs
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const live = process.env.GLAB_LIVE === '1'

/**
 * Point the AI 清单 credential store at a fixture, so the Host half reads a
 * known address and key instead of whatever this machine is signed into. The
 * store keeps one entry per API address, keyed by that address.
 */
const fakeTodoConfig = mkdtempSync(join(tmpdir(), 'task-board-smoke-'))
mkdirSync(join(fakeTodoConfig, 'todolist'))
writeFileSync(
  join(fakeTodoConfig, 'todolist', 'auth.json'),
  JSON.stringify({
    'http://todo.example:8000': { credential_type: 'api_key', api_key: 'tdl_test_key', expires_at: null },
    'http://jwt.example:8000': { credential_type: 'jwt', access_token: 'jwt_test', refresh_token: 'tdr_test' },
  }),
)
/** The Codex thread the fixture cards report, in the shape Codex links accept. */
const codexFixtureThread = '01a22bb9-a2a6-7133-ba48-6e4c64b0406b'
process.env.XDG_CONFIG_HOME = fakeTodoConfig
process.env.CODEX_HOME = fakeTodoConfig
writeFileSync(join(fakeTodoConfig, 'session_index.jsonl'), JSON.stringify({
  id: codexFixtureThread, thread_name: 'Local Codex session title',
}) + '\n')
delete process.env.TODOLIST_API_URL

/** Assert one acceptance condition and print a PASS line. */
function assert(condition, message) {
  if (!condition) throw new Error(`ASSERT FAILED: ${message}`)
  console.log(`ok - ${message}`)
}

/** Read one fixture. */
function fixture(name) {
  return JSON.parse(readFileSync(resolve(root, 'tests', 'fixtures', name), 'utf8'))
}

/* ------------------------------------------------------------------ */
/* Bundle resources                                                    */
/* ------------------------------------------------------------------ */

const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
assert(manifest.name === '@local/task-board', 'manifest name is @local/task-board')
assert(manifest.type === 'module', 'manifest is an ES module package')
assert(manifest.dsh?.bundle?.patch === './cordis.patch.yml', 'manifest declares the bundle patch')
assert(manifest.dsh?.client?.platform === 'web', 'manifest declares a web client half')
assert(manifest.dsh?.client?.immediately === true, 'client half activates immediately')
assert(manifest.exports['.'] === './lib/index.js', 'manifest exports the host half')
assert(manifest.exports['./client'] === './lib/client.js', 'manifest exports the client half')
assert(manifest.exports['./icon'] === './icon.svg', 'manifest exports the icon')
for (const entry of ['lib/index.js', 'lib/client.js', 'cordis.patch.yml', 'icon.svg', 'README.md']) {
  assert(manifest.files.includes(entry), `manifest files lists ${entry}`)
}
// The sources ship beside the built halves, so a linked install can rebuild.
assert(manifest.files.includes('src'), 'manifest files lists the sources')
assert(typeof manifest.scripts?.build === 'string', 'manifest declares a build script')
assert(typeof manifest.scripts?.typecheck === 'string', 'manifest declares a typecheck script')

const patch = readFileSync(resolve(root, 'cordis.patch.yml'), 'utf8')
assert(patch.includes("id: task-board"), 'patch inserts the task-board row')
assert(patch.includes("name: '@local/task-board'"), 'patch names the package')
assert(patch.includes('projects:'), 'patch ships a projects example')

const icon = readFileSync(resolve(root, 'icon.svg'), 'utf8')
assert(icon.startsWith('<svg'), 'icon is an SVG document')
assert(icon.includes('viewBox="0 0 64 64"'), 'icon declares the 64px canvas')
assert(statSync(resolve(root, 'icon.svg')).size < 256 * 1024, 'icon is under the 256 KiB limit')

for (const locale of ['en', 'zh']) {
  const dict = JSON.parse(readFileSync(resolve(root, 'locale', `${locale}.json`), 'utf8'))
  assert(typeof dict.meta?.title === 'string' && dict.meta.title !== '', `${locale} locale has a title`)
  assert(typeof dict.meta?.description === 'string' && dict.meta.description.length > 40, `${locale} locale has a description`)
  assert(dict.meta?.detail === undefined, `${locale} locale declares no detail document`)
}

/* ------------------------------------------------------------------ */
/* Host half                                                           */
/* ------------------------------------------------------------------ */

const host = await import(pathToFileURL(resolve(root, 'lib', 'index.js')).href)
assert(typeof host.apply === 'function', 'host exports apply()')
assert(host.name === 'task-board', 'host exports name')
assert(Array.isArray(host.inject) && host.inject.includes('tools'), 'host injects tools')

const disposers = []
const registeredTools = new Map()
const routes = new Map()
let entryConfig = {}
const calls = []
/** The filter-read paths the Host asked glab for, in call order. */
const filterReads = []
/** The bodies of every issue the Host created through glab, in call order. */
const createdIssues = []

/** Answer one glab argv from the fixtures, or by the call's own effect. */
function answerGlab(argv) {
  const apiIndex = argv.indexOf('api')
  const args = argv.slice(apiIndex + 1)
  const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET'
  const path = args[args.length - 1]
  const project = '/projects/agent-builder%2Fiea'
  if (path === `${project}/issues?order_by=updated_at&sort=desc&state=opened&per_page=100&page=1`) {
    return fixture('issues-page1.json')
  }
  if (path.startsWith(`${project}/issues?`)) {
    // A filter read narrows the fixture the same way GitLab would, so the tests
    // can assert on what came back rather than only on the query string.
    const query = new URLSearchParams(path.slice(path.indexOf('?') + 1))
    const issues = fixture('issues-page1.json')
    const wantLabels = (query.get('labels') ?? '').split(',').filter(name => name !== '')
    const excludeLabels = (query.get('not[labels]') ?? '').split(',').filter(name => name !== '')
    const matched = issues.filter(issue => (
      wantLabels.every(name => issue.labels.includes(name))
      && excludeLabels.every(name => !issue.labels.includes(name))
      && (query.get('state') === null || query.get('state') === issue.state)
    ))
    if (query.get('page') === '1') filterReads.push(path)
    return query.get('page') === '1' ? matched : []
  }
  if (path.startsWith('/issues?')) {
    // The global endpoint answers from a fixture spanning two projects, so a
    // test can tell "everything the token sees" from one project's list.
    const query = new URLSearchParams(path.slice(path.indexOf('?') + 1))
    const issues = fixture('issues-global.json')
    const wanted = query.get('assignee_username')
    const excluded = (query.get('not[assignee_username]') ?? '').split(',').filter(name => name !== '')
    const matched = issues.filter(issue => (
      (wanted === null || issue.assignees.some(person => person.username === wanted))
      && excluded.every(name => !issue.assignees.some(person => person.username === name))
      && (query.get('state') === null || query.get('state') === issue.state)
    ))
    if (query.get('page') === '1') filterReads.push(path)
    return query.get('page') === '1' ? matched : []
  }
  if (path === `${project}/repository/branches?per_page=100&page=1`) {
    return Array.from({ length: 100 }, (_, index) => ({ name: `feature/${index}` }))
  }
  if (path === `${project}/repository/branches?per_page=100&page=2`) {
    return [{ name: 'release/3.7' }]
  }
  if (path === `${project}/labels?per_page=100`) return fixture('labels.json')
  if (path === `${project}/milestones?per_page=100`) return fixture('milestones.json')
  if (path === `${project}/members/all?per_page=100`) return fixture('members.json')
  if (path === `${project}/issues/1397` && method === 'PUT') {
    const body = JSON.parse(calls.at(-1).input ?? '{}')
    const base = fixture('issue-1397.json')
    return {
      ...base,
      title: body.title ?? base.title,
      description: body.description ?? base.description,
      state: body.state_event === 'close' ? 'closed' : body.state_event === 'reopen' ? 'opened' : base.state,
      labels: body.add_labels === undefined
        ? base.labels
        : [...new Set([...base.labels, ...body.add_labels])],
    }
  }
  if (path === `${project}/issues/1397`) return fixture('issue-1397.json')
  if (path === `${project}/issues` && method === 'POST') {
    const body = JSON.parse(calls.at(-1).input ?? '{}')
    createdIssues.push(body)
    const iid = 2000 + createdIssues.length
    return {
      iid,
      title: body.title,
      state: 'opened',
      labels: [],
      milestone: null,
      assignees: [],
      author: { username: 'zhangzhq04', name: '张志强' },
      created_at: '2026-11-24T03:00:00.000Z',
      updated_at: '2026-11-24T03:00:00.000Z',
      web_url: `https://git.inspursail.com/agent-builder/iea/-/issues/${iid}`,
      user_notes_count: 0,
      weight: null,
      due_date: null,
      confidential: false,
      description: body.description ?? '',
    }
  }
  if (path === `${project}/issues/1397/notes?sort=desc&order_by=created_at&per_page=30`) return fixture('notes-1397.json')
  if (path === `${project}/issues/1397/notes` && method === 'POST') {
    const body = JSON.parse(calls.at(-1).input ?? '{}')
    return { id: 70001, body: body.body, author: { username: 'zhangzhq04', name: '张志强' }, created_at: '2026-11-23T05:00:00.000Z', system: false, web_url: 'https://git.inspursail.com/x' }
  }
  throw new Error(`unexpected glab call: ${argv.join(' ')}`)
}

/* In-memory AI 清单 state the `todo` CLI answers from. */
const todoStore = {
  lists: [
    { id: 'list-inbox', name: '收集箱', color: '#6C5CE7', system_type: 'inbox', group_id: null, sort_order: 1024 },
    { id: 'list-work', name: 'AI 清单', color: '#4F8A68', system_type: null, group_id: 'group-work', sort_order: 2048 },
  ],
  tags: [],
  tasks: [],
  groups: [{ id: 'group-work', name: '工作' }],
  smartLists: [],
  nextId: 1,
  nextItemId: 1,
  nextSmartId: 1,
  /** When true the server pretends its checklist routes are missing. */
  itemsUnavailable: false,
  /** When true the server pretends not to understand workflow statuses. */
  ignoreStatus: false,
}

/** Resolve the lists one smart list source set selects. */
function smartListListIds(smartList) {
  const fromGroups = todoStore.lists
    .filter(list => (smartList.source_group_ids ?? []).includes(list.group_id))
    .map(list => list.id)
  return new Set([...(smartList.source_list_ids ?? []), ...fromGroups])
}

/** Build one raw task record. */
function todoTask(id, overrides = {}) {
  const now = '2026-11-23T10:00:00.000Z'
  return {
    id,
    list_id: 'list-work',
    title: '任务',
    description: '',
    due_at: null,
    is_all_day: false,
    reminder_at: null,
    priority: 0,
    status: 0,
    completed_at: null,
    sort_order: 1024,
    deleted_at: null,
    deletion_batch_id: null,
    tags: [],
    checklist_items: [],
    created_at: now,
    updated_at: now,
    recurrence_type: null,
    recurrence_start_date: null,
    recurrence_end_date: null,
    recurrence_weekday: null,
    recurrence_monthday: null,
    reminder_offset_minutes: null,
    source_task_id: null,
    occurrence_date: null,
    is_recurring_occurrence: false,
    ...overrides,
  }
}

/**
 * Answer one AI 清单 HTTP request from `todoStore`, in the API's own shapes.
 *
 * The Host half calls the API directly, so the test intercepts `fetch` for the
 * configured address and leaves every other request alone.
 */
function answerTodoRequest(method, path, query, body) {
  const json = (status, payload) => ({ status, text: JSON.stringify(payload) })

  if (path === '/api/v1/agent-runs' && method === 'GET') {
    if (todoStore.agentUnavailable) return json(503, { error: { message: 'Agent API unavailable' } })
    const lane = query.get('lane')
    const historySecondPage = lane === 'history' && query.get('cursor') === 'older'
    if (historySecondPage) return json(200, {
      items: [
        { id: 'older-generation', title: 'Prior card for the same session', source: 'codex',
          session_ref: codexFixtureThread, status: 'succeeded', created_at: '2026-11-18T13:00:00Z',
          status_changed_at: '2026-11-20T13:00:00Z' },
        { id: 'older-first', title: 'Older completed run', status: 'succeeded', status_changed_at: '2026-11-20T13:00:00Z' },
        { id: 'older-last', title: 'Oldest completed run', status: 'succeeded', status_changed_at: '2026-11-19T13:00:00Z' },
      ],
      next_cursor: null,
    })
    const activeFirstPage = lane === 'active' && !query.get('cursor')
    const status = lane === 'active' ? 'running' : lane === 'attention' ? 'waiting_user' : 'succeeded'
    const card = {
      id: lane, title: `Run in ${lane}`, session_ref: lane === 'attention' ? codexFixtureThread : null, source: 'Codex', status,
      workspace_label: lane === 'attention' ? 'fixture-agent-workspace' : null,
      status_changed_at: lane === 'history' ? '2026-11-23T13:00:00.000Z' : '2026-11-23T12:00:00.000Z',
      updated_at: lane === 'active' ? '2026-11-23T15:00:00.000Z'
        : lane === 'history' ? '2026-11-23T13:00:00.000Z' : undefined,
    }
    // A DSH card carries its local session id, which is what the jump uses.
    const dsh = lane === 'active'
      ? [{
          id: 'dsh-active', title: 'DSH 会话', session_ref: 'session-dsh-fixture', source: 'DSH', status: 'running',
          workspace_label: 'fixture-dsh-workspace',
          status_changed_at: '2026-11-23T14:00:00.000Z', updated_at: '2026-11-23T14:00:00.000Z',
        }]
      : []
    return json(200, {
      items: activeFirstPage ? [] : [card, ...dsh],
      next_cursor: activeFirstPage ? 'next' : lane === 'history' ? 'older' : null,
    })
  }

  if (path === '/api/v1/lists' && method === 'GET') {
    return json(200, todoStore.lists.map(list => ({
      ...list,
      task_count: todoStore.tasks.filter(task => (
        task.list_id === list.id && task.status !== 2 && task.deleted_at === null
      )).length,
      archived_at: null,
      deleted_at: null,
      deletion_batch_id: null,
      created_at: '2026-11-23T09:00:00.000Z',
      updated_at: '2026-11-23T09:00:00.000Z',
    })))
  }
  if (path === '/api/v1/tags' && method === 'GET') return json(200, todoStore.tags)
  if (path === '/api/v1/list-groups' && method === 'GET') {
    return json(200, todoStore.groups.map(group => ({
      ...group,
      sort_order: 1024,
      is_collapsed: false,
      created_at: '2026-11-23T09:00:00.000Z',
      updated_at: '2026-11-23T09:00:00.000Z',
    })))
  }
  if (path === '/api/v1/smart-lists' && method === 'GET') {
    return json(200, todoStore.smartLists.map(smartList => ({ ...smartList, task_count: 0 })))
  }
  if (path === '/api/v1/smart-lists' && method === 'POST') {
    const smartList = {
      id: `smart-${todoStore.nextSmartId}`,
      name: body.name,
      color: body.color ?? '#6C5CE7',
      sort_order: 1024,
      source_list_ids: body.source_list_ids ?? [],
      source_group_ids: body.source_group_ids ?? [],
      filters: body.filters ?? {},
      task_count: 0,
    }
    todoStore.nextSmartId += 1
    todoStore.smartLists.push(smartList)
    return json(201, smartList)
  }
  const smartMatch = /^\/api\/v1\/smart-lists\/([^/]+)$/.exec(path)
  if (smartMatch !== null && method === 'PATCH') {
    const smartList = todoStore.smartLists.find(entry => entry.id === decodeURIComponent(smartMatch[1]))
    if (smartList === undefined) {
      return json(404, { error: { code: 'SMART_LIST_NOT_FOUND', message: '智能清单不存在' } })
    }
    Object.assign(smartList, body)
    return json(200, { ...smartList, task_count: 0 })
  }
  if (smartMatch !== null && method === 'DELETE') {
    const id = decodeURIComponent(smartMatch[1])
    todoStore.smartLists = todoStore.smartLists.filter(entry => entry.id !== id)
    return { status: 204, text: '' }
  }
  if (path === '/api/v1/tasks' && method === 'GET') {
    const limit = Number(query.get('limit') ?? 100)
    let candidates = todoStore.tasks.filter(task => task.deleted_at === null)
    const smartListId = query.get('smart_list_id')
    if (smartListId !== null) {
      const smartList = todoStore.smartLists.find(entry => entry.id === smartListId)
      if (smartList === undefined) {
        return json(404, { error: { code: 'SMART_LIST_NOT_FOUND', message: '智能清单不存在' } })
      }
      candidates = candidates.filter(task => smartListListIds(smartList).has(task.list_id))
      const statuses = smartList.filters?.statuses ?? ['active']
      candidates = candidates.filter(task => (
        statuses.includes('completed') ? task.status === 2 : task.status !== 2
      ))
    } else {
      const view = query.get('view')
      candidates = candidates.filter(task => (view === 'completed' ? task.status === 2 : task.status !== 2))
    }
    return json(200, { items: candidates.slice(0, limit), next_cursor: null })
  }
  if (path === '/api/v1/tasks' && method === 'POST') {
    const task = todoTask(`task-${todoStore.nextId}`, {
      ...body,
      status: 0,
      title: body.title,
      description: body.description ?? '',
    })
    todoStore.nextId += 1
    todoStore.tasks.push(task)
    return json(201, task)
  }
  const taskMatch = /^\/api\/v1\/tasks\/([^/]+)$/.exec(path)
  if (taskMatch !== null && taskMatch[1] === 'missing') {
    return json(404, { error: { code: 'TASK_NOT_FOUND', message: '任务不存在' } })
  }
  if (taskMatch !== null && method === 'PATCH') {
    const id = decodeURIComponent(taskMatch[1])
    const task = todoStore.tasks.find(entry => entry.id === id)
    if (task === undefined) {
      return json(404, { error: { code: 'TASK_NOT_FOUND', message: '任务不存在' } })
    }
    const patch = { ...body }
    if (todoStore.ignoreStatus) delete patch.status
    if (patch.status === 2) {
      return json(422, { error: { code: 'USE_COMPLETE_ENDPOINT', message: '完成请调用 complete 接口' } })
    }
    Object.assign(task, patch)
    if (patch.status !== undefined) task.completed_at = null
    task.updated_at = '2026-11-23T11:00:00.000Z'
    return json(200, task)
  }
  if (todoStore.itemsUnavailable && /\/items(\/|$)/.test(path)) {
    return json(404, { detail: 'Not Found' })
  }
  const itemListMatch = /^\/api\/v1\/tasks\/([^/]+)\/items$/.exec(path)
  if (itemListMatch !== null && method === 'POST') {
    const task = todoStore.tasks.find(entry => entry.id === decodeURIComponent(itemListMatch[1]))
    if (task === undefined) {
      return json(404, { error: { code: 'TASK_NOT_FOUND', message: '任务不存在' } })
    }
    const title = typeof body?.title === 'string' ? body.title.trim() : ''
    if (title === '') {
      return json(422, { error: { code: 'VALIDATION_ERROR', message: '检查项标题不能为空' } })
    }
    const now = '2026-11-23T12:00:00.000Z'
    const sortOrder = task.checklist_items.reduce((max, item) => Math.max(max, item.sort_order), 0) + 1024
    const item = {
      id: `11111111-1111-4111-8111-${String(todoStore.nextItemId++).padStart(12, '0')}`,
      title,
      is_completed: false,
      sort_order: sortOrder,
      completed_at: null,
      created_at: now,
      updated_at: now,
    }
    task.checklist_items.push(item)
    return json(201, item)
  }
  const itemMatch = /^\/api\/v1\/tasks\/([^/]+)\/items\/([^/]+)$/.exec(path)
  if (itemMatch !== null && (method === 'PATCH' || method === 'DELETE')) {
    const task = todoStore.tasks.find(entry => entry.id === decodeURIComponent(itemMatch[1]))
    const item = task?.checklist_items.find(entry => entry.id === decodeURIComponent(itemMatch[2]))
    if (task === undefined || item === undefined) {
      return json(404, { error: { code: 'CHECKLIST_ITEM_NOT_FOUND', message: '检查项不存在' } })
    }
    if (method === 'DELETE') {
      task.checklist_items = task.checklist_items.filter(entry => entry.id !== item.id)
      return { status: 204, text: '' }
    }
    if (body?.title !== undefined) item.title = String(body.title)
    if (body?.is_completed !== undefined) {
      item.is_completed = body.is_completed === true
      item.completed_at = item.is_completed ? '2026-11-23T12:30:00.000Z' : null
    }
    item.updated_at = '2026-11-23T12:30:00.000Z'
    return json(200, item)
  }
  const actionMatch = /^\/api\/v1\/tasks\/([^/]+)\/(complete|reopen)$/.exec(path)
  if (actionMatch !== null && method === 'POST') {
    const id = decodeURIComponent(actionMatch[1])
    const task = todoStore.tasks.find(entry => entry.id === id)
    if (task === undefined) {
      return json(404, { error: { code: 'TASK_NOT_FOUND', message: '任务不存在' } })
    }
    if (actionMatch[2] === 'complete') {
      task.status = 2
      task.completed_at = '2026-11-23T12:00:00.000Z'
    } else {
      task.status = 0
      task.completed_at = null
    }
    return json(200, task)
  }
  return json(404, { error: { code: 'NOT_FOUND', message: `unexpected call ${method} ${path}` } })
}

/** What the fake AI 清单 API answers for: one address and one key. */
const todoApi = { base: 'http://todo.example:8000', token: 'tdl_test_key', calls: [], inFlight: 0, peak: 0 }

/**
 * The most requests the fake API ever saw at once.
 *
 * Each request is held open for one macrotask before it answers, so a client
 * that awaited one read before starting the next could never overlap two.
 * @returns the highest observed concurrency.
 */
function peakConcurrency() {
  return todoApi.peak
}

/** Replace `fetch` for the AI 清单 address only; every other URL passes through. */
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? new URL(input) : input instanceof URL ? input : new URL(input.url)
  if (`${url.origin}` !== todoApi.base) return realFetch(input, init)
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : null
  const authorization = init.headers?.authorization ?? ''
  const presented = authorization.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : ''
  todoApi.calls.push({ method: init.method ?? 'GET', path: url.pathname, query: url.searchParams, body })
  const answer = presented === todoApi.token
    ? answerTodoRequest(init.method ?? 'GET', url.pathname, url.searchParams, body)
    : { status: 401, text: JSON.stringify({ error: { code: 'INVALID_TOKEN', message: '登录凭据无效或已失效' } }) }
  todoApi.inFlight += 1
  todoApi.peak = Math.max(todoApi.peak, todoApi.inFlight)
  await new Promise(resolveTurn => setTimeout(resolveTurn, 0))
  todoApi.inFlight -= 1
  return {
    ok: answer.status >= 200 && answer.status < 300,
    status: answer.status,
    async text() { return answer.text },
    async json() { return JSON.parse(answer.text) },
  }
}

/** Wrap one stdout payload in the handle shape the seam expects. */
function handleFor(stdoutText, stderrText = '', exitCode = 0) {
  return {
    collected: {
      stdout: { readFrom: () => ({ text: stdoutText, nextOffset: stdoutText.length, lossy: false }) },
      stderr: { readFrom: () => ({ text: stderrText, nextOffset: stderrText.length, lossy: false }) },
    },
    done: Promise.resolve({ exitCode, signal: null }),
    terminate() {},
    waitForExit: () => Promise.resolve(true),
  }
}

/** Registered workspaces the board may bind an action to. */
const fakeWorkspaces = {
  list() {
    return [
      { id: 'ws-iea', path: '/work/iea', title: 'iea' },
      { id: 'ws-other', path: '/work/other', title: 'other' },
    ]
  },
  async create(path) {
    return { id: 'ws-new', path }
  },
}

/**
 * Answer one action step. The runner passes `/bin/sh -c <script>`; the fake
 * understands the few markers the tests use instead of a real shell.
 */
function actionHandle(script, spec) {
  const echo = /echo\s+([^\n;]+)/.exec(script)
  const stdout = echo === null ? '' : `${echo[1].trim()}\n`
  const failed = /exit 1/.test(script)
  const slow = /slow-step/.test(script)
  const reader = (text) => ({
    readFrom: (from) => ({ text: text.slice(from), nextOffset: text.length, lossy: false }),
  })
  const done = slow
    ? new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ exitCode: 0, signal: null }), 40)
        spec.signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          resolve({ exitCode: null, signal: 'SIGTERM' })
        }, { once: true })
      })
    : Promise.resolve({ exitCode: failed ? 1 : 0, signal: null })
  return {
    collected: { stdout: reader(stdout), stderr: reader(failed ? 'boom\n' : '') },
    done,
    terminate() {},
    waitForExit: () => Promise.resolve(true),
  }
}

const fakeSubprocess = {
  spawn(spec) {
    const input = typeof spec.stdio.stdin === 'object' ? spec.stdio.stdin.data : undefined
    if (spec.argv[0] === '/bin/sh' || spec.argv[0] === 'cmd') {
      const script = spec.argv[spec.argv.length - 1]
      calls.push({ command: 'action', argv: spec.argv, cwd: spec.cwd, env: spec.env })
      return actionHandle(script, spec)
    }
    assert(spec.argv[0] !== 'todo', 'the task side no longer spawns the todo CLI')
    const argv = spec.argv.slice(1) // drop the glab executable name
    assert(argv[0] === '--hostname', 'glab is invoked with an explicit hostname')
    calls.push({ command: 'glab', argv, input })
    return handleFor(`${JSON.stringify(answerGlab([spec.argv[0], ...argv]))}`)
  },
}

const fakeTools = {
  register(definition) {
    assert(typeof definition.name === 'string' && (definition.name.startsWith('gitlab_') || definition.name.startsWith('board_')), `tool ${definition.name} carries a known prefix`)
    assert(typeof definition.description === 'string' && definition.description.length > 20, `tool ${definition.name} has a description`)
    assert(definition.parameters?.type === 'object', `tool ${definition.name} declares object parameters`)
    assert(typeof definition.output?.render === 'function', `tool ${definition.name} declares output.render`)
    registeredTools.set(definition.name, definition)
    return () => { registeredTools.delete(definition.name) }
  },
}

const fakeWebServer = {
  register(route) {
    assert(route.kind === 'exact', 'board route is exact')
    routes.set(route.path, route)
    return () => { routes.delete(route.path) }
  },
}

const fakeEditor = {
  async edit(entry, change) {
    entryConfig = change({ ...entryConfig })
  },
}

const services = {
  tools: fakeTools,
  subprocess: fakeSubprocess,
  webServer: fakeWebServer,
  configEditor: fakeEditor,
  workspaceRegistry: fakeWorkspaces,
}

const ctx = {
  effect(callback) {
    const dispose = callback()
    if (typeof dispose === 'function') disposers.push(dispose)
    return () => { if (typeof dispose === 'function') dispose() }
  },
  on() { return () => {} },
  get(name) { return services[name] },
  inject(names, callback) {
    const present = names.every(name => services[name] !== undefined)
    if (!present) return
    const child = {
      effect(inner) {
        const dispose = inner()
        if (typeof dispose === 'function') disposers.push(dispose)
        return () => { if (typeof dispose === 'function') dispose() }
      },
      get(name) { return services[name] },
      inject: ctx.inject,
      logger: ctx.logger,
    }
    // A real injected child exposes each awaited service as a property.
    for (const name of names) child[name] = services[name]
    callback(child)
  },
  logger: { warn(message) { console.log(`   (warn) ${message}`) } },
  fiber: { entry: {} },
}

const settings = {
  gitlabHost: 'git.inspursail.com',
  glabCommand: 'glab',
  timeoutMs: 30_000,
  maxIssues: 300,
  autoSyncOnOpen: true,
  defaultState: 'opened',
  template: '',
  projects: [{ path: 'agent-builder/iea', branch: 'branch-3.7.0', workspaceId: '' }],
  todoEnabled: true,
  todoApiUrl: 'http://todo.example:8000',
  todoList: '',
  todoPriority: 'none',
  todoTimeoutMs: 15_000,
  todoTitlePrefix: true,
  taskTemplate: '',
  actions: [
    {
      id: 'release',
      name: 'Release iea',
      workspaceId: 'ws-iea',
      steps: [
        { name: 'Build', run: 'echo building' },
        { name: 'Confirm release', confirm: 'Deploy to production?' },
        { name: 'Deploy', run: 'echo deployed' },
      ],
    },
    { id: 'broken', name: 'Broken action', steps: [] },
    { id: 'triage', kind: 'session', name: 'Triage bugs', prompt: 'Fix assigned bugs.' },
    { id: 'failing', name: 'Failing action', workspaceId: 'ws-iea', steps: [{ name: 'Boom', run: 'exit 1' }] },
    { id: 'slow', name: 'Slow action', workspaceId: 'ws-iea', steps: [{ name: 'Wait', run: 'slow-step' }] },
  ],
}

host.apply(ctx, settings)

assert(routes.has('/task-board/api'), 'host registers the board API route')
assert(registeredTools.size === 12, 'host registers twelve tools')
for (const name of [
  'gitlab_board_sync', 'gitlab_issues', 'gitlab_issue', 'gitlab_issue_prompt', 'gitlab_issue_comment',
  'board_tasks', 'board_task_manage', 'board_task_prompt', 'board_smart_lists',
  'board_actions', 'board_action_manage',
]) {
  assert(registeredTools.has(name), `host registers ${name}`)
}

/* Drive the HTTP API through the registered route handler. */

/** Call the board API with one request and return the parsed response. */
async function api(method, body) {
  const route = routes.get('/task-board/api')
  const listeners = {}
  const request = {
    method,
    headers: { host: '127.0.0.1:3080', 'content-type': 'application/json', origin: 'http://127.0.0.1:3080' },
    on(event, listener) {
      listeners[event] = listener
      return request
    },
    destroy() {},
  }
  const response = {
    statusCode: 0,
    headers: {},
    body: '',
    writableEnded: false,
    destroyed: false,
    writeHead(code, headers) { response.statusCode = code; response.headers = headers },
    end(payload) { response.body = payload ?? ''; response.writableEnded = true },
  }
  // The route handler is fire-and-forget on purpose (`void handleApi(...)`), so
  // completion is the response ending, not the handler's returned promise.
  const pending = route.handler(request, response)
  if (body !== undefined) {
    listeners.data?.(Buffer.from(JSON.stringify(body), 'utf8'))
  }
  listeners.end?.()
  await pending
  for (let tick = 0; tick < 2_000 && !response.writableEnded; tick += 1) {
    await new Promise(resolveWait => setTimeout(resolveWait, 1))
  }
  if (!response.writableEnded) throw new Error(`the board API never answered the ${method} ${body?.op ?? 'state'} request`)
  let parsed
  try {
    parsed = JSON.parse(response.body)
  } catch {
    parsed = undefined
  }
  return { status: response.statusCode, headers: response.headers, body: parsed }
}

const initial = await api('GET')
assert(initial.status === 200, 'GET state answers 200')
assert(initial.body?.ok === true, 'GET state answers ok')
assert(initial.body.data.panelId === 'task-board', 'snapshot names the panel')
assert(initial.body.data.scope === 'list', 'snapshot reports the configured scope')
assert(initial.body.data.issueProjects.join(',') === 'agent-builder/iea',
  'the snapshot names the projects a new issue can go to')
assert(initial.body.data.issues.length === 0, 'a fresh Host has no issues yet')
assert(initial.body.data.syncedAt === null, 'a fresh Host has no sync yet')
assert(initial.body.data.agentRuns.map(run => run.id).join(',') === 'active,dsh-active,history,attention',
  'the board reads all lanes, including later active pages, and sorts by last update across states')
assert(initial.body.data.agentRuns.every(run => run.source === 'Codex' || run.source === 'DSH'),
  'agent cards retain their source')
assert(initial.body.data.agentRuns.find(run => run.id === 'attention')?.title === 'Local Codex session title',
  'existing Codex cards show the local session title')
assert(initial.body.data.agentRuns.find(run => run.id === 'active')?.title === 'Run in active',
  'agent cards without a local title show the server title')
assert(initial.body.data.agentRuns.find(run => run.id === 'dsh-active')?.sessionId === 'session-dsh-fixture',
  'a DSH card carries the local session a jump opens')
assert(initial.body.data.agentRuns.find(run => run.id === 'active')?.sessionId === null,
  'a card from another source carries no DSH session')
assert(initial.body.data.agentRuns.find(run => run.id === 'attention')?.openUrl === `codex://threads/${codexFixtureThread}`,
  'a Codex card carries the deep link that reopens its thread')
assert(initial.body.data.agentRuns.find(run => run.id === 'active')?.openUrl === null,
  'a card whose source names no thread carries no deep link')
assert(!Object.hasOwn(initial.body.data.agentRuns.find(run => run.id === 'dsh-active'), 'codexSessionId'),
  'the Host keeps its own bookkeeping off the wire')
assert(initial.headers['cache-control'] === 'no-store', 'reads are not cached')
assert(initial.headers['x-content-type-options'] === 'nosniff', 'responses disable sniffing')

const synced = await api('POST', { op: 'sync' })
assert(synced.status === 200, 'sync answers 200')
assert(synced.body.data.issues.length === 2, 'sync stores both issues')
assert(typeof synced.body.data.syncedAt === 'number', 'sync records a timestamp')
const issue = synced.body.data.issues[0]
assert(issue.project === 'agent-builder/iea', 'each issue carries its project')
assert(issue.iid === 1397, 'issue iid is normalized')
assert(issue.labels.join(',') === 'bug,Highgo', 'issue labels are normalized')
assert(issue.milestone === '3.7.0', 'milestone title is normalized')
assert(issue.assignees[0].username === 'lishuyuan', 'assignees are normalized')
assert(issue.state === 'opened', 'issue state is normalized')

const secondSync = await api('POST', { op: 'sync' })
assert(secondSync.body.data.issues.length === 2, 'a second sync replaces the snapshot')

const detail = await api('POST', { op: 'detail', project: 'agent-builder/iea', iid: 1397 })
assert(detail.status === 200, 'detail answers 200')
assert(detail.body.data.issue.description.includes('display_name'), 'detail carries the description')
assert(detail.body.data.notes.length === 3, 'detail carries the notes')
assert(detail.body.data.notes[0].id === 60079, 'notes are ordered oldest first for display')
assert(detail.body.data.notes.some(note => note.system === true), 'system notes are marked')

const candidates = await api('POST', { op: 'meta', project: 'agent-builder/iea' })
assert(candidates.status === 200, 'meta answers 200')
assert(candidates.body.data.labels.length === 3, 'meta lists labels')
assert(candidates.body.data.milestones[1].title === '3.7.1', 'meta lists milestones')
assert(candidates.body.data.members[0].username === 'zhangzhq04', 'meta lists members')

const branches = await api('POST', { op: 'branches', project: 'agent-builder/iea' })
assert(branches.status === 200, 'branches answers 200')
assert(branches.body.data.names.length === 101 && branches.body.data.names[100] === 'release/3.7',
  'branches includes names from later GitLab pages')
const deniedBranches = await api('POST', { op: 'branches', project: 'outside/board' })
assert(deniedBranches.status !== 200, 'branches rejects projects outside the board')

const prompt = await api('POST', { op: 'prompt', project: 'agent-builder/iea', iid: 1397, extra: '只改后端' })
assert(prompt.status === 200, 'prompt answers 200')
assert(prompt.body.data.prompt.startsWith('请在项目 iea 上处理下面这个 GitLab issue。'),
  'prompt opens by naming the project')
assert(!prompt.body.data.prompt.includes('agent-builder/iea'), 'prompt leaves the group path out')
assert(prompt.body.data.prompt.includes('- Issue: #1397'), 'prompt carries the issue reference without a URL')
assert(!prompt.body.data.prompt.includes('git.inspursail.com'), 'prompt leaves the GitLab host out')
assert(!prompt.body.data.prompt.includes('负责人'), 'prompt leaves the assignee out')
assert(!prompt.body.data.prompt.includes('李书缘'), 'prompt does not name the assignee')
assert(prompt.body.data.prompt.includes('display_name'), 'prompt keeps the rest of the description')
assert(prompt.body.data.prompt.includes('只改后端'), 'prompt carries the extra instructions')
assert(prompt.body.data.context.project === 'agent-builder/iea', 'context names the project')
assert(prompt.body.data.context.branch === 'branch-3.7.0', 'context carries the branch')
assert(prompt.body.data.context.issue.endsWith('/issues/1397'), 'context carries the issue URL')
assert(prompt.body.data.context.prompt === '只改后端', 'context carries the extra instructions')

const branchOverride = await api('POST', { op: 'prompt', project: 'agent-builder/iea', iid: 1397, branch: 'branch-3.7.1' })
assert(branchOverride.body.data.context.branch === 'branch-3.7.1', 'an explicit branch overrides the configured one')
assert(!branchOverride.body.data.prompt.includes('branch-3.7.1'), 'the default prompt leaves the branch out')

const updated = await api('POST', {
  op: 'update',
  project: 'agent-builder/iea',
  iid: 1397,
  patch: { title: '租户支持显示名（改）' },
})
assert(updated.status === 200, 'update answers 200')
assert(updated.body.data.issue.title === '租户支持显示名（改）', 'update reports the new title')
assert(updated.body.data.snapshot.issues[0].title === '租户支持显示名（改）', 'update refreshes the snapshot row')
assert(calls.at(-1).input === JSON.stringify({ title: '租户支持显示名（改）' }), 'update sends only the changed field')

const closed = await api('POST', { op: 'update', project: 'agent-builder/iea', iid: 1397, patch: { stateEvent: 'close' } })
assert(closed.body.data.issue.state === 'closed', 'close changes the reported state')
assert(JSON.parse(calls.at(-1).input).state_event === 'close', 'close sends state_event')

const labelled = await api('POST', { op: 'update', project: 'agent-builder/iea', iid: 1397, patch: { addLabels: ['feature'] } })
assert(labelled.body.data.issue.labels.includes('feature'), 'adding a label reports the new label set')
assert(JSON.parse(calls.at(-1).input).add_labels.join(',') === 'feature', 'adding a label sends add_labels, not labels')

const commented = await api('POST', { op: 'comment', project: 'agent-builder/iea', iid: 1397, body: '收到' })
assert(commented.status === 200, 'comment answers 200')
assert(commented.body.data.note.body === '收到', 'comment returns the new note')
const afterComment = await api('POST', { op: 'detail', project: 'agent-builder/iea', iid: 1397 })
assert(afterComment.status === 200, 'detail still answers after a comment dropped the cache')

/* AI 清单 tasks */

assert(todoApi.calls.length >= 3, 'the board reads AI 清单 lists, tags, and tasks on first state')
assert(
  todoApi.calls.every(entry => typeof entry.path === 'string' && entry.path.startsWith('/api/v1/')),
  'every task request goes to the AI 清单 API root',
)
assert(todoApi.calls.some(entry => entry.path === '/api/v1/lists'), 'the board reads AI 清单 lists')
const listSnapshot = (await api('GET')).body.data.lists
assert(listSnapshot.find(list => list.id === 'list-work')?.groupId === 'group-work', 'list metadata retains the AI 清单 group')
assert(listSnapshot.find(list => list.id === 'list-inbox')?.groupId === null, 'ungrouped lists retain an empty group')
assert(
  todoApi.calls.every(entry => entry.method !== 'GET' || entry.path !== '/api/v1/auth/refresh'),
  'an API-key read never asks for a JWT refresh',
)

/* The credential boundary: only an api_key entry is used, never a JWT one. */

{
  const jwtRoutes = new Map()
  const jwtServices = {
    tools: { register: () => () => {} },
    subprocess: fakeSubprocess,
    webServer: { register(route) { jwtRoutes.set(route.path, route); return () => {} } },
    configEditor: fakeEditor,
    workspaceRegistry: fakeWorkspaces,
  }
  const jwtCtx = {
    effect(callback) { return callback() ?? (() => {}) },
    on() { return () => {} },
    get(name) { return jwtServices[name] },
    inject(names, callback) {
      if (!names.every(name => jwtServices[name] !== undefined)) return
      const child = { effect(fn) { fn(); return () => {} }, get: (name) => jwtServices[name] }
      for (const name of names) child[name] = jwtServices[name]
      child.inject = jwtCtx.inject
      child.logger = { warn() {} }
      callback(child)
    },
    logger: { warn() {} },
    fiber: { entry: {} },
  }
  host.apply(jwtCtx, { ...settings, todoApiUrl: 'http://jwt.example:8000' })
  // The runtime cache is process-wide, so this instance answers from the same
  // store; a forced refresh is what makes it read with its own address.
  const jwtRoutesApi = jwtRoutes.get('/task-board/api')
  const listeners = {}
  const response = { statusCode: 0, body: '', writableEnded: false, destroyed: false, writeHead(code) { response.statusCode = code }, end(payload) { response.body = payload ?? ''; response.writableEnded = true } }
  const request = { method: 'POST', headers: { host: '127.0.0.1:3080', 'content-type': 'application/json', origin: 'http://127.0.0.1:3080' }, on(event, listener) { listeners[event] = listener; return request }, destroy() {} }
  void jwtRoutesApi.handler(request, response)
  listeners.data?.(Buffer.from(JSON.stringify({ op: 'tasks' })))
  listeners.end?.()
  for (let tick = 0; tick < 20_000 && !response.writableEnded; tick += 1) {
    await new Promise(resolveWait => setTimeout(resolveWait, 1))
  }
  const state = JSON.parse(response.body).data
  assert(state.todoStatus === 'unavailable', 'an address holding only a JWT entry is reported unavailable')
  assert(state.todoError.includes('api_key'), 'the failure names the missing api_key credential')
  assert(state.tasks.length === 0, 'no task is invented for an address without an api_key')

  // Restore the shared cache for the assertions that follow.
  const restored = await api('POST', { op: 'tasks' })
  assert(restored.body.data.todoStatus === 'ok', 'the configured address reads again after the JWT attempt')
}

/* `todoEnabled: false` turns the task side off without touching the API. */

{
  const offRoutes = new Map()
  const offCalls = todoApi.calls.length
  const offServices = {
    tools: { register: () => () => {} },
    subprocess: fakeSubprocess,
    webServer: { register(route) { offRoutes.set(route.path, route); return () => {} } },
    configEditor: fakeEditor,
    workspaceRegistry: fakeWorkspaces,
  }
  const offCtx = {
    effect(callback) { return callback() ?? (() => {}) },
    on() { return () => {} },
    get(name) { return offServices[name] },
    inject(names, callback) {
      if (!names.every(name => offServices[name] !== undefined)) return
      const child = { effect(fn) { fn(); return () => {} }, get: (name) => offServices[name] }
      for (const name of names) child[name] = offServices[name]
      child.inject = offCtx.inject
      child.logger = { warn() {} }
      callback(child)
    },
    logger: { warn() {} },
    fiber: { entry: {} },
  }
  host.apply(offCtx, { ...settings, todoEnabled: false })
  const route = offRoutes.get('/task-board/api')
  const listeners = {}
  const response = { statusCode: 0, body: '', writableEnded: false, destroyed: false, writeHead(code) { response.statusCode = code }, end(payload) { response.body = payload ?? ''; response.writableEnded = true } }
  const request = { method: 'POST', headers: { host: '127.0.0.1:3080', 'content-type': 'application/json', origin: 'http://127.0.0.1:3080' }, on(event, listener) { listeners[event] = listener; return request }, destroy() {} }
  void route.handler(request, response)
  listeners.data?.(Buffer.from(JSON.stringify({ op: 'tasks' })))
  listeners.end?.()
  for (let tick = 0; tick < 20_000 && !response.writableEnded; tick += 1) {
    await new Promise(resolveWait => setTimeout(resolveWait, 1))
  }
  const state = JSON.parse(response.body).data
  assert(state.todoStatus === 'disabled', 'todoEnabled false reports the task side as disabled')
  assert(todoApi.calls.length === offCalls, 'a disabled task side makes no request')

  const back = await api('POST', { op: 'tasks' })
  assert(back.body.data.todoStatus === 'ok', 'the task side reads again once it is enabled')
}

const createdTask = await api('POST', {
  op: 'taskCreate',
  title: '租户支持显示名',
  description: '正文',
  listId: 'list-work',
  priority: 'medium',
  dueAt: '2026-12-01T00:00:00.000Z',
  allDay: true,
  project: 'agent-builder/iea',
  iid: 1397,
})
assert(createdTask.status === 200, 'taskCreate answers 200')
const task = createdTask.body.data.task
assert(task.title === 'iea#1397 租户支持显示名', 'creating from an issue adds the title prefix')
assert(task.description === '正文', 'the source block is stripped from the displayed description')
assert(task.link !== null && task.link.project === 'agent-builder/iea' && task.link.iid === 1397, 'the task carries its source issue')
assert(createdTask.body.data.snapshot.tasks.some(entry => entry.id === task.id), 'the snapshot lists the new task')

const createBody = todoApi.calls.filter(entry => entry.method === 'POST' && entry.path === '/api/v1/tasks').at(-1).body
assert(createBody.title === 'iea#1397 租户支持显示名', 'the API receives the prefixed title')
assert(createBody.description.includes('GitLab: agent-builder/iea#1397'), 'the stored description carries the source block')
assert(createBody.description.includes('https://git.inspursail.com/agent-builder/iea/-/issues/1397'), 'the source block carries the issue URL')
assert(createBody.list_id === 'list-work', 'the chosen list id is forwarded')
assert(createBody.priority === 3, 'priority names are mapped to API numbers')
assert(createBody.due_at === '2026-12-01T00:00:00.000Z' && createBody.is_all_day === true, 'the due date is forwarded as an all-day instant')

const secondTask = await api('POST', { op: 'taskCreate', title: '改前端', project: 'agent-builder/iea', iid: 1397 })
assert(secondTask.body.data.task.title === 'iea#1397 改前端', 'a second task for the same issue is allowed')

/* A standalone task can create its GitLab issue on the way. */

const standaloneWithIssue = await api('POST', {
  op: 'taskCreate',
  title: '补租户导出',
  description: '导出 CSV',
  listId: 'list-inbox',
  createIssue: true,
  issueProject: 'agent-builder/iea',
})
assert(standaloneWithIssue.status === 200, 'taskCreate with createIssue answers 200')
const madeIssue = standaloneWithIssue.body.data.issue
assert(createdIssues.length === 1, 'exactly one GitLab issue was created')
assert(createdIssues[0].title === '补租户导出', 'the new issue takes the task title')
assert(createdIssues[0].description === '导出 CSV', 'the new issue takes the task description')
assert(madeIssue !== undefined && madeIssue.iid === 2001, 'the response names the created issue')
const madeTask = standaloneWithIssue.body.data.task
assert(madeTask.link !== null && madeTask.link.iid === 2001, 'the task is linked to the issue it created')
assert(madeTask.title === 'iea#2001 补租户导出', 'the created-task title carries the new issue prefix')
assert(madeTask.description === '导出 CSV', 'the task keeps its own description without the source block')
assert(standaloneWithIssue.body.data.snapshot.issues.some(issue => issue.iid === 2001),
  'the created issue appears in the board issue list')

const defaultProject = await api('POST', {
  op: 'taskCreate',
  title: '默认项目建 issue',
  listId: 'list-inbox',
  createIssue: true,
})
assert(defaultProject.status === 200, 'createIssue without issueProject uses the first configured project')
assert(createdIssues.length === 2 && defaultProject.body.data.task.link.iid === 2002,
  'the default project receives the second created issue')

const bothIssueSides = await api('POST', {
  op: 'taskCreate',
  title: '两边都要',
  createIssue: true,
  issueProject: 'agent-builder/iea',
  project: 'agent-builder/iea',
  iid: 1397,
})
assert(bothIssueSides.status === 400, 'createIssue together with an existing issue is refused')
assert(bothIssueSides.body.error.message.includes('not both'), 'the refusal explains the conflict')
assert(createdIssues.length === 2, 'the refused create made no issue')

const badListWithIssue = await api('POST', {
  op: 'taskCreate',
  title: '清单写错',
  listId: '不存在的清单',
  createIssue: true,
  issueProject: 'agent-builder/iea',
})
assert(badListWithIssue.status === 400, 'an unknown list is refused')
assert(createdIssues.length === 2, 'the refused create made no GitLab issue')

const toolWithIssue = await registeredTools.get('board_task_manage').execute({
  action: 'create',
  title: '工具建 issue 的任务',
  listId: 'list-inbox',
  createIssue: true,
  issueProject: 'agent-builder/iea',
})
assert(toolWithIssue.includes('Created issue agent-builder/iea#2003'), 'the tool reports the issue it created')
assert(createdIssues.length === 3, 'the tool created one issue')
const issueTasks = await api('POST', { op: 'issueTasks', project: 'agent-builder/iea', iid: 1397 })
assert(issueTasks.body.data.tasks.length === 2, 'one issue can carry several tasks')

const moved = await api('POST', { op: 'taskStatus', taskId: task.id, status: 1 })
assert(moved.status === 200, 'taskStatus answers 200')
assert(moved.body.data.task.status === 1, 'taskStatus reports the new workflow status')
assert(todoApi.calls.at(-1).method === 'PATCH' && todoApi.calls.at(-1).body.status === 1, 'taskStatus patches the task through the API')

todoStore.ignoreStatus = true
const refusedStatus = await api('POST', { op: 'taskStatus', taskId: task.id, status: 3 })
assert(refusedStatus.status === 400, 'a server that ignores workflow statuses is refused')
assert(refusedStatus.body.error.message.includes('Upgrade'), 'the refusal names the server upgrade')
todoStore.ignoreStatus = false

const linkedTask = await api('POST', {
  op: 'taskLink',
  taskId: secondTask.body.data.task.id,
  project: 'agent-builder/iea',
  iid: 1397,
})
assert(linkedTask.body.data.task.link !== null, 'taskLink links a task to an issue')
const linkUpdate = todoApi.calls.filter(entry => entry.method === 'PATCH').at(-1).body
assert(linkUpdate.description.includes('GitLab: agent-builder/iea#1397'), 'linking writes the source block')

const unlinkedTask = await api('POST', { op: 'taskUnlink', taskId: secondTask.body.data.task.id })
assert(unlinkedTask.body.data.task.link === null, 'taskUnlink removes the source block')
assert(!todoApi.calls.filter(entry => entry.method === 'PATCH').at(-1).body.description.includes('GitLab:'), 'unlinking keeps the body only')

/* Checklist items: note-like rows under a task title, checked and edited in place. */

const itemTaskId = secondTask.body.data.task.id
const beforeItems = await api('POST', { op: 'state' })
const bareTask = beforeItems.body.data.tasks.find(entry => entry.id === itemTaskId)
assert(Array.isArray(bareTask.items) && bareTask.items.length === 0,
  'a task without checklist items reports an empty list')

const firstItemResponse = await api('POST', { op: 'taskItemCreate', taskId: itemTaskId, title: '  补接口  ' })
assert(firstItemResponse.status === 200, 'taskItemCreate answers 200')
const madeItem = firstItemResponse.body.data.task.items.at(-1)
assert(madeItem.title === '补接口', 'a checklist title is trimmed before it is stored')
assert(madeItem.done === false && firstItemResponse.body.data.task.itemCount === 1,
  'a new item starts unfinished and counts')
assert(firstItemResponse.body.data.snapshot.tasks.find(entry => entry.id === itemTaskId).items.length === 1,
  'the snapshot carries the new item')
const createItemCall = todoApi.calls.filter(entry => entry.method === 'POST' && entry.path.endsWith('/items')).at(-1)
assert(createItemCall.body.title === '补接口', 'the API receives the trimmed title')

const secondItemResponse = await api('POST', { op: 'taskItemCreate', taskId: itemTaskId, title: '补回归用例' })
const laterItem = secondItemResponse.body.data.task.items.at(-1)
assert(secondItemResponse.body.data.task.items.length === 2, 'a second item is appended after the first')

const checkedItem = await api('POST', { op: 'taskItemUpdate', taskId: itemTaskId, itemId: madeItem.id, done: true })
assert(checkedItem.status === 200 && checkedItem.body.data.task.itemDone === 1,
  'checking an item updates the done count')
assert(checkedItem.body.data.task.items.find(entry => entry.id === madeItem.id).done === true,
  'the checked item reports done')
const checkItemCall = todoApi.calls.filter(entry => (
  entry.method === 'PATCH' && entry.path.endsWith(`/items/${madeItem.id}`)
)).at(-1)
assert(checkItemCall.body.is_completed === true, 'the completion flag reaches the API')

const renamedItem = await api('POST', {
  op: 'taskItemUpdate',
  taskId: itemTaskId,
  itemId: laterItem.id,
  title: '补回归用例 v2',
})
const renameItemCall = todoApi.calls.filter(entry => (
  entry.method === 'PATCH' && entry.path.endsWith(`/items/${laterItem.id}`)
)).at(-1)
assert(renamedItem.body.data.task.items.find(entry => entry.id === laterItem.id).title === '补回归用例 v2',
  'renaming an item replaces its title')
assert(renameItemCall.body.title === '补回归用例 v2' && renameItemCall.body.is_completed === undefined,
  'a rename sends only the title')

const refusedItemTitle = await api('POST', { op: 'taskItemCreate', taskId: itemTaskId, title: '   ' })
assert(refusedItemTitle.status === 400 && refusedItemTitle.body.error.message.includes('non-empty'),
  'an empty checklist title is refused before the API call')
const itemCreateCalls = todoApi.calls.filter(entry => entry.method === 'POST' && entry.path.endsWith('/items')).length
assert(itemCreateCalls === 2, 'the refused empty title made no request')

const refusedItemDone = await api('POST', {
  op: 'taskItemUpdate',
  taskId: itemTaskId,
  itemId: laterItem.id,
  done: 'yes',
})
assert(refusedItemDone.status === 400 && refusedItemDone.body.error.message.includes('true or false'),
  'a non-boolean completion flag is refused')

const unknownTaskItem = await api('POST', { op: 'taskItemCreate', taskId: 'not-on-board', title: 'x' })
assert(unknownTaskItem.status === 400 && unknownTaskItem.body.error.message.includes('not on the board'),
  'a checklist write for a task outside the cache is refused')

const deletedItem = await api('POST', { op: 'taskItemDelete', taskId: itemTaskId, itemId: madeItem.id })
assert(deletedItem.status === 200, 'taskItemDelete answers 200')
assert(deletedItem.body.data.task.items.length === 1 && deletedItem.body.data.task.itemDone === 0,
  'deleting an item removes it and recounts')
assert(!deletedItem.body.data.snapshot.tasks.find(entry => entry.id === itemTaskId).items
  .some(entry => entry.id === madeItem.id), 'the snapshot no longer lists the deleted item')
const deleteItemCall = todoApi.calls.filter(entry => (
  entry.method === 'DELETE' && entry.path.endsWith(`/items/${madeItem.id}`)
)).at(-1)
assert(deleteItemCall !== undefined, 'the delete reaches the API')

todoStore.itemsUnavailable = true
const unsupportedItems = await api('POST', { op: 'taskItemCreate', taskId: itemTaskId, title: '旧服务' })
assert(unsupportedItems.status === 400 && unsupportedItems.body.error.message.includes('升级 AI 清单服务'),
  'a server without checklist routes gets an upgrade hint')
todoStore.itemsUnavailable = false

const reloadedItems = await api('POST', { op: 'tasks' })
const reloadedTask = reloadedItems.body.data.tasks.find(entry => entry.id === itemTaskId)
assert(reloadedTask.items.length === 1 && reloadedTask.items[0].title === '补回归用例 v2',
  'a fresh task read keeps the remaining checklist item')

const completedTask = await api('POST', { op: 'taskComplete', taskId: task.id })
assert(completedTask.body.data.task.status === 2, 'taskComplete marks the task done')
assert(!completedTask.body.data.snapshot.tasks.some(entry => entry.id === task.id), 'a completed task leaves the board')
assert(completedTask.body.data.snapshot.linkedTaskCounts['agent-builder/iea#1397'] === 1,
  'the issue list still counts the completed linked task after the other task is unlinked')
const withDone = await api('POST', {
  op: 'issueTasks',
  project: 'agent-builder/iea',
  iid: 1397,
  includeCompleted: true,
})
assert(withDone.body.data.tasks.some(entry => entry.id === task.id), 'completed tasks are still found for their issue')

const taskPrompt = await api('POST', {
  op: 'taskPrompt',
  taskId: secondTask.body.data.task.id,
  extra: '注意回归',
})
assert(taskPrompt.status === 200, 'taskPrompt answers 200')
assert(taskPrompt.body.data.prompt.includes('注意回归'), 'the task prompt carries the extra instructions')
assert(String(taskPrompt.body.data.context.task) === secondTask.body.data.task.id, 'the task context names the task')
assert(taskPrompt.body.data.prompt.includes('改前端'), 'the task prompt carries the task title')

const manualTaskPrompt = await api('POST', {
  op: 'taskPrompt',
  taskId: secondTask.body.data.task.id,
  branch: 'feature/local-only',
})
assert(manualTaskPrompt.body.data.context.branch === 'feature/local-only', 'a manual branch overrides the task project branch')

/* Smart lists */

const groupExtra = await api('POST', { op: 'taskCreate', title: '整组里的第二个', listId: 'list-work' })
assert(groupExtra.status === 200, 'a second task is created in the grouped list')

assert(Array.isArray(initial.body.data.groups) && initial.body.data.groups.some(group => group.name === '工作'), 'the snapshot carries list groups')
assert(Array.isArray(initial.body.data.smartLists), 'the snapshot carries smart lists')

const createdSmart = await api('POST', {
  op: 'smartListSave',
  smartListId: '',
  name: '工作整组',
  color: '#6C5CE7',
  sourceListIds: [],
  sourceGroupIds: ['group-work'],
  filters: { statuses: ['active'], priorities: [], tagIds: [], date: null },
})
assert(createdSmart.status === 200, 'smartListSave creates a smart list')
const smartList = createdSmart.body.data.smartList
assert(smartList.sourceGroupIds.join(',') === 'group-work', 'a group source is stored')
assert(smartList.sourceListIds.length === 0, 'a group-only smart list has no list sources')
assert(createdSmart.body.data.snapshot.smartLists.some(entry => entry.id === smartList.id), 'the snapshot lists the new smart list')

const smartCreateBody = todoApi.calls.filter(entry => entry.method === 'POST' && entry.path === '/api/v1/smart-lists').at(-1).body
assert(smartCreateBody.source_group_ids.join(',') === 'group-work', 'the API receives the group source')
assert(Array.isArray(smartCreateBody.source_list_ids) && smartCreateBody.source_list_ids.length === 0, 'the API receives the empty list sources')
assert(smartCreateBody.filters.statuses.join(',') === 'active', 'the API receives the filter set')

const smartToolList = await registeredTools.get('board_smart_lists').execute({ action: 'list' })
assert(smartToolList.includes('工作整组') && smartToolList.includes('整组'), 'board_smart_lists lists the group-sourced smart list')

const scopedTasks = await api('POST', { op: 'smartListTasks', smartListId: smartList.id })
assert(scopedTasks.status === 200, 'smartListTasks answers 200')
assert(scopedTasks.body.data.tasks.length === 2, 'the group source selects the group lists\' unfinished tasks')
assert(scopedTasks.body.data.tasks.every(task => task.listId === 'list-work'), 'the group source only reads its own lists')
assert(scopedTasks.body.data.tasks.every(task => task.status !== 2), 'active-only smart list excludes completed tasks')

const updatedSmart = await api('POST', {
  op: 'smartListSave',
  smartListId: smartList.id,
  name: '工作整组+单清单',
  color: '#4F8A68',
  sourceListIds: ['list-inbox'],
  sourceGroupIds: ['group-work'],
  filters: {
    statuses: ['active', 'completed'],
    priorities: [3],
    tagIds: [],
    date: { mode: 'range', start: '2026-11-01', end: '2026-11-30' },
  },
})
assert(updatedSmart.status === 200, 'smartListSave updates a smart list')
assert(updatedSmart.body.data.smartList.sourceListIds.includes('list-inbox'), 'a list source can be added to a group source')
assert(updatedSmart.body.data.smartList.filters.date.mode === 'range', 'the date filter is stored')
const smartUpdateBody = todoApi.calls.filter(entry => entry.method === 'PATCH' && entry.path.startsWith('/api/v1/smart-lists/')).at(-1).body
assert(smartUpdateBody.source_group_ids.join(',') === 'group-work', 'updating keeps the group source')
assert(smartUpdateBody.source_list_ids.join(',') === 'list-inbox', 'updating sends the list sources')
assert(smartUpdateBody.filters.priorities.join(',') === '3', 'updating sends the priority filter')

const emptySources = await api('POST', {
  op: 'smartListSave',
  smartListId: smartList.id,
  name: '空来源',
  color: '#6C5CE7',
  sourceListIds: [],
  sourceGroupIds: [],
  filters: { statuses: ['active'] },
})
assert(emptySources.status === 400, 'a smart list without sources is refused')
assert(emptySources.body.error.message.includes('source'), 'the refusal names the missing source')

const deletedSmart = await api('POST', { op: 'smartListDelete', smartListId: smartList.id })
assert(deletedSmart.status === 200, 'smartListDelete answers 200')
assert(!deletedSmart.body.data.snapshot.smartLists.some(entry => entry.id === smartList.id), 'the deleted smart list leaves the snapshot')

/* The AI 清单 side changes under the board: reads must not stay frozen. */

{
  // The AI 清单 desktop app writes to the same server. A plain read may reuse
  // the cache inside the freshness window, but a refresh must always re-read —
  // otherwise a list deleted there keeps showing up here.
  const taskReads = () => todoApi.calls.filter(entry => entry.method === 'GET' && entry.path === '/api/v1/tasks').length
  const beforeReads = taskReads()
  await api('POST', { op: 'state' })
  assert(taskReads() === beforeReads, 'a read inside the freshness window reuses the cache')
  const beforeAgentReads = todoApi.calls.length
  const agentRefresh = await api('POST', { op: 'agentRunsRefresh' })
  const agentRefreshCalls = todoApi.calls.slice(beforeAgentReads)
  assert(agentRefresh.status === 200 && agentRefresh.body.data.agentRuns.length > 0
    && !Object.hasOwn(agentRefresh.body.data, 'tasks'), 'an agent refresh returns only the agent snapshot')
  assert(agentRefreshCalls.length > 0 && agentRefreshCalls.every(entry => entry.path === '/api/v1/agent-runs'),
    'an agent refresh only requests agent runs from AI 清单')

  todoStore.smartLists.push({
    id: 'smart-external',
    name: '外部新增',
    color: '#6C5CE7',
    source_list_ids: ['list-work'],
    source_group_ids: [],
    filters: { statuses: ['active'], priorities: [], tag_ids: [], date: null },
  })
  todoStore.lists.push({
    id: 'list-external',
    name: '外部清单',
    color: '#8E44AD',
    system_type: null,
    group_id: null,
    sort_order: 4096,
  })

  const refreshed = await api('POST', { op: 'tasks' })
  assert(refreshed.status === 200, 'a task refresh answers 200')
  assert(taskReads() > beforeReads, 'a refresh reads the API again')
  // One refresh overlaps its reads instead of queueing them: the fake API
  // records every request as it arrives, so a serial read would interleave with
  // the next one only after awaiting it.
  assert(peakConcurrency() > 1, `one refresh overlaps its reads (peak ${peakConcurrency()})`)
  assert(refreshed.body.data.smartLists.some(entry => entry.id === 'smart-external'),
    'a refresh picks up a smart list created in AI 清单')
  assert(refreshed.body.data.lists.some(entry => entry.id === 'list-external'),
    'a refresh picks up a list created in AI 清单')

  todoStore.agentUnavailable = true
  const failed = await api('POST', { op: 'tasks' })
  assert(failed.body.data.todoStatus === 'ok', 'a failed agent read leaves ordinary tasks available')
  assert(failed.body.data.agentRunsError === 'Agent API unavailable', 'agent read errors reach the group')
  assert(failed.body.data.agentRuns.length === 4, 'a failed agent read keeps the previous cards')
  todoStore.agentUnavailable = false
  const recovered = await api('POST', { op: 'tasks' })
  assert(recovered.body.data.agentRunsError === null, 'manual refresh clears a recovered agent read error')

  assert(recovered.body.data.agentHistoryHasMore, 'the first history page exposes its next cursor')
  const older = await api('POST', { op: 'agentHistoryMore' })
  assert(older.status === 200 && older.body.data.agentRuns.filter(run => run.status === 'completed')
    .map(run => run.id).join(',') === 'history,older-first,older-last', 'the next history page is appended in completion order')
  assert(older.body.data.agentHistoryHasMore === false, 'the final page clears Load more')
  assert(!older.body.data.agentRuns.some(run => run.id === 'older-generation')
    && older.body.data.agentRuns.some(run => run.id === 'attention' && run.workspaceLabel === 'fixture-agent-workspace'
      && run.title === 'Local Codex session title'), 'one Codex session keeps the latest card with its title and workspace')
  const afterHistoryRefresh = await api('POST', { op: 'tasks' })
  assert(afterHistoryRefresh.body.data.agentRuns.some(run => run.id === 'older-last'), 'refresh retains loaded history pages')



  todoStore.smartLists = todoStore.smartLists.filter(entry => entry.id !== 'smart-external')
  todoStore.lists = todoStore.lists.filter(entry => entry.id !== 'list-external')
  const afterDelete = await api('POST', { op: 'tasks' })
  assert(!afterDelete.body.data.smartLists.some(entry => entry.id === 'smart-external'),
    'a smart list deleted in AI 清单 leaves the board after a refresh')
  assert(!afterDelete.body.data.lists.some(entry => entry.id === 'list-external'),
    'a list deleted in AI 清单 leaves the board after a refresh')

  const completed = await api('POST', { op: 'agentRunComplete', runId: 'attention' })
  const completedCard = completed.body.data.snapshot.agentRuns.find(run => run.id === 'attention')
  assert(completed.status === 200 && completedCard?.status === 'completed',
    'completing a waiting card moves it to completed immediately')
  const retryCompletion = await api('POST', { op: 'agentRunComplete', runId: 'attention' })
  const afterCompletionRefresh = await api('POST', { op: 'tasks' })
  assert(retryCompletion.status === 200 && afterCompletionRefresh.body.data.agentRuns
    .some(run => run.id === 'attention' && run.status === 'completed' && run.changedAt === completedCard.changedAt),
  'completion survives refresh and a repeated request keeps the completion time')
  assert(!afterCompletionRefresh.body.data.agentRuns.some(run => run.id === 'older-generation'),
    'the completed session still has one card')

  const gone = await api('POST', { op: 'smartListTasks', smartListId: 'smart-external' })
  assert(gone.status === 400 && String(gone.body.error.message).includes('no longer exists'),
    'reading a removed smart list explains why instead of showing an empty board')
}

/* Rejections */

const crossOrigin = await api('POST', { op: 'sync' })
assert(crossOrigin.status === 200, 'the trusted same-origin request passed')

const untrusted = await (async () => {
  const route = routes.get('/task-board/api')
  const listeners = {}
  const request = {
    method: 'POST',
    headers: { host: '127.0.0.1:3080', 'content-type': 'application/json', origin: 'https://evil.example' },
    on(event, listener) { listeners[event] = listener; return request },
    destroy() {},
  }
  const response = { writableEnded: false, destroyed: false, writeHead(code) { response.status = code }, end(body) { response.body = body; response.writableEnded = true } }
  const pending = route.handler(request, response)
  listeners.data?.(Buffer.from(JSON.stringify({ op: 'sync' })))
  listeners.end?.()
  await pending
  return response
})()
assert(untrusted.status === 403, 'a cross-origin mutation is refused')

const badMethod = await api('PUT')
assert(badMethod.status === 405, 'an unsupported method is refused')

const unknownOp = await api('POST', { op: 'nope' })
assert(unknownOp.status === 400, 'an unknown operation is a 400')
assert(typeof unknownOp.body.error.message === 'string', 'an unknown operation explains itself')

const unknownProject = await api('POST', { op: 'sync', project: 'nobody/nothing' })
assert(unknownProject.status === 400, 'an unconfigured project is refused')
assert(unknownProject.body.error.message.includes('not part of this board'), 'the refusal names the problem')

const emptyTitle = await api('POST', { op: 'update', project: 'agent-builder/iea', iid: 1397, patch: { title: '   ' } })
assert(emptyTitle.status === 400, 'an empty title is refused')

const emptyComment = await api('POST', { op: 'comment', project: 'agent-builder/iea', iid: 1397, body: '  ' })
assert(emptyComment.status === 400, 'an empty comment is refused')

const badIid = await api('POST', { op: 'detail', project: 'agent-builder/iea', iid: 'x' })
assert(badIid.status === 400, 'a non-numeric iid is refused')

const unknownLabel = await api('POST', { op: 'update', project: 'agent-builder/iea', iid: 1397, patch: { addLabels: ['nope'] } })
assert(unknownLabel.status === 400, 'an unknown label is refused')
assert(unknownLabel.body.error.message.includes('Unknown label'), 'the refusal names the label')

const nothingToDo = await api('POST', { op: 'update', project: 'agent-builder/iea', iid: 1397, patch: {} })
assert(nothingToDo.status === 400, 'an empty patch is refused')

const badSettings = await api('POST', { op: 'settingsSave', projects: [] })
assert(badSettings.status === 400, 'saving zero projects is refused')

/* Issue filters */

const noFilters = await api('GET')
assert(Array.isArray(noFilters.body.data.issueFilters) && noFilters.body.data.issueFilters.length === 0, 'a board without filters reports an empty list')
assert(noFilters.body.data.issueFilterRun === null, 'a board without filters reports no active filter')

const FILTER_RULE = {
  op: 'and',
  items: [
    { field: 'label', op: 'has_all', values: ['bug'] },
    { field: 'label', op: 'has_none', values: ['Highgo'] },
    { field: 'state', op: 'is', values: ['opened'] },
  ],
}
const savedFilter = await api('POST', { op: 'issueFilterSave', name: '未处理的 bug', rule: FILTER_RULE })
assert(savedFilter.status === 200, 'issueFilterSave stores a filter')
assert(savedFilter.body.data.filter.id.length > 0, 'the saved filter gets an id')
assert(savedFilter.body.data.filter.id === savedFilter.body.data.filter.id.toLowerCase(), 'the id is slug-shaped, so it survives a URL and a tool call')
assert(savedFilter.body.data.snapshot.issueFilters.length === 1, 'the snapshot lists the saved filter')

filterReads.length = 0
const ranFilter = await api('POST', { op: 'issueFilterRun', filterId: '未处理的 bug' })
assert(ranFilter.status === 200, 'issueFilterRun reads a filter by name')
assert(filterReads.length === 1, 'one conjunction on one target costs one read')
assert(filterReads[0].includes('labels=bug'), 'the read carries the required label')
assert(filterReads[0].includes('not[labels]=Highgo'), 'the read excludes the unwanted label')
assert(filterReads[0].includes('state=opened'), 'the read carries the state condition')
assert(ranFilter.body.data.snapshot.issues.length === 0, 'the fixture issue is excluded by its second label')
assert(ranFilter.body.data.snapshot.issueFilterRun?.name === '未处理的 bug', 'the snapshot names the active filter')
assert(ranFilter.body.data.snapshot.issueFilterRun?.digest.length > 0, 'the snapshot carries a rule digest')

const orFilter = await api('POST', {
  op: 'issueFilterSave',
  name: '任一标签',
  rule: { op: 'or', items: [
    { field: 'label', op: 'has_all', values: ['bug'] },
    { field: 'label', op: 'has_all', values: ['Highgo'] },
  ] },
})
assert(orFilter.status === 200, 'a disjunction saves')
assert(/^filter-[a-z0-9]+$/.test(orFilter.body.data.filter.id), 'a name a slug cannot express still yields a stable id')
filterReads.length = 0
const ranOr = await api('POST', { op: 'issueFilterRun', filterId: orFilter.body.data.filter.id })
assert(filterReads.length === 2, 'a two-branch disjunction costs two reads')
assert(ranOr.body.data.snapshot.issues.length === 1, 'the union dedupes one issue matched twice')

const anyFilter = await api('POST', {
  op: 'issueFilterSave',
  name: '任一标签之三',
  rule: { op: 'and', items: [{ field: 'label', op: 'has_any', values: ['a', 'b', 'c'] }] },
})
assert(anyFilter.status === 200, 'has_any saves')
filterReads.length = 0
await api('POST', { op: 'issueFilterRun', filterId: anyFilter.body.data.filter.id })
assert(filterReads.length === 3, 'has_any expands to one read per label')

const tooMany = await api('POST', {
  op: 'issueFilterSave',
  name: '太多分支',
  rule: { op: 'or', items: Array.from({ length: 7 }, (_, index) => (
    { field: 'label', op: 'has_all', values: [`l${index}`] }
  )) },
})
assert(tooMany.status === 400, 'a rule past the clause cap is refused')
assert(tooMany.body.error.message.includes('7'), 'the refusal names the actual clause count')

const shortSearch = await api('POST', {
  op: 'issueFilterSave',
  name: '短搜索',
  rule: { op: 'and', items: [{ field: 'search', op: 'contains', values: ['ab'] }] },
})
assert(shortSearch.status === 400, 'a search shorter than three characters is refused')
assert(shortSearch.body.error.message.includes('3'), 'the refusal names the minimum length')

const twoAssignees = await api('POST', {
  op: 'issueFilterSave',
  name: '两个人',
  rule: { op: 'and', items: [
    { field: 'assignee', op: 'is', values: ['alice'] },
    { field: 'assignee', op: 'is', values: ['bob'] },
  ] },
})
assert(twoAssignees.status === 400, 'two assignees on one and-branch are refused')

// Two different negated values on one and-branch cannot be expressed: GitLab
// keeps only the last repeated not[...] parameter, which would silently widen
// the result instead of failing.
const doubleExclusion = await api('POST', {
  op: 'issueFilterSave',
  name: '排除两个人',
  rule: { op: 'and', items: [
    { field: 'assignee', op: 'has_none', values: ['alice'] },
    { field: 'assignee', op: 'has_none', values: ['bob'] },
  ] },
})
assert(doubleExclusion.status === 400, 'two excluded assignees on one and-branch are refused')
assert(doubleExclusion.body.error.message.includes('or'), 'the refusal says to use a separate or branch')

// Two different labels excluded on one and-branch is fine: labels travel as
// one comma-separated list, which GitLab reads as "none of these".
const doubleExcludedLabels = await api('POST', {
  op: 'issueFilterSave',
  name: '排除两个标签',
  rule: { op: 'and', items: [
    { field: 'label', op: 'has_none', values: ['Highgo'] },
    { field: 'label', op: 'has_none', values: ['fixed'] },
  ] },
})
assert(doubleExcludedLabels.status === 200, 'excluded labels merge into one list')
filterReads.length = 0
await api('POST', { op: 'issueFilterRun', filterId: doubleExcludedLabels.body.data.filter.id })
assert(filterReads[0].includes('not[labels]=Highgo%2Cfixed'), 'excluded labels travel as one comma-separated value')

const contradictory = await api('POST', {
  op: 'issueFilterSave',
  name: '自相矛盾',
  rule: { op: 'and', items: [
    { field: 'label', op: 'has_all', values: ['bug'] },
    { field: 'label', op: 'has_none', values: ['bug'] },
  ] },
})
assert(contradictory.status === 400, 'a rule that can never match is refused')

const deepRule = (depth) => (depth === 0
  ? { field: 'label', op: 'has_all', values: ['bug'] }
  : { op: 'and', items: [deepRule(depth - 1)] })
const tooDeep = await api('POST', { op: 'issueFilterSave', name: '太深', rule: deepRule(5) })
assert(tooDeep.status === 400, 'a rule past the depth cap is refused')

const badField = await api('POST', {
  op: 'issueFilterSave',
  name: '未知字段',
  rule: { op: 'and', items: [{ field: 'color', op: 'is', values: ['red'] }] },
})
assert(badField.status === 400, 'an unknown field is refused')
assert(badField.body.error.message.includes('color'), 'the refusal names the field')

/* Filter deletion and the tool */

const deletedFilter = await api('POST', { op: 'issueFilterDelete', filterId: '未处理的 bug' })
assert(deletedFilter.status === 200, 'issueFilterDelete removes a filter')
assert(
  deletedFilter.body.data.snapshot.issueFilters.every(entry => entry.name !== '未处理的 bug'),
  'the snapshot no longer lists the deleted filter',
)

const missingFilter = await api('POST', { op: 'issueFilterRun', filterId: 'no-such-filter' })
assert(missingFilter.status === 400, 'running a filter that does not exist is refused')

// A project-scoped filter leaves records for the projects it read. Returning to
// the unfiltered list must stop reporting them, or the list would keep showing
// issues no unfiltered read put there.
const scopedFilter = await api('POST', {
  op: 'issueFilterSave',
  name: '单项目',
  projects: ['agent-builder/iea'],
  rule: { op: 'and', items: [{ field: 'label', op: 'has_all', values: ['bug'] }] },
})
assert(scopedFilter.status === 200, 'a single-project filter saves')
await api('POST', { op: 'issueFilterRun', filterId: scopedFilter.body.data.filter.id })
const ranScoped = await api('GET')
assert(ranScoped.body.data.issues.every(issue => issue.project === 'agent-builder/iea'),
  'a single-project filter reports only that project')
const backToAll = await api('POST', { op: 'sync' })
assert(backToAll.body.data.issueFilterRun === null, 'the unfiltered list is restored')
await api('POST', { op: 'issueFilterDelete', filterId: scopedFilter.body.data.filter.id })

// An unfiltered sync clears the active filter, so the cache and the reported
// filter never disagree about what the list is.
filterReads.length = 0
const afterPlainSync = await api('POST', { op: 'sync' })
assert(afterPlainSync.body.data.issueFilterRun === null, 'a plain sync clears the active filter')
assert(filterReads.length === 0, 'a plain sync does not read through a filter')

// A project-scoped filter reads only the projects it names, and the snapshot
// reports those rather than the row's whole target list.
const scoped = await api('POST', {
  op: 'issueFilterSave',
  name: '项目内',
  projects: ['agent-builder/iea'],
  rule: { op: 'and', items: [{ field: 'label', op: 'has_all', values: ['bug'] }] },
})
assert(scoped.status === 200, 'a filter may name its read projects')
const badProject = await api('POST', {
  op: 'issueFilterSave',
  name: '外部项目',
  projects: ['other/board'],
  rule: { op: 'and', items: [{ field: 'label', op: 'has_all', values: ['bug'] }] },
})
assert(badProject.status === 400, 'a filter naming a project the row cannot read is refused')

const listedFilters = await registeredTools.get('gitlab_issue_filters').execute({ action: 'list' })
assert(listedFilters.includes('任一标签'), 'the tool lists the saved filters')
assert(listedFilters.includes('AND'), 'the tool prints the rule tree')

const toolCreated = await registeredTools.get('gitlab_issue_filters').execute({
  action: 'create',
  name: '工具建的',
  rule: { op: 'and', items: [{ field: 'label', op: 'has_all', values: ['bug'] }] },
})
assert(toolCreated.includes('Created saved filter'), 'the tool creates a filter')

const toolRan = await registeredTools.get('gitlab_board_sync').execute({ filterId: '工具建的' })
assert(toolRan.includes('Filter "工具建的"'), 'the sync tool runs a saved filter')

// A tool that reads the cache must say a filter produced it, or a filtered list
// would be reported as the whole board.
const cacheRead = await registeredTools.get('gitlab_issues').execute({})
assert(cacheRead.includes('filtered by "工具建的"'), 'the cache report names the active filter')

const adhoc = await registeredTools.get('gitlab_board_sync').execute({
  rule: { op: 'and', items: [{ field: 'label', op: 'has_all', values: ['bug'] }] },
})
assert(adhoc.includes('Ad-hoc rule'), 'the sync tool reads an unsaved rule')
assert(
  (await api('GET')).body.data.issueFilters.every(entry => entry.name !== '临时规则'),
  'an unsaved rule is not stored as a filter',
)

const toolDeleted = await registeredTools.get('gitlab_issue_filters').execute({ action: 'delete', filter: '工具建的' })
assert(toolDeleted.includes('Deleted saved filter'), 'the tool deletes a filter')

/* Tools */

const syncResult = await registeredTools.get('gitlab_board_sync').execute({})
assert(typeof syncResult === 'string' && syncResult.includes('agent-builder/iea'), 'sync tool reports the project')

const listResult = await registeredTools.get('gitlab_issues').execute({ state: 'opened' })
assert(listResult.includes('#1397') || listResult.includes('#1396'), 'issues tool lists issues')
const filtered = await registeredTools.get('gitlab_issues').execute({ label: 'feature' })
assert(filtered.includes('#1321') && !filtered.includes('#1397'), 'issues tool filters by label')
const byProject = await registeredTools.get('gitlab_issues').execute({ project: 'agent-builder/iea' })
assert(byProject.includes('agent-builder/iea —'), 'issues tool groups its report by project')
const paged = await registeredTools.get('gitlab_issues').execute({ limit: 1 })
assert(paged.includes('showing 1 of'), 'issues tool reports how many matches it hid')
const missing = await registeredTools.get('gitlab_issues').execute({ search: 'no-such-title-xyz' })
assert(missing.includes('No issue matches'), 'issues tool answers an empty filter')

const issued = await registeredTools.get('gitlab_issue').execute({ iid: 1397 })
assert(issued.includes('display_name'), 'issue tool returns the description')
assert(issued.includes('caiweiwei'), 'issue tool returns the comments')

const prompted = await registeredTools.get('gitlab_issue_prompt').execute({ iid: 1397, extra: '补充' })
assert(prompted.includes('请在项目 iea 上处理下面这个 GitLab issue。'), 'prompt tool renders the project header')
assert(!prompted.includes('负责人'), 'prompt tool leaves the assignee out')
assert(prompted.includes('上下文 JSON'), 'prompt tool appends the context JSON')

const commentResult = await registeredTools.get('gitlab_issue_comment').execute({ iid: 1397, body: '工具评论' })
assert(commentResult.startsWith('Comment posted'), 'comment tool confirms the write')
assert(JSON.parse(calls.at(-1).input).body === '工具评论', 'comment tool sends the body')

const boardTasks = await registeredTools.get('board_tasks').execute({ status: 'all' })
assert(typeof boardTasks === 'string' && boardTasks.includes('改前端'), 'board_tasks lists the board tasks')

const createByTool = await registeredTools.get('board_task_manage').execute({
  action: 'create',
  title: '工具建任务',
})
assert(createByTool.startsWith('Created task'), 'board_task_manage creates a task')
const toolTaskId = /id (task-\d+)/.exec(createByTool)?.[1] ?? ''
assert(toolTaskId !== '', 'the create confirmation carries the task id')

const movedByTool = await registeredTools.get('board_task_manage').execute({
  action: 'status',
  taskId: toolTaskId,
  status: 'doing',
})
assert(movedByTool.includes('进行中'), 'board_task_manage moves a task through the workflow')

const promptByTool = await registeredTools.get('board_task_prompt').execute({ taskId: toolTaskId })
assert(promptByTool.includes('上下文 JSON'), 'board_task_prompt renders the task prompt')

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

/** Poll one run until it leaves the given statuses, or give up. */
async function waitForRun(runId, done, label) {
  for (let tick = 0; tick < 400; tick += 1) {
    const response = await api('POST', { op: 'actionRunGet', runId })
    if (response.status !== 200) throw new Error(`${label}: ${response.body?.error?.message ?? 'no answer'}`)
    if (done(response.body.data.run)) return response.body.data.run
    await new Promise(resolveWait => setTimeout(resolveWait, 10))
  }
  throw new Error(`ASSERT FAILED: ${label} never settled`)
}

{
  const state = (await api('GET')).body.data
  assert(Array.isArray(state.actions), 'the snapshot carries the actions')
  const ids = state.actions.map(action => action.id)
  assert(ids.includes('release') && ids.includes('triage'), 'both action kinds reach the snapshot')
  assert(!ids.includes('broken'), 'an action without steps is dropped instead of breaking the board')
  const release = state.actions.find(action => action.id === 'release')
  assert(release.kind === 'command', 'a command action reports its kind')
  assert(release.steps.length === 3, 'every command step is listed')
  assert(release.workspaceTitle === 'iea', 'the bound workspace resolves')
  assert(release.resolvedWorkspaceId === 'ws-iea', 'the resolved workspace id is exposed')
  const triage = state.actions.find(action => action.id === 'triage')
  assert(triage.kind === 'session', 'a session action reports its kind')
  assert(triage.prompt === 'Fix assigned bugs.', 'a session action exposes its prompt')
  assert(triage.workspaceError !== null, 'a session action without a workspace reports why')
}

/* A command action runs its steps, stops at a confirmation, then continues. */

{
  const started = await api('POST', { op: 'actionRun', actionId: 'release' })
  assert(started.status === 200, 'a command action starts')
  const runId = started.body.data.run.id
  assert(started.body.data.run.status === 'running', 'a fresh run is running')

  const waiting = await waitForRun(runId, run => run.status === 'waiting', 'the confirmation gate')
  assert(waiting.steps[0].status === 'succeeded', 'the first step finished before the gate')
  assert(waiting.steps[1].status === 'waiting', 'the confirmation step waits for a click')
  assert(waiting.steps[2].status === 'pending', 'the step after the gate has not started')
  assert(waiting.steps[0].log.includes('building'), 'the step log carries the command output')
  const spawned = calls.filter(call => call.command === 'action').at(-1)
  assert(spawned.cwd === '/work/iea', 'a step runs in the action workspace')
  assert(spawned.env.ACTION_RUN_ID === runId, 'the run id reaches the shell')
  assert(spawned.env.ACTION_WORKSPACE === '/work/iea', 'the workspace path reaches the shell')
  assert(spawned.env.ACTION_STEP_NAME === 'Build', 'the step name reaches the shell')

  const duplicate = await api('POST', { op: 'actionRun', actionId: 'release' })
  assert(duplicate.status === 400, 'a second run of the same action is refused')
  assert(String(duplicate.body.error.message).includes('already running'), 'the refusal names the reason')

  const continued = await api('POST', { op: 'actionRunContinue', runId })
  assert(continued.status === 200, 'the gate can be released')
  const settled = await waitForRun(runId, run => run.status !== 'running' && run.status !== 'waiting', 'the run')
  assert(settled.status === 'succeeded', 'the run succeeds once every step passes')
  assert(settled.steps[2].status === 'succeeded', 'the step after the gate ran')
  assert(typeof settled.endedAt === 'number', 'a settled run records its end')

  const history = await api('POST', { op: 'actionRuns', actionId: 'release' })
  assert(history.body.data.runs.length === 1, 'the run is kept in the action history')
  assert(history.body.data.runs[0].id === runId, 'the history lists the newest run first')
}

/* A failing step stops the run and skips what follows. */

{
  const started = await api('POST', { op: 'actionRun', actionId: 'failing' })
  const runId = started.body.data.run.id
  const settled = await waitForRun(runId, run => run.status === 'failed' || run.status === 'succeeded', 'the failing run')
  assert(settled.status === 'failed', 'a non-zero exit fails the run')
  assert(settled.steps[0].status === 'failed', 'the failing step is the one reported')
  assert(settled.steps[0].exitCode === 1, 'a failed step keeps its exit code')
  assert(typeof settled.error === 'string' && settled.error !== '', 'the run explains what failed')
}

/* Cancelling a running step stops it and records the intent. */

{
  const started = await api('POST', { op: 'actionRun', actionId: 'slow' })
  const runId = started.body.data.run.id
  const cancelled = await api('POST', { op: 'actionRunCancel', runId })
  assert(cancelled.status === 200, 'a running action can be cancelled')
  assert(cancelled.body.data.run.status === 'cancelled', 'cancelling settles the run immediately')
  assert(cancelled.body.data.run.steps[0].status === 'cancelled', 'the running step reports cancelled')
  const again = await api('POST', { op: 'actionRunCancel', runId })
  assert(again.status === 400, 'a settled run cannot be cancelled again')
}

/* A session action cannot be started as a run. */

{
  const refused = await api('POST', { op: 'actionRun', actionId: 'triage' })
  assert(refused.status === 400, 'a session action is not executed by the runner')
  assert(String(refused.body.error.message).includes('session action'), 'the refusal explains the kind')
}

/* The assistant reads and writes the same definitions the page shows. */

{
  const listed = await registeredTools.get('board_actions').execute({})
  assert(listed.includes('release'), 'board_actions lists the defined actions')
  assert(listed.includes('echo building'), 'board_actions shows each step script')
  assert(listed.includes('ws-iea'), 'board_actions lists the bindable workspaces')
  assert(listed.includes('default workspace'), 'board_actions names the default workspace fallback')

  const sparse = await registeredTools.get('board_actions').execute({ includeCommands: false })
  assert(!sparse.includes('echo building'), 'includeCommands false drops the scripts')

  const dry = await registeredTools.get('board_action_manage').execute({
    action: 'create',
    name: 'Smoke dry run',
    kind: 'command',
    workspace: 'other',
    steps: [{ name: 'One', run: 'echo one' }],
    dryRun: true,
  })
  assert(dry.includes('Nothing was saved'), 'dryRun validates without writing')
  const unchanged = (await api('POST', { op: 'state' })).body.data.actions
  assert(!unchanged.some(action => action.name === 'Smoke dry run'), 'dryRun wrote nothing')

  const created = await registeredTools.get('board_action_manage').execute({
    action: 'create',
    name: 'Smoke action',
    kind: 'command',
    workspace: 'other',
    steps: [{ name: 'One', run: 'echo one' }],
  })
  assert(created.includes('Created'), 'board_action_manage creates an action')
  const after = (await api('POST', { op: 'state' })).body.data.actions
  const stored = after.find(action => action.name === 'Smoke action')
  assert(stored !== undefined, 'the created action is in the snapshot')
  assert(stored.id === 'smoke-action', 'the id is derived from the name')
  assert(stored.workspaceTitle === 'other', 'the workspace selector resolved to an id')
  assert(entryConfig.actions.some(action => action.name === 'Smoke action'), 'the definition reached the profile config')

  const asSession = await registeredTools.get('board_action_manage').execute({
    action: 'create',
    name: 'Smoke session',
    kind: 'session',
    prompt: 'Do the thing.',
  })
  assert(asSession.includes('Created'), 'a session action can be created by the assistant')

  let rejected = null
  try {
    await registeredTools.get('board_action_manage').execute({
      action: 'create',
      name: 'Bad steps',
      kind: 'command',
      steps: [{ name: 'Empty' }],
    })
  } catch (error) {
    rejected = error
  }
  assert(rejected !== null && rejected.message.includes('step 1'), 'a broken step reports its position')

  let duplicate = null
  try {
    await registeredTools.get('board_action_manage').execute({ action: 'create', name: 'Smoke action', steps: [{ run: 'true' }] })
  } catch (error) {
    duplicate = error
  }
  assert(duplicate !== null && duplicate.message.includes('already exists'), 'a duplicate name is refused')

  // A definition that mixes the two kinds is rejected rather than half-applied.
  let mixed = null
  try {
    await registeredTools.get('board_action_manage').execute({
      action: 'create',
      name: 'Mixed kinds',
      kind: 'session',
      prompt: 'p',
      steps: [{ name: 'X', run: 'true' }],
    })
  } catch (error) {
    mixed = error
  }
  assert(mixed !== null && mixed.message.includes('session action'), 'a session action refuses steps')
  let mixed2 = null
  try {
    await registeredTools.get('board_action_manage').execute({
      action: 'create',
      name: 'Mixed kinds 2',
      kind: 'command',
      agentPreset: 'cordis',
      steps: [{ name: 'X', run: 'true' }],
    })
  } catch (error) {
    mixed2 = error
  }
  assert(mixed2 !== null && mixed2.message.includes('command action'), 'a command action refuses a preset')

  const removed = await registeredTools.get('board_action_manage').execute({ action: 'delete', actionId: 'smoke-action' })
  assert(removed.includes('Deleted'), 'board_action_manage deletes an action')
  const final = (await api('POST', { op: 'state' })).body.data.actions
  assert(!final.some(action => action.id === 'smoke-action'), 'the deleted action left the snapshot')
}

/* The board prepares its own default workspace, creating the directory first. */

{
  const wsRoutes = new Map()
  const registered = []
  const commands = []
  const wsServices = {
    tools: { register: () => () => {} },
    subprocess: {
      spawn(spec) {
        commands.push(spec.argv)
        return {
          collected: {
            stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
            stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) },
          },
          done: Promise.resolve({ exitCode: 0, signal: null }),
          terminate() {},
          waitForExit: () => Promise.resolve(true),
        }
      },
    },
    webServer: { register(route) { wsRoutes.set(route.path, route); return () => {} } },
    configEditor: { async edit() {} },
    workspaceRegistry: {
      list: () => registered,
      async create(path) {
        const workspace = { id: `ws-${registered.length}`, path }
        registered.push(workspace)
        return workspace
      },
    },
  }
  const wsCtx = {
    effect(callback) { const d = callback(); return () => { if (typeof d === 'function') d() } },
    on() { return () => {} },
    get(name) { return wsServices[name] },
    inject(names, callback) {
      if (!names.every(name => wsServices[name] !== undefined)) return
      const child = { effect(fn) { const d = fn(); return () => { if (typeof d === 'function') d() } }, get: (name) => wsServices[name] }
      for (const name of names) child[name] = wsServices[name]
      callback(child)
    },
    logger: { warn() {} },
    fiber: { entry: {} },
  }
  host.apply(wsCtx, { scope: 'all', defaultWorkspacePath: '~/.tasks', projects: [] })
  await new Promise(resolveWait => setTimeout(resolveWait, 60))

  assert(commands.length > 0, 'the default workspace creates its directory')
  const argv = commands[0]
  assert(argv.includes('-p'), 'the directory is created with parents')
  const target = argv[argv.length - 1]
  assert(target.includes('.tasks'), 'the configured path is the target')
  assert(target.startsWith('/'), 'the tilde is expanded to an absolute path')
  assert(!target.includes('~'), 'no unexpanded tilde reaches the shell')
  assert(registered.length === 1, 'the created directory is registered as one workspace')

  const route = wsRoutes.get('/task-board/api')
  const listeners = {}
  const response = { statusCode: 0, body: '', writableEnded: false, destroyed: false, writeHead(code) { response.statusCode = code }, end(payload) { response.body = payload ?? ''; response.writableEnded = true } }
  const request = { method: 'GET', headers: { host: '127.0.0.1:3080' }, on(event, listener) { listeners[event] = listener; return request }, destroy() {} }
  void route.handler(request, response)
  listeners.end?.()
  while (!response.writableEnded) await new Promise(resolveWait => setTimeout(resolveWait, 1))
  const state = JSON.parse(response.body).data
  assert(state.defaultWorkspacePath.endsWith('/.tasks'), 'the snapshot reports the default workspace path')
  assert(typeof state.defaultWorkspaceId === 'string', 'the snapshot reports the registered workspace')
  assert(state.defaultWorkspaceError === null, 'a successful bootstrap reports no error')
}

/* An `all`-scope board reads the global endpoint, so its filter queries must
   state a scope: GitLab otherwise answers `created_by_me` and drops every issue
   the user was assigned but did not write. */
{
  const globalRoutes = new Map()
  const globalServices = {
    tools: { register: () => () => {} },
    subprocess: fakeSubprocess,
    webServer: { register(route) { globalRoutes.set(route.path, route); return () => {} } },
    configEditor: fakeEditor,
    workspaceRegistry: fakeWorkspaces,
  }
  const globalCtx = {
    effect(callback) { const d = callback(); return () => { if (typeof d === 'function') d() } },
    on() { return () => {} },
    get(name) { return globalServices[name] },
    inject(names, callback) {
      if (!names.every(name => globalServices[name] !== undefined)) return
      const child = { effect(fn) { const d = fn(); return () => { if (typeof d === 'function') d() } }, get: (name) => globalServices[name] }
      for (const name of names) child[name] = globalServices[name]
      callback(child)
    },
    logger: { warn() {} },
    fiber: { entry: {} },
  }
  host.apply(globalCtx, { ...settings, scope: 'all', assignee: '', projects: [] })

  /** Run one request against this instance's route. */
  const callGlobal = async (method, body) => {
    const route = globalRoutes.get('/task-board/api')
    const listeners = {}
    const response = { statusCode: 0, body: '', writableEnded: false, destroyed: false, writeHead(code) { response.statusCode = code }, end(payload) { response.body = payload ?? ''; response.writableEnded = true } }
    const request = { method, headers: { host: '127.0.0.1:3080', 'content-type': 'application/json', origin: 'http://127.0.0.1:3080' }, on(event, listener) { listeners[event] = listener; return request }, destroy() {} }
    void route.handler(request, response)
    if (body !== undefined) listeners.data?.(Buffer.from(JSON.stringify(body)))
    listeners.end?.()
    for (let tick = 0; tick < 20_000 && !response.writableEnded; tick += 1) {
      await new Promise(resolveWait => setTimeout(resolveWait, 1))
    }
    return { status: response.statusCode, body: JSON.parse(response.body) }
  }

  /** One global read of a rule, plus the path it asked glab for. */
  const runRule = async (name, rule) => {
    filterReads.length = 0
    const saved = await callGlobal('POST', { op: 'issueFilterSave', name, rule })
    assert(saved.status === 200, `the global board saves "${name}"`)
    const ran = await callGlobal('POST', { op: 'issueFilterRun', filterId: saved.body.data.filter.id })
    assert(ran.status === 200, `the global board runs "${name}"`)
    const path = filterReads[0] ?? ''
    return {
      path,
      query: new URLSearchParams(path.slice(path.indexOf('?') + 1)),
      issues: ran.body.data.snapshot.issues,
    }
  }

  const globalMine = await runRule('全局指派', {
    op: 'and',
    items: [{ field: 'assignee', op: 'is', values: ['lishuyuan'] }],
  })
  // A global read names its scope up front; the filter's own condition decides
  // which one. Without it GitLab silently answers `created_by_me`.
  assert(globalMine.path.startsWith('/issues?'), 'a global filter reads the global endpoint')
  assert(globalMine.query.get('scope') === 'all', 'a global filter with a named assignee states scope=all')
  assert(globalMine.query.get('assignee_username') === 'lishuyuan',
    'the named assignee travels as assignee_username')
  assert(globalMine.path.split('scope=').length === 2, 'a global filter carries exactly one scope parameter')
  assert(globalMine.issues.length === 1 && globalMine.issues[0]?.project === 'agent-builder/iea',
    'the global read matches the assigned issue by its own condition')

  const globalNone = await runRule('全局排除指派', {
    op: 'and',
    items: [{ field: 'assignee', op: 'has_none', values: ['lishuyuan'] }],
  })
  assert(globalNone.query.get('scope') === 'all' && globalNone.query.get('not[assignee_username]') === 'lishuyuan',
    'a global exclusion also reads the whole instance')
  // Both fixture issues were written by the same user, so a `created_by_me`
  // fallback would have left nothing here; only `scope=all` keeps the other
  // project's unassigned issue in reach.
  assert(globalNone.issues.length === 1 && globalNone.issues[0]?.project === 'agent-cube/ai-knowledge-web',
    'the exclusion still sees an issue its author did not confine to one project')

  // "assigned to me" is the one condition that narrows the global scope; the
  // board's own "only mine" toggle must not fight it.
  const globalMe = await runRule('全局我', {
    op: 'and',
    items: [{ field: 'assignee', op: 'is', values: ['me'] }],
  })
  assert(globalMe.query.get('scope') === 'assigned_to_me',
    'a global "assigned to me" asks for that scope')
  assert(globalMe.query.get('assignee_username') === null,
    'the global endpoint takes the scope, not a resolved username')

  const afterGlobalFilters = await callGlobal('POST', { op: 'sync' })
  assert(afterGlobalFilters.body.data.issueFilterRun === null, 'a plain global sync clears the filter marker')

  // The board's "only mine" toggle and a filter's own assignee condition can
  // disagree. The filter decides, and the query states one scope rather than
  // letting GitLab pick between two.
  const mineRoutes = new Map()
  const mineServices = {
    ...globalServices,
    webServer: { register(route) { mineRoutes.set(route.path, route); return () => {} } },
  }
  const mineCtx = {
    ...globalCtx,
    get(name) { return mineServices[name] },
    inject(names, callback) {
      if (!names.every(name => mineServices[name] !== undefined)) return
      const child = { effect(fn) { const d = fn(); return () => { if (typeof d === 'function') d() } }, get: (name) => mineServices[name] }
      for (const name of names) child[name] = mineServices[name]
      callback(child)
    },
  }
  host.apply(mineCtx, {
    ...settings,
    scope: 'all',
    assignee: 'me',
    projects: [],
    issueFilters: [{
      id: 'named-assignee',
      name: '具名指派',
      projects: [],
      rule: { op: 'and', items: [{ field: 'assignee', op: 'is', values: ['lishuyuan'] }] },
    }],
  })
  const mineRoute = mineRoutes.get('/task-board/api')
  const mineListeners = {}
  const mineResponse = { statusCode: 0, body: '', writableEnded: false, destroyed: false, writeHead(code) { mineResponse.statusCode = code }, end(payload) { mineResponse.body = payload ?? ''; mineResponse.writableEnded = true } }
  const mineRequest = { method: 'POST', headers: { host: '127.0.0.1:3080', 'content-type': 'application/json', origin: 'http://127.0.0.1:3080' }, on(event, listener) { mineListeners[event] = listener; return mineRequest }, destroy() {} }
  filterReads.length = 0
  void mineRoute.handler(mineRequest, mineResponse)
  mineListeners.data?.(Buffer.from(JSON.stringify({ op: 'issueFilterRun', filterId: 'named-assignee' })))
  mineListeners.end?.()
  for (let tick = 0; tick < 20_000 && !mineResponse.writableEnded; tick += 1) {
    await new Promise(resolveWait => setTimeout(resolveWait, 1))
  }
  const minePath = filterReads[0] ?? ''
  const mineQuery = new URLSearchParams(minePath.slice(minePath.indexOf('?') + 1))
  assert(mineQuery.get('scope') === 'all',
    'a named assignee outranks the board "only mine" toggle')
  assert(minePath.split('scope=').length === 2,
    'the two scope sources never produce a duplicate parameter')
}

/* ------------------------------------------------------------------ */
/* Client half                                                         */
/* ------------------------------------------------------------------ */

const registeredSlots = []
const translations = new Map()
let loaderRegistration
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  __ModuleLoader__: {
    load(registration) { loaderRegistration = registration },
  },
}

/** The browser-local preference store the page reads and writes. */
const localStorageStore = new Map()
globalThis.localStorage = {
  getItem: key => (localStorageStore.has(key) ? localStorageStore.get(key) : null),
  setItem: (key, value) => { localStorageStore.set(key, String(value)) },
  removeItem: key => { localStorageStore.delete(key) },
  clear: () => { localStorageStore.clear() },
}

/** Minimal React stand-in: hooks keep their state in registration order. */
function createFakeReact() {
  const state = []
  let cursor = 0
  const effects = []
  const cleanups = []
  let effectCursor = 0
  return {
    reset() { cursor = 0; effectCursor = 0 },
    /**
     * Simulate a fresh page load: hooks state, effect queue, and cursors all
     * start empty, so a value can only survive through browser storage.
     */
    mount() {
      state.length = 0
      effects.length = 0
      cursor = 0
      effectCursor = 0
    },
    flushEffects() {
      for (const effect of effects) {
        const cleanup = effect()
        if (typeof cleanup === 'function') cleanups.push(cleanup)
      }
      effects.length = 0
    },
    unmount() {
      for (const cleanup of cleanups.splice(0).reverse()) cleanup()
    },
    get state() { return state },
    createElement(type, props, ...children) {
      // React flattens nested arrays and drops nil children before it hands a
      // component its props, so an icon beside a localized label arrives as
      // separate children. Mirror that here, or assertions on `children`
      // would only ever see the arrays a JSX expression produced.
      const flat = children.flat(Infinity)
        .filter(child => child !== null && child !== undefined && typeof child !== 'boolean')
      return { type, props: props ?? {}, children: flat }
    },
    useState(initial) {
      const index = cursor++
      if (state[index] === undefined) state[index] = typeof initial === 'function' ? initial() : initial
      return [state[index], (next) => { state[index] = typeof next === 'function' ? next(state[index]) : next }]
    },
    useMemo(factory) { cursor++; return factory() },
    useCallback(factory) { cursor++; return factory },
    useRef(initial) { const index = cursor++; if (state[index] === undefined) state[index] = { current: initial }; return state[index] },
    useEffect(effect) { effectCursor++; effects.push(effect) },
    useLayoutEffect(effect) { effectCursor++; effects.push(effect) },
  }
}

const fakeReact = createFakeReact()
/** The snapshot the stubbed Host returns for `GET state`. */
let fetchedSnapshot = null
/** Every request the rendered page made, in order. */
const requestLog = []
/** The detail payload the page would receive for one issue. */
function detailPayload(project, iid) {
  const issue = (fetchedSnapshot?.issues ?? []).find(entry => entry.project === project && entry.iid === iid)
  return {
    issue: { ...(issue ?? {}), description: '正文' },
    descriptionTruncated: false,
    notes: [],
    notesTruncated: false,
    fetchedAt: Date.now(),
  }
}
/** The run the polled action endpoints answer with. */
let fetchRun = null
/** The next checklist item id the stubbed Host hands out. */
let stubItemSeq = 3
/** Read the polled run, or a settled stand-in before one was started. */
function fetchLogRun() {
  return fetchRun ?? {
    id: 'run-0',
    actionId: 'release',
    actionName: '发布 iea 到 172',
    status: 'succeeded',
    startedAt: Date.now(),
    endedAt: Date.now(),
    workspacePath: '/work/iea',
    steps: [],
    error: null,
  }
}
globalThis.fetch = async (_url, init) => {
  const isRead = init === undefined || init.method === 'GET'
  const op = isRead ? 'state' : JSON.parse(init.body).op
  const payloadBody = isRead ? undefined : JSON.parse(init.body)
  requestLog.push({ op, payload: payloadBody })
  if (op === 'taskStatus') {
    if (payloadBody.status === 0) {
      return { status: 500, async json() { return { ok: false, error: { message: '状态保存失败' } } } }
    }
    const task = fetchedSnapshot.tasks.find(task => task.id === payloadBody.taskId)
    const moved = { ...task, status: payloadBody.status }
    fetchedSnapshot = {
      ...fetchedSnapshot,
      tasks: fetchedSnapshot.tasks.map(task => task.id === moved.id ? moved : task),
    }
    return { status: 200, async json() { return { ok: true, data: { task: moved, snapshot: fetchedSnapshot } } } }
  }
  if (op === 'taskCreate') {
    const issue = payloadBody.createIssue === true
      ? { project: payloadBody.issueProject, iid: 2100, title: payloadBody.title, state: 'opened' }
      : undefined
    const task = {
      id: 'task-new',
      listId: 'list-work',
      listName: 'AI 清单',
      title: issue === undefined ? payloadBody.title : `iea#${issue.iid} ${payloadBody.title}`,
      description: payloadBody.description,
      link: issue === undefined ? null : { project: issue.project, iid: issue.iid, url: `https://git.inspursail.com/${issue.project}/-/issues/${issue.iid}` },
      status: 0,
      priority: 0,
      dueAt: null,
      isAllDay: false,
      tags: [],
      items: [],
      itemCount: 0,
      itemDone: 0,
      completedAt: null,
      createdAt: '2026-11-24T03:00:00.000Z',
      updatedAt: '2026-11-24T03:00:00.000Z',
    }
    fetchedSnapshot = { ...fetchedSnapshot, tasks: [...fetchedSnapshot.tasks, task] }
    return { status: 200, async json() { return { ok: true, data: { task, issue, snapshot: fetchedSnapshot } } } }
  }
  if (op === 'taskItemCreate' || op === 'taskItemUpdate' || op === 'taskItemDelete') {
    const task = fetchedSnapshot.tasks.find(entry => entry.id === payloadBody.taskId)
    if (task === undefined) {
      return { status: 400, async json() { return { ok: false, error: { message: '任务不在看板上，刷新后重试。' } } } }
    }
    let items = task.items
    if (op === 'taskItemCreate') {
      const sortOrder = items.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 1024
      items = [...items, { id: `item-${stubItemSeq++}`, title: payloadBody.title.trim(), done: false, sortOrder }]
    } else if (op === 'taskItemUpdate') {
      items = items.map(item => item.id === payloadBody.itemId
        ? {
            ...item,
            ...(payloadBody.title === undefined ? {} : { title: payloadBody.title }),
            ...(payloadBody.done === undefined ? {} : { done: payloadBody.done }),
          }
        : item)
    } else {
      items = items.filter(item => item.id !== payloadBody.itemId)
    }
    const updated = { ...task, items, itemCount: items.length, itemDone: items.filter(item => item.done).length }
    fetchedSnapshot = {
      ...fetchedSnapshot,
      tasks: fetchedSnapshot.tasks.map(entry => entry.id === updated.id ? updated : entry),
    }
    return { status: 200, async json() { return { ok: true, data: { task: updated, snapshot: fetchedSnapshot } } } }
  }
  if (op === 'actionRuns') {
    return { status: 200, async json() { return { ok: true, data: { runs: [] } } } }
  }
  // Running a filter replaces the Host's issue cache; the stub keeps the same
  // rows and only records which filter the snapshot says produced them.
  if (op === 'issueFilterRun') {
    const filter = (fetchedSnapshot?.issueFilters ?? []).find(entry => entry.id === payloadBody.filterId
      || entry.name === payloadBody.filterId)
    if (filter === undefined) {
      return { status: 400, async json() { return { ok: false, error: { message: 'no such filter' } } } }
    }
    fetchedSnapshot = {
      ...fetchedSnapshot,
      issueFilterRun: { filterId: filter.id, name: filter.name, digest: 'digest', syncedAt: Date.now(), truncated: false },
    }
    return { status: 200, async json() { return { ok: true, data: { filter, run: fetchedSnapshot.issueFilterRun, snapshot: fetchedSnapshot } } } }
  }
  if (op === 'issueFilterDelete') {
    fetchedSnapshot = {
      ...fetchedSnapshot,
      issueFilters: (fetchedSnapshot?.issueFilters ?? []).filter(entry => entry.id !== payloadBody.filterId),
      issueFilterRun: null,
    }
    return { status: 200, async json() { return { ok: true, data: { snapshot: fetchedSnapshot } } } }
  }
  if (op === 'sync') {
    fetchedSnapshot = { ...fetchedSnapshot, syncedAt: Date.now(), issueFilterRun: null }
    return { status: 200, async json() { return { ok: true, data: fetchedSnapshot } } }
  }
  if (op === 'actionRun') {
    const action = (fetchedSnapshot?.actions ?? []).find(entry => entry.id === payloadBody.actionId)
    fetchRun = {
      id: 'run-1',
      actionId: action.id,
      actionName: action.name,
      status: 'running',
      startedAt: Date.now(),
      endedAt: null,
      workspacePath: action.workspacePath,
      steps: action.steps.map((step, index) => ({
        index,
        name: step.name,
        kind: step.kind,
        status: index === 0 ? 'running' : 'pending',
        startedAt: null,
        endedAt: null,
        exitCode: null,
        error: null,
        log: index === 0 ? 'building iea image\n' : '',
        logTruncated: false,
      })),
      error: null,
    }
    return { status: 200, async json() { return { ok: true, data: { run: fetchRun, snapshot: fetchedSnapshot } } } }
  }
  if (op === 'actionRunGet' || op === 'actionRunContinue' || op === 'actionRunCancel') {
    return { status: 200, async json() { return { ok: true, data: { run: fetchLogRun() } } } }
  }
  if (op === 'agentRunsRefresh') {
    const { agentRuns, agentRunsError, agentHistoryHasMore } = fetchedSnapshot
    return { status: 200, async json() { return { ok: true, data: { agentRuns, agentRunsError, agentHistoryHasMore } } } }
  }
  const data = op === 'state' || op === 'tasks' || op === 'agentHistoryMore'
    ? (fetchedSnapshot ?? { projects: [], issues: [], panelId: 'task-board', autoSyncOnOpen: false })
    : op === 'detail'
      ? detailPayload(payloadBody.project, payloadBody.iid)
      : op === 'meta'
        ? { labels: [], milestones: [], members: [], fetchedAt: Date.now() }
        : op === 'issueTasks'
          ? { tasks: (fetchedSnapshot?.tasks ?? []).filter(task => (
              task.link?.project === payloadBody.project && task.link.iid === payloadBody.iid
            )) }
          : op === 'taskPrompt'
            ? { prompt: '任务提示词', context: { task: 'task-1' } }
            : op === 'smartListTasks'
              ? { tasks: fetchedSnapshot?.tasks ?? [] }
              : op === 'smartListSave'
                ? { smartList: { id: 'smart-1', name: '工作整组', color: '#6C5CE7', sourceListIds: [], sourceGroupIds: ['group-work'], filters: { statuses: ['active'], priorities: [], tagIds: [], date: null }, taskCount: 0 }, snapshot: fetchedSnapshot }
                : op === 'smartListDelete' || op === 'smartLists'
                  ? { snapshot: fetchedSnapshot }
                  : { ok: true }
  return { status: 200, async json() { return { ok: true, data } } }
}
// Node exposes `navigator` as a getter on globalThis, so replace the clipboard
// on the existing object instead of assigning the global.
if (globalThis.navigator === undefined) {
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { async writeText() {} } }, configurable: true })
} else {
  Object.defineProperty(globalThis.navigator, 'clipboard', { value: { async writeText() {} }, configurable: true })
}

await import(pathToFileURL(resolve(root, 'lib', 'client.js')).href)
assert(loaderRegistration !== undefined, 'client registers with the module loader')
assert(loaderRegistration.id === '@local/task-board', 'client registration id is the package name')

/**
 * The JSX runtime's `jsx`/`jsxs` produce the same `{ type, props, children }`
 * records `React.createElement` does, so one stand-in serves both: a compiled
 * component calls the runtime while a hand-written one calls createElement.
 */
const fakeJsxRuntime = {
  jsx(type, props, key) {
    const { children, ...rest } = props ?? {}
    return fakeReact.createElement(type, key === undefined ? rest : { ...rest, key }, children)
  },
  jsxs(type, props, key) {
    return fakeJsxRuntime.jsx(type, props, key)
  },
  Fragment: Symbol.for('react.fragment'),
}

const clientExports = loaderRegistration.factory((specifier) => {
  if (specifier === 'react') return fakeReact
  if (specifier === 'react/jsx-runtime') return fakeJsxRuntime
  throw new Error(`unexpected require: ${specifier}`)
})
assert(Array.isArray(clientExports.inject), 'client declares its injected services')
assert(clientExports.inject.includes('slots'), 'client injects slots')
assert(clientExports.inject.includes('locale'), 'client injects locale')
assert(clientExports.inject.includes('layout'), 'client injects the layout service it navigates with')

const fakeLocale = {
  register(namespace, dictionaries) {
    assert(namespace === 'taskBoard', 'client registers the taskBoard namespace')
    for (const [locale, dict] of Object.entries(dictionaries)) {
      translations.set(locale, dict)
    }
    return () => {}
  },
  bind(namespace) {
    assert(namespace === 'taskBoard', 'client binds its namespace')
    const dict = translations.get('zh') ?? {}
    return key => dict[key] ?? key
  },
}

const fakeSlots = {
  inject(name, callback) {
    assert(typeof name === 'string', 'slot inject names a slot')
    const dispose = callback()
    registeredSlots.push(name)
    return typeof dispose === 'function' ? dispose : () => {}
  },
  register(specification, component) {
    assert(typeof component === 'function', `slot ${specification.name} registers a component`)
    specification.__component = component
    specification.__slots = registeredSlots
    return () => {}
  },
}

clientExports.apply({ effect: (callback) => { const d = callback(); return () => { if (typeof d === 'function') d() } }, locale: fakeLocale, slots: fakeSlots, get: () => undefined })

assert(registeredSlots.includes('main'), 'client registers a main panel')
assert(registeredSlots.includes('sidebar.panellist'), 'client registers a sidebar entry')

const zh = translations.get('zh')
const en = translations.get('en')
assert(zh !== undefined && en !== undefined, 'both dictionaries are registered')
const required = [
  'panel', 'refresh', 'generatePrompt', 'startSession', 'edit', 'commentSubmit', 'closeIssue',
  'syncFailed', 'listHeader', 'noMilestone', 'addAssignee', 'removeAssignee', 'sessionOpened',
  'workspace', 'workspaceAuto', 'milestoneClosed', 'milestoneUnlisted',
]
for (const key of required) {
  assert(typeof zh[key] === 'string' && zh[key] !== '', `zh dictionary has ${key}`)
  assert(typeof en[key] === 'string' && en[key] !== '', `en dictionary has ${key}`)
}
assert(Object.keys(zh).length === Object.keys(en).length, 'both dictionaries carry the same keys')
for (const [key, value] of Object.entries(zh)) {
  assert(/[^\x00-\x7F]/.test(value) || /^[\w .,:;!?()/—–-]+$/.test(value), `zh copy for ${key} is translated`)
}

/* Render one page state through the real component. */

let pageComponent
let iconComponent
let quickActionComponent

/** One snapshot the fake Session list answers with. */
const fakeSessionList = {
  phase: 'ready',
  ids: ['session-dsh-fixture', 'session-other'],
  byId: {
    'session-dsh-fixture': { displayTitle: 'DSH 会话' },
    'session-other': { displayTitle: '另一个会话' },
  },
}
/** The archived set the fake Workspace registry answers with. */
const fakeWorkspaceState = { archivedSessionIds: [] }
/** Every Session the page asked the Workspace controller to open. */
const openedSessions = []

const recordingSlots = {
  inject(name, callback) {
    callback()
    return () => {}
  },
  register(specification, component) {
    if (specification.name === 'main') pageComponent = component
    if (specification.name === 'sidebar.panellist') iconComponent = component
    if (specification.name === 'sidebar.session.action') quickActionComponent = component
    return () => {}
  },
}
const recordingServices = {
  sessions: { list: { getSnapshot: () => fakeSessionList } },
  workspaces: { list: { getSnapshot: () => fakeWorkspaceState } },
  uiWorkspace: { openSession: (sessionId) => { openedSessions.push(sessionId) } },
}
/** Every global panel the pinned board entry selected, in order. */
const selectedPanels = []
clientExports.apply({
  effect: (callback) => { const d = callback(); return () => {} },
  locale: fakeLocale,
  slots: recordingSlots,
  get: name => name === 'layout'
    ? { selectPanel: panelId => { selectedPanels.push(panelId) } }
    : recordingServices[name],
})
assert(typeof pageComponent === 'function', 'the main panel exposes a component')
assert(typeof iconComponent === 'function', 'the sidebar entry exposes an icon component')
assert(typeof quickActionComponent === 'function', 'the pinned board entry exposes a component')

// The pinned entry keeps the wrapped New-session row and adds one board control
// that opens the board, then returns to the conversation on a second press.
{
  const row = 'new-session-row'
  const walkQuick = (node, collect = []) => {
    if (Array.isArray(node)) { for (const item of node) walkQuick(item, collect); return collect }
    if (!node || typeof node !== 'object') return collect
    if (typeof node.type === 'function') return walkQuick(node.type(node.props ?? {}), collect)
    collect.push(node)
    for (const child of node.children ?? []) walkQuick(child, collect)
    return collect
  }
  const renderQuick = activePanelId => {
    fakeReact.reset()
    const tree = quickActionComponent({
      wide: true,
      children: row,
      usePanelInfo: selector => selector({ activePanelId }),
      t: key => zh[key] ?? key,
    })
    return walkQuick(tree)
  }
  const closed = renderQuick(null)
  const closedFlat = JSON.stringify(closed, (key, value) => typeof value === 'function' ? '[fn]' : value)
  const closedButton = closed.find(node => node.type === 'button')
  assert(closedFlat.includes(`"${row}"`), 'the pinned entry keeps the New-session row content')
  assert(closedButton?.props['aria-current'] === undefined, 'the pinned entry marks no current page while the board is closed')
  assert(closedButton?.props['aria-label'] === zh.panel, 'the pinned entry names the board while it is closed')
  assert(closedFlat.includes('.tb-quick'), 'the pinned entry ships its own stylesheet')
  closedButton.props.onClick()
  assert(selectedPanels.at(-1) === 'task-board', 'the pinned entry opens the board')

  const opened = renderQuick('task-board')
  const openedButton = opened.find(node => node.type === 'button')
  assert(openedButton?.props['aria-current'] === 'page', 'the pinned entry marks the open board as the current page')
  assert(openedButton?.props['aria-label'] === zh.boardQuickBack, 'the pinned entry offers the way back while the board is open')
  openedButton.props.onClick()
  assert(selectedPanels.at(-1) === null, 'the pinned entry returns to the conversation from the board')
}

const pageProps = { t: key => zh[key] ?? key, useWorkspaces: (selector) => selector({ items: [] }) }
const firstTree = pageComponent(pageProps)
assert(firstTree !== null && typeof firstTree === 'object', 'the page renders a tree')
assert(firstTree.props.className === 'tb-page', 'the page root carries the layout class')
const firstFlat = JSON.stringify(firstTree, (key, value) => {
  if (typeof value === 'function') return value.name || '[fn]'
  return value
})
assert(firstFlat.includes('tb-page'), 'the rendered page uses the plugin CSS prefix')
assert(firstFlat.includes(zh.loading), 'the first render shows the loading state')

// Drive the mount effect with a populated snapshot, then render again.
fetchedSnapshot = {
  panelId: 'task-board',
  apiPath: '/task-board/api',
  gitlabHost: 'git.inspursail.com',
  scope: 'all',
  autoSyncOnOpen: false,
  defaultState: 'opened',
  template: '',
  generatedAt: Date.now(),
  syncedAt: Date.now(),
  syncing: false,
  error: null,
  truncated: false,
  projects: [
    { path: 'agent-builder/iea', branch: 'branch-3.7.0', workspaceId: '' },
    { path: 'agent-cube/ai-knowledge-web', branch: '', workspaceId: '' },
  ],
  issueProjects: ['agent-builder/iea'],
  tasks: [
    {
      id: 'task-1',
      listId: 'list-work',
      listName: 'AI 清单',
      title: 'iea#1397 租户支持显示名',
      description: '正文',
      link: {
        project: 'agent-builder/iea',
        iid: 1397,
        url: 'https://git.inspursail.com/agent-builder/iea/-/issues/1397',
      },
      status: 1,
      priority: 3,
      dueAt: null,
      isAllDay: false,
      tags: [],
      items: [
        { id: 'item-1', title: '补显示名字段', done: true, sortOrder: 1024 },
        { id: 'item-2', title: '补导出接口', done: false, sortOrder: 2048 },
      ],
      itemCount: 2,
      itemDone: 1,
      completedAt: null,
      createdAt: '2026-11-23T03:00:00.000Z',
      updatedAt: '2026-11-23T04:00:00.000Z',
    },
  ],
  lists: [
    { id: 'list-work', name: 'AI 清单', color: '#4F8A68', systemType: '', groupId: 'group-work', taskCount: 1 },
    { id: 'list-inbox', name: '收集箱', color: '#6C5CE7', systemType: 'inbox', groupId: null, taskCount: 0 },
  ],
  tags: [],
  smartLists: [
    {
      id: 'smart-1',
      name: '工作整组',
      color: '#6C5CE7',
      sourceListIds: [],
      sourceGroupIds: ['group-work'],
      filters: { statuses: ['active'], priorities: [], tagIds: [], date: null },
      taskCount: 2,
    },
  ],
  groups: [{ id: 'group-work', name: '工作' }],
  taskSyncedAt: Date.now(),
  taskTruncated: false,
  todoStatus: 'ok',
  todoError: null,
  todoSettings: { list: '', priority: 'none', titlePrefix: true },
  issueFilters: [
    {
      id: 'my-bugs',
      name: '我负责的 bug',
      projects: [],
      rule: {
        op: 'and',
        items: [
          { field: 'label', op: 'has_all', values: ['bug'] },
          { field: 'state', op: 'is', values: ['opened'] },
        ],
      },
    },
  ],
  issueFilterRun: null,
  actions: [
    {
      id: 'release',
      name: '发布 iea 到 172',
      description: '构建镜像并滚动更新',
      kind: 'command',
      workspaceId: 'ws-iea',
      resolvedWorkspaceId: 'ws-iea',
      workspacePath: '/work/iea',
      workspaceTitle: 'iea',
      workspaceError: null,
      steps: [{ name: '构建镜像', kind: 'run' }, { name: '确认发布', kind: 'confirm' }],
      prompt: '',
      agentPreset: '',
      cwd: '',
      lastRun: null,
      activeRunId: null,
    },
    {
      id: 'triage',
      name: '处理待审 bug',
      description: '',
      kind: 'session',
      workspaceId: '',
      resolvedWorkspaceId: 'ws-iea',
      workspacePath: '/work/iea',
      workspaceTitle: 'iea',
      workspaceError: null,
      steps: [],
      prompt: '按顺序处理指派给我的 bug。',
      agentPreset: 'cordis',
      cwd: '',
      lastRun: null,
      activeRunId: null,
    },
  ],
  agentRuns: initial.body.data.agentRuns,
  agentRunsError: null,
  agentHistoryHasMore: true,
  issues: [
    {
      project: 'agent-builder/iea',
      iid: 1397,
      title: '租户支持显示名',
      state: 'opened',
      labels: ['bug'],
      milestone: '3.7.0',
      assignees: [{ username: 'lishuyuan', name: '李书缘' }],
      author: null,
      createdAt: '2026-11-23T03:12:33.855Z',
      updatedAt: '2026-11-23T03:13:21.627Z',
      webUrl: 'https://git.inspursail.com/agent-builder/iea/-/issues/1397',
      userNotesCount: 0,
      weight: null,
      dueDate: null,
      confidential: false,
    },
    {
      project: 'agent-cube/ai-knowledge-web',
      iid: 1397,
      title: '知识库检索命中率偏低',
      state: 'opened',
      labels: [],
      milestone: null,
      assignees: [],
      author: null,
      createdAt: '2026-11-22T03:00:00.000Z',
      updatedAt: '2026-11-22T04:00:00.000Z',
      webUrl: 'https://git.inspursail.com/agent-cube/ai-knowledge-web/-/issues/1397',
      userNotesCount: 0,
      weight: null,
      dueDate: null,
      confidential: false,
    },
  ],
}
fakeReact.flushEffects()
await new Promise(resolveWait => setTimeout(resolveWait, 20))
fakeReact.reset()
const loadedTree = pageComponent(pageProps)
const loadedFlat = JSON.stringify(loadedTree, (key, value) => {
  if (typeof value === 'function') return value.name || '[fn]'
  return value
})
assert(loadedFlat.includes(zh.panel), 'the loaded page carries the panel title')
assert(loadedFlat.includes('租户支持显示名'), 'the loaded page lists the task title')
assert(loadedFlat.includes('tb'), 'the loaded page keeps the plugin CSS prefix')
assert(loadedFlat.includes(zh.taskColumnDoing), 'the task board renders the workflow columns')
assert(loadedFlat.includes('iea#1397'), 'a task card carries its source issue')

{
  const walk = (node, collect = []) => {
    if (Array.isArray(node)) { for (const item of node) walk(item, collect); return collect }
    if (!node || typeof node !== 'object') return collect
    if (typeof node.type === 'function') return walk(node.type(node.props ?? {}), collect)
    collect.push(node)
    for (const child of node.children ?? []) walk(child, collect)
    return collect
  }
  const renderBoard = () => {
    fakeReact.reset()
    return walk(pageComponent(pageProps))
  }
  const initialBoard = renderBoard()
  assert(!initialBoard.some(node => node.props?.['data-agent-status']),
    'ordinary tasks are separate from agent cards')
  const agentTab = initialBoard.find(node => node.props?.role === 'tab' && node.children?.includes(zh.tabAgents))
  agentTab.props.onClick()
  const agentBoard = renderBoard()
  const agentColumn = (tree, status) => tree.find(node => node.props?.['data-agent-status'] === status)
  for (const [status, title] of [
    ['running', 'Run in active'],
    ['waiting_user', 'Local Codex session title'],
    ['completed', 'Run in history'],
  ]) {
    assert(JSON.stringify(agentColumn(agentBoard, status)).includes(title), `agent card is in the ${status} column`)
  }
  const completeButtons = agentBoard.filter(node => node.type === 'button' && node.children?.includes(zh.agentComplete))
  assert(completeButtons.length === 1 && walk(agentColumn(agentBoard, 'waiting_user')).includes(completeButtons[0]),
    'only waiting cards offer Complete')
  assert(agentBoard.some(node => node.type === 'time' && node.props.dateTime === '2026-11-23T15:00:00.000Z'),
    'agent cards render the update timestamp')
  assert(agentBoard.some(node => node.props?.title === 'fixture-agent-workspace'), 'agent cards show the workspace')

  // A Codex card offers the deep link its source's thread id produces, as a
  // plain link so the browser hands it to the Codex app.
  const codexLinks = agentBoard.filter(node => node.type === 'a' && node.children?.includes(zh.agentOpenSession))
  assert(codexLinks.length === 1, 'only the Codex card offers a jump into Codex')
  assert(walk(agentColumn(agentBoard, 'waiting_user')).includes(codexLinks[0]), 'the Codex link sits on its card')
  assert(codexLinks[0].props.href === `codex://threads/${codexFixtureThread}`, 'the Codex link names the thread')
  assert(codexLinks[0].props.title === zh.agentOpenSessionHint && codexLinks[0].props.target === '_blank'
    && codexLinks[0].props.rel === 'noreferrer noopener',
    'the Codex link opens a separate tab, so a missing handler cannot replace the board')

  // A DSH card carries the jump to its local session; a card from another
  // source has nothing to jump to and offers no control.
  const openButtons = agentBoard.filter(node => node.type === 'button' && node.children?.includes(zh.agentOpenSession))
  assert(openButtons.length === 1, 'only the DSH card offers a jump to its session')
  assert(walk(agentColumn(agentBoard, 'running')).includes(openButtons[0]), 'the jump sits on the DSH card')
  assert(openButtons[0].props.title === zh.agentOpenSessionHint, 'the jump explains what it opens')
  openButtons[0].props.onClick()
  assert(openedSessions.join(',') === 'session-dsh-fixture', 'the jump opens the session the card reports')

  // A card whose session left the list explains itself instead of navigating.
  openedSessions.length = 0
  fakeSessionList.ids = ['session-other']
  renderBoard().find(node => node.type === 'button' && node.children?.includes(zh.agentOpenSession)).props.onClick()
  assert(openedSessions.length === 0, 'a stale card never navigates')
  assert(JSON.stringify(renderBoard()).includes(zh.agentSessionUnavailable), 'a stale card says why it cannot open')
  fakeSessionList.ids = ['session-dsh-fixture', 'session-other']

  // An archived session is refused for the same reason, with its own message.
  fakeWorkspaceState.archivedSessionIds = ['session-dsh-fixture']
  renderBoard().find(node => node.type === 'button' && node.children?.includes(zh.agentOpenSession)).props.onClick()
  assert(openedSessions.length === 0, 'an archived card never navigates')
  assert(JSON.stringify(renderBoard()).includes(zh.agentSessionArchived), 'an archived card explains the archive')
  fakeWorkspaceState.archivedSessionIds = []

  // A list the Host has not answered yet reports the wait, not a dead card.
  fakeSessionList.phase = 'pending'
  renderBoard().find(node => node.type === 'button' && node.children?.includes(zh.agentOpenSession)).props.onClick()
  assert(openedSessions.length === 0 && JSON.stringify(renderBoard()).includes(zh.agentSessionLoading),
    'a pending session list is reported as loading')
  fakeSessionList.phase = 'ready'
  renderBoard()

  const previousRuns = fetchedSnapshot.agentRuns
  const loadMore = walk(agentColumn(agentBoard, 'completed')).find(node => node.type === 'button' && node.children?.includes(zh.agentLoadMore))
  assert(loadMore !== undefined && !walk(agentColumn(agentBoard, 'running')).some(node => node.children?.includes(zh.agentLoadMore)),
    'Load more is offered only at the bottom of completed runs')
  fetchedSnapshot.agentRuns = [...previousRuns, { ...previousRuns.find(run => run.id === 'history'), id: 'older-page', title: 'Older completed run' }]
  fetchedSnapshot.agentHistoryHasMore = false
  loadMore.props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 20))
  const withOlder = renderBoard()
  assert(JSON.stringify(agentColumn(withOlder, 'completed')).includes('Older completed run')
    && !withOlder.some(node => node.type === 'button' && node.children?.includes(zh.agentLoadMore)),
  'loading the last page shows older cards and removes Load more')
  fetchedSnapshot.agentHistoryHasMore = true

  fetchedSnapshot.agentRuns = previousRuns.map(run => run.id === 'active' ? { ...run, status: 'waiting_user' } : run)
  const agentHeader = agentBoard.find(node => node.props?.className === 'tb-head')
  const agentRefreshButton = walk(agentHeader).find(node => node.props?.['aria-label'] === zh.refresh)
  assert(agentRefreshButton && !walk(agentHeader).some(node => node.props?.className === 'tb-toolbar'),
    'agent refresh is in the top row without a separate toolbar')
  await agentRefreshButton.props.onClick()
  assert(requestLog.at(-1)?.op === 'agentRunsRefresh', 'the agent toolbar uses the isolated refresh')
  const refreshedAgents = renderBoard()
  assert(JSON.stringify(agentColumn(refreshedAgents, 'waiting_user')).includes('Run in active'),
    'a refreshed agent card moves to the new status column')
  assert(!JSON.stringify(agentColumn(refreshedAgents, 'running')).includes('Run in active'),
    'the refreshed agent card leaves its previous column')
  fetchedSnapshot.agentRuns = previousRuns
  refreshedAgents.find(node => node.props?.role === 'tab' && node.children?.includes(zh.tabTasks)).props.onClick()
  renderBoard()
  const workflow = initialBoard.find(node => node.props?.className?.includes?.('tb-task-primary'))
  assert(workflow?.props['aria-label'] === zh.taskSubmitReview && walk(workflow).some(node => node.type === 'svg'),
    'the workflow icon retains the action name')
  assert(initialBoard.some(node => node.props?.className === 'tb-chip tb-task-list' && node.props.title === 'AI 清单'),
    'the list label retains its full name as a tooltip')

  const refreshButton = initialBoard.find(node => node.props?.['aria-label'] === zh.taskRefresh)
  const refreshing = refreshButton.props.onClick()
  assert(renderBoard().some(node => node.props?.['aria-label'] === zh.refreshing && node.props['aria-busy']),
    'refresh exposes the busy state used by the icon animation')
  await refreshing
  assert(renderBoard().some(node => node.props?.['aria-label'] === zh.taskRefresh && !node.props['aria-busy']),
    'refresh returns to idle after the request and feedback finish')

  const dragPayload = new Map()
  const dragEvent = {
    preventDefault() {},
    currentTarget: { closest: () => null },
    dataTransfer: {
      setData: (type, value) => dragPayload.set(type, value),
      getData: type => dragPayload.get(type) ?? '',
    },
  }
  const grip = walk(loadedTree).find(node => node.props?.className === 'tb-task-grip')
  assert(grip?.props.draggable === true, 'task cards have a draggable handle')
  grip.props.onDragStart(dragEvent)
  renderBoard().find(node => node.props?.['data-status'] === 1).props.onDrop(dragEvent)
  assert(requestLog.every(entry => entry.op !== 'taskStatus'), 'dropping in the same column leaves status unchanged')
  grip.props.onDragStart(dragEvent)
  const target = renderBoard().find(node => node.props?.['data-status'] === 3)
  target.props.onDragOver(dragEvent)
  const highlighted = renderBoard().find(node => node.props?.['data-status'] === 3)
  assert(highlighted.props.className.includes('is-drag-over'), 'dragging over a different column highlights it')
  highlighted.props.onDrop(dragEvent)
  await new Promise(resolveWait => setTimeout(resolveWait, 20))
  const moves = requestLog.filter(entry => entry.op === 'taskStatus')
  assert(moves.length === 1 && moves[0].payload.taskId === 'task-1' && moves[0].payload.status === 3,
    'cross-column drag persists the selected task and destination status')
  const movedColumn = renderBoard().find(node => node.props?.['data-status'] === 3)
  assert(walk(movedColumn).some(node => node.props?.className === 'tb-task-grip'),
    'the saved task appears in the destination column')

  const movedGrip = walk(movedColumn).find(node => node.props?.className === 'tb-task-grip')
  movedGrip.props.onDragStart(dragEvent)
  renderBoard().find(node => node.props?.['data-status'] === 0).props.onDrop(dragEvent)
  await new Promise(resolveWait => setTimeout(resolveWait, 20))
  const failedBoard = renderBoard()
  assert(walk(failedBoard.find(node => node.props?.['data-status'] === 3))
    .some(node => node.props?.className === 'tb-task-grip'), 'a failed move leaves the task in its saved column')
  fakeReact.reset()
  assert(JSON.stringify(pageComponent(pageProps)).includes('状态保存失败'), 'a failed move displays the server error')

  // With the same issue number in both projects, the selected row determines
  // the project used to load the detail and the row marked as current.
  // Switch to the Issue view first: the page opens on the task board.
  const tabs = walk(loadedTree).filter(node => node.props?.role === 'tab')
  const issueTab = tabs.find(tab => JSON.stringify(tab).includes(zh.tabIssues))
  assert(issueTab !== undefined, 'the header offers the Issue view switch')
  await issueTab.props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 20))
  fakeReact.reset()
  const issueTree = pageComponent(pageProps)
  const rows = walk(issueTree).filter(node => (
    typeof node.props?.className === 'string' && node.props.className === 'tb-row'
  ))
  assert(rows.length === 2, `the list renders one row per issue (got ${rows.length})`)
  // The toolbar's first control is the filter picker, and it starts on "all
  // issues" because nothing is selected yet.
  const pickerTrigger = walk(issueTree).find(node => (
    node.props?.className === 'tb-btn tb-scope-trigger' && node.props['aria-haspopup'] === 'listbox'
  ))
  assert(pickerTrigger !== undefined, 'the issue toolbar renders the filter picker')
  assert(JSON.stringify(pickerTrigger).includes(zh.filterAll), 'the picker starts on the unfiltered list')
  // The toolbar's More button is where the saved set is looked after: one panel
  // lists every filter with its rule, and switches to one without going back to
  // the picker first.
  {
    const renderIssue = () => {
      fakeReact.reset()
      return walk(pageComponent(pageProps))
    }
    const more = walk(issueTree).find(node => (
      node.props?.['aria-label'] === zh.issueMoreLabel && node.props['aria-haspopup'] === 'dialog'
    ))
    assert(more !== undefined, 'the issue toolbar ends with a More button')
    more.props.onClick()
    const managed = renderIssue()
    const manager = managed.find(node => (
      typeof node.props?.className === 'string' && node.props.className === 'tb-dialog tb-dialog--filters'
    ))
    assert(manager !== undefined, 'More opens the filter manager')
    assert(JSON.stringify(manager).includes(zh.filterManagerTitle), 'the manager is titled as such')
    const cards = managed.filter(node => (
      typeof node.props?.className === 'string'
      && node.props.className.split(' ').includes('tb-filter-card')
    ))
    assert(cards.length === 2, `the manager lists every issue plus each saved filter (got ${cards.length})`)
    const savedCard = cards.find(card => JSON.stringify(card).includes('我负责的 bug'))
    assert(savedCard !== undefined, 'a saved filter is listed by name')
    assert(
      JSON.stringify(savedCard).includes(`${zh.filterFieldLabel} ${zh.filterOpHasAll} bug`),
      'a listed filter shows its rule, not only its name',
    )
    assert(
      JSON.stringify(savedCard).includes(zh.filterManagerConditions.replace('{count}', '2')),
      'a listed filter reports how many conditions it holds',
    )
    assert(
      JSON.stringify(managed).includes(zh.filterManagerCountOne),
      'a single saved filter is counted in the singular',
    )
    const switchButton = walk(savedCard).find(node => (
      node.props?.className === 'tb-btn' && JSON.stringify(node).includes(zh.filterManagerUse)
    ))
    assert(switchButton !== undefined, 'a listed filter offers switching to it')
    await switchButton.props.onClick()
    await new Promise(resolveWait => setTimeout(resolveWait, 40))
    const ran = requestLog.filter(entry => entry.op === 'issueFilterRun')
    assert(ran.length === 1 && ran[0].payload.filterId === 'my-bugs',
      'switching to a filter from the manager runs it through the Host')
    const switched = renderIssue()
    // The More button carries the panel's name as its tooltip, so the closed
    // state is judged on the dialog itself rather than on the text.
    assert(!switched.some(node => (
      typeof node.props?.className === 'string' && node.props.className === 'tb-dialog tb-dialog--filters'
    )), 'switching closes the manager')
    const switchedTrigger = switched.find(node => (
      typeof node.props?.className === 'string' && node.props.className === 'tb-btn tb-scope-trigger'
    ))
    assert(JSON.stringify(switchedTrigger).includes('我负责的 bug'), 'the trigger follows the manager choice')
    // Back to every issue, so the blocks below start from the unfiltered list.
    switched.find(node => (
      typeof node.props?.className === 'string' && node.props.className === 'tb-btn tb-scope-trigger'
    )).props.onClick()
    const reopenedPanel = renderIssue()
    const everyIssue = reopenedPanel.find(node => (
      node.props?.role === 'option' && JSON.stringify(node).includes(zh.filterAll)
    ))
    assert(everyIssue !== undefined, 'the picker still offers every issue after a filter ran')
    await everyIssue.props.onClick()
    await new Promise(resolveWait => setTimeout(resolveWait, 20))
    fakeReact.reset()
  }
  const crossRow = rows.find(row => JSON.stringify(row).includes('知识库检索命中率偏低'))
  assert(crossRow !== undefined, 'the cross-project row is rendered')
  await crossRow.props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  const detailRequests = requestLog.filter(entry => entry.op === 'detail')
  assert(detailRequests.length === 1, 'clicking a row issues exactly one detail read')
  assert(detailRequests[0].payload.project === 'agent-cube/ai-knowledge-web', 'a row click addresses that row project')
  assert(detailRequests[0].payload.iid === 1397, 'a row click addresses that row issue')
  fakeReact.reset()
  const currentRows = walk(pageComponent(pageProps)).filter(node => node.props?.['aria-current'] === 'true')
  assert(currentRows.length === 1 && JSON.stringify(currentRows[0]).includes('知识库检索命中率偏低'),
    'only the selected project and issue row is marked current')

  const linkedTaskBadges = renderBoard().filter(node => node.props?.className === 'tb-btn tb-chip tb-chip--task')
  assert(linkedTaskBadges.length === 1, 'only the issue with a linked task has a navigation button')
  linkedTaskBadges[0].props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 20))
  renderBoard()
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 20))
  assert(requestLog.some(entry => entry.op === 'issueTasks'
    && entry.payload.project === 'agent-builder/iea' && entry.payload.includeCompleted === true),
  'clicking the linked-task badge loads all linked tasks for that issue')
  assert(renderBoard().some(node => node.props?.className === 'tb-drawer'
    && node.props['aria-label'] === fetchedSnapshot.tasks[0].title),
  'a badge with one linked task opens that task in the details drawer')
  renderBoard().find(node => node.props?.className === 'tb-drawer-backdrop').props.onClick()

  // On a phone the open issue is a screen of its own, so the page carries that
  // state and the detail's back control is what clears the selection.
  fakeReact.reset()
  const rowBack = walk(pageComponent(pageProps)).find(node => (
    typeof node.props?.className === 'string' && node.props.className === 'tb-row'
    && JSON.stringify(node).includes('知识库检索命中率偏低')
  ))
  await rowBack.props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  fakeReact.reset()
  const phoneTree = pageComponent(pageProps)
  assert(String(phoneTree.props.className).includes('is-detail-open'),
    'an open issue marks the page as showing the detail on a phone')
  const back = walk(phoneTree).find(node => (
    typeof node.props?.className === 'string' && node.props.className.includes('tb-detail-back')
  ))
  assert(back !== undefined, 'the detail offers a back control')
  assert(JSON.stringify(back).includes(zh.issueBack), 'the back control carries its label')
  back.props.onClick()
  fakeReact.reset()
  const cleared = pageComponent(pageProps)
  assert(!String(cleared.props.className).includes('is-detail-open'),
    'going back leaves the detail state')
  assert(JSON.stringify(cleared).includes('知识库检索命中率偏低'),
    'going back returns to the issue list')
}

// One scope dropdown shows smart lists and the existing AI 清单 groups.
{
  const walk = (node, collect = []) => {
    if (Array.isArray(node)) { for (const item of node) walk(item, collect); return collect }
    if (!node || typeof node !== 'object') return collect
    if (typeof node.type === 'function') return walk(node.type(node.props ?? {}), collect)
    collect.push(node)
    for (const child of node.children ?? []) walk(child, collect)
    return collect
  }
  const render = () => {
    fakeReact.reset()
    return walk(pageComponent(pageProps))
  }

  // Earlier blocks left the page on another view; the scope control is the
  // Tasks view's.
  const tasksTab = render().find(node => node.props?.role === 'tab' && JSON.stringify(node).includes(zh.tabTasks))
  assert(tasksTab !== undefined, 'the header offers the Tasks view switch')
  tasksTab.props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 10))

  const trigger = render().find(node => (
    typeof node.props?.className === 'string' && node.props.className.includes('tb-scope-trigger')
  ))
  assert(trigger !== undefined, 'the toolbar has one scope dropdown')
  assert(trigger.props['aria-haspopup'] === 'listbox', 'the scope dropdown announces a listbox')
  const selects = render().filter(node => node.type === 'select'
    && (node.props?.['aria-label'] === zh.smartListScope || node.props?.['aria-label'] === zh.taskList))
  assert(selects.length === 0, 'the separate list and smart list selects are gone')

  trigger.props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 10))
  const opened = render()
  const options = opened.filter(node => node.props?.role === 'option')
  assert(options.length === 4, `smart lists and lists share the panel (got ${options.length})`)
  const panel = opened.find(node => (
    typeof node.props?.className === 'string' && node.props.className === 'tb-scope-panel'
  ))
  assert(panel !== undefined, 'the panel is a listbox')
  const flat = the => JSON.stringify(the)
  const groups = opened.filter(node => node.props?.role === 'group' && node.props.className === 'tb-scope-section')
  assert(groups.map(group => group.props['aria-label']).join(',') === [zh.smartListTitle, '工作', zh.smartListUngrouped].join(','),
    'smart lists, named groups, and ungrouped lists appear in order')
  assert(flat(groups[0]).includes('工作整组'), 'the smart list appears under smart lists')
  assert(flat(groups[1]).includes('AI 清单'), 'the list appears under its AI 清单 group')
  assert(flat(groups[2]).includes('收集箱'), 'an ungrouped list remains selectable')

  const toolbarMore = render().find(node => node.props?.['aria-label'] === zh.rowMore && node.props['aria-haspopup'] === 'menu')
  toolbarMore.props.onClick({ stopPropagation() {} })
  const menuItems = render().filter(node => node.props?.role === 'menuitem')
  assert(menuItems.some(item => flat(item).includes(zh.smartListNew)), 'toolbar more actions offers smart list creation')
  assert(!menuItems.some(item => flat(item).includes(zh.smartListEdit)), 'edit is only offered for a selected smart list')
  toolbarMore.props.onClick({ stopPropagation() {} })

  const smartOption = options.find(option => flat(option).includes('工作整组'))
  smartOption.props.onClick()
  // Render once so the effect closes over the new scope, then run it: the
  // stand-in hooks have no re-render scheduler of their own.
  const rescoped = render()
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  const scopedReads = requestLog.filter(entry => entry.op === 'smartListTasks')
  assert(scopedReads.length === 1 && scopedReads[0].payload.smartListId === 'smart-1',
    'picking a smart list scopes the board through smartListTasks')

  const reopen = rescoped.find(node => (
    typeof node.props?.className === 'string' && node.props.className.includes('tb-scope-trigger')
  ))
  assert(JSON.stringify(reopen).includes('工作整组'), 'the trigger shows the chosen smart list')
  render().find(node => node.props?.['aria-label'] === zh.rowMore && node.props['aria-haspopup'] === 'menu')
    .props.onClick({ stopPropagation() {} })
  assert(render().some(node => node.props?.role === 'menuitem' && flat(node).includes(zh.smartListEdit)),
    'toolbar more actions offers editing for the selected smart list')

}

// The chosen scope survives a page reload instead of widening back to all tasks.
{
  const walk = (node, collect = []) => {
    if (Array.isArray(node)) { for (const item of node) walk(item, collect); return collect }
    if (!node || typeof node !== 'object') return collect
    if (typeof node.type === 'function') return walk(node.type(node.props ?? {}), collect)
    collect.push(node)
    for (const child of node.children ?? []) walk(child, collect)
    return collect
  }
  const render = () => {
    fakeReact.reset()
    return walk(pageComponent(pageProps))
  }
  const triggerOf = tree => tree.find(node => (
    typeof node.props?.className === 'string' && node.props.className.includes('tb-scope-trigger')
  ))

  // The previous block selected the smart list; that choice must be stored.
  assert(localStorageStore.get('task-board.scope') === 'smart:smart-1',
    'choosing a scope remembers it in browser storage')

  // A reload starts from a fresh component state but the same storage.
  fakeReact.mount()
  // A real page load renders once (loading), fetches, then renders again.
  render()
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  const readsBeforeReload = requestLog.filter(entry => entry.op === 'smartListTasks').length
  const trigger = triggerOf(render())
  assert(trigger !== undefined, 'the reloaded page renders the toolbar')
  assert(JSON.stringify(trigger).includes('工作整组'), 'a reload restores the remembered scope')
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  assert(requestLog.filter(entry => entry.op === 'smartListTasks').length > readsBeforeReload,
    'a reload re-reads the remembered smart list')

  // Picking "all tasks" forgets the stored scope.
  trigger.props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 10))
  const everything = render().find(node => (
    node.props?.role === 'option' && JSON.stringify(node).includes(zh.smartListAll)
  ))
  assert(everything !== undefined, 'the panel offers every task')
  everything.props.onClick()
  render()
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 20))
  assert(!localStorageStore.has('task-board.scope'), 'picking every task clears the remembered scope')

  // A remembered scope the server no longer has falls back, and says why.
  localStorageStore.set('task-board.scope', 'smart:deleted-elsewhere')
  fakeReact.reset()
  const stale = render()
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 30))
  const settled = render()
  assert(!localStorageStore.has('task-board.scope'), 'a vanished scope is forgotten')
  assert(JSON.stringify(settled).includes(zh.smartListAll), 'the board falls back to every task')
}

// The first render must not judge the restored scope against empty metadata.
{
  const walk = (node, collect = []) => {
    if (Array.isArray(node)) { for (const item of node) walk(item, collect); return collect }
    if (!node || typeof node !== 'object') return collect
    if (typeof node.type === 'function') return walk(node.type(node.props ?? {}), collect)
    collect.push(node)
    for (const child of node.children ?? []) walk(child, collect)
    return collect
  }
  const render = () => {
    fakeReact.reset()
    return walk(pageComponent(pageProps))
  }
  localStorageStore.set('task-board.scope', 'list:AI 清单')
  // A snapshot that has not completed its first AI 清单 read yet.
  const loading = { ...fetchedSnapshot, lists: [], smartLists: [], tasks: [], taskSyncedAt: null }
  const savedSnapshot = fetchedSnapshot
  fetchedSnapshot = loading
  fakeReact.mount()
  render()
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  assert(localStorageStore.get('task-board.scope') === 'list:AI 清单',
    'a first render with empty metadata keeps the restored scope')

  // Once the lists arrive, the same restored scope labels the trigger. The
  // refresh effect fetches the full snapshot, so render again after it settles.
  fetchedSnapshot = savedSnapshot
  render()
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  const shown = render().find(node => (
    typeof node.props?.className === 'string' && node.props.className.includes('tb-scope-trigger')
  ))
  assert(shown !== undefined && JSON.stringify(shown).includes('AI 清单'),
    'the trigger shows the restored list scope')
  assert(localStorageStore.get('task-board.scope') === 'list:AI 清单', 'a valid scope stays remembered')
  localStorageStore.clear()
}

// The Tasks view reads AI 清单 again on a timer, past the Host's freshness
// window, and keeps a smart-list scope in step with that read.
{
  const walk = (node, collect = []) => {
    if (Array.isArray(node)) { for (const item of node) walk(item, collect); return collect }
    if (!node || typeof node !== 'object') return collect
    if (typeof node.type === 'function') return walk(node.type(node.props ?? {}), collect)
    collect.push(node)
    for (const child of node.children ?? []) walk(child, collect)
    return collect
  }
  const render = () => {
    fakeReact.reset()
    return walk(pageComponent(pageProps))
  }
  const readCount = op => requestLog.filter(entry => entry.op === op).length

  // Capture the page's timers instead of waiting half a minute for one.
  const intervals = []
  const realSetInterval = globalThis.setInterval
  const realClearInterval = globalThis.clearInterval
  globalThis.setInterval = (callback, ms) => { intervals.push({ callback, ms }); return intervals.length }
  globalThis.clearInterval = () => {}
  globalThis.document = { visibilityState: 'visible' }

  localStorageStore.clear()
  fakeReact.mount()
  render()
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  const poll = intervals.find(entry => entry.ms === 30_000)
  assert(poll !== undefined, 'the Tasks view installs a 30-second read timer')

  const beforePoll = { tasks: readCount('tasks'), state: readCount('state') }
  poll.callback()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  assert(readCount('tasks') > beforePoll.tasks,
    'a timed read asks the Host to read AI 清单 again instead of reusing its cache')
  assert(readCount('state') === beforePoll.state,
    'a timed read does not fall back to the cached board state')

  // The same timer must not read while the page is hidden.
  globalThis.document.visibilityState = 'hidden'
  const hiddenBefore = readCount('tasks')
  poll.callback()
  await new Promise(resolveWait => setTimeout(resolveWait, 20))
  assert(readCount('tasks') === hiddenBefore, 'a hidden page does not read')
  globalThis.document.visibilityState = 'visible'

  // Scoped to a smart list, the timed read refreshes that list too.
  const trigger = render().find(node => (
    typeof node.props?.className === 'string' && node.props.className.includes('tb-scope-trigger')
  ))
  assert(trigger !== undefined, 'the toolbar renders its scope dropdown')
  trigger.props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 10))
  const smartOption = render().find(node => (
    node.props?.role === 'option' && JSON.stringify(node).includes('工作整组')
  ))
  assert(smartOption !== undefined, 'the dropdown offers the smart list')
  smartOption.props.onClick()
  render()
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  const smartBefore = readCount('smartListTasks')
  const scopedPoll = intervals.filter(entry => entry.ms === 30_000).at(-1)
  scopedPoll.callback()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  assert(readCount('smartListTasks') > smartBefore,
    'a timed read re-reads the smart list the board is scoped to')

  // The toolbar refresh reads the same way, and is not a cache read either.
  const refreshBefore = { tasks: readCount('tasks'), smart: readCount('smartListTasks') }
  const refreshButton = render().find(node => node.props?.['aria-label'] === zh.taskRefresh)
  assert(refreshButton !== undefined, 'the tasks toolbar offers its refresh')
  await refreshButton.props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  assert(readCount('tasks') > refreshBefore.tasks, 'the toolbar refresh re-reads AI 清单')
  assert(readCount('smartListTasks') > refreshBefore.smart,
    'the toolbar refresh re-reads the smart list scope as well')

  globalThis.setInterval = realSetInterval
  globalThis.clearInterval = realClearInterval
  delete globalThis.document
  localStorageStore.clear()
}

// The Actions view: the third tab lists both kinds and drives a command run.
{
  const walk = (node, collect = []) => {
    if (Array.isArray(node)) { for (const item of node) walk(item, collect); return collect }
    if (!node || typeof node !== 'object') return collect
    if (typeof node.type === 'function') return walk(node.type(node.props ?? {}), collect)
    collect.push(node)
    for (const child of node.children ?? []) walk(child, collect)
    return collect
  }
  /** Render the page and flatten every component into plain elements. */
  const render = () => {
    fakeReact.reset()
    const tree = pageComponent(pageProps)
    const nodes = walk(tree)
    const flat = JSON.stringify(nodes, (key, value) => (typeof value === 'function' ? '[fn]' : value))
    return { nodes, flat }
  }
  const first = render()
  const tabs = first.nodes.filter(node => node.props?.role === 'tab')
  const actionTab = tabs.find(tab => JSON.stringify(tab).includes(zh.tabActions))
  assert(actionTab !== undefined, 'the header offers the Actions view switch')
  assert(tabs.length === 4, `the board has four views (got ${tabs.length})`)

  await actionTab.props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 30))
  fakeReact.flushEffects()
  const listed = render()
  assert(listed.flat.includes('发布 iea 到 172'), 'the Actions view lists the command action')
  assert(listed.flat.includes('处理待审 bug'), 'the Actions view lists the session action')
  assert(listed.flat.includes(zh.actionKindCommand), 'a command action is labelled')
  assert(listed.flat.includes(zh.actionKindSession), 'a session action is labelled')

  const releaseRow = listed.nodes.find(node => (
    node.props?.className?.includes('tb-row') && JSON.stringify(node).includes('发布 iea 到 172')
  ))
  assert(releaseRow !== undefined, 'the command action is selectable')
  await releaseRow.props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 30))
  const selected = render()
  assert(selected.flat.includes(zh.actionSteps), 'the detail shows the step list')
  assert(selected.flat.includes('构建镜像'), 'each step is named')
  assert(selected.flat.includes(zh.actionStepRun), 'a run step is labelled as such')
  assert(selected.flat.includes(zh.actionStepConfirm), 'a confirmation step is labelled')
  assert(selected.flat.includes(zh.actionNeverRun), 'an action that never ran says so')

  const runButton = selected.nodes.find(node => node.props?.className?.includes('tb-btn--primary')
    && JSON.stringify(node).includes(zh.actionRun))
  assert(runButton !== undefined, 'a command action offers a Run button')
  await runButton.props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 30))
  const startRequests = requestLog.filter(entry => entry.op === 'actionRun')
  assert(startRequests.length === 1, 'pressing Run starts exactly one run')
  assert(startRequests[0].payload.actionId === 'release', 'the run addresses the selected action')

  const running = render()
  assert(running.flat.includes('building iea image'), 'the running step log is shown')
  assert(running.flat.includes(zh.actionCancel), 'a running action offers Stop')

  // The session action opens a draft instead of executing anything.
  const sessionRow = running.nodes.find(node => (
    node.props?.className?.includes('tb-row') && JSON.stringify(node).includes('处理待审 bug')
  ))
  assert(sessionRow !== undefined, 'the session action is selectable')
  await sessionRow.props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 30))
  const session = render()
  assert(session.flat.includes('按顺序处理指派给我的 bug。'), 'the session prompt is shown in full')
  assert(session.flat.includes(zh.actionOpenSession), 'a session action offers Open session')
  assert(!session.flat.includes(zh.actionSteps), 'a session action has no step list')
}

// The view last used survives a reload: a user who left the board on Issues
// comes back to Issues, not to the default Tasks view.
{
  const walk = (node, collect = []) => {
    if (Array.isArray(node)) { for (const item of node) walk(item, collect); return collect }
    if (!node || typeof node !== 'object') return collect
    if (typeof node.type === 'function') return walk(node.type(node.props ?? {}), collect)
    collect.push(node)
    for (const child of node.children ?? []) walk(child, collect)
    return collect
  }
  const render = () => {
    fakeReact.reset()
    return walk(pageComponent(pageProps))
  }
  const selectedTab = tree => tree.find(node => node.props?.role === 'tab' && node.props['aria-selected'] === true)
  const tabNamed = (tree, label) => tree.find(node => (
    node.props?.role === 'tab' && JSON.stringify(node).includes(label)
  ))

  // The Actions block left its tab in storage; start from a first visit.
  localStorageStore.clear()
  fakeReact.mount()
  render()
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  assert(JSON.stringify(selectedTab(render())).includes(zh.tabTasks),
    'with nothing remembered the board opens on Tasks')

  await tabNamed(render(), zh.tabIssues).props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 20))
  render()
  fakeReact.flushEffects()
  assert(localStorageStore.get('task-board.view') === 'issues',
    'switching tabs remembers the view in browser storage')

  // A reload starts from fresh component state but the same storage.
  fakeReact.mount()
  render()
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  const reloaded = render()
  assert(JSON.stringify(selectedTab(reloaded)).includes(zh.tabIssues),
    'a reload restores the remembered view')
  assert(reloaded.some(node => (
    typeof node.props?.className === 'string' && node.props.className === 'tb-btn tb-scope-trigger'
  )), 'the restored Issue view renders its filter picker')

  // A value from an older build cannot wedge the header on no tab.
  localStorageStore.set('task-board.view', 'sideways')
  fakeReact.mount()
  render()
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  const reloadedTasks = render()
  assert(JSON.stringify(selectedTab(reloadedTasks)).includes(zh.tabTasks),
    'an unknown remembered view falls back to Tasks')
  localStorageStore.clear()
}

// A task's checklist sits under its title: it collapses per card, checks items
// in place, and the drawer edits the same records.
{
  const walk = (node, collect = []) => {
    if (Array.isArray(node)) { for (const item of node) walk(item, collect); return collect }
    if (!node || typeof node !== 'object') return collect
    if (typeof node.type === 'function') return walk(node.type(node.props ?? {}), collect)
    collect.push(node)
    for (const child of node.children ?? []) walk(child, collect)
    return collect
  }
  const render = () => {
    fakeReact.reset()
    return walk(pageComponent(pageProps))
  }
  const cardChecklist = tree => tree.find(node => (
    typeof node.props?.className === 'string'
    && node.props.className.startsWith('tb-checklist tb-checklist--card')
  ))
  const ops = name => requestLog.filter(entry => entry.op === name)
  const itemLabel = title => zh.taskChecklistDeleteNamed.replace('{title}', title)
  const tick = () => new Promise(resolveWait => setTimeout(resolveWait, 20))

  localStorageStore.clear()
  fakeReact.mount()
  render()
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))

  const board = render()
  const card = cardChecklist(board)
  assert(card !== undefined, 'a task with checklist items renders a checklist under its title')
  const cardFlat = JSON.stringify(card)
  assert(cardFlat.includes(zh.taskChecklist), 'the checklist header carries its label')
  assert(cardFlat.includes('1/2'), 'the header shows the finished/total count')
  assert(cardFlat.includes('补显示名字段') && cardFlat.includes('补导出接口'), 'the items are listed')

  // Clicking inside the checklist must not open the drawer, while the quiet
  // parts of the card still do.
  const main = board.find(node => node.props?.className === 'tb-task-main')
  main.props.onClick({ target: { closest: () => ({}) } })
  assert(!render().some(node => node.props?.className === 'tb-drawer'),
    'a checklist control does not open the drawer')
  main.props.onClick({ target: { closest: () => null } })
  const opened = render()
  assert(opened.some(node => node.props?.className === 'tb-drawer'), 'the quiet card area opens the drawer')
  assert(opened.some(node => (
    typeof node.props?.className === 'string'
    && node.props.className.startsWith('tb-checklist tb-checklist--detail')
  )), 'the drawer renders its own checklist')

  // The drawer saves an edited title when the field loses focus.
  const titleInput = opened.find(node => (
    node.type === 'input' && node.props?.className === 'tb-checklist-title-input'
    && node.props.defaultValue === '补导出接口'
  ))
  assert(titleInput !== undefined, 'the drawer offers an editable item title')
  titleInput.props.onBlur({ currentTarget: { value: '补导出接口 v2' } })
  await tick()
  const renameRequest = ops('taskItemUpdate').at(-1)
  assert(renameRequest.payload.itemId === 'item-2' && renameRequest.payload.title === '补导出接口 v2'
    && renameRequest.payload.done === undefined, 'the drawer sends the renamed title')

  // Close the drawer before working on the card.
  opened.find(node => node.type === 'button' && node.props?.['aria-label'] === zh.taskClose).props.onClick()
  render()

  // Collapse/expand, and the choice survives a reload.
  const toggleChecklist = () => render().find(node => node.props?.className === 'tb-checklist-toggle')
  toggleChecklist().props.onClick()
  assert(!JSON.stringify(cardChecklist(render())).includes('补显示名字段'),
    'a collapsed checklist hides its items')
  assert(JSON.parse(localStorageStore.get('task-board.checklistCollapsed')).includes('task-1'),
    'the collapse is remembered per task')
  // A reload starts from fresh component state but the same storage.
  fakeReact.mount()
  render()
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))
  assert(!JSON.stringify(cardChecklist(render())).includes('补显示名字段'),
    'a reload keeps the collapsed checklist collapsed')
  toggleChecklist().props.onClick()
  assert(JSON.stringify(cardChecklist(render())).includes('补显示名字段'),
    'expanding shows the items again')
  assert(!(JSON.parse(localStorageStore.get('task-board.checklistCollapsed') ?? '[]') ?? []).includes('task-1'),
    'expanding forgets the collapsed mark')

  // Checking an item writes once and the card follows the saved state.
  const box = render().find(node => (
    node.type === 'input' && node.props?.type === 'checkbox'
    && node.props['aria-label'] === '补导出接口 v2'
  ))
  assert(box !== undefined && box.props.checked === false, 'an unfinished item renders an unchecked box')
  box.props.onChange({ target: { checked: true } })
  await tick()
  const checkRequest = ops('taskItemUpdate').at(-1)
  assert(checkRequest.payload.itemId === 'item-2' && checkRequest.payload.done === true,
    'checking sends the completion flag')
  assert(JSON.stringify(cardChecklist(render())).includes('2/2'),
    'the progress follows the saved state')

  // The header's + opens the add row; submitting it sends the new title.
  render().find(node => node.props?.className === 'tb-checklist-add-icon').props.onClick()
  const addInput = render().find(node => node.props?.className === 'tb-checklist-input')
  assert(addInput !== undefined, 'the header + reveals the add row')
  addInput.props.onChange({ target: { value: '补文档' } })
  await render().find(node => node.props?.className === 'tb-checklist-add').props.onSubmit({ preventDefault() {} })
  await tick()
  const addRequest = ops('taskItemCreate').at(-1)
  assert(addRequest.payload.taskId === 'task-1' && addRequest.payload.title === '补文档',
    'the add row sends the new item')
  assert(JSON.stringify(cardChecklist(render())).includes('补文档'), 'the new item appears on the card')

  // Deleting one item reaches the Host and leaves the rest.
  render().find(node => (
    node.type === 'button' && node.props?.['aria-label'] === itemLabel('补显示名字段')
  )).props.onClick()
  await tick()
  const deleteRequest = ops('taskItemDelete').at(-1)
  assert(deleteRequest.payload.taskId === 'task-1' && deleteRequest.payload.itemId === 'item-1',
    'the delete names the item')
  const afterDelete = JSON.stringify(cardChecklist(render()))
  assert(!afterDelete.includes('补显示名字段') && afterDelete.includes('补文档'),
    'the deleted item leaves the card')

  localStorageStore.clear()
}

// A new standalone task can ask for its GitLab issue on the same form, and the
// page sends the choice to the Host.
{
  // The stand-in runtime keeps children in their own slot, while a component
  // written as `({ children })` reads them off props; merge them so a Field can
  // render what the dialog passes into it.
  const walk = (node, collect = []) => {
    if (Array.isArray(node)) { for (const item of node) walk(item, collect); return collect }
    if (!node || typeof node !== 'object') return collect
    if (typeof node.type === 'function') {
      const props = { ...(node.props ?? {}) }
      if (props.children === undefined && node.children !== undefined) {
        props.children = node.children.length === 1 ? node.children[0] : node.children
      }
      return walk(node.type(props), collect)
    }
    collect.push(node)
    for (const child of node.children ?? []) walk(child, collect)
    return collect
  }
  const render = () => {
    fakeReact.reset()
    return walk(pageComponent(pageProps))
  }
  const openDialog = () => {
    const button = render().find(node => (
      node.type === 'button' && JSON.stringify(node).includes(zh.newTask)
    ))
    assert(button !== undefined, 'the tasks toolbar offers task creation')
    button.props.onClick()
    return render()
  }
  const issueToggleOf = tree => {
    const label = tree.find(node => (
      node.type === 'label' && node.props?.className === 'tb-toggle'
      && JSON.stringify(node).includes(zh.taskCreateIssue)
    ))
    return label === undefined
      ? undefined
      : walk(label).find(node => node.type === 'input' && node.props?.type === 'checkbox')
  }
  const projectSelectOf = tree => {
    const field = tree.find(node => (
      node.type === 'label' && node.props?.className === 'tb-field'
      && JSON.stringify(node).includes(zh.taskIssueProject)
    ))
    return field === undefined ? undefined : walk(field).find(node => node.type === 'select')
  }

  localStorageStore.clear()
  fakeReact.mount()
  render()
  fakeReact.flushEffects()
  await new Promise(resolveWait => setTimeout(resolveWait, 40))

  const dialog = openDialog()
  assert(JSON.stringify(dialog).includes(zh.taskNewTitle), 'the create dialog opens from the toolbar')
  const issueToggle = issueToggleOf(dialog)
  assert(issueToggle !== undefined, 'the create dialog offers the issue checkbox')
  assert(JSON.stringify(dialog).includes(zh.taskCreateIssue), 'the checkbox carries its label')
  assert(issueToggle.props.checked === false, 'creating an issue is off by default')
  assert(!JSON.stringify(dialog).includes(zh.taskIssueProject), 'the project picker stays hidden until asked for')

  issueToggle.props.onChange({ target: { checked: true } })
  const withPicker = render()
  const picker = projectSelectOf(withPicker)
  assert(picker !== undefined, 'checking the box shows the project picker')
  assert(picker.props.value === 'agent-builder/iea', 'the picker starts on the first configured project')
  assert(JSON.stringify(withPicker).includes(zh.taskCreateIssueHint), 'the dialog explains what the issue gets')

  // Typing a title is required before the form submits. The board behind the
  // dialog has its own text inputs, so the title is selected by its role.
  const titleInput = withPicker.find(node => (
    node.type === 'input' && node.props?.role === 'combobox'
  ))
  titleInput.props.onChange({ target: { value: '补租户导出' } })
  const submit = openDialog().find(node => (
    node.type === 'button' && JSON.stringify(node).includes(zh.taskCreate)
  ))
  assert(submit !== undefined, 'the dialog offers its create button')
  await submit.props.onClick()
  await new Promise(resolveWait => setTimeout(resolveWait, 20))
  const sent = requestLog.filter(entry => entry.op === 'taskCreate').at(-1)
  assert(sent !== undefined, 'submitting the dialog calls taskCreate')
  assert(sent.payload.createIssue === true, 'the checkbox reaches the Host')
  assert(sent.payload.issueProject === 'agent-builder/iea', 'the chosen project reaches the Host')
  assert(sent.payload.title === '补租户导出', 'the typed title reaches the Host')
  const afterCreate = render()
  assert(!afterCreate.some(node => node.type === 'h2' && node.children?.[0] === zh.taskNewTitle),
    'a created task closes the dialog')
  assert(JSON.stringify(afterCreate).includes(zh.taskCreatedWithIssue.replace('{ref}', 'iea#2100').replace('{title}', 'iea#2100 补租户导出')),
    'the board reports the issue it created alongside the task')
  localStorageStore.clear()
}

// The Client half's sources, used for the wiring that a synthetic render cannot
// drive faithfully. Every file is concatenated so an assertion can still name
// something that crosses two modules (the page and its stylesheet, say) without
// pinning which module it lives in.
const clientSource = (() => {
  const walk = (directory) => readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const path = resolve(directory, entry.name)
      return entry.isDirectory() ? walk(path) : [path]
    })
  return walk(resolve(root, 'src', 'client'))
    .filter(file => /\.(ts|tsx|css)$/.test(file))
    .sort()
    .map(file => readFileSync(file, 'utf8'))
    .join('\n')
})()

// Several conversations may run at once. The board keeps a list, shows one, and
// holds only the active reference so switching never leaks a retained Session.
{
  assert(clientSource.includes('const [chatList, setChatList]'), 'the board tracks its conversations')
  assert(clientSource.includes('const switchConversation = useCallback('), 'a conversation can be switched to')
  assert(clientSource.includes('className="tb-select tb-chat-picker"'), 'the header offers a conversation picker')
  assert(clientSource.includes('chatPickCount'), 'the picker reports how many conversations exist')
  const switchBody = clientSource.slice(
    clientSource.indexOf('const switchConversation = useCallback('),
    clientSource.indexOf('const endConversation = useCallback('),
  )
  assert(
    switchBody.includes("current?.reference?.release?.()"),
    'switching releases the previously active reference',
  )
  assert(switchBody.includes('sessions.retain(sessionId'), 'switching retains the chosen Session')
  assert(clientSource.includes('persistChatList'), 'the conversation list is persisted')
  {
    const endBody = clientSource.slice(
      clientSource.indexOf('const endConversation = useCallback('),
      clientSource.indexOf('/* ---------------- issue actions ---------------- */'),
    )
    const removes = /setChatList\(current => \{[\s\S]{0,160}?filter\(entry => entry\.sessionId !== sessionId\)/.test(endBody)
    assert(removes, 'ending a conversation removes it from the list')
  }
  assert(clientSource.includes('restoredChats'), 'a reload reconnects to remembered conversations')
  assert(clientSource.includes("callApi('settingsSave', { chats:"), 'the ids are saved in the plugin configuration')
}

// Closing has two distinct meanings: collapse keeps the conversation, end
// finishes it. Ending releases this panel's reference and archives the Session.
{
  assert(clientSource.includes('const endConversation = useCallback('), 'the board declares an end action')
  assert(clientSource.includes('chatEnd'), 'the conversation header offers an end control')
  assert(
    clientSource.includes("uiWorkspace.archiveSession(sessionId, { stopActivity: true })"),
    'ending archives the Session and stops its work',
  )
  assert(
    clientSource.includes('reference?.release?.()'),
    'ending releases the panel reference',
  )
  const endBody = clientSource.slice(
    clientSource.indexOf('const endConversation = useCallback('),
    clientSource.indexOf('/* ---------------- issue actions ---------------- */'),
  )
  assert(endBody.includes('setBoardSession(null)'), 'ending clears the board conversation')
  assert(endBody.includes('setChatCollapsed(false)'), 'ending leaves the surface expanded for the next one')
  assert(
    clientSource.includes('endingChat'),
    'the end control reports progress while the archive is in flight',
  )
}

// A phone cannot stack the list, the issue, and a conversation: while the
// conversation is open it owns the viewport and the other columns step aside.
{
  const phone = clientSource.slice(
    clientSource.indexOf('@media (max-width: 720px)'),
    clientSource.indexOf('@media (pointer: coarse)'),
  )
  assert(phone.includes('.tb-page.is-chatting'), 'the chatting page gets its own state')
  for (const hidden of ['.tb-head', '.tb-list', '.tb-detail']) {
    assert(phone.includes(`.tb-page.is-chatting ${hidden}`), `${hidden} steps aside while chatting`)
  }
  // The issue detail is not a footer under the list on a phone: opening one
  // issue brings it up in place of the list, and its back control returns.
  assert(
    phone.includes('.tb-body--issues .tb-detail { display: none; }'),
    'a phone hides the issue detail until one is opened',
  )
  assert(
    phone.includes('.tb-page.is-detail-open:not(.is-chatting) .tb-list { display: none; }')
      || /\.tb-page\.is-detail-open:not\(\.is-chatting\)[\s\S]{0,200}\.tb-list \{ display: none; \}/.test(phone),
    'opening an issue hides the list and shows the detail',
  )
  assert(phone.includes('.tb-page.is-detail-open'), 'an open issue gets its own page state')
  assert(phone.includes('.tb-detail-phone-head'), 'the detail carries a phone-only back row')
  assert(clientSource.includes('tb-detail-phone-head'), 'the detail renders the back control')
  assert(clientSource.includes("t('issueBack')"), 'the back control is translated')
  assert(phone.includes('height: 100dvh'), 'the conversation is anchored to the dynamic viewport')
  assert(
    phone.includes('overflow: hidden'),
    'the chatting page does not scroll behind the conversation',
  )
  assert(phone.includes('.tb-chat-head { position: sticky'), 'the conversation header stays reachable')
  assert(
    clientSource.includes("chatting ? 'tb-page is-chatting' : 'tb-page'")
      || clientSource.includes("`tb-page${chatting ? ' is-chatting' : ''}"),
    'the page reflects whether the conversation is visible',
  )
  assert(clientSource.includes('tb-chat-back'), 'the conversation has its own back control')
  assert(
    clientSource.includes('setChatCollapsed(true)'),
    'backing out collapses the conversation instead of discarding it',
  )
  assert(
    clientSource.includes('chatResume'),
    'a collapsed conversation can be reopened from the header',
  )
  assert(
    !/onClick: \(\) => \{\s*boardSession\?\.reference\?\.release\?\.\(\);\s*setBoardSession\(null\)/.test(clientSource),
    'backing out never releases the retained Session',
  )
}

// `remote.session` is a flat service key the gateway composes
// (`remote.${namespace}`), not a property of a `remote` service. The board reads
// it only as a fallback, and never as `remote.session` off a `remote` service.
{
  assert(
    clientSource.includes("service<SessionCreator>('remote.session')"),
    'the fallback reads remote.session by its composed key',
  )
  assert(
    !clientSource.includes("get?.('remote')?.session"),
    'the panel never reads session as a property of remote',
  )
  assert(
    clientSource.includes('await uiWorkspace.connectWorkspace(workspaceId)'),
    'the board asks the Workspace controller for its Session first',
  )
  assert(
    clientSource.includes('creator.create({ workspaceId })'),
    'a Workspace the client has not listed falls back to the Host',
  )
}

// Phone adaptation and the async hand-off that makes the board conversation
// appear at all.
{
  assert(clientSource.includes('@media (pointer: coarse)'), 'touch devices get their own rules')
  assert(
    /@media \(pointer: coarse\)[\s\S]{0,200}font-size: 16px/.test(clientSource),
    'a focused field keeps the 16px floor iOS requires',
  )
  assert(clientSource.includes('@media (hover: none)'), 'hover effects are disabled where a tap would latch them')
  assert(clientSource.includes('@media (max-width: 720px)'), 'phones get a single-column layout')
  const phoneBlock = clientSource.slice(
    clientSource.indexOf('@media (max-width: 720px)'),
    clientSource.indexOf('@media (pointer: coarse)'),
  )
  assert(
    phoneBlock.includes('.tb-body--chat') && phoneBlock.includes('minmax(0, 1fr)'),
    'the conversation column collapses to one column on a phone',
  )
  assert(phoneBlock.includes('.tb-chat-body'), 'the conversation body is sized for a phone')
  assert(clientSource.includes('@media (max-width: 420px)'), 'narrow phones get a tighter toolbar')

  // The header button opens the conversation in place; it never opens a dialog
  // that would collect a request first.
  assert(
    clientSource.includes('const openAssistant = useCallback(async () => {'),
    'the header button opens the board conversation directly',
  )
  assert(
    !clientSource.includes('AskDialog'),
    'the board no longer opens a dialog before the conversation',
  )
}

// The panel declares one session-scoped child hole. That declaration is what
// makes the renderer hand the entry `SessionProvider` and `renderFactorySlot`
// (see scoped-slots.tsx), so the board can host a conversation at all.
{
  const declaration = clientSource.slice(
    clientSource.indexOf("name: 'main',"),
    clientSource.indexOf('}, TaskBoardPage)'),
  )
  assert(
    /children:\s*\{\s*'task-board\.chat'\s*:\s*\{\s*kind:\s*'single',\s*scope:\s*'session'\s*\}\s*\}/.test(declaration),
    'the board panel declares a session-scoped child hole',
  )
  assert(
    clientSource.includes("ctx.slots.inject('task-board.chat'"),
    'the board registers a body for its chat hole',
  )
  assert(
    clientSource.includes("renderFactorySlot('conversation.content'"),
    'the chat body renders the shared conversation factory',
  )
  assert(
    clientSource.includes("variant: 'embedded'"),
    'the conversation uses the embedded variant meant for non-main hosts',
  )
  assert(
    clientSource.includes("<props.SessionProvider session={boardSession?.reference}>"),
    'the chat column binds its Session through SessionProvider',
  )
  assert(
    clientSource.includes('creator.create({ workspaceId })'),
    'the Host creates the Session the panel renders when it must',
  )
  assert(
    clientSource.includes("sessions.retain(sessionId, { source: 'taskBoard' })"),
    'the panel retains its Session while it is shown',
  )
  assert(
    clientSource.includes('current?.reference?.release?.()'),
    'a replaced Session reference is released',
  )
}

// Regression: the workspace resolver reads the snapshot, so the snapshot must be
// in its dependency list. Without it React keeps the first render's closure and
// the board reports "no default workspace" long after the Host created one.
{
  const resolver = clientSource.slice(
    clientSource.indexOf('const resolveWorkspace = useCallback('),
    clientSource.indexOf('const persistChatList = useCallback('),
  )
  assert(resolver.includes('snapshot?.defaultWorkspaceId'), 'the resolver reads the default workspace from the snapshot')
  const deps = resolver.slice(resolver.indexOf('}, ['))
  assert(deps.includes('snapshot?.defaultWorkspaceId'), 'the snapshot is a declared dependency of the resolver')
}


// Smart lists: the board selects one and edits it in place.
{
  assert(clientSource.includes('function SmartListDialog('), 'the bundle declares the smart list dialog')
  assert(clientSource.includes("'smartListTasks'"), 'the page reads tasks through a smart list')
  assert(clientSource.includes("'smartListSave'"), 'the page saves a smart list')
  assert(clientSource.includes("t('smartListScope')"), 'the toolbar offers the smart list scope')
  assert(clientSource.includes("t('smartListGroupAll')"), 'the editor marks whole-group sources')
  assert(clientSource.includes('sourceGroupIds'), 'the editor submits group sources')
}

// Source-level pins for the session wiring a headless render cannot drive.
{
  assert(
    clientSource.includes("uiWorkspace.startSession(workspaceId, {"),
    'an action opens a DSH session with the prompt prefilled',
  )
  assert(
    clientSource.includes("whenDraftExists: 'append'"),
    'the request is appended, never replacing an existing draft',
  )
  assert(
    clientSource.includes("uiWorkspace.connectWorkspace(workspaceId)"),
    'the board conversation connects the board workspace',
  )
  assert(
    clientSource.includes("setChatCollapsed(false)"),
    'opening the conversation expands it in the board',
  )
}

assert(
  clientSource.includes('if (refreshDetail !== true)'),
  'a detail refresh after a write keeps the generated prompt',
)
assert(
  (clientSource.match(/loadDetail\(detailProject, detail\.issue\.iid, true\)/g) ?? []).length >= 5,
  'every write refreshes its own issue instead of clearing the prompt',
)
assert(
  clientSource.includes('setDetail(null)'),
  'switching issues clears the previous detail before the new one loads',
)
assert(
  clientSource.includes('corner-shape: round'),
  'round glyphs opt out of the theme corner shape',
)
assert(
  clientSource.includes('--dsh-frame-top-clearance'),
  'the page reserves the frame top clearance',
)
assert(
  clientSource.includes('execCommand'),
  'copying falls back when the clipboard API is unavailable',
)
// Regression: with no project filter the list spans every project, so an issue
// action must address the row's own project, not the empty filter.
assert(
  !/if \(projectPath === ''\) return\n\s*setSelected/.test(clientSource),
  'selecting an issue no longer bails out when the project filter is empty',
)
assert(
  clientSource.includes("const detailProject = detail?.issue?.project"),
  'the detail column derives its project from the loaded issue',
)
assert(
  !clientSource.includes("callApi('update', {\n          project: projectPath,"),
  'issue writes do not send the project filter as the project',
)
assert(
  clientSource.includes("t('listHeader')"),
  'the list column reports how many issues the filter shows',
)
assert(
  !clientSource.includes('autoSyncFailed'),
  'the sync banner no longer claims the failure was automatic',
)
// Issue filters: the page must offer the picker, save through the API, and keep
// the Issue view's scope separate from the task view's.
{
  assert(clientSource.includes('FilterPicker'), 'the issue toolbar offers a filter picker')
  assert(clientSource.includes("'issueFilterRun'"), 'the page runs a saved filter through the Host')
  assert(
    /callApi<\{ filter: IssueFilterDefinition; run: IssueFilterRun; snapshot: Snapshot \}>\(\s*'issueFilterRun'/.test(clientSource),
    'a filter run reads the snapshot the Host returns, not the envelope',
  )
  assert(clientSource.includes("callApi<{ filter: IssueFilterDefinition; snapshot: Snapshot }>('issueFilterSave'"), 'the page saves a filter through the Host')
  assert(clientSource.includes("callApi<{ snapshot: Snapshot }>('issueFilterDelete'"), 'the page deletes a filter through the Host')
  assert(clientSource.includes('IssueFilterDialog'), 'the page opens the rule editor')
  assert(clientSource.includes('FilterManagerDialog'), 'the page opens the filter manager')
  assert(clientSource.includes("t('issueMore')"), 'the toolbar labels its More button')
  assert(clientSource.includes("title={t('filterManagerTitle')}"), 'the More button names the panel it opens on hover')
  assert(clientSource.includes('filterDeleteFailed'), 'a failed delete also reaches the standing banner')
  assert(clientSource.includes('setManageOpen(true)'), 'the More button opens the manager')
  // The manager must reuse the saved-filter write path rather than invent one.
  assert(clientSource.includes('deleteIssueFilter(filter.id, true)'), 'the manager deletes through the saved-filter op')
  assert(clientSource.includes('pickIssueFilter('), 'the manager switches through the picker value')
  // A failed switch must not leave the trigger naming a filter that never read,
  // and an edit must re-read the list it is already showing.
  assert(clientSource.includes('if (!(await runIssueFilter(id)) && seq === filterPickSeq.current) setIssueFilterScope(previous)'),
    'a failed switch restores the previous selection, unless a newer one was made')
  assert(clientSource.includes('if (filterScopeId(issueFilterScope) === result.filter.id) void runIssueFilter'),
    'saving the filter on screen re-reads it')
  assert(clientSource.includes('readIssueFilter()'), 'the page restores the remembered filter')
  assert(clientSource.includes('writeIssueFilter(issueFilterScope)'), 'the page remembers the chosen filter')
  // A filter scope that leaked into the task view's scope would narrow the task
  // board with an issue id.
  assert(clientSource.includes('const [issueFilterScope, setIssueFilterScope]'), 'the issue scope has its own state')
  assert(!clientSource.includes('setScope(filterScopeValue'), 'an issue filter never becomes a task scope')
  // Running a saved filter has to clear the local state control, or a filter
  // carrying its own state condition hides its own rows.
  const filterRunBody = clientSource.slice(
    clientSource.indexOf('const runIssueFilter = useCallback('),
    clientSource.indexOf('const pickIssueFilter = useCallback('),
  )
  assert(filterRunBody.includes("state: 'all'"), 'running a filter clears the local state narrowing')
}

// The list column reports the active filter and its truncation, and the project
// control narrows to the filter's own targets.
{
  assert(clientSource.includes("t('filterNoMatch')"), 'the list explains an empty filter result')
  assert(clientSource.includes("t('filterActive')"), 'the list names the active filter')
  assert(clientSource.includes("t('filterTruncated')"), 'the list reports a truncated result')
  assert(clientSource.includes('projectChoices'), 'the project control follows the filter targets')
  // Refresh means "read the same list again", so it must not drop the filter.
  const refreshBlock = clientSource.slice(
    clientSource.indexOf("onRefresh={() => activeFilterId === '' ? sync()"),
    clientSource.indexOf("onRefresh={() => activeFilterId === '' ? sync()") + 120,
  )
  assert(refreshBlock.includes('runIssueFilter'), 'refreshing re-runs the active filter instead of clearing it')
}

// The filter dialog's add buttons are the only way a condition enters a rule,
// so both must be present and the group operator must be switchable.
{
  const dialogSource = readFileSync(resolve(root, 'src', 'client', 'components', 'IssueFilterDialog.tsx'), 'utf8')
  assert(dialogSource.includes("t('filterAddCondition')"), 'the dialog offers adding a condition')
  assert(dialogSource.includes("t('filterAddGroup')"), 'the dialog offers adding a nested group')
  assert(dialogSource.includes("onChange({ ...group, op: 'and' })"), 'a group can switch to "and"')
  assert(dialogSource.includes("onChange({ ...group, op: 'or' })"), 'a group can switch to "or"')
  assert(dialogSource.includes('OPS['), 'the operator list follows the chosen field')
  assert(dialogSource.includes('MAX_DEPTH'), 'the dialog enforces the nesting cap it shares with the Host')
  // A field change has to reset the value, or a label would be sent as a date.
  assert(dialogSource.includes('changeField'), 'changing a field resets its operator and values')
}

// Every key the page translates must exist in both dictionaries; a missing key
// renders its own name in the UI.
{
  const referenced = new Set([...clientSource.matchAll(/\bt\('([A-Za-z0-9_]+)'/g)].map(match => match[1]))
  const missing = [...referenced].filter(key => typeof zh[key] !== 'string' || typeof en[key] !== 'string')
  assert(missing.length === 0, `every translated key exists in both dictionaries (missing: ${missing.join(', ') || 'none'})`)
  assert(referenced.size > 60, `the page translates ${referenced.size} distinct keys`)
  // Every key the filter dialog and picker reference must exist in both
  // dictionaries, or the dialog would show raw key names to a user.
  for (const key of [
    'filterScope', 'filterAll', 'filterNew', 'filterEdit', 'filterDelete',
    'filterName', 'filterNameRequired', 'filterProjects', 'filterRule',
    'filterRuleAnd', 'filterRuleOr', 'filterAddCondition', 'filterAddGroup',
    'filterRemove', 'filterMatchAll', 'filterMatchAny', 'filterSave', 'filterCancel',
    'filterConfirmDelete', 'filterDeleted', 'filterSaved', 'filterNoMatch',
    'filterJoinAnd', 'filterJoinOr', 'issueMore', 'filterManagerTitle',
    'filterRunFailed', 'filterSaveFailed', 'filterRemoved', 'filterValueRequired',
    'filterDepthLimit', 'filterNodeLimit', 'filterProjectsDefault',
  ]) {
    assert(typeof en[key] === 'string' && en[key] !== '', `en carries ${key}`)
    assert(typeof zh[key] === 'string' && zh[key] !== '', `zh carries ${key}`)
  }
}

/* ------------------------------------------------------------------ */
/* Live reads (opt-in)                                                 */
/* ------------------------------------------------------------------ */

if (live) {
  console.log('\n-- live glab reads --')
  const { spawnSync } = await import('node:child_process')
  const liveServices = {
    tools: fakeTools,
    subprocess: {
      spawn(spec) {
        const result = spawnSync(spec.argv[0], spec.argv.slice(1), {
          input: typeof spec.stdio.stdin === 'object' ? spec.stdio.stdin.data : undefined,
          encoding: 'utf8',
          timeout: 30_000,
        })
        return {
          collected: {
            stdout: { readFrom: () => ({ text: result.stdout ?? '', nextOffset: 0, lossy: false }) },
            stderr: { readFrom: () => ({ text: result.stderr ?? '', nextOffset: 0, lossy: false }) },
          },
          done: Promise.resolve({ exitCode: result.status, signal: null }),
          terminate() {},
          waitForExit: () => Promise.resolve(true),
        }
      },
    },
    webServer: fakeWebServer,
    configEditor: fakeEditor,
  }
  const liveRoutes = new Map()
  liveServices.webServer = {
    register(route) { liveRoutes.set(route.path, route); return () => {} },
  }
  const liveCtx = {
    effect(callback) { const d = callback(); return () => { if (typeof d === 'function') d() } },
    on() { return () => {} },
    get(name) { return liveServices[name] },
    inject(names, callback) {
      if (!names.every(name => liveServices[name] !== undefined)) return
      const child = {
        effect(fn) { const d = fn(); return () => { if (typeof d === 'function') d() } },
        get: (name) => liveServices[name],
        inject: liveCtx.inject,
        logger: liveCtx.logger,
      }
      for (const name of names) child[name] = liveServices[name]
      callback(child)
    },
    logger: { warn(message) { console.log(`   (warn) ${message}`) } },
    fiber: { entry: {} },
  }
  // The live run mirrors the installed profile: one global read across every
  // project the signed-in user can see.
  host.apply(liveCtx, { ...settings, scope: 'all', maxIssues: 1000, todoApiUrl: process.env.TODO_API_URL ?? '' })
  const route = liveRoutes.get('/task-board/api')
  const run = async (method, body) => {
    const listeners = {}
    const response = { statusCode: 0, body: '', writableEnded: false, destroyed: false, writeHead(code) { response.statusCode = code }, end(payload) { response.body = payload ?? ''; response.writableEnded = true } }
    const request = { method, headers: { host: '127.0.0.1:3080', 'content-type': 'application/json' }, on(event, listener) { listeners[event] = listener; return request }, destroy() {} }
    void route.handler(request, response)
    if (body !== undefined) listeners.data?.(Buffer.from(JSON.stringify(body)))
    listeners.end?.()
    for (let tick = 0; tick < 60_000 && !response.writableEnded; tick += 1) {
      await new Promise(resolveWait => setTimeout(resolveWait, 1))
    }
    if (!response.writableEnded) throw new Error(`live ${body?.op ?? 'state'} never answered`)
    return { status: response.statusCode, body: JSON.parse(response.body || '{}') }
  }
  const liveSync = await run('POST', { op: 'sync' })
  assert(liveSync.status === 200, 'live sync answers 200')
  const liveIssues = liveSync.body.data.issues
  assert(liveIssues.length > 0, `live sync fetched ${liveIssues.length} issues`)
  const liveProjects = liveSync.body.data.projects.map(project => project.path)
  assert(liveProjects.length > 1, `live sync spans ${liveProjects.length} projects`)
  console.log(`   live issues: ${liveIssues.length} across ${liveProjects.length} projects; first: #${liveIssues[0].iid} ${liveIssues[0].title} (${liveIssues[0].project})`)
  const sample = liveIssues.find(issue => issue.project === 'agent-builder/iea') ?? liveIssues[0]
  const liveDetail = await run('POST', { op: 'detail', project: sample.project, iid: sample.iid })
  assert(liveDetail.status === 200, `live detail answers 200 for #${sample.iid}`)
  assert(typeof liveDetail.body.data.issue.description === 'string', 'live detail carries a description')
  console.log(`   live description bytes: ${liveDetail.body.data.issue.description.length}, notes: ${liveDetail.body.data.notes.length}`)
  const livePrompt = await run('POST', { op: 'prompt', project: sample.project, iid: sample.iid })
  assert(livePrompt.status === 200 && livePrompt.body.data.prompt.startsWith('请在项目'), 'live prompt renders the project header')
  assert(livePrompt.status === 200 && !livePrompt.body.data.prompt.includes('负责人'), 'live prompt leaves the assignee out')
  const liveMeta = await run('POST', { op: 'meta', project: 'agent-builder/iea' })
  assert(liveMeta.status === 200, 'live meta answers 200')
  console.log(`   live labels: ${liveMeta.body.data.labels.length}, milestones: ${liveMeta.body.data.milestones.length}, members: ${liveMeta.body.data.members.length}`)
  const liveRefresh = await run('POST', { op: 'tasks' })
  assert(liveRefresh.status === 200, 'live task refresh answers 200')
  const liveState = await run('GET')
  assert(liveState.status === 200, 'live state answers 200')
  assert(Array.isArray(liveState.body.data.tasks), 'live state carries the task cache')
  console.log(`   live todo status: ${liveState.body.data.todoStatus}, tasks: ${liveState.body.data.tasks.length}`)
  if (process.env.TODO_LIVE === '1') {
    assert(liveState.body.data.todoStatus === 'ok', 'live todo reads succeed')
    assert(Array.isArray(liveState.body.data.lists) && liveState.body.data.lists.length > 0, 'live todo lists are read')
  }
}

fakeReact.unmount()
console.log('\nall assertions passed')
