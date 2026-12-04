# 额度状态一致性

> project-team 工作包 · id=w-m-quota-state · role=L3_executor

你是命名 Worker 会话「额度状态一致性」（非 Router）。
已分派 Ticket T-004：额度状态一致性
目标/验收：P1。核对常用额度来源，桌宠气泡与快捷面板一致区分有效零、缺字段、凭证失效、限流和网络失败 5 种状态。失败结果误显示为 0% 的次数为 0。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-004 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-004
- Worker: w-m-quota-state
- Host: codex
- 派工时间: 2026-11-20T10:36:18.207Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
