# 恢复前台工具自动识别和 ziagent 小气泡（改派）

> project-team 工作包 · id=w-m-v140-live-regression-r1-r2 · role=L3_executor

你是命名 Worker 会话「恢复前台工具自动识别和 ziagent 小气泡（改派）」（非 Router）。
已分派 Ticket T-041：恢复前台工具自动识别和 ziagent 小气泡
目标/验收：先复现本机 v1.4.0，核对实际运行路径、安装包与源码、组件能力和配置迁移，定位并修复识别至角色及 ziagent 信号至渲染；用实际窗口切换及真实会话验证，提交差异、回归和本机可回滚候选。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-041 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-041
- Worker: w-m-v140-live-regression-r1-r2
- Host: claude
- 派工理由: 选 Claude Code（中转站）：擅长[通用]，无快照，预估 ¥6.62；跳过 zcode：免费体验套餐（已用完）已用完（另：每周 积分已用 100%，重置前恢复），cursor：共享周额度已用 100%，重置前恢复
- 派工时间: 2026-12-02T11:55:50.303Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
