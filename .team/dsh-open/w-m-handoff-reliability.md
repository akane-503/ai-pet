# 跨工具转接与交回可靠性

> project-team 工作包 · id=w-m-handoff-reliability · role=L3_executor

你是命名 Worker 会话「跨工具转接与交回可靠性」（非 Router）。
已分派 Ticket T-002：跨工具转接与交回可靠性
目标/验收：P0。沿用现有改动，核对 Codex/Cursor/DSH/Pi 的会话、工作区和回退共 12 个用例，错项目和失败误发送均为 0，交回通知同一事件仅 1 次。先做对照验证，保留主工作树在途文件。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-002 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-002
- Worker: w-m-handoff-reliability
- Host: codex
- 派工时间: 2026-11-20T10:36:17.538Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
