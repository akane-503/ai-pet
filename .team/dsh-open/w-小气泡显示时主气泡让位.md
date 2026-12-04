# 小气泡显示时主气泡让位

> project-team 工作包 · id=w-小气泡显示时主气泡让位 · role=L3_executor

你是命名 Worker 会话「小气泡显示时主气泡让位」（非 Router）。
已分派 Ticket T-073：小气泡显示时主气泡让位
目标/验收：按用户要求：ziagent 小气泡/悬停卡显示期间主气泡不出现（让位）；卡片收起后主气泡恢复或补显；事件气泡不能丢，排队到卡片收起后显示；极端同显时再兜底避让。压缩悬停卡信息层级。覆盖 hover/pin、气泡超时、长文本、多宿主、100/125/150% DPI；前后截图与 npm test 全绿。截图 .team/local/evidence/T-070-user-screenshot.png。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-073 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-073
- Worker: w-小气泡显示时主气泡让位
- Host: dsh
- 派工时间: 2026-12-03T07:39:54.352Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
