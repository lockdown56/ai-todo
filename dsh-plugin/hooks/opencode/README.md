# OpenCode 看板 Hook

在 OpenCode 服务端的 Linux、WSL 或 macOS 环境安装 Python 3 和 `todo`。给服务进程设置 `TODOLIST_API_URL`，并在同一环境通过 `todo auth login --api-key` 配置上报 API Key，或提供 `TODOLIST_API_KEY`。凭据放在本地。

在此目录执行 `npm install --no-package-lock`，将此目录的绝对路径加到 `opencode.json(c)` 的 `plugins` 数组。插件依赖 OpenCode 2.4 的 SDK。也可以在插件配置项中设置 `options.apiUrl`，并使用 `todo auth login --api-key` 保存该地址的上报凭据。

重启 OpenCode 后，在一个会话提交两条消息，确认来源为 `opencode` 的同一张卡片在「进行中」和「待处理」之间切换。归档或删除会话会结束卡片。直接退出客户端时，卡片保留最后一次上报的状态，可从看板结束。

[OpenCode 2.x 插件文档](https://opencode.ai/docs/build/plugins/server)
