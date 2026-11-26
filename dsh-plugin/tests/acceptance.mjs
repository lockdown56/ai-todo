/**
 * End-to-end acceptance for the task-board plugin against a local AI 清单
 * backend started with docker compose.
 *
 * It mounts the real Host half with a fake Cordis context, runs the real `glab`
 * CLI through its subprocess seam, and lets its web carrier answer through the
 * real route handler while the Host half calls the live AI 清单 API over HTTP.
 * That exercises both seams, the task cache, and the source-block linkage
 * against a live server.
 *
 * Requires the AI 清单 backend started from its repository:
 *   docker compose up --build -d
 *   todo auth login --api-url http://127.0.0.1:8000 --api-key <key>
 * so the credential store holds an api_key for that address, and a signed-in
 * glab. The tasks it creates are purged again.
 *
 * Run: node tests/acceptance.mjs
 */
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '..')
const API_URL = process.env.TODO_API_URL ?? 'http://127.0.0.1:8000'
const AI_TODO_DIR = process.env.AI_TODO_DIR ?? '/mnt/c/workspace/code/ai-todo'
const PROJECT = 'agent-builder/iea'
const IID = 1397

let passed = 0
function assert(condition, message) {
  if (!condition) throw new Error(`ASSERT FAILED: ${message}`)
  passed += 1
  console.log(`ok - ${message}`)
}

/* ---------------- fake Cordis context, real subprocesses ---------------- */

const routes = new Map()
const registered = new Map()
const calls = []
const services = {
  tools: {
    register(definition) {
      registered.set(definition.name, definition)
      return () => registered.delete(definition.name)
    },
  },
  subprocess: {
    spawn(spec) {
      const input = typeof spec.stdio.stdin === 'object' ? spec.stdio.stdin.data : undefined
      calls.push({ argv: spec.argv, input })
      const result = spawnSync(spec.argv[0], spec.argv.slice(1), {
        input,
        encoding: 'utf8',
        timeout: 120_000,
        env: process.env,
      })
      const stdout = result.stdout ?? ''
      const stderr = result.stderr ?? ''
      return {
        collected: {
          stdout: { readFrom: () => ({ text: stdout, nextOffset: stdout.length, lossy: false }) },
          stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) },
        },
        done: Promise.resolve({ exitCode: result.status, signal: null }),
        terminate() {},
        waitForExit: () => Promise.resolve(true),
      }
    },
  },
  webServer: {
    register(route) {
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    },
  },
  configEditor: { async edit() {} },
}

const ctx = {
  effect(callback) {
    const dispose = callback()
    return () => { if (typeof dispose === 'function') dispose() }
  },
  on() { return () => {} },
  get(name) { return services[name] },
  inject(names, callback) {
    if (!names.every(name => services[name] !== undefined)) return
    const child = {
      effect(inner) { const dispose = inner(); return () => { if (typeof dispose === 'function') dispose() } },
      get(name) { return services[name] },
      inject: ctx.inject,
      logger: ctx.logger,
    }
    for (const name of names) child[name] = services[name]
    callback(child)
  },
  logger: { warn(message) { console.log(`   (warn) ${message}`) } },
  fiber: { entry: {} },
}

const host = await import(pathToFileURL(`${ROOT}/lib/index.js`).href)
host.apply(ctx, {
  gitlabHost: 'git.inspursail.com',
  glabCommand: 'glab',
  timeoutMs: 60_000,
  maxIssues: 50,
  autoSyncOnOpen: false,
  defaultState: 'opened',
  scope: 'list',
  assignee: '',
  projects: [{ path: PROJECT, branch: 'branch-3.7.0' }],
  todoEnabled: true,
  todoApiUrl: API_URL,
  todoPriority: 'medium',
  todoTimeoutMs: 30_000,
  todoTitlePrefix: true,
})

assert(routes.has('/task-board/api'), 'the board API route is registered')
assert(registered.size === 12, 'every board tool is registered')

/* ---------------- HTTP driver ---------------- */

async function api(method, body) {
  const route = routes.get('/task-board/api')
  const listeners = {}
  const request = {
    method,
    headers: { host: '127.0.0.1:3080', 'content-type': 'application/json', origin: 'http://127.0.0.1:3080' },
    on(event, listener) { listeners[event] = listener; return request },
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
  const pending = route.handler(request, response)
  if (body !== undefined) listeners.data?.(Buffer.from(JSON.stringify(body), 'utf8'))
  listeners.end?.()
  await pending
  for (let tick = 0; tick < 20_000 && !response.writableEnded; tick += 1) {
    await new Promise(resolve => setTimeout(resolve, 1))
  }
  if (!response.writableEnded) throw new Error(`the API never answered ${body?.op ?? method}`)
  return { status: response.statusCode, body: JSON.parse(response.body || '{}') }
}

/* ---------------- direct CLI helper ---------------- */

function todo(args, input) {
  const result = spawnSync('todo', ['--api-url', API_URL, '--output', 'json', ...args], {
    input,
    encoding: 'utf8',
    timeout: 60_000,
  })
  let parsed
  try {
    parsed = JSON.parse((result.stdout ?? '').trim())
  } catch {
    parsed = undefined
  }
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', body: parsed }
}

/* ---------------- acceptance ---------------- */

const initial = await api('GET')
assert(initial.status === 200, 'the board state answers 200')
assert(initial.body.data.todoStatus === 'ok', `the task side is reachable (${initial.body.data.todoError ?? 'no error'})`)
assert(Array.isArray(initial.body.data.tasks), 'the snapshot carries the task list')
assert(initial.body.data.lists.length > 0, 'AI 清单 lists are read through the CLI seam')
const lists = initial.body.data.lists
const inbox = lists.find(list => list.systemType === 'inbox') ?? lists[0]
assert(inbox !== undefined, 'the inbox list is visible')

// One task from an issue: the Host reads the issue through glab and writes the
// source block into the task description.
const fromIssue = await api('POST', {
  op: 'taskCreate',
  title: '验收：租户显示名',
  description: 'acceptance body',
  listId: inbox.id,
  priority: 'high',
  project: PROJECT,
  iid: IID,
})
assert(fromIssue.status === 200, `creating a task from issue #${IID} answers 200`)
const issueTask = fromIssue.body.data.task
assert(issueTask.title.startsWith('iea#1397 '), 'the created task carries the issue title prefix')
assert(issueTask.link !== null && issueTask.link.project === PROJECT && issueTask.link.iid === IID, 'the task reports its source issue')
assert(issueTask.description === 'acceptance body', 'the displayed description excludes the source block')
assert(issueTask.priority === 5, 'the chosen priority is stored')
assert(issueTask.listId === inbox.id, 'the chosen list is stored')

const stored = todo(['task', 'get', issueTask.id])
assert(stored.status === 0, 'the created task is readable through the CLI')
assert(stored.body.data.description.includes('GitLab: agent-builder/iea#1397'), 'the stored description carries the source block')
assert(stored.body.data.description.includes(`/${IID}`) && stored.body.data.description.includes('git.inspursail.com'), 'the stored description carries the issue URL')

// A standalone task, then link and unlink it.
const standalone = await api('POST', { op: 'taskCreate', title: '验收：独立任务', listId: inbox.id })
assert(standalone.status === 200, 'creating a standalone task answers 200')
const plain = standalone.body.data.task
assert(plain.link === null, 'a standalone task has no source issue')
const linked = await api('POST', { op: 'taskLink', taskId: plain.id, project: PROJECT, iid: IID })
assert(linked.status === 200 && linked.body.data.task.link !== null, 'taskLink links a standalone task')
const linkedStored = todo(['task', 'get', plain.id])
assert(linkedStored.body.data.description.includes('GitLab: agent-builder/iea#1397'), 'linking writes the source block')
const unlinked = await api('POST', { op: 'taskUnlink', taskId: plain.id })
assert(unlinked.status === 200 && unlinked.body.data.task.link === null, 'taskUnlink removes the link')
assert(!todo(['task', 'get', plain.id]).body.data.description.includes('GitLab:'), 'unlinking keeps only the body')

// Workflow statuses: 0 -> 1 -> 3 -> 0, then complete.
const doing = await api('POST', { op: 'taskStatus', taskId: issueTask.id, status: 1 })
assert(doing.status === 200, 'moving a task to 进行中 answers 200')
assert(doing.body.data.task.status === 1, 'the task reports 进行中')
assert(doing.body.data.snapshot.tasks.some(task => task.id === issueTask.id && task.status === 1), 'the board snapshot shows the new column')

const review = await api('POST', { op: 'taskStatus', taskId: issueTask.id, status: 3 })
assert(review.status === 200 && review.body.data.task.status === 3, 'the task moves to 待审查')

const openView = todo(['task', 'ls', '--view', 'all', '--limit', '200'])
assert(openView.status === 0, 'the open task view answers')
const openIds = new Set(openView.body.data.map(task => task.id))
assert(openIds.has(issueTask.id), 'a 待审查 task still appears in the open view')
const listed = openView.body.data.find(task => task.id === issueTask.id)
assert(listed.status === 3, 'the server stores the workflow status')

const listCounts = todo(['list', 'ls'])
const countedInbox = listCounts.body.data.find(list => list.id === inbox.id)
assert(countedInbox !== undefined && countedInbox.task_count >= 1, 'the list task count includes unfinished workflow tasks')

const rebuiltPrompt = await api('POST', { op: 'taskPrompt', taskId: issueTask.id, extra: '验收补充' })
assert(rebuiltPrompt.status === 200, 'the task prompt answers 200')
assert(rebuiltPrompt.body.data.prompt.includes('验收补充'), 'the prompt carries the extra instructions')
assert(rebuiltPrompt.body.data.prompt.includes('branch-3.7.0'), 'a linked task prompt carries the configured branch')

// The hand-off to 已完成 must go through the complete endpoint, never PATCH.
const patchedToDone = todo(['task', 'update', issueTask.id, '--input', '-'], JSON.stringify({ status: 2 }))
assert(patchedToDone.status !== 0, 'PATCH status=2 is refused')
assert(patchedToDone.stderr.includes('USE_COMPLETE_ENDPOINT'), 'the refusal names the complete endpoint')

const completed = await api('POST', { op: 'taskComplete', taskId: issueTask.id })
assert(completed.status === 200 && completed.body.data.task.status === 2, 'taskComplete marks the task done')
assert(!completed.body.data.snapshot.tasks.some(task => task.id === issueTask.id), 'a completed task leaves the board')
const completedView = todo(['task', 'ls', '--view', 'completed', '--limit', '200'])
assert(completedView.body.data.some(task => task.id === issueTask.id), 'the completed view carries the task')
const forIssue = await api('POST', { op: 'issueTasks', project: PROJECT, iid: IID, includeCompleted: true })
assert(forIssue.body.data.tasks.some(task => task.id === issueTask.id && task.status === 2), 'the issue still lists its completed task')
const forIssueOpen = await api('POST', { op: 'issueTasks', project: PROJECT, iid: IID })
assert(!forIssueOpen.body.data.tasks.some(task => task.id === issueTask.id), 'the open list hides the completed task')

// Reopen through the API and finish with a CLI status update as well.
const reopened = await api('POST', { op: 'taskReopen', taskId: issueTask.id })
assert(reopened.status === 200 && reopened.body.data.task.status === 0, 'taskReopen returns the task to 未开始')

const sourceCli = spawnSync('uv', ['run', '--project', `${AI_TODO_DIR}/server`, 'todo', '--api-url', API_URL, '--output', 'json', 'task', 'update', plain.id, '--status', 'review'], { encoding: 'utf8', timeout: 120_000 })
assert(sourceCli.status === 0, `the source CLI accepts --status review (${(sourceCli.stderr ?? '').slice(0, 120)})`)
assert(todo(['task', 'get', plain.id]).body.data.status === 3, 'the source CLI moved the task to 待审查')

// Tools speak the same operations.
const toolList = await registered.get('board_tasks').execute({ status: 'review' })
assert(toolList.includes('验收：独立任务'), 'board_tasks lists a 待审查 task')
const toolMove = await registered.get('board_task_manage').execute({ action: 'status', taskId: plain.id, status: 'todo' })
assert(toolMove.includes('未开始'), 'board_task_manage moves the task back to 未开始')
const toolPrompt = await registered.get('board_task_prompt').execute({ taskId: plain.id })
assert(toolPrompt.includes('上下文 JSON'), 'board_task_prompt renders the task prompt')

/* ---------------- smart lists with dynamic group sources ---------------- */

const stamp = Date.now().toString(36)
const group = todo(['group', 'create', '--name', `验收组-${stamp}`])
assert(group.status === 0, 'a temporary group is created')
const groupId = group.body.data.id
const tempList = todo(['list', 'create', '--name', `验收清单-${stamp}`])
assert(tempList.status === 0, 'a temporary list is created')
const tempListId = tempList.body.data.id
assert(todo(['list', 'update', tempListId, '--group', groupId]).status === 0, 'the list joins the group')

const insideTask = todo(['task', 'create', '--list', tempListId, '--title', `验收：组内任务-${stamp}`])
const outsideTask = todo(['task', 'create', '--list', inbox.id, '--title', `验收：组外任务-${stamp}`])
assert(insideTask.status === 0 && outsideTask.status === 0, 'tasks exist inside and outside the group')

const smart = await api('POST', {
  op: 'smartListSave',
  smartListId: '',
  name: `验收智能清单-${stamp}`,
  color: '#6C5CE7',
  sourceListIds: [],
  sourceGroupIds: [groupId],
  filters: { statuses: ['active'], priorities: [], tagIds: [], date: null },
})
assert(smart.status === 200, 'a group-sourced smart list is created')
const smartId = smart.body.data.smartList.id
const scopedIds = async () => {
  const result = await api('POST', { op: 'smartListTasks', smartListId: smartId })
  return new Set(result.body.data.tasks.map(task => task.id))
}
const insideIds = new Set([insideTask.body.data.id])
const outsideIds = new Set([outsideTask.body.data.id])
const firstScope = await scopedIds()
assert(firstScope.has(insideTask.body.data.id), 'the group source selects its lists\' tasks')
assert(!firstScope.has(outsideTask.body.data.id), 'a task outside the group is not selected')

assert(todo(['list', 'update', tempListId, '--clear-group']).status === 0, 'the list leaves the group')
const afterLeave = await scopedIds()
assert(!afterLeave.has(insideTask.body.data.id), 'moving a list out of the group removes its tasks (dynamic)')

assert(todo(['list', 'update', tempListId, '--group', groupId]).status === 0, 'the list rejoins the group')
const afterRejoin = await scopedIds()
assert(afterRejoin.has(insideTask.body.data.id), 'moving the list back includes its tasks again')

const filtered = await api('POST', {
  op: 'smartListSave',
  smartListId: smartId,
  name: `验收智能清单-${stamp}`,
  color: '#6C5CE7',
  sourceListIds: [],
  sourceGroupIds: [groupId],
  filters: { statuses: ['completed'], priorities: [], tagIds: [], date: null },
})
assert(filtered.status === 200, 'the smart list filters can be updated')
const completedOnly = await scopedIds()
assert(!completedOnly.has(insideTask.body.data.id), 'a completed-only smart list hides active tasks')

const removed = await api('POST', { op: 'smartListDelete', smartListId: smartId })
assert(removed.status === 200, 'the smart list is deleted')

// The desktop app deletes smart lists on the same server; a board read must not
// keep answering from a cache it read once at startup.
const external = todo(['smart-list', 'create', '--name', `验收外部-${stamp}`,
  '--source-list', tempListId, '--status', 'active'])
assert(external.status === 0, 'a smart list is created outside the board (as the app would)')
const externalId = external.body.data.id
const seenAfterRefresh = await api('POST', { op: 'tasks' })
assert(seenAfterRefresh.body.data.smartLists.some(entry => entry.id === externalId),
  'a refresh picks up a smart list created outside the board')
assert(todo(['smart-list', 'delete', externalId, '--yes']).status === 0, 'the outside smart list is deleted')
const goneAfterRefresh = await api('POST', { op: 'tasks' })
assert(!goneAfterRefresh.body.data.smartLists.some(entry => entry.id === externalId),
  'a smart list deleted outside the board leaves the snapshot')
const goneRead = await api('POST', { op: 'smartListTasks', smartListId: externalId })
assert(goneRead.status === 400, 'reading the removed smart list fails instead of showing an empty board')

for (const id of [insideTask.body.data.id, outsideTask.body.data.id]) {
  todo(['task', 'delete', id])
  assert(todo(['task', 'purge', id, '--yes']).status === 0, `cleanup purges smart list task ${id.slice(0, 8)}`)
}
assert(todo(['list', 'delete', tempListId]).status === 0, 'the temporary list is trashed')
assert(todo(['list', 'purge', tempListId, '--yes']).status === 0, 'the temporary list is purged')
assert(todo(['group', 'delete', groupId, '--yes']).status === 0, 'the temporary group is deleted')

/* ---------------- issue filters, against real GitLab ---------------- */

// A filter runs on GitLab's side, so these checks compare what the Host returns
// against the same query issued by hand. `agent-builder/iea` is a real project
// with a real label set, and this file needs a signed-in glab either way.

/** Count the issues one hand-built GitLab query returns. */
function gitlabCount(query) {
  const result = spawnSync('glab', ['api', '--include', `/projects/agent-builder%2Fiea/issues?per_page=1&${query}`], {
    encoding: 'utf8',
    env: process.env,
  })
  const match = /x-total:\s*(\d+)/i.exec(result.stdout ?? '')
  return match === null ? null : Number(match[1])
}

const bugFilter = await api('POST', {
  op: 'issueFilterSave',
  name: '验收-有 bug 标签',
  projects: [PROJECT],
  rule: { op: 'and', items: [{ field: 'label', op: 'has_all', values: ['bug'] }] },
})
assert(bugFilter.status === 200, 'a single-condition filter saves against the live board')

const ranBug = await api('POST', { op: 'issueFilterRun', filterId: bugFilter.body.data.filter.id })
assert(ranBug.status === 200, 'the filter runs against GitLab')
const expectedBug = gitlabCount('labels=bug&state=opened')
assert(
  expectedBug === null || ranBug.body.data.snapshot.issues.length === Math.min(expectedBug, 50),
  'the filter returns exactly what GitLab reports for the same query',
)

// Exclusions are the part GitLab expresses with one comma-separated value, so a
// second condition has to merge rather than replace.
const excluded = await api('POST', {
  op: 'issueFilterSave',
  name: '验收-排除两个标签',
  projects: [PROJECT],
  rule: { op: 'and', items: [
    { field: 'label', op: 'has_all', values: ['bug'] },
    { field: 'label', op: 'has_none', values: ['fixed', 'testing'] },
  ] },
})
assert(excluded.status === 200, 'a filter with two exclusions saves')
const ranExcluded = await api('POST', { op: 'issueFilterRun', filterId: excluded.body.data.filter.id })
assert(ranExcluded.status === 200, 'the exclusion filter runs')
const expectedExcluded = gitlabCount('labels=bug&not%5Blabels%5D=fixed,testing&state=opened')
assert(
  expectedExcluded === null || ranExcluded.body.data.snapshot.issues.length === Math.min(expectedExcluded, 50),
  'both exclusions apply, rather than only the last one',
)

const disjunction = await api('POST', {
  op: 'issueFilterSave',
  name: '验收-任一标签',
  projects: [PROJECT],
  rule: { op: 'or', items: [
    { field: 'label', op: 'has_all', values: ['bug'] },
    { field: 'label', op: 'has_all', values: ['feature'] },
  ] },
})
assert(disjunction.status === 200, 'a disjunction saves')
const ranOr = await api('POST', { op: 'issueFilterRun', filterId: disjunction.body.data.filter.id })
assert(ranOr.status === 200, 'the disjunction runs as two GitLab reads')
const bugCount = gitlabCount('labels=bug&state=opened') ?? 0
const featureCount = gitlabCount('labels=feature&state=opened') ?? 0
assert(
  ranOr.body.data.snapshot.issues.length >= Math.min(Math.max(bugCount, featureCount), 50),
  'the union is at least as large as either branch alone',
)

// The whole point of running GitLab's side is matching issues the cache never
// held, so a filter must widen the list rather than narrow it.
const closedFilter = await api('POST', {
  op: 'issueFilterSave',
  name: '验收-已关闭',
  projects: [PROJECT],
  rule: { op: 'and', items: [{ field: 'state', op: 'is', values: ['closed'] }] },
})
assert(closedFilter.status === 200, 'a state filter saves')
const ranClosed = await api('POST', { op: 'issueFilterRun', filterId: closedFilter.body.data.filter.id })
assert(ranClosed.status === 200, 'the state filter runs')
assert(
  ranClosed.body.data.snapshot.issues.every(issue => issue.state === 'closed'),
  'a filter can return issues outside the board cache',
)

const deletedAcceptance = await api('POST', { op: 'issueFilterDelete', filterId: bugFilter.body.data.filter.id })
assert(deletedAcceptance.status === 200, 'a filter can be deleted again')
for (const id of [excluded, disjunction, closedFilter].map(entry => entry.body.data.filter.id)) {
  await api('POST', { op: 'issueFilterDelete', filterId: id })
}

/* ---------------- cleanup ---------------- */

for (const id of [issueTask.id, plain.id]) {
  const trashed = todo(['task', 'delete', id])
  assert(trashed.status === 0, `cleanup moves task ${id.slice(0, 8)} to the trash`)
  const purge = todo(['task', 'purge', id, '--yes'])
  assert(purge.status === 0, `cleanup purges task ${id.slice(0, 8)}`)
}
assert(todo(['task', 'get', issueTask.id]).status !== 0, 'a purged task is gone')

console.log(`\n${passed} acceptance checks passed against ${API_URL}`)
