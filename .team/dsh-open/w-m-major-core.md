# 共享配置、设置与启动迁移

> project-team 工作包 · id=w-m-major-core · role=L3_executor

你是命名 Worker 会话「共享配置、设置与启动迁移」（非 Router）。
已分派 Ticket T-092：共享配置、设置与启动迁移
目标/验收：复核共享数据与入口、配置加载、兼容迁移、IPC 和窗口生命周期；聚焦可复现问题及过时分支，公共入口改动串行验收。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-092 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-092
- Worker: w-m-major-core
- Host: codex
- 派工时间: 2026-12-03T09:14:50.057Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
