# 修复 ZCode 当前工具的额度源匹配（改派）

> project-team 工作包 · id=w-修复-ZCode-当前工具的额度源匹配-r1 · role=L3_executor

你是命名 Worker 会话「修复 ZCode 当前工具的额度源匹配（改派）」（非 Router）。
已分派 Ticket T-050：修复 ZCode 当前工具的额度源匹配
目标/验收：复现当前工具 ZCode 显示「当前中转站暂无额度」：ZCODE_BASE_URL=https://zcode.z.ai 与 zhipu 源 api.z.ai 不匹配；ZCode 实际模型为 DeepSeek。按实际模型/计划选择额度源并显示，至少不回退为暂无；覆盖 ZCode 切模型、无 Key、DeepSeek/Zhipu 两路；回归在册，提交可回滚候选。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-050 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-050
- Worker: w-修复-ZCode-当前工具的额度源匹配-r1
- Host: codex
- 派工理由: 选 Codex：擅长[修复]，历史 后端 类 1/1 次达标，无快照，预估 ¥2.71；跳过 cursor：共享周额度已用 100%，重置前恢复
- 派工时间: 2026-12-02T15:29:42.698Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
