# 修复主气泡消耗速度排版与值守卡白框错位

> project-team 工作包 · id=w-修复主气泡消耗速度排版与值守卡白框错位 · role=L3_executor

你是命名 Worker 会话「修复主气泡消耗速度排版与值守卡白框错位」（非 Router）。
已分派 Ticket T-052：修复主气泡消耗速度排版与值守卡白框错位
目标/验收：按用户截图修复：1) 主气泡消耗速度页在长来源名时标题截断/换行、金额与说明层级混乱；2) 值守条 hover 小卡白色底板与气泡不匹配，气泡弹出/移动时底板不跟随。要求长名称截断合理、标题/金额/说明不乱换行；卡片底板与内容同尺寸同位置并随展开收起同步；覆盖 100/125/150% DPI，离屏截图证据，npm test 全绿。截图 .team/local/evidence/T-052-user-screenshot.png。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-052 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-052
- Worker: w-修复主气泡消耗速度排版与值守卡白框错位
- Host: dsh
- 派工时间: 2026-12-02T15:52:14.548Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
