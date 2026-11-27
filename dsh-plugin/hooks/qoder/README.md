# Qoder 看板 Hook

以实际执行会话的 Qoder 运行时为准配置 Hook。同一运行时选用一种上报方式，以免同一会话创建两张卡。

| 使用方式 | 配置位置 | 上报方式 |
| --- | --- | --- |
| Qoder CLI | 执行环境的 `~/.qoder/settings.json`，或项目的 `.qoder/settings.local.json` | 本仓库的 `agent-run.py` |
| Windows Qoder CN 桌面版，使用 Windows 本地运行时 | Windows 用户目录的 `.qoder-cn/settings.json` | 用 `wsl.exe` 把 Hook 的标准输入转给 WSL 里的 `agent-run.py` |
| Windows Qoder CN 桌面版，连接 WSL 运行时 | WSL 用户目录的 `~/.qoder-cn/` | 本机安装的 `todo-kanban@local` 插件，包含桌面会话标题同步 |

## CLI 和 Windows 本地运行时

1. 在执行上报的 Linux、WSL 或 macOS 中安装 Python 3 和 `todo`。用 `todo --api-url "$TODOLIST_API_URL" health` 检查 API，再用 `todo --api-url "$TODOLIST_API_URL" auth login --api-key <上报Key>` 保存凭据。API Key 保存在本机。
2. 将 [settings.example.json](settings.example.json) 的 `hooks` 合并到对应配置，保留已有 Hook。CLI 使用 [agent-run.py](../agent-run.py) 的绝对路径，并让 Qoder 进程继承 `TODOLIST_API_URL` 和能找到 `todo` 的 `PATH`。
3. Windows 本地运行时将示例中每条命令换成下例的形式，修改 WSL 发行版、用户、API 地址和仓库路径。命令项设置 `"shell": "powershell"` 和 `"timeout": 10`。

```powershell
wsl.exe --distribution Ubuntu-22.04 --user <WSL用户> --exec /usr/bin/env -u TODOLIST_API_KEY TODOLIST_API_URL=<看板API地址> PATH=/home/<WSL用户>/.local/bin:/usr/bin:/bin /usr/bin/python3 /mnt/c/<仓库路径>/dsh-plugin/hooks/agent-run.py qoder
```

首次提交消息创建来源为 `qoder` 的卡片。回复结束进入「待处理」，下一条消息恢复同一张卡片。`StopFailure` 将异常中止上报为待处理，`SessionEnd` 结束卡片。这套配置使用会话工作目录和 ID 生成默认标题。

## Qoder CN 桌面版连接 WSL

本机这条链路使用独立的 `todo-kanban@local` 插件。它在 WSL 执行，沿用插件自己的运行 ID 和上报凭据。部署时需要插件源目录 `~/qoder-plugins/todo-kanban`，本仓库的 `settings.example.json` 用于上一节的通用上报方式。

1. 在 WSL 的 Qoder CN 中安装或启用本地插件 `todo-kanban@local`。本机版本为 `0.1.0`，运行时从 `~/.qoder-cn/plugins/cache/local/todo-kanban/0.1.0/` 加载。更新时确认安装副本里的 `hooks/hooks.json` 和 `scripts/kanban.py` 与插件源一致。
2. 确认插件注册了 `SessionStart`、`UserPromptSubmit`、`Notification`、`Stop`、`StopFailure` 和 `SessionEnd`。普通回复结束由 `Stop` 将原卡转为「待处理」。看板上的来源取决于该插件使用的 API Key 名称，本机显示为 `wsl@home`。
3. 要同步桌面标题，将可从 WSL 调用的 Windows Python 可执行文件绝对路径写到 `${XDG_CONFIG_HOME:-$HOME/.config}/qoder-todo-kanban/desktop-python`，文件只写一行路径。本机使用 `/mnt/c/Users/lockd/.local/bin/python.exe`。看板 API 需支持 `rename` 事件。
4. 重新连接 WSL 或重启 Qoder CN 运行时，随后在新会话中验证。脚本在 `Stop` 或 `StopFailure` 时用会话 ID 在 Windows 端只读查询 `%APPDATA%\com.qodercn.app.stable\main.sqlite` 的 `chat_sessions.title`。后台 Hook 缺少有效的 `WSL_INTEROP` 时，脚本使用存在的 `/run/WSL/1_interop`。如果标题晚于该轮 Hook 写入，后续一轮回复结束时会再次读取。

## 验证与排查

- 在新会话发送一条测试消息，确认看板建卡，回复结束后进入「待处理」。续聊时确认同一张卡恢复为「进行中」。使用桌面标题同步时，同时核对卡片标题与桌面侧栏。
- 若只建卡，先在 WSL 的 `~/.qoder-cn/logs/runs/*/qodercli.log` 按会话 ID 查 `Stop` 和 `plugin_id="todo-kanban@local"`，确认结束 Hook 由预期插件执行。插件的运行状态和报错在 `~/.qoder-cn/plugins/data/todo-kanban-local/todo-kanban/`，其中 `kanban.log` 记录标题读取和上报错误。
- 若状态更新但标题未更新，检查 `desktop-python` 指向的 Windows Python 能否从 WSL 启动，以及看板 OpenAPI 的 `POST /api/v1/agent-runs/{run_id}/events` 是否声明 `rename`。若卡片来源是 `wsl@home`，排查 WSL 中的插件安装副本。

[Qoder CLI Hooks](https://docs.qoder.com/cli/hooks) · [Qoder 桌面版 Hooks](https://docs.qoder.com/qoder/hooks)
