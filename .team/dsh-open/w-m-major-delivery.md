# 版本整合、回归和交付

> project-team 工作包 · id=w-m-major-delivery · role=L3_executor

你是命名 Worker 会话「版本整合、回归和交付」（非 Router）。
已分派 Ticket T-094：版本整合、回归和交付
目标/验收：从最终候选构建并做全套回归、包内启动和升级组合验证；维护版本号、锁文件与发布说明，交源码提交、标签、产物和 SHA-256。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-094 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-094
- Worker: w-m-major-delivery
- Host: codex
- 派工时间: 2026-12-03T09:14:52.205Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
