# Cursor 会话按实际模型显示角色

> project-team 工作包 · id=w-m-cursor-session-model · role=L3_executor

你是命名 Worker 会话「Cursor 会话按实际模型显示角色」（非 Router）。
已分派 Ticket T-044：Cursor 会话按实际模型显示角色
目标/验收：先只读定位桌宠主气泡、值守条、面板里 Cursor 会话的模型和角色各取自哪里（PM status 把 cursor 固定映射为 grok/cursor-auto）；Cursor 会话用 Claude 时显示 Claude，模型未知时显示未知而不借用其他宿主；回归在册，npm test 全绿；PM 仓侧需改的写进缺口。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-044 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-044
- Worker: w-m-cursor-session-model
- Host: codex
- 派工理由: 选 Codex：擅长[test]，历史 测试 类 2/2 次达标，5小时已用 34%，预估 ¥2.53；跳过 cursor：共享周额度已用 100%，重置前恢复，zcode：免费体验套餐（已用完）已用完（另：每周 积分已用 100%，重置前恢复）
- 派工时间: 2026-12-02T11:13:43.942Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
