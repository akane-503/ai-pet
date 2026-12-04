# 修复桌宠透明窗口拦截桌面点击

> project-team 工作包 · id=w-m-v200-desktop-hit-test · role=L3_executor

你是命名 Worker 会话「修复桌宠透明窗口拦截桌面点击」（非 Router）。
已分派 Ticket T-098：修复桌宠透明窗口拦截桌面点击
目标/验收：复现新版右下角透明窗口实机吞点击；修正默认穿透和真实交互区域，仅保留桌宠可见区域、气泡、有效按钮点击。测桌面/托盘原坐标、100/125/150% 及显示/隐藏/移动后命中，确认正常再做本机候选。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-098 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-098
- Worker: w-m-v200-desktop-hit-test
- Host: codex
- 派工时间: 2026-12-03T14:09:35.625Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
