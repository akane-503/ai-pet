# 本机五张定稿常驻立绘

> project-team 工作包 · id=w-approved-portraits-local · role=L3_executor

你是命名 Worker 会话「本机五张定稿常驻立绘」（非 Router）。
已分派 Ticket T-029：更新本机桌宠的五张常驻立绘
目标/验收：CR-032 本机接入：待 T-028 合入 main、T-027 本机气泡更新结束后，基于当时实际安装版 E:/06_Software/ai-pet 制作这五张定稿及菜单的最小候选。仅带本次两票改动（五 PNG、署名、新增 Llama 与 Mistral 的精确角色定义），不整文件覆盖已装 main.js 的无关逻辑。验证候选 ASAR 条目及定稿哈希、EXE 内嵌 ASAR hash、unpacked 内容一致、包内加载与实际菜单（支持时），然后留下可恢复备份并仅重启桌宠，验证新 PID 和实际安装内容，失败恢复。全程保留用户数据，无代码写集、不改其他部署、不推远端；短回写。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-029 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-029
- Worker: w-approved-portraits-local
- Host: codex
- 派工时间: 2026-12-02T04:09:07.174Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
