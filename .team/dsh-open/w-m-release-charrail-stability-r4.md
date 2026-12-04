# 修复子 Agent 气泡抖动与主气泡冲突（改派）

> project-team 工作包 · id=w-m-release-charrail-stability-r4 · role=L3_executor

你是命名 Worker 会话「修复子 Agent 气泡抖动与主气泡冲突（改派）」（非 Router）。
已分派 Ticket T-038：修复子 Agent 气泡抖动与主气泡冲突
目标/验收：实机复现鼠标小移动导致的抖动/卡顿，悬停停留和移开用稳定边界；子泡/头像卡与主泡不重叠抢占。验证轻移、相邻头像、透明区、同一时机与 100/150% DPI。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-038 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-038
- Worker: w-m-release-charrail-stability-r4
- Host: cursor
- 派工理由: 选 Cursor：擅长[通用]，共享周额度已用 92%，预估 ¥0
- 派工时间: 2026-12-02T08:26:14.378Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
