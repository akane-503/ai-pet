# 修复接手/转接卡住

> project-team 工作包 · id=w-修复接手-转接卡住 · role=L3_executor

你是命名 Worker 会话「修复接手/转接卡住」（非 Router）。
已分派 Ticket T-068：修复接手/转接卡住
目标/验收：本机 main 90e17d6 点击接手/转接后动作无响应、卡住。重点排查 T-062 koffi 窗口枚举在目标查找时是否阻塞、T-058 harness/handoff 源逻辑、目标启动 await 无超时。要求窗口枚举/目标等待加超时与降级，失败出错误气泡而不是卡住；覆盖 Cursor/Claude/ZCode 目标、无窗口、工具未启动；回归与真实操作证据；npm test 全绿。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-068 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-068
- Worker: w-修复接手-转接卡住
- Host: dsh
- 派工时间: 2026-12-02T23:47:48.203Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
