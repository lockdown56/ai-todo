# DSH 智能体任务上报

启动任务看板的 Host 插件 `@local/task-board` 后，DSH 会话会以 `dsh` 为来源出现在「智能体任务」看板。首次发送消息时创建卡片。Agent 提问或等待审批时进入「待决策」，回答或审批结束后回到「执行中」；一轮完成或中断后同样进入「待决策」，继续发送消息时回到「执行中」；归档会话后进入「已完成」。在看板完成卡片后再次发送消息会创建一张新卡片。会话改名会同步到仍在工作的卡片。卡片上的「打开会话」直接在主视图打开对应会话；会话已归档或已不在会话列表中时，按钮会提示原因而不是跳转。

上报使用看板的 AI 清单 API 地址。DSH Host 需要 Python 3 和 AI 清单 CLI。本机看板直接读取 DSH 会话标题。跨主机同步标题需要 CLI 和 AI 清单服务端支持 `todo agent rename`。凭据优先读取 `${DSH_HOME:-$HOME/.dsh}/task-board-reporter.key` 中的 API Key，也可以使用 DSH 启动环境中与目标 API 地址匹配的 `TODOLIST_API_KEY`，或使用 `todo auth login` 为该地址保存的 API Key。可用 `todo api-key create --name DSH --scope agent_reporter` 创建专用上报 Key。

更新已链接到 DSH Web profile 的任务看板时，在 `dsh-plugin` 目录运行 `pnpm build`，再重启 DSH Web Host。打开一个 DSH 会话并发送消息，在看板检查卡片和标题；让 Agent 提问或等待审批时检查卡片进入「待决策」，回答后确认回到「执行中」；随后归档会话并检查卡片是否进入「已完成」。上报失败时可在 DSH Host 日志中查找 `task-board`。
