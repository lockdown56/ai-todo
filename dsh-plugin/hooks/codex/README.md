# Codex 智能体任务上报

Codex 通过本目录的 Hook 把会话状态上报到 AI 清单，DSH 的「智能体任务」看板会显示会话标题、工作区和状态。

## 安装与配置

1. 在运行 Codex 的 Linux、WSL 或 macOS 环境中安装 Python 3 和 AI 清单 CLI。确认 Codex 启动的 Shell 能找到 `python3` 和 `todo`，并用 `todo agent start --help` 检查 CLI 是否支持 `--source`。
2. 确认 AI 清单 API 地址与 DSH 看板配置一致。可以使用 `todo --api-url "$TODOLIST_API_URL" health` 检查连通性。
3. 打开 [hooks.example.json](hooks.example.json)，把每条命令里的脚本路径替换为本机 [task-board-agent-run.sh](task-board-agent-run.sh) 的绝对路径，把示例 API 地址替换为实际地址。也可以从 Codex 的启动环境提供 `TODOLIST_API_URL`，然后省略命令末尾的地址参数。
4. 将示例里的五个事件处理器合并到本机 `~/.codex/hooks.json`。如果设置了 `CODEX_HOME`，配置文件在 `$CODEX_HOME/hooks.json`。保留原有事件处理器。如 Codex 提示确认 Hook 信任，检查路径和命令后批准。

## 上报凭据

启动脚本按以下顺序使用凭据。

1. `$CODEX_HOME/task-board-reporter.key`，默认路径为 `~/.codex/task-board-reporter.key`。文件中放 AI 清单 API Key。可以用 `todo api-key create --name "Codex" --scope agent_reporter` 创建专用 Key。
2. Codex 启动环境中的 `TODOLIST_API_KEY`。如果命令指定了另一个 API 地址，启动脚本会清除原地址的环境 Key。
3. AI 清单 CLI 为目标 API 地址保存的 API Key，可通过 `todo auth login --api-url "$TODOLIST_API_URL" --api-key <key>` 配置。

上报 Key 文件留在本机 Codex 配置目录。

## 状态与标题

| Codex 操作 | 看板行为 |
| --- | --- |
| 发送消息开始执行 | 显示为「执行中」 |
| 一轮执行结束或主动中断 | 移到「待决策」 |
| 向暂停的会话发送消息 | 原卡片移回「执行中」 |
| 会话结束 | 移到「已完成」，可在历史中查看 |
| 点击待决策卡片的「完成」 | 立即移到「已完成」，完成记录保存在看板主机 |

打开或恢复会话时同步已有卡片的标题，发送消息时创建或恢复运行。

会话标题优先从 Codex 本机的 `session_index.jsonl` 读取，缺失时从本机 `state_5.sqlite`（包括 `sqlite/` 子目录）读取。标题尚未生成时，卡片显示工作区名和会话短 ID。后续事件会同步标题，跨主机的标题更新需要 CLI 和服务端支持 `todo agent rename`。同一主机、同一系统账号下运行的看板也会直接读取会话索引。

当用户请求事件包含 `transcript_path` 和 `turn_id` 时，Hook 为当前轮次启动后台观察进程。观察进程读取本机会话日志中的 `task_complete` 或 `turn_aborted`，补报「待决策」并同步标题；上报失败时每 2 秒重试。旧轮次的结束记录不会影响新轮次。Linux 下还能检测所属 Codex 进程退出并补报中断。观察进程在当前轮次暂停或被下一轮替代后退出。会话正文只在本机读取，上报内容为状态和标题。

旧版客户端缺少这些事件字段时使用生命周期 Hook 上报；无法观察到日志结束事件或进程退出时，记录保留最后一次成功上报的状态。

## 验证和排查

- 开一个 Codex 会话并发送消息，在「智能体任务」中查看卡片。中断当前轮次后，确认卡片移到「待决策」。看板可见时每 3 秒刷新一次，也可点击顶部刷新按钮。
- 在 task-board 项目根目录运行 `python3 tests/test_codex_hook.py`。测试使用本地模拟 API 和临时配置。
- 卡片未出现时，先核对 Hook 注册和信任状态，再核对 API 地址、Key 权限及 `todo` 是否在 Hook 的执行路径中。
- 卡片仍是工作区名和短 ID 时，可检查会话是否已有标题，以及看板主机能否读取同一份会话索引。
