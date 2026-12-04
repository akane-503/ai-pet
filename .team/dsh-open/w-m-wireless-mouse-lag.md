# 只读排查无线鼠标卡顿

> project-team 工作包 · id=w-m-wireless-mouse-lag · role=L3_executor

你是命名 Worker 会话「只读排查无线鼠标卡顿」（非 Router）。
已分派 Ticket T-097：只读排查无线鼠标卡顿
目标/验收：后台识别鼠标接收链路、设备异常、USB/蓝牙事件和 CPU DPC 中断迹象；结合安装前后资源，报告可证实结果和最短区分办法，禁止改驱动、设备和电源配置。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-097 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-097
- Worker: w-m-wireless-mouse-lag
- Host: codex
- 派工时间: 2026-12-03T13:53:36.838Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
