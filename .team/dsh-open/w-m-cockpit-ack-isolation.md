# 修复驾驶舱验收台账归属和托盘计数

> project-team 工作包 · id=w-m-cockpit-ack-isolation · role=L3_executor

你是命名 Worker 会话「修复驾驶舱验收台账归属和托盘计数」（非 Router）。
已分派 Ticket T-024：修复驾驶舱验收台账归属和托盘计数
目标/验收：CR-028。写集 src/main/{main,cockpit,team-radar}.js、scripts/test-module-tree.js。避免跨项目同号串台账或同票新提交继承旧结论；托盘分别正确显示待确认、卡住。兼容可证归属的历史台账，保留历史记录，专项与 npm test。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-024 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-024
- Worker: w-m-cockpit-ack-isolation
- Host: codex
- 派工时间: 2026-12-01T17:43:36.104Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
