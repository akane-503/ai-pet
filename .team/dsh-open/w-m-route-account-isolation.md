# 修复值守条串用其他账户额度

> project-team 工作包 · id=w-m-route-account-isolation · role=L3_executor

你是命名 Worker 会话「修复值守条串用其他账户额度」（非 Router）。
已分派 Ticket T-023：修复值守条串用其他账户额度
目标/验收：CR-027。写集 src/main/{host-model,charrail,quota-route}.js 及 scripts/{test-panel-visual,test-data,test-portrait-state}.js。修模型继承、同立绘补值、普通无 Key 单源归属；保留已知账户、官方直连与真实模型切换，复跑专项与 npm test。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-023 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-023
- Worker: w-m-route-account-isolation
- Host: codex
- 派工时间: 2026-12-01T17:42:34.863Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
