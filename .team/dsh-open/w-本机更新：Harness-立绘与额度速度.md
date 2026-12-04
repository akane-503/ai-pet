# 本机更新：Harness/立绘与额度速度

> project-team 工作包 · id=w-本机更新：Harness-立绘与额度速度 · role=L3_executor

你是命名 Worker 会话「本机更新：Harness/立绘与额度速度」（非 Router）。
已分派 Ticket T-064：本机更新：Harness/立绘与额度速度
目标/验收：基于 main 0d5f184 构建本机候选，覆盖 E:/06_Software/ai-pet；包含 T-058 Harness/模型/HY 立绘与 T-059 额度速度；核对 EXE/ASAR、koffi/winsnap、charrail 12+9、20 分钟压力；备份后用干净环境仅重启桌宠并验证 15 分钟不退出；失败恢复，不推远端；实机观感留人工。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-064 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-064
- Worker: w-本机更新：Harness-立绘与额度速度
- Host: dsh
- 派工时间: 2026-12-02T22:35:40.033Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
