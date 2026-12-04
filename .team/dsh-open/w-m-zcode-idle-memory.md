# 核对 ZCode 空闲内存

> project-team 工作包 · id=w-m-zcode-idle-memory · role=L3_executor

你是命名 Worker 会话「核对 ZCode 空闲内存」（非 Router）。
已分派 Ticket T-095：核对 ZCode 空闲内存
目标/验收：只读采样，按主进程、渲染、扩展、GPU、终端分类核对 ZCode 私有工作集、私有提交、CPU 及后台活动；禁止结束进程、读聊天和改配置。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-095 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-095
- Worker: w-m-zcode-idle-memory
- Host: codex
- 派工时间: 2026-12-03T13:50:10.034Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
