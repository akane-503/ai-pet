# 技能部署前先备份

> project-team 工作包 · id=w-m-skill-backup · role=L3_executor

你是命名 Worker 会话「技能部署前先备份」（非 Router）。
已分派 Ticket T-040：技能部署前先备份用户同名技能
目标/验收：覆盖或删除前，目标目录存在且内容与随包版本不一致时，先整目录复制到 ~/.handoff/backups/skills 下并在结果里带回备份路径；内容一致不备份。部署和移除仍然成功。test-skills.js 覆盖：不同内容时备份等于原内容、移除同理、内容一致无备份。npm test 全绿。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-040 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-040
- Worker: w-m-skill-backup
- Host: cursor
- 派工时间: 2026-12-02T08:39:48.361Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
