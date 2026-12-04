# 本机升级 ToolPerch 2.0.0 并测占用

> project-team 工作包 · id=w-m-v200-local-upgrade · role=L3_executor

你是命名 Worker 会话「本机升级 ToolPerch 2.0.0 并测占用」（非 Router）。
已分派 Ticket T-096：本机升级 ToolPerch 2.0.0 并测占用
目标/验收：核对 2.0.0 基础包与现有目录，先备份可回退，后台保留数据原目录覆盖升级。仅重启桌宠，核实版本、进程和升级前后资源；实机观感待用户确认。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-096 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-096
- Worker: w-m-v200-local-upgrade
- Host: codex
- 派工时间: 2026-12-03T13:50:20.163Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
