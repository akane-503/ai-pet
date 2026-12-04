# Git 基线与远端对账

> project-team 工作包 · id=w-m-major-git · role=L3_executor

你是命名 Worker 会话「Git 基线与远端对账」（非 Router）。
已分派 Ticket T-086：Git 基线与远端对账
目标/验收：核对 5 个远端独有提交及现有本地改动，保留双方有效行为；给出干净的统一候选基线、回归与安全同步路径；复用旧审查短回写。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-086 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-086
- Worker: w-m-major-git
- Host: codex
- 派工时间: 2026-12-03T09:14:46.007Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
