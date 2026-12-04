# 实际工具路由、额度与角色联动复核（改派）

> project-team 工作包 · id=w-m-live-route-acceptance-followup-r1 · role=L3_executor

你是命名 Worker 会话「实际工具路由、额度与角色联动复核（改派）」（非 Router）。
已分派 Ticket T-020：实际工具路由、额度与角色联动复核
目标/验收：只读复核 Codex、Claude、Gemini、ZCode、Pi 的已知/未知会话来源、停用额度、角色及气泡联动；来源不明不借用其他会话额度。交回可复现场景及最小返工建议。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-020 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-020
- Worker: w-m-live-route-acceptance-followup-r1
- Host: dsh
- 派工理由: 选 DSH（DeepSeek）：擅长[通用]，余额 71.19 CNY，预估 ¥0.32；跳过 zcode：免费体验套餐（已用完）已用完（另：每周 积分已用 100%，重置前恢复）
- 派工时间: 2026-12-01T17:39:07.608Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
