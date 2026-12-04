# 修复子智能体展开后缺少收起按钮

> project-team 工作包 · id=w-m-subagent-overflow-collapse · role=L3_executor

你是命名 Worker 会话「修复子智能体展开后缺少收起按钮」（非 Router）。
已分派 Ticket T-070：修复子智能体展开后缺少收起按钮
目标/验收：CR-043 残留：实际展开 +11 后补同位置「收起」。按正在运行的安装版及主线定位按钮，保持置顶角色、溢出计数、布局、键盘与焦点。覆盖首点展开、收起、数据刷新和重复点击。只修这一个交互，提供当前实机版本来源、Electron 点击和回归证据，交可回滚本机更新候选。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-070 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-070
- Worker: w-m-subagent-overflow-collapse
- Host: codex
- 派工时间: 2026-12-03T05:20:20.764Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
