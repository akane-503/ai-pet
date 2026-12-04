# Windows 构建与发布验证

> project-team 工作包 · id=w-m-windows-release · role=L3_executor

你是命名 Worker 会话「Windows 构建与发布验证」（非 Router）。
已分派 Ticket T-006：Windows 构建与发布验证
目标/验收：P1。核对现有 Windows 测试和打包入口，验证两个发行版解包启动、安装包与更新元数据文件名一致、发布白名单通过。真实安装留作人工验收。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-006 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-006
- Worker: w-m-windows-release
- Host: codex
- 派工时间: 2026-11-20T10:36:18.748Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
