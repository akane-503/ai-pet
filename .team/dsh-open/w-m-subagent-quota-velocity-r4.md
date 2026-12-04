# 核对并优化会话额度速度监控（改派）

> project-team 工作包 · id=w-m-subagent-quota-velocity-r4 · role=L3_executor

你是命名 Worker 会话「核对并优化会话额度速度监控（改派）」（非 Router）。
已分派 Ticket T-059：核对并优化会话额度速度监控
目标/验收：复核本机额度速度和实际路由。有效样本才显示值、单位、来源与观察窗口，空闲/过期收起，切换清旧速率；覆盖共享额度、无样本、网络失败。认领写集；若依赖 T-057 的路由或气泡共享文件先报告 PM，保留兼容。交真实样本或可复现的回放证据。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-059 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-059
- Worker: w-m-subagent-quota-velocity-r4
- Host: dsh
- 派工理由: 选 DSH（DeepSeek）：擅长[通用]，历史 其它 类 5/5 次达标，余额 21.22 CNY，预估 ¥0.35
- 派工时间: 2026-12-02T20:53:04.951Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
