# 修复 ZCode 角色休息差分与额度归属

> project-team 工作包 · id=w-修复-ZCode-角色休息差分与额度归属 · role=L3_executor

你是命名 Worker 会话「修复 ZCode 角色休息差分与额度归属」（非 Router）。
已分派 Ticket T-066：修复 ZCode 角色休息差分与额度归属
目标/验收：本机 ZCode 当前模型 deepseek-flash、route→deepseek，前台工具为 zcode；zhipu 计划 100%/not entitled，但 zcode-rest 眼罩未触发（rest 判定走了 deepseek 余额 17.82）。要求 zcode 角色的 rest 用 ZCode 自身计划快照（zhipu）判定；按实际模型切到 deepseek 角色时用 deepseek 余额；角色、额度卡与休息差分同一口径；覆盖 zcode→deepseek/GLM、zhipu 100%、deepseek 0/低、无快照；回归与截图。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-066 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-066
- Worker: w-修复-ZCode-角色休息差分与额度归属
- Host: dsh
- 派工时间: 2026-12-02T23:34:37.426Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
