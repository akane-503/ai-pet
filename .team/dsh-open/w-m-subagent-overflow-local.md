# 更新本机子智能体收起按钮

> project-team 工作包 · id=w-m-subagent-overflow-local · role=L3_executor

你是命名 Worker 会话「更新本机子智能体收起按钮」（非 Router）。
已分派 Ticket T-071：更新本机子智能体收起按钮
目标/验收：在实际安装版上仅更新已验收的收起修复。确认候选 EXE 和 ASAR 完整性、保留数据及扩展、备份可回滚；基于本机现有构建流程，正常退出并仅重启桌宠；核对包内差异、进程启动和最终渲染。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-071 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-071
- Worker: w-m-subagent-overflow-local
- Host: codex
- 派工时间: 2026-12-03T05:23:47.403Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
