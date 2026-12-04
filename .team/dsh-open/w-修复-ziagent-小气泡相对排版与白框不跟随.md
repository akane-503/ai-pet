# 修复 ziagent 小气泡相对排版与白框不跟随

> project-team 工作包 · id=w-修复-ziagent-小气泡相对排版与白框不跟随 · role=L3_executor

你是命名 Worker 会话「修复 ziagent 小气泡相对排版与白框不跟随」（非 Router）。
已分派 Ticket T-053：修复 ziagent 小气泡相对排版与白框不跟随
目标/验收：按用户截图修 ziagent/值守条小气泡相对排版：白色底板与气泡内容不匹配，气泡弹出/收起时底板不跟随；要求底板与气泡同尺寸同位置、相对定位正确，展开/收起、相邻头像、越过主泡 260ms 缓冲下不闪不跳；覆盖 100/125/150% DPI，离屏截图证据；主气泡排版不要改；npm test 全绿。截图 .team/local/evidence/T-053-user-screenshot.png。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-053 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-053
- Worker: w-修复-ziagent-小气泡相对排版与白框不跟随
- Host: dsh
- 派工时间: 2026-12-02T15:53:46.462Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
