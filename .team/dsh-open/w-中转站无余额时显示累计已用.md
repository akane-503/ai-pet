# 中转站无余额时显示累计已用

> project-team 工作包 · id=w-中转站无余额时显示累计已用 · role=L3_executor

你是命名 Worker 会话「中转站无余额时显示累计已用」（非 Router）。
已分派 Ticket T-065：中转站无余额时显示累计已用
目标/验收：newapi 中转站返回 unlimited/balance=null 但有 usedTotal 时，额度页卡片/气泡应显示累计已用 usedTotal + 来源域名 + 该站不提供剩余余额，不得显示不可查询或空；与当前工具气泡口径一致；覆盖 unlimited、有余额、usedTotal 缺失、网络失败；回归在册；npm test 全绿。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-065 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-065
- Worker: w-中转站无余额时显示累计已用
- Host: dsh
- 派工时间: 2026-12-02T23:33:25.030Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
