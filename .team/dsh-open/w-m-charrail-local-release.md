# 更新本机桌宠并验证新版小气泡

> project-team 工作包 · id=w-m-charrail-local-release · role=L3_executor

你是命名 Worker 会话「更新本机桌宠并验证新版小气泡」（非 Router）。
已分派 Ticket T-027：更新本机桌宠并验证新版小气泡
目标/验收：待 main 合入后基于已装 1.3.8 生成候选，仅更新三项已验改动。核对 EXE/ASAR、包内渲染和原生模块，备份后只重启 ai-pet；验证实际进程与产物，失败则恢复。无代码写集，不推远端。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-027 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-027
- Worker: w-m-charrail-local-release
- Host: codex
- 派工时间: 2026-12-02T04:03:38.532Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
