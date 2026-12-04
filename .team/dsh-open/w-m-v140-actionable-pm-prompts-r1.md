# 梳理需要用户处理的项目管理与交接气泡（改派）

> project-team 工作包 · id=w-m-v140-actionable-pm-prompts-r1 · role=L3_executor

你是命名 Worker 会话「梳理需要用户处理的项目管理与交接气泡（改派）」（非 Router）。
已分派 Ticket T-043：梳理需要用户处理的项目管理与交接气泡
目标/验收：复现截图并盘点计划确认、需拍板、验收缺口和交接气泡。每条写清事项和操作位置、按钮或有效回复；去除内部状态名、重复文本和同事件重复提醒。覆盖老消息、未知类型和长中文，并用真实产物截图和真实入口验证。先定位 PM 生产端与桌宠消费端边界，跨仓修改先回报写集。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-043 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-043
- Worker: w-m-v140-actionable-pm-prompts-r1
- Host: codex
- 派工理由: 选 Codex：擅长[通用]，历史 其它 类 3/4 次达标，5小时已用 39%，预估 ¥2.27；跳过 cursor：共享周额度已用 100%，重置前恢复，zcode：免费体验套餐（已用完）已用完（另：每周 积分已用 100%，重置前恢复）
- 派工时间: 2026-12-02T11:16:34.023Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
