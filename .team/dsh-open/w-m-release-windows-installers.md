# 构建 Windows 基础包与两个可选扩展

> project-team 工作包 · id=w-m-release-windows-installers · role=L3_executor

你是命名 Worker 会话「构建 Windows 基础包与两个可选扩展」（非 Router）。
已分派 Ticket T-036：构建 Windows 基础包与两个可选扩展
目标/验收：生成基础安装器、模型 API 扩展与交接扩展；支持增装、移除、版本边界及旧版迁移。发布 SHA256 和说明。PM 使用独立仓安装包，ai-pet 只提供可选连接。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-036 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-036
- Worker: w-m-release-windows-installers
- Host: codex
- 派工时间: 2026-12-02T04:47:40.394Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
