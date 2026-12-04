# 原生工具不得因环境变量误判为中转站

> project-team 工作包 · id=w-原生工具不得因环境变量误判为中转站 · role=L3_executor

你是命名 Worker 会话「原生工具不得因环境变量误判为中转站」（非 Router）。
已分派 Ticket T-057：原生工具不得因环境变量误判为中转站
目标/验收：本机 Codex config 无 model_provider/base_url，但 OPENAI_BASE_URL 环境变量让 readCodex 返回 relay 且无 Key → unmatched，前台显示中转站未配置。规则：只有工具自身配置显式 relay（base_url/model_provider）或本机存在匹配 provider 时才按 relay；单纯 env base URL 不得覆盖 native；Claude/ZCode 同理；补回归（native、env-only、显式 relay、匹配/不匹配 Key）；npm test 全绿。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-057 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-057
- Worker: w-原生工具不得因环境变量误判为中转站
- Host: dsh
- 派工时间: 2026-12-02T17:28:32.186Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
