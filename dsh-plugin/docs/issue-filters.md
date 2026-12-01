# Issue 智能筛选设计

> 状态：已实现（Host 与 Client 双侧），`pnpm run typecheck` 与 `pnpm test` 通过，
> 并在真实 GitLab 上验证过读取语义。

## 1. 目标

Issue 视图增加**智能筛选**：用户可以把一组筛选规则存下来（例如"我的、还没修的 bug"＝标签含 `bug` 且 不含 `fixed`、指派给我、状态打开），在工具栏一键切换。规则跨浏览器共享，助手也能读写。

完成状态：

- 工具栏的筛选下拉列出全部已保存筛选，选中即以该筛选的结果作为 Issue 列表。
- 工具栏最右侧的 **更多** 打开筛选管理面板：一次看全所有筛选及其规则，在这里切换、新建、编辑、删除。
- 筛选在页面上直接新建、编辑、删除，不需要改配置文件：规则是支持 `且 / 或` 嵌套的树，条件包含标签、指派、作者、里程碑、状态、日期、搜索等。
- 选中项记在浏览器，刷新页面后仍停在同一筛选。
- 助手能列出、校验、创建、修改、删除筛选，也能用某条筛选（或临时规则）触发一次 GitLab 读取。
- 保存筛选不中断当前会话：进行中的 action、助手对话、看板本身都不重启。
- 不配置任何筛选时，Issue 视图行为与现在完全一致。

**范围外**：任务视图的智能清单（已由 AI 清单服务提供）；按筛选批量改 issue；筛选结果导出。

## 2. 业务流

筛选的求值发生在 GitLab 一侧：选中筛选 → 展开为若干条 GitLab 查询 → 回填 issue 缓存 → 页面渲染。本地不再做规则匹配。

```mermaid
flowchart TD
  A[用户在工具栏选中筛选] --> B{缓存里的结果\n与当前规则一致?}
  B -- 是 --> H[渲染缓存]
  B -- 否 --> C[把规则树展开成若干合取式]
  C --> F[每个合取式 × 每个读取目标\n各发一次 glab 查询]
  F --> G{有查询失败?}
  G -- 是 --> I[保留上一次结果并报错\n错误里指出是哪条规则]
  G -- 否 --> J[按 project#iid 去重、按更新时间倒序\n截断到上限并回填缓存]
  J --> H
```

规则树在保存和读取前都先过同一套校验（见 6.2），因此走到"展开成合取式"这一步时必定至少剩下一个合取式；自相矛盾、超出读取预算这类问题在提交时就已返回错误。

保存筛选走另一条路：对话框或工具提交 → 校验规则并展开 → 通过 config editor 写入 `issueFilters` → volatile 提交把新值送到运行中的实例 → 页面重跑当前筛选。整个过程不重挂插件行。

## 3. 业务规则

### 3.1 规则树

一个筛选由**规则树**加读取目标组成。

- 分组节点：`{ op: "and" | "or", items: [节点…] }`。
- 条件节点：`{ field, op, values: [值…], in?: ["title" | "description"] }`。
- 根节点是一个分组。保存时每个分组至少一项，空分组与缺值的条件都算未完成，就地报错，不触发读取。
- 深度上限 4（根为第 1 层），节点总数上限 20。
- `and` 与 `or` 可以任意嵌套；同层混用由用户显式选择 `op`，不存在的"混合分组"由嵌套表达。

### 3.2 条件与 GitLab 参数

`or` 在 GitLab REST 里没有对应参数（实测 `or[...]` 这类参数会被静默忽略），所以规则树先展开成**析取范式（DNF）**：若干个合取式，结果取并集。这样每个合取式都只是 GitLab 支持的单一维度与逻辑与。

**每次全局读取都显式带上 `scope`**：`/issues` 在不写 `scope` 时默认按 `created_by_me` 求值，会把"指派给我但不是我写的"issue 静默丢掉。因此全局端点由合取式条件决定取值——`assignee is me` 发 `scope=assigned_to_me`，其余一律发 `scope=all`；同一个查询只出现一次 `scope`。项目端点没有这个参数，仍用解析出的用户名代替。

| `field` | `op` | GitLab 参数（一个合取式内） | 约束 |
|---|---|---|---|
| `state` | `is` | `state` | 值限 `opened` / `closed` / `all`；未给时继承 `defaultState` |
| `label` | `has_all` | `labels=a,b` | 逗号即"同时具备"；标签名含逗号时保存期报错 |
| `label` | `has_none` | `not[labels]=a,b` | 逗号即"一个都没有"；必须写成一条逗号值，重复参数只有最后一个生效 |
| `label` | `has_any` | — | REST 无法表达，展开为 N 个合取式，每个取一个标签 |
| `assignee` | `is` | `assignee_username=<u>`；`me` 用 `scope=assigned_to_me` | 一个合取式只能一个值 |
| `assignee` | `is_none` | `assignee_id=None` | |
| `assignee` | `is_any` | `assignee_id=Any` | |
| `assignee` | `has_none` | `not[assignee_username]=<u>` | 一个合取式只能一个值；多值会被 GitLab 静默忽略 |
| `author` | `is` / `has_none` | `author_username` / `not[author_username]` | 同上，一个合取式只能一个值 |
| `milestone` | `is` | `milestone` | 里程碑标题；标题含逗号时保存期报错 |
| `milestone` | `has_none` | `not[milestone]=<title>` | 一个合取式只能一个值 |
| `milestone` | `is_none` / `is_any` | `milestone=None` / `milestone=Any` | 通配值没有否定形式 |
| `due` | `is` | `due_date` | `0` `/` `any` `/` `today` `/` `tomorrow` `/` `overdue` `/` `week` `/` `month` `/` `next_month_and_previous_two_weeks` |
| `updated` | `after` / `before` | `updated_after` / `updated_before` | ISO-8601；只写日期也接受 |
| `created` | `after` / `before` | `created_after` / `created_before` | 同上 |
| `search` | `contains` | `search` + `in` | 少于 3 个字符匹配不到任何 issue；一个合取式只能一条 |
| `confidential` | `is` | `confidential` | `true` / `false` |
| `type` | `is` | `issue_type` | `issue` / `incident` / `test_case` / `task` |
| `iids` | `has_all` | `iids[]=1&iids[]=2` | 仅在筛选只有一个读取目标时允许 |
| `iids` | `has_none` | `not[iids][]=1&…` | 同上 |

`iids` 的编号是项目内序号，跨项目会命中每个项目里同号的 issue；因此它要求筛选恰好指定一个读取目标，`all` 作用域下必须用 `projects` 收窄到一个项目，否则保存期报错。

**合取式内的唯一性**：`label` 与 `iids` 的取值在一组合取式里自由求并（`has_all` 的标签集合并、`has_none` 的排除集合并）。其余维度在一个合取式里最多一个正向值和一个否定值：

- 两个不同的正向值：同一维度不可能同时成立，整个合取式判为不可满足并丢弃。
- 两个不同的否定值：`label` 用逗号求并即可；`assignee`、`author`、`milestone` 的否定形式都只接受单值，重复参数只有最后一个生效，所以这是**保存期错误**，提示把排除项拆成 `or` 分支（或按语义写成嵌套 `and`）。

`label has_any` 永远在展开前处理，不会出现在合并后的合取式里：每个分支只取一个标签。`search` 是单值维度，一个合取式里出现两条 `contains` 同样是保存期错误，因为 GitLab 一次只接受一个 `search`。

### 3.3 规则树到合取式的展开

1. 自底向上分配 `and`：`and` 的子项各自展开成合取式集合后做笛卡尔积，逐合并为一个合取式。
2. `or` 的子项展开结果直接取并集。
3. 合并两个合取式时逐维度合并，规则见 3.2 的"合取式内的唯一性"：`label` 与 `iids` 的取值求并，其余维度相同值去重、不同值判为不可满足。
4. 丢弃不可满足的合取式。仍有剩余时照常保存——`or` 里的一条分支自相矛盾只意味着该分支永不命中。全部都不可满足时**保存期报错**，点名其中一对矛盾条件，因为这样的筛选永远为空、几乎必然是写错了。

扩展开销必须可预算，两条上限都在**保存**时校验并按实际数量报错，不等到用户点击才失败：

- 合取式数量 ≤ 6。
- 读取次数 = 合取式数 × 读取目标数 ≤ 12。`label has_any` 与 `or` 都会放大合取式数量，这条上限把"标签 A 或 B 或 C"这类规则的代价显式化。

### 3.4 读取目标

`projects` 是筛选自己的字段（`string[]`），决定这次读取落在哪些项目上，不进入规则树——项目作为树内条件会让"跨项目取并集"和"按目标分页"纠缠在一起，收益不抵复杂度。

| 行的 `scope` | `projects` 为空 | `projects` 非空 |
|---|---|---|
| `all` | 一个全局目标，每个合取式一次全局查询 | 逐个命名项目，各自走项目端点 |
| `list` | 行配置里的全部项目 | 行配置项目的子集 |

`projects` 留空是"不按项目收窄"：`all` 作用域下它就是一个全局查询，覆盖 GitLab 认为该账号有权看到的全部项目，新增项目无需改配置；读取结果里出现的项目会累加进"见过的项目"，因此项目候选与后续校验都跟着变宽。

取值校验：`list` 作用域必须落在已配置项目内；`all` 作用域必须落在"见过的项目"里（常规同步累加的那份集合）。两者都在保存期校验，不在读取时才失败。

### 3.5 缓存与"当前结果"

筛选结果写入 issue 缓存本身，不另开一份：

- 每个读取目标一条 `ProjectRuntime`，内容替换为该筛选在该目标下的命中集合。
- 另有一条 `issueFilterRun` 记录（见 5.3），保存当前结果的 `filterId`、名称、规则摘要（digest）与读取时间。摘要一致说明缓存正是这条筛选的结果，页面无需重读；摘要不一致（换了筛选、改了规则、别人同步过）才重新读取。
- 见过的项目路径另存一份集合，常规同步与筛选读取都往里累加，不随缓存内容收缩。项目下拉和 `all` 作用域的项目解析都读它，否则一次窄筛选会把其它项目从看板上抹掉、并让这些项目的 issue 详情无法打开。
- 选"全部 issue"后按常规同步读取，`issueFilterRun` 清空，缓存回到未筛选状态。
- 筛选激活期间工具栏的刷新按钮重跑当前筛选，不改成未筛选读取。
- 未带筛选的常规 `sync`（含工具调用、页面切到"全部 issue"）一律写入未筛选内容并清空 `issueFilterRun`，使缓存与"当前没有筛选"始终自洽。

因此 `gitlab_issues` 等读缓存的工具读到的就是当前筛选的结果，其首行说明会带上筛选名。

### 3.6 空结果、错误与截断

| 情况 | 表现 |
|---|---|
| 合法但无命中 | 列表为空，提示"这条筛选没有匹配到 issue"，并给出**编辑筛选**按钮 |
| 某个合取式被 GitLab 拒绝 | 保留上一次结果，横幅报错并指出是哪个条件（例如"搜索词少于 3 个字符"） |
| 命中数超过 `maxIssues` | 截断展示，横幅说明"结果已截断"，与现有 `truncated` 提示同一形态 |
| 部分目标成功、部分失败 | 整体视为失败，不写入缓存，避免半份结果被当成全量 |

## 4. 数据存放

**筛选用界面配置，不要求用户写配置。** 唯一的编辑入口是 Issue 视图的筛选对话框（见 6.5）与助手工具；行配置里的 `issueFilters` 只是它落盘的位置。用户在对话框里点保存，页面直接调 Host 接口写盘，不需要打开 Cordis 配置文件，也不需要理解 `rule` 的 JSON 结构。

这个功能不引入数据库，三层各有明确归属：

| 数据 | 位置 | 生命周期 |
|---|---|---|
| 筛选定义（`issueFilters`） | 插件行配置（`issueFilters` 声明为 volatile 字段） | 持久，保存在 profile；界面保存后**热更新到运行中的实例，不重挂插件行** |
| 筛选结果与规则摘要 | 进程内缓存 `BoardState` | 进程存活期；重挂插件行不丢，进程重启清空 |
| 当前选中的筛选 id | 浏览器 `localStorage` | 每浏览器；属于视图状态 |

落盘形状（界面保存时由 Host 生成，用户不必手写）：

```yaml
issueFilters:
  - id: my-bugs                     # 稳定标识；缺省时由 name 派生
    name: 我负责的 bug
    projects: []                    # 空：按行的 scope 取默认读取目标（见 3.4）
    rule:
      op: and
      items:
        - field: label
          op: has_all
          values: [bug]
        - field: label
          op: has_none
          values: [fixed, testing]
        - field: assignee
          op: is
          values: [me]
        - field: state
          op: is
          values: [opened]
```

约束：

- `id` 是 slug（`[a-z0-9][a-z0-9-]*`），同一行内唯一。对话框保存与工具更新都沿用既有 `id`，改名不改 id，浏览器里记住的选择因此不会失效。
- `name` 最长 100 字符，同一行内唯一。
- 最多 50 条筛选。
- 缺省或空数组时，Issue 视图不出现筛选下拉，行为与现在一致。

浏览器用 `task-board.issueFilter` 这个 key 记住 `filter:<id>`；对应的筛选被删除时，页面回落到"全部 issue"并提示一次，与智能清单的失效回落同一形态。

## 5. 接口设计

### 5.1 行配置字段（扩展现有配置）

`issueFilters`：筛选定义数组，默认 `[]`，声明为 **volatile** 字段：

```ts
export const Config = z.object({
  issueFilters: z.array(z.any()).default([]).volatile(),
})
```

声明 volatile 的效果（宿主 loader 的既有行为，已用真实 profile 验证）：

- 只改 `issueFilters` 的保存走 volatile 提交，值直接更新到运行中实例的引用上并触发 `loader/volatile-update`，**不 dispose、不重挂插件行**。运行中的 action、会话连接、HTTP 路由都不中断。
- 改其它普通字段（`gitlabHost`、`projects` 等）仍走原有重挂路径，不受影响。

`normalizeSettings` 归一化筛选：单条非法项被丢弃并记一条诊断，不影响其余筛选与整行加载——与 `actions` 的处理一致。字段类型用 `z.any()` 承接，真正的校验交给 `parseIssueFilter`：一是错误消息能点名到条件位置，二是手写的坏数据只丢单条，不会让整个插件挂载失败。

插件因此需要一份运行期依赖 `@deepseek-ai/schemastery`，由 tsdown 打进 `lib/index.js`（约 34 KB，含 cosmokit 副本）。打包后 `~standard.vendor` 仍为 `schemastery`、volatile 引用仍走 `Symbol.for` 协议，宿主的 loader 能识别跨副本的引用，这一点已实测。

筛选定义的形状：

```ts
interface IssueFilterDefinition {
  id: string
  name: string
  /** 空表示按行的 scope 取默认读取目标。 */
  projects: string[]
  rule: IssueRuleGroup
}

type IssueRuleNode = IssueRuleGroup | IssueCondition

interface IssueRuleGroup {
  op: 'and' | 'or'
  items: IssueRuleNode[]
}

interface IssueCondition {
  field: 'state' | 'label' | 'assignee' | 'author' | 'milestone'
       | 'due' | 'updated' | 'created' | 'search' | 'confidential' | 'type' | 'iids'
  op: string
  values: string[]
  /** 仅 search 使用，默认两者都搜。 */
  in?: Array<'title' | 'description'>
}
```

### 5.2 HTTP API（扩展 `/task-board/api`）

| op | 请求 | 响应 | 说明 |
|---|---|---|---|
| `issueFilterRun` | `{ filterId }` | `{ snapshot }` | 读取该筛选并回填缓存；返回的 snapshot 已含新列表与结果元信息 |
| `issueFilterSave` | `{ filterId?, name, projects?, rule }` | `{ filter, snapshot }` | 新建或替换；校验失败返回带条件位置的错误 |
| `issueFilterDelete` | `{ filterId }` | `{ snapshot }` | 删除定义并清空 `issueFilterRun` |

回到"全部 issue"复用既有的 `sync` 操作：它写入未筛选内容并清空 `issueFilterRun`（见 3.5），不需要单独的清除接口。

`issueFilterSave` 与 `issueFilterDelete` 都写行配置，因为 `issueFilters` 是 volatile 字段，保存后运行中的实例直接收到新值，**不重挂插件行**，页面也无需等待不可用窗口：接口返回时新定义已生效。

读取接口不做合并优化：两次重叠的 `issueFilterRun` 各自发请求，后者覆盖缓存。这与 `syncProject` 对带筛选读取的处理一致。

### 5.3 快照字段（扩展 `BoardSnapshot`）

| 字段 | 类型 | 含义 |
|---|---|---|
| `issueFilters` | `IssueFilterDefinition[]` | 已保存的筛选定义 |
| `issueFilterRun` | `{ filterId: string \| null, name: string, digest: string, syncedAt: number, truncated: boolean } \| null` | 当前缓存结果对应的筛选；`null` 表示未筛选。`filterId` 为 `null` 表示结果来自一条未保存的临时规则 |

### 5.4 助手工具

新增 `gitlab_issue_filters`：`list` / `create` / `update` / `delete` / `run`，参数与配置字段一一对应（`rule` 用 JSON 对象传入）。

`gitlab_board_sync` 增加两个可选参数：

- `filterId`：按已保存筛选读取并回填缓存。
- `rule`：临时规则树，按同样展开读取一次，不保存定义；结果写入缓存，`issueFilterRun.filterId` 为 `null`，名称标为"临时规则"。

`filterId` 与 `rule` 同时出现时按 `filterId` 优先并忽略 `rule`，两者与其余筛选参数互斥（同样的规则在工具描述里写明）。读取失败时工具返回指出具体条件的消息，不返回半份结果。

## 6. 技术实现

### 6.1 模块划分

| 文件 | 职责 |
|---|---|
| `src/host/issue-filters.ts`（新） | 规则树解析与校验、DNF 展开、合取式到查询串的构造、筛选 CRUD |
| `src/host/issues.ts`（扩展） | 新增按合取式集合读取并回填缓存的操作 |
| `src/host/settings.ts` / `settings-save.ts`（扩展） | `issueFilters` 的归一化与保存校验 |
| `src/host/index.ts`（扩展） | 导出 `Config`（volatile 的 `issueFilters`）；订阅 `loader/volatile-update` 把新定义装进运行中的实例 |
| `src/host/snapshot.ts`（扩展） | 暴露 `issueFilters` 与 `issueFilterRun` |
| `src/host/runtime.ts`（扩展） | 缓存增加 `issueFilterRun` 记录与累加式的项目路径集合 |
| `src/host/tools.ts`（扩展） | 新工具与 `gitlab_board_sync` 的两个参数 |
| `src/client/filter-labels.ts`（新） | 条件与规则的人读文案：字段、关系、取值与规则摘要，编辑器与筛选管理共用 |
| `src/client/components/IssueFilterDialog.tsx`（新） | 规则树编辑器 |
| `src/client/components/FilterPicker.tsx`（新） | 工具栏下拉，形态与 `ScopePicker` 一致，每条带规则摘要 |
| `src/client/components/FilterManagerDialog.tsx`（新） | 工具栏"更多"打开的筛选管理面板 |
| `src/client/preferences.ts`（扩展） | 记住 `filter:<id>`（key `task-board.issueFilter`） |

### 6.2 规则解析

`parseIssueFilter(raw)` 是唯一入口，同时服务行配置、对话框保存和工具写入，因此错误消息必须点名到字段与条件位置（`item 2 > items 1`）。解析产出归一化后的定义，校验项：

- 名称、id、`projects` 合法且唯一，筛选数量不超限。
- 树深度、节点总数、每类条件的取值个数。
- 每个 `(field, op)` 组合被允许；未知字段或操作符直接报错，不做猜测。
- `search` 的值长度 ≥ 3，日期是合法 ISO-8601，`state` / `due` / `type` / `confidential` 取值在枚举内。
- 按 3.3 展开后合取式数量 ≤ 6，读取次数 ≤ 12。

`parseIssueFilters(raw, warn)` 用于激活路径：单条非法项丢弃并记诊断。

运行的实例读取筛选定义有两个来源，都在一个地方汇合：激活时从行配置解析一次；之后每次 `loader/volatile-update` 命中 `issueFilters` 时重新解析并替换内存中的定义。因为 volatile 提交不重挂插件行，这一步是界面保存能被立即看到的前提。

`apply` 收到的 `config.issueFilters` 是引用而不是数组（`.get()` 取值），因此 `normalizeSettings` 必须先把引用解包再归一化；`config` 的其它字段不受影响，仍是普通值。

插件在 `ctx.inject(['settings'], ...)` 里调用 `settings.configure({ auto: false })`，使全局插件设置页不再为 `issueFilters` 生成一个原始 JSON 编辑框。筛选的唯一编辑入口就是板上的对话框与助手工具。

### 6.3 查询构造与读取

对每个合取式、每个读取目标拼一条路径，复用现有 `api.listAll` 与 `MAX_PAGES`、`PAGE_SIZE`：

- 路径仍用现有的全局/项目两种端点，`scope` 与 `assignee` 的既有约定不变（项目端点把 `assigned_to_me` 换成具体用户名；`assignee_username` 在项目端点只接受单值）。
- 合取式里没有 `state` 时补 `state=<defaultState>`，与未筛选读取一致。
- 每个合取式各自最多保留 `maxIssues` 条；并集按 `project#iid` 去重、按 `updatedAt` 倒序，最终截断到 `maxIssues`。
- 任一合取式被截断或并集超限，都把 `truncated` 置真。

失败处理按 3.6：任一次查询失败即整体失败，抛出的错误包一层上下文（哪个合取式、哪个条件），缓存保持原样。

### 6.4 一致的本地收窄

筛选决定"读什么"，视图里现有的项目、状态、搜索、指派人控件继续做本地收窄。为避免筛选用状态条件后本地状态控件把命中行藏起来：

- 激活筛选时把本地状态控件重置为 `all`。
- 本地项目控件在筛选指定了 `projects` 时只列这些项目。

### 6.5 界面

筛选完全可以在界面上配置，不需要写配置文件。工具栏本身不放条件行——条件在对话框里编辑，工具栏只负责选中、切换，以及打开管理面板。

#### 工具栏

```
┌──────────────────────────────────────────────────────────────────────────┐
│ [全部 issue ▾] [项目 ▾] [状态 ▾] [搜索…] [☐ 只看我的] [指派人 ▾] [刷新] [更多] │
└──────────────────────────────────────────────────────────────────────────┘
```

筛选下拉展开后是一个列表，每一条带着自己的规则摘要，最后一项固定是新建入口：

```
┌──────────────────────────────────────────┐
│   全部 issue                             │
│   我负责的 bug                            │
│   2 个条件 · 标签 包含全部 bug 且 状态 是 打开 │
│ ──────────────────────────────────────── │
│ ＋ 新建筛选…                              │
└──────────────────────────────────────────┘
```

下拉只做切换和新建，原先的 `⋯` 菜单连同编辑、删除一起移到了管理面板。选中某条筛选后，触发器显示该筛选名。

#### 筛选管理（更多按钮）

工具栏最右侧的 **更多** 打开筛选管理面板，一次看全所有筛选，不必先切换再去判断它到底选了什么：

```
┌─ 筛选管理 ──────────────────────────── 3 个筛选 ✕ ┐
│ 每一行是一组保存好的筛选条件：「切换」按它读取 issue， │
│ 也可以在这里直接编辑或删除。                        │
│ ┌──────────────────────────────────────────┐ │
│ │ 全部 issue                       [当前]    │ │
│ │ 不套用任何筛选条件，按看板配置同步              │ │
│ │                                [切换]      │ │
│ ├──────────────────────────────────────────┤ │
│ │ 我负责的 bug                     [当前]    │ │
│ │ 标签 包含全部 bug 且 状态 是 打开            │ │
│ │ 2 个条件 · 读取 agent-builder/iea          │ │
│ │              [切换] [编辑] [删除]           │ │
│ └──────────────────────────────────────────┘ │
│                          [关闭]  [新建筛选]    │
└──────────────────────────────────────────────┘
```

- 第一行固定是"全部 issue"，回到未筛选列表。
- 每一行显示名称、规则摘要、条件数与读取目标；当前生效的一条有标记，并禁用"切换"。
- **切换** 关掉面板并按该筛选读取。
- **编辑** 关掉面板并打开条件对话框；**新建筛选** 同理。
- **删除** 需要点两次确认，删完面板保持打开，方便连续清理。删除当前生效的筛选会落回"全部 issue"。
- 删除失败的错误同时显示在管理面板内和页面横幅上：面板可以关，失败不能因此消失。
- 选择是临时的：读取失败会把触发器恢复成原来那条，不会停留在一条从未读成功的筛选上；期间又选了别的，则以后一次为准，慢返回的失败不再回滚。
- **更多**是通用名称，按钮的 tooltip 用面板名"筛选管理"，`aria-label` 写成"更多：筛选管理"，所以悬停和读屏都能看出它管什么。
- 筛选生效时刷新按钮始终可用：筛选有自己的读取目标，未筛选缓存为空不构成理由；读取中两个入口都禁用，避免并发读取互相覆盖。

新建入口有三处，都常驻可见：下拉底部的 **＋ 新建筛选…**、管理面板底部的 **新建筛选**，以及助手工具。没有任何已保存筛选时，下拉只剩"全部 issue"和新建项，管理面板显示一条提示，入口依然在。

#### 面板与下拉的分工

- 下拉：快速切换当前筛选，并给出每条筛选的规则摘要，避免只凭名称选错。
- 更多 / 管理面板：看全、维护。它不改变"一次只生效一条筛选"的模型，只是把原先散落在下拉里的编辑、删除集中到一个能看到全部规则的清单里。

`FilterManagerDialog` 只读 `snapshot.issueFilters` 与当前选中 id；所有写操作仍走既有的 `issueFilterSave` / `issueFilterDelete`，没有新增接口。

#### 对话框里的条件行

点"新建筛选"打开 `IssueFilterDialog`：

```
┌─ 新建筛选 ────────────────────────────────── ✕ ┐
│ 名称  [我负责的 bug                          ] │
│ 读取项目 [全部项目 ▾]        （仅 all 作用域） │
│ ───────────────────────────────────────────── │
│ 匹配以下条件：  (● 且  ○ 或)                   │
│                                                │
│  [标签 ▾] [包含全部 ▾] [bug          ]    ✕    │
│  [标签 ▾] [不包含 ▾]   [fixed, testing]   ✕    │
│  [指派给 ▾][是 ▾]      [我 ▾]             ✕    │
│  ───────────────────────────────────────────  │
│  ＋ 添加条件    ＋ 添加分组                     │
│                                                │
│                        [取消]  [保存]          │
└────────────────────────────────────────────────┘
```

- **添加条件**在规则树下方的动作条里，为当前分组追加一行条件；这就是"在哪添加过滤条件"的答案。首次打开对话框时根分组为空，直接点它得到第一行。
- **添加分组**追加一个嵌套分组，用来表达 `(A 且 B) 或 C`。分组自己的动作条也在该分组内部，位置同样是它最后一行之后。深度到上限（4 层）时该按钮禁用并说明原因。
- 每行的删除 `✕` 移掉该条件或整个分组；分组删空后仍保留在编辑器里，只是保存时算未完成，需要再填一项或把它删掉。

一行条件从左到右是三个控件，都随 `field` 联动：

| 控件 | 内容 |
|---|---|
| 字段 | `标签 / 指派给 / 作者 / 里程碑 / 状态 / 截止日期 / 更新时间 / 创建时间 / 搜索 / 保密 / 类型 / 编号` |
| 关系 | 随字段变化，例如标签给 `包含全部 / 包含任一 / 不包含`，指派给给 `是 / 无人 / 有人 / 不是`，日期给 `在 / 之后 / 之前` |
| 值 | 标签与里程碑是带候选的输入，指派人与作者是成员下拉，状态/截止日期/类型/保密是固定下拉，时间是日期选择器，搜索是文本框加"标题/描述"范围切换 |

校验错误就地显示在出错的那一行下面，不等到保存才一次报一个。

候选来源：标签与里程碑取当前 Issue 缓存里出现过的值，并合并当前项目候选接口的结果——筛选跨项目，不能让候选绑定单一项目。

`FilterPicker` 与 `ScopePicker` 的差别只在条目来源：智能清单来自 AI 清单服务，筛选来自行配置。选中项各用一个 storage key 记在 `preferences.ts`（`task-board.scope` 与 `task-board.issueFilter`），互不影响。

#### 保存之后

对话框提交时页面只发 `issueFilterSave`，不写文件也不碰 Cordis 配置界面。因为 `issueFilters` 是 volatile 字段，运行中的实例直接收到新值，对话框关闭、列表按新规则重读，全程不重挂插件行。

管理面板与条件对话框不叠开：从面板点新建或编辑，面板先关，再开对话框。保存或关闭对话框后回到 Issue 视图，不自动回到面板——面板的作用是找和维护，切到一条筛选后用户要的是那条列表。

保存的是当前正在显示的那一条时，保存后立刻按新规则重读：id 没变，仅靠"记住的筛选"效应不会重跑，列表会停在旧规则的结果上，而横幅已经换成新名称。

### 6.6 兼容与升级

- 行配置缺 `issueFilters` 时视为空数组，无需迁移。
- AI 清单服务不参与，无服务端迁移。
- 进程内缓存新增字段在读取处按缺省补齐，使不重启进程的升级也能工作（与现有 `actionRuns` 的处理一致）。
- 升级到带 `Config` 的版本会改变插件的配置校验行为：schema 拒绝的配置会让插件挂载失败，而不是被静默忽略。因此 `issueFilters` 用 `z.any()` 承接，真正的校验在 `parseIssueFilter` 里做，坏数据只丢弃单条。

### 6.7 已实现的验证

以下证据来自实际运行，不是设计推断：

| 验证 | 结果 |
|---|---|
| `pnpm run typecheck` | 通过 |
| 无头渲染（smoke 内的 React 替身） | 管理面板按名称与规则列出筛选、切换按钮触发 `issueFilterRun`、切换后面板关闭且触发器跟着换名、下拉仍能回到全部 issue；单条筛选用单数计数 |
| `pnpm test`（构建 + smoke） | 1365 条断言全部通过 |
| 全局读取的 `scope` | 具名指派、排除指派、"我"三类全局规则都带且只带一个 `scope`；"只看我的"开关与筛选条件冲突时以筛选为准（smoke 覆盖）；真实 GitLab 上具名指派由 8 条（默认 `created_by_me`）恢复为 25 条（`scope=all`） |
| 真实 GitLab 上的筛选读取（`agent-builder/iea`） | 12 项通过：单标签 20 条与手工 `glab api` 一致；两个排除合并成 `not[labels]=fixed,testing` 得 14 条一致；`or` 两条分支取并集且无重复；`state=closed` 能读到缓存从未有过的 issue；`assignee=me` 走项目端点的用户名替换；两字符搜索在保存期被拒 |
| 真实 profile + Loader + ConfigEditor 保存一条筛选 | `apply` 只执行 1 次（不重挂），`loader/volatile-update` 收到 `[["issueFilters"]]`，落盘 YAML 为嵌套 `rule` 结构 |
| 打包后的 `lib/index.js` | 自带 schemastery（`~standard.vendor` 仍为 `schemastery`），插件目录无需解析该依赖 |

实现时补上设计未覆盖的一点：像"我负责的 bug"这样的中文名称无法变成 slug（第 4 节要求 `id` 是 `[a-z0-9][a-z0-9-]*`）。名称派生不出 ID 时改用名称码点的哈希，得到稳定的 `filter-<hash>`，因此浏览器记住的选择在重挂之后依然有效；显式写了 `id` 时仍按 slug 处理。

## 7. 测试与验收

`tests/smoke.mjs`（fixture 驱动，覆盖构造与转发）：

1. 无 `issueFilters` 时快照字段为空数组、`issueFilterRun` 为 `null`，Issue 视图行为不变。
2. 单条 `and` 规则构造出的 glab 参数与 3.2 表一致：`labels=a,b`、`not[labels]=c,d`、`scope` 与 `assignee_username` 按端点区分。
3. `or` 展开成多条查询，命中并集去重后按 `updatedAt` 倒序。
4. `label has_any` 展开为 N 条查询。
5. 合取式与读取次数超上限、深度超限、未知操作符、`search` 少于 3 字符、同合取式内两个不同指派人、全部合取式不可满足，均返回带定位的错误，且不写入缓存。
6. 筛选保存与删除经 config editor 落盘；保存前后 `apply` 只执行一次（volatile 提交不重挂），且 `loader/volatile-update` 收到 `[['issueFilters']]`。
7. 检索失败时缓存保持原样，错误消息包含条件位置。
8. 快照在筛选读取后带 `issueFilterRun`，`digest` 与规则一致；规则改动后 digest 变化。
9. 页面：下拉的每条带规则摘要；工具栏"更多"打开管理面板并列出全部筛选、规则、条件数与读取目标；从面板切换会触发该筛选的读取并关掉面板；下拉仍可回到"全部 issue"。

`tests/acceptance.mjs`（真实 GitLab，只读为主）：

1. 建一条"标签含 `bug` 且不含 `fixed`、指派给我、状态打开"的筛选，读取条数与直接 `glab api` 手工构造同名参数一致。
2. 建一条 `or` 规则（标签 A 或 标签 B），条数等于两次单标签查询的并集。
3. 一条 `or` 规则，其中一条分支自相矛盾（例如同时要求指派给两个不同的人）：保存通过，结果等于另一条分支。
4. 临时规则直接经 `gitlab_board_sync` 的 `rule` 读取，不落盘。
5. 删除筛选后快照与缓存标记一并清理。
6. 助手工具的 CRUD 与页面写入结果一致（同一份定义，两种入口）。

## 8. 实测依据

以下结论来自对 `git.inspursail.com`（GitLab 19.6.1，CE）的只读探测，是 3.2 与 3.3 取舍的依据。基线：`state=all` 时全局端点 5571 条、`agent-builder/iea` 项目端点 1368 条；`state=opened` 时分别为 415 与 122。

| 探测 | 结果 |
|---|---|
| `labels=a,b` | 同时具备 a 与 b（`feature,fixed`：全局 19、项目 9，与本地真值一致） |
| `labels[]=a&labels[]=b` | 同为"同时具备"，与逗号写法等价 |
| `labels=a&labels=b` | 只有最后一个生效（项目打开态 26＝仅 `fixed`），不是"同时具备" |
| `or[labels][]=…` | 被静默忽略（返回全集），因此 OR 只能由多条查询表达 |
| `not[labels]=a,b` | 同时排除 a 与 b（打开态 194＝"两个都没有"；项目 82） |
| `not[labels]=a&not[labels]=b` | 只有最后一个生效（251＝仅排除 b），因此多值必须写成一条逗号值 |
| `assignee_username[]=a&…=b` | 400：`assignee_username allows one value, but found 2` |
| `not[assignee_username]=a,b` | 逗号写法被忽略（结果等于全集），因此否定只能单值；重复参数只有最后一个生效 |
| `not[assignee_username]=a` | 与 `assignee_username=a` 互为补集（打开态 391 + 24 = 415） |
| `assignee_id=None` / `Any` | 有效，分别为"无人负责"23 与"有人负责"392 |
| `milestone=<title>` | 有效；`milestone=a,b` 得 0（逗号被当成标题的一部分），重复参数只有最后一个生效，因此单值 |
| `not[milestone]=<title>` | 有效，与 `milestone` 互补（1166 + 202 = 1368） |
| `milestone=None` / `Any` | 有效（253 / 162）；但 `not[milestone]=None` 返回全集，通配值没有否定形式 |
| `milestone_id=14` | 400：`milestone_id does not have a valid value`，只能传 `None` / `Any`，故按标题过滤 |
| `search` 少于 3 字符 | 匹配 0 条（`知识` 0、`知识库` 23、`智能体` 13、`ana` 1），因此保存期要求 ≥ 3 字符 |
| `in=title` / `in=description` / `in=title,description` | 分别为标题、描述、两者之一（`知识库` 17 / 15 / 23） |
| `due_date` | `0`、`any`、`today`、`tomorrow`、`overdue`、`week`、`month`、`next_month_and_previous_two_weeks` 均可；`None` 之类的写法 400 |
| `iids[]=n` / `not[iids][]=n` | 分别为 1 条与 414 条（全集 415） |
| 组合条件 | 项目端点上 `labels=feature&not[labels]=bug,fixed` 得 38，与本地按标签逐条统计的真值 38 一致 |
| `project` 端点的 `assignee_username` | 单值可用；数组形式 400，多值逗号 0 条（不报错但不匹配） |
