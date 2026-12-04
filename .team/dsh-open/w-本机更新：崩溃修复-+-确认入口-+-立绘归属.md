# 本机更新：崩溃修复 + 确认入口 + 立绘归属

> project-team 工作包 · id=w-本机更新：崩溃修复-+-确认入口-+-立绘归属 · role=L3_executor

你是命名 Worker 会话「本机更新：崩溃修复 + 确认入口 + 立绘归属」（非 Router）。
已分派 Ticket T-063：本机更新：崩溃修复 + 确认入口 + 立绘归属
目标/验收：基于 main 0112d03 构建本机候选，覆盖 E:/06_Software/ai-pet；包含 T-053 白底锚定、T-056 确认入口/立绘归属、T-057 env 原生路由、T-062 koffi 崩溃修复；核对 EXE/ASAR、koffi/winsnap、charrail 12+9 与 20 分钟压力；备份后用干净环境仅重启桌宠并验证 15 分钟不退出；失败恢复，不推远端；实机观感留人工。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-063 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-063
- Worker: w-本机更新：崩溃修复-+-确认入口-+-立绘归属
- Host: dsh
- 派工时间: 2026-12-02T19:54:22.452Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
