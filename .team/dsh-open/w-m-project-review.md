# 全项目复查与改进清单

> project-team 工作包 · id=w-m-project-review · role=L3_executor

你是命名 Worker 会话「全项目复查与改进清单」（非 Router）。
已分派 Ticket T-039：全项目复查与改进清单
目标/验收：只读复查 main 58398bb 的主进程、渲染层、共享模块、测试、构建与文档；交按收益/风险排序的改进清单（每条带证据路径、建议写集、是否与 T-034/T-036 在途写集重叠），不改任何文件。报告落 %TEMP%/aipet-review-20261202/REVIEW.md
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-039 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-039
- Worker: w-m-project-review
- Host: cursor
- 派工时间: 2026-12-02T08:17:31.111Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
