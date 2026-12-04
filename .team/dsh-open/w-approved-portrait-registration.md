# 五张定稿立绘角色接入

> project-team 工作包 · id=w-approved-portrait-registration · role=L3_executor

你是命名 Worker 会话「五张定稿立绘角色接入」（非 Router）。
已分派 Ticket T-028：登记并验证五张定稿立绘
目标/验收：CR-032 第二段：把已定稿 Llama 与 Mistral 登记成可选桌宠角色，验证这两张及 MiMo、混元 HY、MiniMax 的常态资源加载与切换。沿用现有角色下拉/托盘选择、portraitOnly 与额度识别，不扩大到 BigModel、Composer 或改模型识别策略。src/main/main.js 在 T-025 租约释放前禁止写，先做只读核对；须待素材 T-026 合入，并从最新 main 整理自己的隔离分支。仅两条精确写集，先拿租约；运行相关回归、提交后短回写。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-028 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-028
- Worker: w-approved-portrait-registration
- Host: codex
- 派工时间: 2026-12-02T04:04:12.736Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
