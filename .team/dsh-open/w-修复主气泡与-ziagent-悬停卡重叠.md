# 修复主气泡与 ziagent 悬停卡重叠

> project-team 工作包 · id=w-修复主气泡与-ziagent-悬停卡重叠 · role=L3_executor

你是命名 Worker 会话「修复主气泡与 ziagent 悬停卡重叠」（非 Router）。
已分派 Ticket T-072：修复主气泡与 ziagent 悬停卡重叠
目标/验收：主气泡与 ziagent 悬停卡同显时重叠：截图 .team/local/evidence/T-070-user-screenshot.png 显示消耗速度气泡压住 ZCode 悬停卡；T-058 加的 Harness/模型/额度源字段让卡片更高。要求碰撞避让（卡片下移/横向错开或主泡上移），不遮挡文字；卡片信息层级压缩；覆盖多宿主、长文本、100/125/150% DPI、气泡超时收起；前后截图与回归；npm test 全绿。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-072 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-072
- Worker: w-修复主气泡与-ziagent-悬停卡重叠
- Host: dsh
- 派工时间: 2026-12-03T07:36:39.336Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
