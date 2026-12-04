# 合并桌宠重复命中查询与 IPC

> project-team 工作包 · id=w-m-v200-hit-test-cost · role=L3_executor

你是命名 Worker 会话「合并桌宠重复命中查询与 IPC」（非 Router）。
已分派 Ticket T-099：合并桌宠重复命中查询与 IPC
目标/验收：复现窗口移动和状态回执重复查询，去重或合并无变化事件；保留透明区穿透、立绘/气泡交互、窗口移动和多缩放，用计数回归验证。实际安装保持退出。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-099 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-099
- Worker: w-m-v200-hit-test-cost
- Host: codex
- 派工时间: 2026-12-03T14:43:42.623Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
