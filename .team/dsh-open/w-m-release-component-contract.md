# 组件清单、依赖契约与发布基线

> project-team 工作包 · id=w-m-release-component-contract · role=L3_executor

你是命名 Worker 会话「组件清单、依赖契约与发布基线」（非 Router）。
已分派 Ticket T-032：组件清单、依赖契约与发布基线
目标/验收：逐项盘点入口、后台、设置、存量数据与包归属，标明保留/合并/移除。明确四组件同版本契约和旧版适配，核对本地/远端双方变更并建立安全发布基线。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-032 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-032
- Worker: w-m-release-component-contract
- Host: codex
- 派工时间: 2026-12-02T04:47:37.326Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
