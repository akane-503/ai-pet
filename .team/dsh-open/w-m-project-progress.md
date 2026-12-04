# 项目进度面板与模块树

> project-team 工作包 · id=w-m-project-progress · role=L3_executor

你是命名 Worker 会话「项目进度面板与模块树」（非 Router）。
已分派 Ticket T-003：项目进度面板与模块树
目标/验收：P0。先验证已有面板分支。旧任务板、新 PM 模块树、空项目、状态读取失败 4 组数据均正确显示；同一工作树的 Windows 长短路径显示为 1 条。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-003 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-003
- Worker: w-m-project-progress
- Host: codex
- 派工时间: 2026-11-20T10:36:17.915Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
