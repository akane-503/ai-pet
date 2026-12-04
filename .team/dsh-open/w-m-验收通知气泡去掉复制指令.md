# 验收通知气泡去掉复制指令

> project-team 工作包 · id=w-m-验收通知气泡去掉复制指令 · role=L3_executor

你是命名 Worker 会话「验收通知气泡去掉复制指令」（非 Router）。
已分派 Ticket T-013：验收通知气泡去掉复制指令
目标/验收：sponsor 时刻（sponsor-gate/deliverable-ready/returned）不出复制指令小气泡；侧边操作气泡仅在真有可点动作（如可「已交回」或进行中交接）时出现，纯通知不露；普通外部交接仍可复制提示词；回归在册；npm test 全绿
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-013 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-013
- Worker: w-m-验收通知气泡去掉复制指令
- Host: zcode
- 派工时间: 2026-11-24T11:57:56.593Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
