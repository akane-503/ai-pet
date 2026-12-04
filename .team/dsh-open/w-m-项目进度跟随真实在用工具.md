# 项目进度跟随真实在用工具

> project-team 工作包 · id=w-m-项目进度跟随真实在用工具 · role=L3_executor

你是命名 Worker 会话「项目进度跟随真实在用工具」（非 Router）。
已分派 Ticket T-015：项目进度跟随真实在用工具
目标/验收：项目进度自动识别改为按「最近真实用户输入」选取当前项目（闲置工具的旧会话不再抢占，如 Codex 11-20 的微机）；ZCode 多活跃会话按最后发送账本选取而非僵尸 presence；识别到的目录无 .team 时保留上次有效目录并给明确提示；回归在册；npm test 全绿
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-015 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-015
- Worker: w-m-项目进度跟随真实在用工具
- Host: zcode
- 派工时间: 2026-11-26T16:44:04.287Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
