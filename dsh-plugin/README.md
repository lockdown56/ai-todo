# Task board

A DeepSeek Harness bundle that puts an **AI 清单 task board** in the Web GUI, with
GitLab issues as the tasks' source. The same task list is then reachable from the
assistant through tools.

- **Pinned sidebar entry** — the board's global panel row lives in the sidebar's
  scrolling panel list, so it scrolls out of sight once enough workspaces are
  listed. A second control sits in the fixed part of the sidebar, beside **New
  session** (and in the rail on the Web build): it opens the board from
  anywhere, and pressing it again while the board is open returns to the
  conversation. On Desktop, where collapsing hides the whole column, the board
  is still reachable from the panel list. The panel-list row stays registered
  for discovery.
- **Tasks view** — the default view. Three workflow columns (未开始 / 进行中 /
  待审查) list every unfinished AI 清单 task; a card shows its list, priority, due
  date, checklist progress, and the GitLab issue it came from. A task can move
  between the states, be completed or reopened, be edited (title, description,
  list, priority, due date), be linked to or unlinked from an issue, and generate
  a prompt that starts a DSH session. Tasks without an issue work the same way.
  While creating one, **Also create a GitLab issue** puts the task's title and
  description into a new issue of the chosen project and links the two; the
  assistant has the same option through `board_task_manage` (`createIssue`).
  The header remembers the tab you last used, so a reload reopens the board on
  the same view instead of always returning to Tasks.
- **Smart lists** — one toolbar dropdown scopes the board: the AI 清单 smart
  lists are listed above a divider, the individual lists below it. The choice is
  kept in the browser, so a page refresh restores it; it is view state rather
  than profile configuration, which is why picking a scope never restarts the
  Host. The same view can create, edit, or delete smart lists. A smart list draws
  from individual lists and from whole list groups; a group source is dynamic, so
  a list added to the group later is included without editing the smart list.
  Filters cover task status, priority, tags, and due date. A remembered scope
  that was deleted in AI 清单 falls back to every task and says so.
- **Shared with AI 清单** — the board reads the same server the AI 清单 desktop
  app writes to. The Tasks view reads the AI 清单 API again every 30 seconds
  while the page is visible, and the toolbar's refresh does the same on demand,
  so a task, list, or smart list created or deleted in AI 清单 shows up here
  without restarting the Host. A smart-list scope is re-read alongside the board,
  so its cards follow the same server. A scope that no longer exists falls back
  to every task.
- **Issues view** — the GitLab side. Read issues through the Host's `glab`, filter
  by project, state, assignee, or title, read one issue with its recent comments,
  edit the title and description, add or remove labels, change the assignee and
  milestone, close or reopen it, and post a comment. Each row's `⋯` menu creates a
  task for that issue, adds a label, closes or reopens it, and copies the link.
- **Issue filters** — the toolbar's first control, with the whole saved set
  managed from **More** at the toolbar's right end: that panel lists every filter
  with its rule and switches, edits, or deletes one. A filter is a saved rule tree
  of `and` / `or` groups whose conditions cover labels (all / any / none),
  assignee, author, milestone, state, due date, update and creation time, search
  text, confidentiality, issue type, and issue numbers. It is edited in a dialog
  on the board — no configuration file — and it runs on GitLab's side, so it
  matches issues the board has never synced. Combining rules into one read is
  GitLab's own limit: `or` becomes one query per branch, and the reads are merged
  and deduplicated.
  On a phone the list owns the screen and tapping an issue opens its detail full
  screen, with a **Back to list** control above it.
- **Prompt and session** — an issue prompt and a task prompt are rendered from
  their own templates; either can start a DSH session in the matching workspace
  with the prompt prefilled.
- **Assistant conversation** — **Ask assistant** in the header opens a
  conversation in a right-hand column of the board, in the board's default
  workspace. Several conversations can be open at once: the picker switches
  between them, **End conversation** archives the active one, and a reload
  reconnects to the remembered list.
- **Agent tasks** — the **Agents** view groups the runs agents report into
  **Awaiting decision**, **Running**, and **Completed** columns. Each card shows
  the run title, source, workspace, and update time, with the user's checklist
  under the title: items can be added, renamed in place, checked off, and the
  header collapses the list (the choice is remembered per run). The checklist is
  stored with the run in AI 清单 and never changes the run's status or version.
  **Complete** moves a waiting card to **Completed**. The board saves the
  completion on its Host. A Codex hook running under the same account on that
  Host and using the same AI 清单 API address starts a new run on the next
  session start or new prompt.
- **Actions view** — SOPs defined in the row configuration. A *flow* action runs
  its shell steps on the Host one by one, stops at a `confirm` step until someone
  clicks, and streams each step's output; a *session* action opens a conversation
  in its workspace with the SOP prefilled. An action without a workspace uses the
  board's default workspace.
- **Agent tools** — `gitlab_board_sync`, `gitlab_issues`, `gitlab_issue`,
  `gitlab_issue_prompt`, `gitlab_issue_comment`, `board_tasks`,
  `board_task_manage`, `board_task_prompt`, `board_smart_lists`,
  `gitlab_issue_filters`, `board_actions`, and `board_action_manage` share one
  implementation with the page.

## Requirements

GitLab is read through the `glab` CLI, which must be installed and signed in. Its
credentials stay in glab's own store: this plugin never reads, stores, or
forwards a GitLab token.

```bash
glab auth login --hostname git.inspursail.com
```

AI 清单 is called over HTTP, not through the `todo` CLI. The token for that comes
from the CLI's credential store, `~/.config/todolist/auth.json`, which keeps one
entry per API address. Point `todoApiUrl` at the address you want and sign in
once with an API key:

```bash
todo auth login --api-url http://49.232.207.97:8000 --api-key <key>
```

The board uses the `api_key` of that entry. A JWT entry is not used: it expires
and rotates its refresh token on every use, so serving one from here would need a
write-back to the store and could race another reader. With only a JWT entry the
task side reports that it is not signed in, and the command above is the fix.
Because an API key carries no rotation, every task read runs concurrently, so a
full board state is one round of parallel requests.

Smart lists need the group-source migration (`20261124_0009`) on the AI 清单
server. Against an older server, a smart list with group sources is refused on
save, and the selector keeps showing only what the server reports.

The three workflow statuses (进行中 / 待审查) need the AI 清单 server that ships
migration `20261123_0008`. Against an older server, tasks stay in 未开始 and a
status change reports that the server needs upgrading; everything else (create,
edit, link, complete) keeps working.

## DSH runs

The Host reports DSH session turns, interruptions, titles, and archives, plus
user questions and approvals that pause a turn, to the Agent tasks board. A card
waits in **Awaiting decision** while DSH needs the user's answer or approval and
returns to **Running** once the wait settles.

A DSH card carries **Open session**, which selects that session in the main DSH
view. The control is offered only when the card names a local session. When the
session is archived or has left the session list, pressing it reports why
instead of navigating. See the [DSH Hook setup guide](hooks/dsh/README.md).

## Codex runs

The **Agent tasks** tab groups runs from the same AI 清单 account into
**Running**, **Awaiting decision**, and **Completed**. Each Codex session shows
one card with its current status, title, and workspace. Active cards are ordered
by most recent update, and completed runs are ordered by completion time with
30 runs per page. **Load more** at the bottom of **Completed** appends the next
page. Cards move to the matching column when refreshed. The view refreshes every
3 seconds while visible. Both the timer and the toolbar refresh read only
agent runs.

A card whose run reports a Codex thread carries **Open in Codex**, a
`codex://threads/<thread id>` link the browser hands to the Codex app installed
on this machine. The link needs a thread UUID: a card whose session reference is
shaped differently, or a Codex without the desktop app, offers no working
target, so the control is left off when there is no UUID. On a machine without
the app the browser reports that it has no handler.

For installation, Hook registration, credentials, and troubleshooting, see
the [Codex Hook setup guide](hooks/codex/README.md).

Submitting a user prompt reports **Running**. Opening or resuming a session synchronizes the existing card title. Ending a turn or
interrupting it reports **Awaiting decision**. Sending a prompt to a paused session
continues the same card. Codex's `SessionEnd` event moves the run to
**Completed**. Use **Complete** to move a waiting card to **Completed**
from the board. Sending a prompt after completing a card on the board starts a new run. When Codex supplies a transcript path and turn ID, a background observer reconciles completed or aborted turns and retries failed reports. On Linux it also detects the owning Codex process exiting. Clients without these fields rely on lifecycle hooks. The
[Codex Hooks guide](https://developers.openai.com/codex/hooks) lists when each
event fires.

The hook reads the session title from Codex's local session index, falling back to the local thread database. A card uses
the workspace and session ID until a title appears. On subsequent lifecycle
events, the hook synchronizes changes to the same run. Title updates require
AI 清单 CLI and server versions that support `todo agent rename`. A board
running under the same local account also reads the session index when it
refreshes, so cards there display the current title as soon as it is available.

To verify the hook independently against the installed CLI, run
`python3 tests/test_codex_hook.py`. The test uses a local fixture API and
temporary Codex configuration.

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `gitlabHost` | `git.inspursail.com` | GitLab host glab talks to. |
| `glabCommand` | `glab` | glab executable name or absolute path. |
| `timeoutMs` | `30000` | Deadline for one glab invocation, 5000–120000. |
| `maxIssues` | `300` | Most issues kept per read, 1–2000. |
| `autoSyncOnOpen` | `true` | Sync issues once when the Issues view opens with an empty cache. |
| `defaultState` | `opened` | Issue state filter sent to GitLab: `opened`, `closed`, or `all`. |
| `template` | built-in | Issue prompt template; empty keeps the built-in text. |
| `scope` | `list` | `all` reads every project you can see in one query; `list` reads only `projects`. |
| `assignee` | (empty) | `me` reads only issues assigned to the signed-in user; empty reads every issue. |
| `defaultWorkspacePath` | (empty) | Workspace a board-started session uses. A missing directory is created and registered at activation; `~` is expanded against the Host home. |
| `projects` | — | Optional per-project `path`, `branch`, and `workspaceId`. |
| `todoEnabled` | `true` | `false` turns the whole task side off. |
| `todoApiUrl` | (empty) | AI 清单 API address; empty uses `http://127.0.0.1:8000`. The `api_key` for this exact address comes from the `todo` credential store. |
| `todoList` | (empty) | Default list for new tasks, by name or UUID; empty uses 收集箱. |
| `todoPriority` | `none` | Default priority: `none`, `low`, `medium`, or `high`. |
| `todoTimeoutMs` | `15000` | Deadline for one AI 清单 request, 3000–60000. |
| `todoTitlePrefix` | `true` | Prefix a task created from an issue with `iea#1397 `. |
| `taskTemplate` | built-in | Task prompt template; empty keeps the built-in text. |
| `actions` | `[]` | SOPs the Actions view runs; see [Actions](#actions). |
| `issueFilters` | `[]` | Saved Issue-view filters. Written by the board's filter dialog and by `gitlab_issue_filters`; a volatile field, so a save does not restart the plugin row. |

The issue prompt template accepts `project`, `projectName` (the repository name
without its group), `branch`, `iid`, `title`, `reference`, `url`, `state`,
`milestone`, `labels`, `assignees`, `description`, and `prompt`. The built-in
issue prompt names the repository, the issue reference, and the issue fields,
and leaves the assignee, the issue URL, and the branch out so the text can leave
this machine. The task prompt template accepts `title`, `description`, `list`,
`status`, `priority`, `due`, `project`, `branch`, `issue`, `url`, and `prompt`.

## Usage

### Tasks

1. Open **Task board** in the sidebar; it lands on the Tasks view.
2. Press **New task** for a standalone task; tick **Also create a GitLab issue**
   to have the board create the issue in the chosen project and link it. Or open
   the Issues view and use a row's `⋯ → Create task` to prefill a task from an
   existing issue.
3. Click a card to open its drawer: move it between the three states, edit it,
   link or unlink an issue, generate the prompt, or start a session.
4. Completing a task removes it from the board; its issue still lists it in the
   Issue view when **Show completed** is on.
5. Pick a smart list in the toolbar to scope the board, or press **New/Edit smart
   list** to change its sources (lists or whole groups) and filters.

### Actions

1. Switch to **Actions** and pick an action.
2. **Flow** — press **Run**; each step's script, live output, and the
   confirmation gate appear in place. **Stop** ends a running or waiting run.
3. **Session** — press **Open session**; the SOP is prefilled into a draft in the
   action's workspace, so you review it before sending.
4. Press **Define with assistant** to open a session that writes a new definition
   for you; review the steps, then run it from the tab.

### Issues

1. Switch to **Issue** and press the refresh icon (the first visit reads
   automatically when the cache is empty).
2. Narrow the list with the project, state, assignee, and title controls.
3. Pick an issue to read it, then edit, label, assign, or comment as needed.
4. Narrow the list with a saved filter from the toolbar's first dropdown, or
   press **New filter** to build one: pick a field, its relation, and its values,
   add conditions, and nest groups when you need `(A and B) or C`.
5. Press **More** at the toolbar's right end to open the filter manager: it lists
   every saved filter with its rule, and switches, edits, or deletes any of them
   without going back to the dropdown first.
6. Use **Generate prompt** and **Start DSH session** for a GitLab-driven session.

### Assistant

1. Press **Ask assistant** in the header on any view. The conversation opens in
   a right-hand column of the board, in the board's default workspace.
2. Talk to it there; the column keeps its history while you switch views or
   scroll the board.
3. **Back to issues** collapses the column without ending the conversation; the
   picker in the header reopens it, or switches to another one.
4. **End conversation** archives the session this board opened it with.

## Actions

An action is either a deterministic flow the Host runs or a prompt opened as a
session. Both are defined in the row configuration, and the assistant edits the
same definitions through `board_action_manage`.

```yaml
actions:
  - id: release-iea-172
    kind: command            # default; "session" is the other kind
    name: 发布 iea 到 172
    workspaceId: ''          # empty: use defaultWorkspacePath
    cwd: ''                  # subdirectory of the workspace root
    env:
      TARGET: '172'
    steps:
      - name: 构建镜像
        run: |
          glab api -X POST 'projects/:id/pipeline' --input - >"$ACTION_RUN_DIR/pipeline.json"
          python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["id"])' \
            "$ACTION_RUN_DIR/pipeline.json" >"$ACTION_RUN_DIR/pipeline-id"
      - name: 等待构建
        run: python3 ~/.agents/skills/dev-toolkit/scripts/wait-job.py "$(cat "$ACTION_RUN_DIR/pipeline-id")"
        timeoutMs: 1800000
      - name: 确认发布
        confirm: 流水线通过后确认发布
      - name: 滚动更新
        run: ssh "$TARGET" "kubectl -n iea set image deploy/iea iea=$(cat "$ACTION_RUN_DIR/image")"

  - id: triage-iea-bugs
    kind: session
    name: 处理待审 bug
    prompt: |
      按下面顺序处理指派给我的 bug：
      1. glab issue list --assignee me --label bug
      2. 逐个复现并定位
      3. 每个修完贴一条评论
```

| Field | Applies to | Meaning |
|---|---|---|
| `id` | both | Optional; derived from `name`. Two actions cannot share one. |
| `kind` | both | `command` (default) or `session`. |
| `name` | both | Display name, unique on the board. |
| `description` | both | One line shown in the detail pane. |
| `workspaceId` | both | Workspace the action runs in; empty uses `defaultWorkspacePath`. A named workspace that no longer exists makes the action unrunnable instead of silently falling back. |
| `cwd` | command | Directory relative to the workspace root; empty uses the root. |
| `env` | command | Extra variables for every step. |
| `steps` | command | 1–20 steps; each is `run` (a shell script) or `confirm` (a message), with an optional `timeoutMs` (default 10 minutes). |
| `prompt` | session | SOP text prefilled into the session draft. |
| `agentPreset` | session | Optional agent preset for the opened session. |

A run executes steps in order and stops at the first failure; the remaining steps
report `skipped`. Every step receives `ACTION_ID`, `ACTION_NAME`, `ACTION_RUN_ID`,
`ACTION_RUN_DIR` (a per-run scratch directory), `ACTION_WORKSPACE`,
`ACTION_STEP_INDEX`, and `ACTION_STEP_NAME`. The run record keeps the last 20 runs
per action in Host memory, so a restart clears history along with the caches.

## Task and issue linkage

- A task created from an issue gets the title prefix `iea#1397 ` and a source
  block at the end of its description:
  ```
  ---
  GitLab: agent-builder/iea#1397
  https://git.inspursail.com/agent-builder/iea/-/issues/1397
  ```
- The block is the association: the board parses it to show the source badge and
  to list the tasks an issue owns. Editing the description in AI 清单 and removing
  the block therefore unlinks the task.
- One issue may own several tasks. Closing an issue never completes its tasks; the
  task drawer and the issue detail instead show that the two disagree.

## How it works

| Half | Source | Responsibility |
|---|---|---|
| Host | [`src/host/`](src/host/) | glab execution, the AI 清单 HTTP client, the issue and task caches, edits and comments, prompt rendering, the action runner, `/task-board/api`, and the twelve tools. |
| Client | [`src/client/`](src/client/) | Three-view main panel, the panel-list icon, and the pinned sidebar action; renders the snapshot and posts actions to the Host API. |
| Bundle | [`cordis.patch.yml`](cordis.patch.yml) | Inserts the `task-board` row that mounts both halves. |

Both caches live in Host memory, so a restart reads again; only the configuration
is written to the profile. Descriptions and comments render as plain text.

Editing the configuration restarts the plugin row, which stops a running action
and reports it as cancelled; the Actions view says so before a save.

## Development

The package builds with [tsdown](https://tsdown.dev). Two artifacts land in `lib/`,
and both are what the Host loads:

| Artifact | Built from | Shape |
|---|---|---|
| `lib/index.js` | `src/host/index.ts` | Plain ESM, no runtime imports. |
| `lib/client.js` | `src/client/index.tsx` | The browser module system's lazy factory: one `window.__ModuleLoader__.load({ id, factory })` call. |

```bash
pnpm install          # once: tsdown, TypeScript, and the DSH client types
pnpm run build        # emit lib/
pnpm run typecheck    # tsc --noEmit
pnpm test             # build, then run tests/smoke.mjs
pnpm run dev          # rebuild on change
```

The sources under `src/` are the ones to edit; `lib/` is generated. A linked
install reads `lib/`, so **rebuild after every change**. React is not bundled: the
factory receives it from the page's module table.

After a rebuild, a Client change is picked up by the running page
(`dsh-client-hmr` stat-polls the bundle), while a **Host change needs a restart**
of the DSH process.

## Local checks

```bash
node tests/smoke.mjs                          # fixtures only: manifest, Host API, tools, Client render
GLAB_LIVE=1 node tests/smoke.mjs               # also reads real issues through glab (read-only)
GLAB_LIVE=1 TODO_LIVE=1 TODO_API_URL=http://49.232.207.97:8000 node tests/smoke.mjs  # and real tasks
node tests/acceptance.mjs                      # live end-to-end against a local AI 清单 backend
python3 tests/test_codex_hook.py               # Codex/OpenCode/Qoder and DSH hook fixtures
python3 tests/test_dsh_hook.py                 # DSH question/approval wait transitions
```

`tests/acceptance.mjs` mounts the real Host half with a fake Cordis context, runs
the real `glab` CLI, calls the real AI 清单 API, and drives the real HTTP route. It
needs the AI 清单 repository started with `docker compose up --build -d` (the API
container runs `alembic upgrade head` itself), the `todo` CLI signed into
`http://127.0.0.1:8000` so its credential store holds that address, and a
signed-in `glab`. It creates a task from an issue,
a standalone task, moves them through 未开始 / 进行中 / 待审查, links and unlinks
an issue, completes and reopens, checks the prompt, exercises a group-sourced
smart list (including a list moving in and out of the group), and purges what it
created.

`tests/smoke.mjs` loads the built halves, drives the real Host API against
fixture-backed fake Cordis services for glab and a stubbed AI 清单 API, and
renders the real page component. It targets `lib/`, so run `pnpm run build` first — which `pnpm test`
does for you.

### OpenCode and Qoder hooks

See the [OpenCode setup guide](hooks/opencode/README.md) and
[Qoder setup guide](hooks/qoder/README.md) to report sessions to the Agent tasks board.
