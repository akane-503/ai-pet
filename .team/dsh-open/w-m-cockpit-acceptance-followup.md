# 驾驶舱与值守提醒实机收口

> project-team 工作包 · id=w-m-cockpit-acceptance-followup · role=L3_executor

你是命名 Worker 会话「驾驶舱与值守提醒实机收口」（非 Router）。
已分派 Ticket T-022：驾驶舱与值守提醒实机收口
目标/验收：只读比对 main 与本机安装版本；核验六泳道、历史验收台账重启持久化、气泡/托盘去重与静默、125%及150%缩放。交回版本指纹、场景结果和最小返工建议。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-022 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-022
- Worker: w-m-cockpit-acceptance-followup
- Host: codex
- 派工时间: 2026-12-01T17:38:09.486Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
