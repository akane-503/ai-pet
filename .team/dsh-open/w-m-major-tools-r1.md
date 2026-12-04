# 工具识别、模型与额度（改派）

> project-team 工作包 · id=w-m-major-tools-r1 · role=L3_executor

你是命名 Worker 会话「工具识别、模型与额度（改派）」（非 Router）。
已分派 Ticket T-088：工具识别、模型与额度
目标/验收：检查真实工具窗口、模型识别、路由及账号隔离、余额和速率；覆盖切换、空闲和故障回退，提交可复现问题与最小修复。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-088 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-088
- Worker: w-m-major-tools-r1
- Host: dsh
- 派工理由: 选 DSH（DeepSeek）：擅长[通用]，历史 其它 类 9/9 次达标，余额 91.17 CNY，预估 ¥0.27；跳过 cursor：共享周额度已用 100%，重置前恢复，zcode：免费体验套餐（已用完）已用完（另：每周 积分已用 100%，重置前恢复）
- 派工时间: 2026-12-03T09:17:46.480Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
