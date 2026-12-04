# 修复值守头像悬停界面与未知状态

> project-team 工作包 · id=w-m-charrail-hover-state · role=L3_executor

你是命名 Worker 会话「修复值守头像悬停界面与未知状态」（非 Router）。
已分派 Ticket T-030：修复值守头像悬停界面与未知状态
目标/验收：CR-034。复现实际安装版截图。原生长提示改紧凑卡片，状态/任务/额度各行可读；适配屏边，保持点击和事件气泡。确认灰头像工具与真实状态并修复，有数据就显示，缺失说明原因。交互回归、同尺度截图、npm test。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-030 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-030
- Worker: w-m-charrail-hover-state
- Host: codex
- 派工时间: 2026-12-02T04:21:23.951Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
