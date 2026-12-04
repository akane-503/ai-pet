# Claude Code 会话接入项目管理面板

> project-team 工作包 · id=w-Claude-Code-会话接入项目管理面板 · role=L3_executor

你是命名 Worker 会话「Claude Code 会话接入项目管理面板」（非 Router）。
已分派 Ticket T-074：Claude Code 会话接入项目管理面板
目标/验收：本机 Claude Code 正在 E:/07_Study/School/具身智能（有 .team）工作，但桌宠项目面板/驾驶舱不显示该会话与项目。要求：从 Claude Code 本地 transcript 读 cwd/标题/最近输入，纳入项目候选；项目有 .team 时面板可切到该项目并读 PM status；驾驶舱/值守条把活跃 Claude 会话显示为 host=claude 的外部执行会话（项目、标题、最近活动、可见工单关联），不伪造 ticket 状态；多项目/多会话按最近真实输入排序并可切换；无 .team/过期/大 transcript 降级。证据：真实具身智能会话与 ai-pet 对照；npm test 全绿。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-074 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-074
- Worker: w-Claude-Code-会话接入项目管理面板
- Host: dsh
- 派工时间: 2026-12-03T07:50:35.900Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
