# 可选组件运行时与旧版迁移（改派）

> project-team 工作包 · id=w-m-release-component-runtime-r1 · role=L3_executor

你是命名 Worker 会话「可选组件运行时与旧版迁移（改派）」（非 Router）。
已分派 Ticket T-034：可选组件运行时与旧版迁移
目标/验收：按已确认契约拆注册、加载与后台任务。基础额度独立；API 功能凭证就绪才运行；交接本地可用；PM 外部控制面可探测。升级迁移、禁用和移除均保留配置与旧数据。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-034 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-034
- Worker: w-m-release-component-runtime-r1
- Host: dsh
- 派工理由: 选 DSH（DeepSeek）：擅长[配置]，余额 59.56 CNY，预估 ¥0.3；跳过 zcode：免费体验套餐（已用完）已用完（另：每周 积分已用 100%，重置前恢复）
- 派工时间: 2026-12-02T08:14:47.018Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
