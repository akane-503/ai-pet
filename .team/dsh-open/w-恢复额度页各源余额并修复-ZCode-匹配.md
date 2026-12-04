# 恢复额度页各源余额并修复 ZCode 匹配

> project-team 工作包 · id=w-恢复额度页各源余额并修复-ZCode-匹配 · role=L3_executor

你是命名 Worker 会话「恢复额度页各源余额并修复 ZCode 匹配」（非 Router）。
已分派 Ticket T-051：恢复额度页各源余额并修复 ZCode 匹配
目标/验收：复现：ZCode 前台显示当前中转站暂无额度；0a6cd15 后 route 不匹配的已启用源（Codex/Zhipu 等）被隐藏，余额页只剩 DeepSeek/Cursor。要求所有启用源照常显示自己的余额/窗口，route 只决定当前工具归属不隐藏其他源；ZCode 按实际模型（DeepSeek）或 ZCode 计划显示；禁用源不刷新不复活；覆盖 matched/unmatched/manual、切模型、无 Key；回归在册，npm test 全绿，提交可回滚候选。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-051 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-051
- Worker: w-恢复额度页各源余额并修复-ZCode-匹配
- Host: dsh
- 派工时间: 2026-12-02T15:29:44.445Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
