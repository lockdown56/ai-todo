# Qoder 看板 Hook

在 Qoder 的 Linux、WSL 或 macOS 执行环境安装 Python 3 和 `todo`。给 Qoder 进程设置 `TODOLIST_API_URL`，并在同一环境通过 `todo auth login --api-key` 配置上报 API Key，或提供 `TODOLIST_API_KEY`。凭据放在本地。从桌面启动时确认客户端能继承这些设置。

将 [settings.example.json](settings.example.json) 中的 `hooks` 合并进 `~/.qoder/settings.json`，也可放到项目的 `.qoder/settings.local.json`。把命令中的脚本替换为仓库内 `agent-run.py` 的绝对路径，保留已有的 hook 配置。

首次提交消息会创建来源为 `qoder` 的卡片。回复结束后进入「待处理」，下一条消息恢复原卡片。支持 `StopFailure` 的客户端会把执行异常上报为待处理。客户端发出 `SessionEnd` 时结束卡片。

[Qoder CLI Hooks](https://docs.qoder.com/cli/hooks) · [Qoder IDE Hooks](https://docs.qoder.com/extensions/hooks)
