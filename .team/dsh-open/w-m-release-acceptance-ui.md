# 交付验收页与重复入口清理

> project-team 工作包 · id=w-m-release-acceptance-ui · role=L3_executor

你是命名 Worker 会话「交付验收页与重复入口清理」（非 Router）。
已分派 Ticket T-035：交付验收页与重复入口清理
目标/验收：核定用户触达的验收入口，首屏只留待验收事项、结论、交付物和必要动作；证据折叠。合并重复入口和冗余提示，保留既有验收结果、行动与键盘操作。交前后截图。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-035 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-035
- Worker: w-m-release-acceptance-ui
- Host: codex
- 派工时间: 2026-12-02T04:47:39.453Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
