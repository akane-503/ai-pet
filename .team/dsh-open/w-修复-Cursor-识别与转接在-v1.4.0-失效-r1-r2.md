# 修复 Cursor 识别与转接在 v1.4.0 失效（改派）

> project-team 工作包 · id=w-修复-Cursor-识别与转接在-v1.4.0-失效-r1-r2 · role=L3_executor

你是命名 Worker 会话「修复 Cursor 识别与转接在 v1.4.0 失效（改派）」（非 Router）。
已分派 Ticket T-045：修复 Cursor 识别与转接在 v1.4.0 失效
目标/验收：复现本机已装 v1.4.0：Cursor 前台会话识别不到、转接不可用；核对基础包与交接组件门控、安装内容、配置迁移及 cursor-agent 探测；修复后以真实窗口切换和转接验证，回归在册，提交可回滚候选。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-045 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-045
- Worker: w-修复-Cursor-识别与转接在-v1.4.0-失效-r1-r2
- Host: claude
- 派工理由: 选 Claude Code（中转站）：擅长[通用]，无快照，预估 ¥6.93；跳过 cursor：共享周额度已用 100%，重置前恢复，zcode：免费体验套餐（已用完）已用完（另：每周 积分已用 100%，重置前恢复）
- 派工时间: 2026-12-02T11:51:04.288Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
