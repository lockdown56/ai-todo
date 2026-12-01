# 多智能体任务看板设计

## 1. 目标

在现有 AI 清单桌面端增加「智能体看板」，集中回答：哪些工作在进行、哪些需要我处理、应该回哪个应用或会话。

一期只做状态汇总与来源定位。智能体主动上报，用户根据来源回原应用确认、授权或补充信息。一期没有看板内答复、智能体轮询或自动唤醒。桌面端在打开看板、窗口重新获得焦点或点击刷新时拉取列表，不定时轮询。

现有 `Task.status` 只允许 `0/2`，普通任务、周期任务和智能清单共用此语义。看板每张卡片对应一次实际执行，可选关联一个已有待办，一个待办可以关联多个运行。清单归属取自待办当前的 `list_id`，卡片无需另存清单 ID。运行结束不改变待办状态。

## 2. 使用流程

```mermaid
flowchart LR
    A["智能体主动上报"] --> B["API 保存运行状态"]
    B --> C["看板展示状态和来源"]
    C --> D["用户在原应用确认或补充信息"]
    D --> E["智能体恢复后上报进展或结果"]
    E --> B
```

- 开始工作时，智能体上报标题、初始进展和可获得的会话线索。可指定来源，例如 `codex` 或 `dsh`。省略或仅传空白时使用 Key 名。同一应用有多个会话时，卡片可显示会话名称或标识和工作目录标签。只有提供受支持的链接时才显示「打开原会话」，其他情形可复制会话标识。
- 需要你处理时，智能体先把卡片标为「待我处理」，摘要写清要确认的事项，比如「回到原会话确认是否接受数据库迁移方案」。实际确认在原应用完成。由智能体在恢复工作后主动上报「进行中」，看板才更新状态。
- 工作结束时，智能体上报成功、失败或取消及结果摘要。如果原应用在弹出权限窗口前没有机会执行上报，卡片可能仍显示上次状态。超过 10 分钟未更新时展示提示，既不判定任务结束，也不假设仍在执行。用户可取消跟踪卡片；这不会停止原应用的任务。

看板分「待我处理」「进行中」「已结束」三列，可按来源筛选。卡片始终显示来源、最后上报时间和摘要；待处理按进入该状态的时间从早到晚排列，进行中按最近进展排序，历史按结束时间倒序。刷新失败时保留上次快照，并显示同步时间与重试入口。

## 3. 状态与重试

| 当前状态 | 操作 | 结果 |
| --- | --- | --- |
| 无 | 智能体注册 | `running` |
| `running` | 智能体更新进展 | `running` |
| `running` | 智能体上报待处理摘要 | `waiting_user` |
| `waiting_user` | 智能体更新待处理摘要 | `waiting_user` |
| `waiting_user` | 智能体在原会话继续 | `running` |
| 任一非终态 | 智能体上报结果 | `succeeded / failed / cancelled` |
| 任一非终态 | 用户取消跟踪 | `dismissed` |

终态不可逆。更新携带 `expected_version`，在事务内锁定运行记录，核对版本和合法迁移后提交并递增版本；版本过期返回 409，调用者应重新判断是否仍有必要上报，不能盲重试。注册和更新必传 `Idempotency-Key` UUID，同一调用者以相同 UUID 和内容重传时返回原结果；内容不同返回 409。注册或幂等记录发生唯一键竞争时，回滚并开新事务重读。适配器应保存运行 ID 和待重试的请求 UUID/原始输入，不需要定时读取卡片。

## 4. 数据模型

在现有 Alembic 迁移 `20260830_0006` 后新增迁移，ORM 放在 `server/app/models.py`。除标为可空外均必填，时间由服务端生成。

| 表 | 字段与约束 |
| --- | --- |
| `agent_runs` | `id` UUID 主键，由客户端生成；`user_id` 外键；`reporter_key_id` 可空外键，删除 Key 时置空；`source` 为创建时确定的来源；`session_ref`、`session_url`、`workspace_label` 可空；`task_id` 可空外键，清除待办时置空；`title`、`summary`、`note`（用户备注，默认空串）；`status` 限制为状态表中的值；`version` 从 1 起；`created_at`、`updated_at`、`status_changed_at`。索引 `(user_id, status, updated_at, id)` 支持进行中查询，`(user_id, status, status_changed_at, id)` 支持其他两列。 |
| `agent_run_items` | `id` UUID 主键；`run_id` 外键，删除运行时级联删除；`title`、`is_completed`、`sort_order`、可空的 `completed_at`、`created_at`、`updated_at`。索引 `(run_id, sort_order)`。检查项是用户备注，不参与运行的 `status`、`version` 和上报时间。 |
| `agent_write_receipts` | `actor`（带类型前缀的用户 ID 或 Key ID）与 `request_id` 联合主键；`request_hash` 覆盖方法、路径与请求体；`run_id` 与 `version` 保存原响应。与运行写入同一事务提交。 |

扩展 `api_keys.scope` 为 `todo_full / agent_reporter`，已有 Key 迁移至 `todo_full`。吊销上报 Key 保留历史及来源，运行仍可由用户取消跟踪。新 Key 登记新运行。

## 5. 接口和接入

API 前缀 `/api/v1`。JWT 和 `todo_full` 可读取当前用户的运行，`agent_reporter` 可读取自己创建的运行。两类 Key 均可注册运行，并更新各自创建的运行。取消跟踪使用 JWT。现有普通业务端点只接受 JWT 或 `todo_full`；Key 管理继续只接受 JWT，现有 CLI 凭据验证端点接受两类 Key。

| 接口 | 调用者 | 契约 |
| --- | --- | --- |
| `POST /agent-runs`（新） | API Key | `id, title, source?, summary?, session_ref?, session_url?, workspace_label?, task_id?`；校验关联待办归属且未删除，返回 `run_id, version`。 |
| `GET /agent-runs`（新） | 用户、API Key | `lane=attention/active/history, source?, cursor?, limit?`；返回 `items, next_cursor`。空列表返回空数组。游标编码当前列的排序元组，使用 ID 打破时间戳并列。 |
| `GET /agent-runs/{id}`（新） | 用户、API Key | 返回可读取的运行详情。仅供按需查看或写冲突后核对。 |
| `POST /agent-runs/{id}/events`（新） | 所属 Key、用户按事件授权 | `progress(summary)`、`wait(reason)`、`resume(summary)`、`finish(outcome, summary)`、`rename(title)` 仅创建运行的 API Key；`dismiss` 仅用户。带 `expected_version`，返回 `run_id, version`。 |
| `POST/PATCH/DELETE /agent-runs/{id}/items`（新） | 用户、普通 Key | 创建、修改、删除运行的检查项；`agent_reporter` Key 无权写入。返回 `id, title, is_completed, sort_order, completed_at, created_at, updated_at`，运行详情和列表行内嵌 `checklist_items`。检查项写入不改变运行版本和上报时间。 |
| `PUT /agent-runs/{id}/note`（新） | 用户、普通 Key | 保存运行的一条自由文本备注，最多 2000 字符，传空白清除；`agent_reporter` Key 无权写入。返回 `note`，运行详情和列表行带该字段。备注写入不改变运行版本、状态和上报时间。 |
| `POST/GET /api-keys`（扩展） | 用户 | 创建可选 `scope`，默认 `todo_full`；创建及查询返回 scope。 |

资源不存在或访问其他上报者运行返回 404；权限不足 403；版本、幂等内容或状态冲突 409；非法字段 422。标题最多 160 字符，来源最多 100 字符，摘要和待处理原因最多 2000 字符，会话标识与工作目录标签最多 300 字符。卡片字段按文本渲染；会话 URL 最长 1000 字符且必须为 HTTPS，只有在前端目标域名允许列表内才提供跳转。上报内容只写定位线索和简短摘要。

能执行命令的应用配置独立上报 Key，在其项目规则中约定以下节点。拟新增 CLI，尚未实现：

```text
todo agent start --id RUN_ID --title "排查回调异常" --session-ref "支付回调排查"
todo agent progress RUN_ID --expected-version 1 --summary "已定位重复回调"
todo agent wait RUN_ID --expected-version 2 --reason "请回原会话确认是否运行迁移"
todo agent resume RUN_ID --expected-version 3 --summary "已在原会话确认，继续验证"
todo agent finish RUN_ID --expected-version 4 --outcome succeeded --summary "回归验证完成"
```

CLI 写入返回运行 ID 和版本。接入方保留它们，用 `--expected-version` 提交下一次写入。每个应用通过独立进程环境配置 Key，避免覆盖同一 API 地址的本地默认凭据。有原生钩子且可获得相应状态的应用可用钩子调用同一 CLI；只有工具接口的应用可在后续接入同一套 API 的工具封装。不具备上报入口的应用无法自动出现在看板上。

## 6. Codex 桌面端接入

先在需要上报的工作仓库配置 `AGENTS.md`，指示 Codex 在接到新的实际工作后调用 `todo agent start`，同一任务每轮最终回复前调用 `progress`、`wait` 或 `finish`。在原会话得到所需输入并继续时调用 `resume`。闲聊不建卡，续问沿用当前运行；如果用户提供待办 ID，创建时传 `--task-id`。先验证 Codex 实际执行环境（例如 WSL）中 CLI、API 和独立上报 Key 均可用。

需要提高跨轮可靠性时，增加一个本地 Codex 适配脚本，用 hook 的 `session_id` 关联本地的当前 `run_id` 和版本。一期一条 Codex 会话跟踪一项活动工作；并行任务使用不同会话。状态保存在本地配置目录，不提交到工作仓库。没有会话链接时，至少显示来源「Codex」、工作目录标签和会话标识。

| Codex hook | 处理方式 |
| --- | --- |
| `UserPromptSubmit` | 记录本轮及会话标识；通过补充上下文告知 Codex 当前运行 ID（如有）。提交消息本身不足以判断开工或恢复，由项目规则要求 Codex 在明确业务意图后调用 CLI。 |
| `Stop` | 可检查本轮是否已上报；缺失时仅记日志，保留看板上的最后一次明确业务状态。每轮结束不代表整项任务完成。 |
| `PermissionRequest`（可选） | 如果目标客户端确实触发此事件，且会话已有活动卡片，可上报「请回 Codex 处理权限请求」。脚本不返回批准或拒绝决策，原有审批照常；普通澄清问题仍按项目规则主动上报。 |

无需读取私有会话日志、上传对话全文或启动后台轮询。Hook 脚本必须设置短超时；上报失败时记本地日志，不阻止 Codex 正常工作。首轮验收先用一个开启上报的仓库跑通「创建 → 续轮更新 → 回原会话确认 → 完成」，再启用 hook。Codex 事件和输入格式见 [官方 Hooks 文档](https://learn.chatgpt.com/docs/hooks)，项目指令见 [AGENTS.md 文档](https://learn.chatgpt.com/docs/agent-configuration/agents-md)。

## 7. 实现规格

### 7.1 服务端

| 位置 | 工作 |
| --- | --- |
| `server/app/models.py`、`server/migrations/versions/` | 加两张表和 Key scope。版本命名遵循现有迁移链。UUID 使用项目现有 SQLAlchemy UUID 类型。字符串列长度遵循接口限制，`source` 与 Key 同为 100。三类时间列使用带时区的 datetime；`version` 加正数约束。回执的 `run_id` 引用运行。升级以常量默认值回填旧 Key，再加非空和枚举约束。降级先删除回执、运行，再移除 scope。 |
| `schemas.py`、`services.py`、`routers/api_keys.py` | Key 创建和响应加入 scope。创建端点继续返回 201，原有默认创建普通 Key，明文只出现在创建响应。 |
| `auth.py`、`main.py` | `require_auth` 的 Key 身份附加已验证的 `scope` 和名称。新建 `require_todo_auth` 并用于 groups、lists、smart_lists、tasks、checklist、tags 这些现有业务路由。`/api/v1/auth/me` 继续调用通用鉴权供现有 CLI 登录验证。看板 router 使用通用鉴权，再按操作限制 scope 和资源归属。 |
| `routers/agent_runs.py`、`agent_runs.py`（新） | 路由负责请求校验与鉴权，运行状态迁移、游标与事务由服务模块负责。使用项目现有 `ApiError` 和 Session 依赖。 |

具体契约如下。

- 注册请求的 `id`、`title` 必传，`summary` 省略时存空字符串，可选会话、工作区与待办字段默认 `null`。创建及事件请求拒绝未知字段。对人读的字段去首尾空白，必填文本在清理后必须非空。URL 校验必须有主机名且无内嵌账号密码。
- 事件请求采用 `type` 区分 Pydantic 联合类型。例如 `{"type":"wait","expected_version":2,"reason":"请回原会话确认迁移方案"}`。所有事件的版本必填且为正整数。每次接受上报事件后更新 `updated_at`，其含义为最后上报时间。仅状态变化时更新 `status_changed_at`。用户取消跟踪时保留最后上报时间。 `wait.reason` 写入 `summary`。 `dismiss` 保留原摘要，历史状态显示「已取消跟踪」。
- 注册返回 201，事件返回 200，原请求重放保持该状态码。响应为 `{"run_id":"<UUID>","version":1}`。详情和列表行都返回 `id, source, title, summary, status, version, session_ref, session_url, workspace_label, task_id, created_at, updated_at, status_changed_at`，其中后三项为 UTC RFC3339 时间。用户和 Key 的内部 ID 不外发。
- 列表 `lane` 必填，`limit` 默认 30，范围 1–100。 `source` 去首尾空白后精确匹配。进行中用 `(updated_at, id)` 倒序，待处理用 `(status_changed_at, id)` 正序，历史用同一元组倒序。游标是 URL 安全 Base64 JSON，含 lane、source、当前页末时间和 ID。校验游标与查询条件一致，用 keyset 分页并多取一条判断 `next_cursor`。翻页间有状态变化时，以重新刷新后的结果为准。
- 权限或冲突需有稳定错误码。403 用 `AGENT_OPERATION_FORBIDDEN`，无权访问某一行或运行不存在用 `AGENT_RUN_NOT_FOUND`，关联待办无效用 `TASK_NOT_FOUND`。409 区分 `AGENT_RUN_ID_CONFLICT`、`AGENT_VERSION_CONFLICT`、`AGENT_INVALID_TRANSITION`、`IDEMPOTENCY_CONFLICT`。字段和游标错误沿用 422 响应格式。不存在或无效凭据沿用现有 401。
- 写入事务先检查调用者类型，按带类型的身份和请求 UUID 查回执，计算由方法、路径和 Pydantic 标准化请求体生成的 SHA-256。命中相同内容直接重放。更新时按运行 ID、当前用户和（上报方）Key 过滤并加行锁，锁后再查一次回执以覆盖同一运行的并发重放。若仍无回执，校验版本与状态，改运行并保存回执后一起提交。注册主键冲突或回执主键冲突时回滚，重新从数据库读取回执及运行，再决定重放还是返回冲突。其它完整性错误按实际类别处理。现有 `verify_api_key` 会写 `last_used_at`，它和路由共享请求 Session。路由不应在业务写入前单独提交，也不应在已有事务上再开启顶层事务。
- 待办关联在注册时写入。同步验证归属与软删除状态，硬删除由 `ON DELETE SET NULL` 清理。软删除期间保留 ID，桌面打开时展示该待办暂不可用。待办恢复或移动清单后通过现有任务详情读取最新内容。

### 7.2 CLI

在 `server/app/cli/main.py` 注册 `agent` 子命令组并沿用鉴权、JSON 输出和错误退出码。为 `cli/client.py` 的 `post` 加可选 headers 参数，保留现有调用方式。同步更新 `docs/cli-usage.md` 和项目的 `todo-cli` 技能说明。命令参数如下。

| 命令 | 参数 |
| --- | --- |
| `todo api-key create`（扩展） | 新增可选 `--scope todo_full\|agent_reporter`，默认普通 Key。 |
| `todo agent start` | 必填 `--id UUID --title TEXT`，可选 `--source`、`--summary`、`--session-ref`、`--session-url`、`--workspace`、`--task-id UUID`。 |
| `todo agent get RUN_ID` | 按需读详情和当前版本。 |
| `todo agent progress RUN_ID` | 必填 `--summary TEXT`。 |
| `todo agent rename RUN_ID` | 必填 `--title TEXT`，更新未结束运行的标题。 |
| `todo agent wait RUN_ID` | 必填 `--reason TEXT`。 |
| `todo agent resume RUN_ID` | 必填 `--summary TEXT`。 |
| `todo agent finish RUN_ID` | 必填 `--outcome succeeded\|failed\|cancelled --summary TEXT`。 |

所有 `todo agent` 写命令支持 `--request-id UUID`，没给时生成一个。除 start 外的 `todo agent` 写命令要求 `--expected-version N`。CLI 返回的 JSON envelope 中 `data` 为服务端响应。自动化重试明确传原请求 ID、运行 ID、版本和内容。网络失败不自动换请求 ID。确认写入成功后才替换本地记录的版本。若返回版本冲突，按需调用 get 查看当前状态，禁止把旧摘要直接覆盖过去。

### 7.3 桌面端

- 在 `app/AppRoutes.tsx` 注册受保护的 `/agent-board`。通过 `DesktopShell.tsx` 和 `MobileShell.tsx` 接入，共用新建的 `features/agent-board/AgentBoardPage.tsx`。侧栏加入口，窄窗口从现有「更多」进入并用纵向布局。`features/tasks/useTaskWorkspace.ts` 将看板识别为独立页面，不以该路径查询普通任务列表。
- 在 `types.ts`、`api.ts`、`query.ts` 加运行和分页类型、请求方法、查询键。三列分别使用查询键，含列名与当前来源筛选。默认显示全部来源，可输入来源精确筛选。每列独立处理空列表、请求失败和加载更多。首次打开和窗口回焦重新请求，手动刷新三列。TanStack Query 禁用 `refetchInterval` 和自动重连刷新，外部 API 无变化时保持上次成功结果。切换来源重置分页。重新拉取从第一页开始，避免复用旧游标造成重复卡片。
- 卡片主信息为标题、来源、状态、摘要、最后更新时间。两个非终态超过 10 分钟显示「长时间未更新」。本地时间提示可在渲染时计算，刷新不需要向后端发送心跳。会话标识用可复制文本。HTTPS 外链必须经共享的目标域名校验，初始允许列表为空，待具体验证目标应用会话链接后配置。源应用没有链接时靠来源、工作区与会话标识定位。
- 有 `task_id` 时显示「查看待办」，点击通过现有 `api.task(id)` 查询并复用待办详情组件。在看板中以详情面板打开，关闭回到原看板，无需先找到待办所在清单。现有任务详情接口会返回软删除行，桌面要显式检查 `deleted_at`，并与 404 一样显示「待办不可用」。一期在创建运行时指定关联。
- 非终态卡片提供「取消跟踪」，提交 `dismiss` 时带卡片版本和新请求 UUID，成功后刷新各列。版本冲突提示卡片已变化并刷新，用户可按新状态决定是否再次取消。 `ApiKeyPanel.tsx` 增加用途选择与列表展示，默认普通 Key，智能体上报 Key 继续采用现有一次性显示明文的创建流程。

### 7.4 Codex 首次接入交付

在 `docs/cli-usage.md` 加一份可复制到目标项目 `AGENTS.md` 的规则。模板应包含启动新运行、跨轮沿用运行 ID、用户输入后恢复、每轮摘要、结束结果及失败处理。项目规则由接入者复制到需要跟踪的仓库。上报 Key 在 Codex 实际运行 CLI 的环境设置 `TODOLIST_API_KEY`，API 地址通过 `TODOLIST_API_URL` 或 `--api-url` 指定。选择名为「Codex」的独立 Key，在建卡时传工作区标签和能取得的会话标识。配置凭据的步骤须以不把明文写入仓库为前提。

以下段落可放入目标工作仓库的 `AGENTS.md`，在上报 CLI 和密钥配置完成后启用。

```markdown
### 智能体看板上报

- 接到新的实际工作时，用 UUID 作为 RUN_ID，执行
  `todo agent start --id RUN_ID --title "任务标题" --workspace "项目名" --request-id UUID`。
  有待办 ID 时附上 `--task-id`，有可定位的会话标识时附上 `--session-ref`。
  普通闲聊不创建卡片。同一工作续轮沿用已有 RUN_ID。
- 在当前对话保留最近一次成功响应的 run_id 和 version。明确存在旧卡但找不到
  运行 ID 时，告诉用户需要用哪张卡，不重复创建。
- 本轮最终回复前上报一次业务结果。还有后续工作用 progress 并写清下一步，
  必须等用户在当前 Codex 会话处理时用 wait 并说明事项，整项工作结束才用 finish。
  用户给出所需输入且工作实际恢复时先用 resume。
- 每次更新传上一次成功响应的 `--expected-version` 和本次操作的 `--request-id`。
  网络失败重试沿用原请求 UUID、版本与内容。上报失败时在本轮回复里简短说明。
```

先用两个独立上报 Key 验证服务与看板，再用实际 Codex 桌面会话验证上述项目规则能跨轮沿用卡片。第 6 节的 hooks 作为后续增强。


## 8. 实现交接与验证

把本文交给实现者后，按 **后端与迁移 → CLI 与文档 → 桌面看板 → Codex 演练** 的顺序交付。每一层沿用现有格式和鉴权机制。最终交付包括代码、迁移、必要回归测试和可复制的 Codex 项目规则。

| 验收 | 预期 |
| --- | --- |
| 两个独立 Key 分别创建卡片 | JWT 看板都可见，来源不同。专用上报 Key 读取其他 Key 的详情，或任意 Key 更新其他 Key 的运行时返回 404。上报 Key 请求普通待办 API 返回 403，且普通 Key 的旧命令继续有效。 |
| 同一 Codex 聊天跑三轮 | 开工只生成一张卡。同一 ID 出现进行中、待处理、恢复、结束。用户只回 Codex 处理确认，卡片不接收用户答复。打开、回焦、手动刷新可见变化，窗口停留不产生周期请求。 |
| 普通待办被多个运行引用 | 两个运行各自更新，待办仍由用户完成。待办移动清单后仍能打开，软删除和清除待办时界面行为符合 §7.1。 |
| 请求超时重试及并发 | 在 PostgreSQL 上以独立连接验证同一注册或事件请求并发重放得到相同结果，且版本只递增一次。用相同请求 ID 改正文返回 409。两个写入使用相同旧版本，只有一个成功。 |
| 桌面交互 | 使用浏览器或桌面调试验证三列、来源筛选、翻页、断网读取失败、长时间未更新、取消跟踪和待办详情。刷新失败保留旧结果。 |

后端 API、CLI 测试沿用 `server/tests` 的现有框架。SQLite 测试验证状态转换、权限和普通回归，无法替代 PostgreSQL 行锁验证。使用独立测试库运行 Alembic upgrade、downgrade、upgrade，再执行并发场景。提交前运行后端 pytest 和 Ruff，以及桌面 Vitest 和生产构建。最终反馈需给出实际运行的验证、Codex 演练结果，以及仍需在用户桌面环境核对的事项。
