# 子 Agent 确认入口与主宠立绘归属

> project-team 工作包 · id=w-子-Agent-确认入口与主宠立绘归属 · role=L3_executor

你是命名 Worker 会话「子 Agent 确认入口与主宠立绘归属」（非 Router）。
已分派 Ticket T-056：子 Agent 确认入口与主宠立绘归属
目标/验收：按用户反馈改两处：1) 子 Agent 等你确认时，点击值守条工单卡/气泡打开项目管理驾驶舱「等你确认」泳道并选中该事项，直接可见通过/有问题操作；2) 多工具多项目并行时主宠立绘与子 Agent 不对应：悬停/点击值守条某宿主时主宠临时切到该宿主角色，离开恢复前台工具角色；卡片带宿主/项目标识；不破坏前台识别与 260ms 缓冲；覆盖多项目多宿主、等待确认/进行中、100/125/150% DPI；离屏截图与 npm test 全绿。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-056 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-056
- Worker: w-子-Agent-确认入口与主宠立绘归属
- Host: dsh
- 派工时间: 2026-12-02T17:15:40.325Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
