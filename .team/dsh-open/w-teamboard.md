# 协作进度看板

> project-team 工作包 · id=w-teamboard · role=L3_executor

你是命名 Worker 会话「协作进度看板」（非 Router）。
已分派 Ticket T-016：协作进度看板（给用户看的可视化）
目标/验收：仓库 ai-pet（Electron，src/main 读 team status --json，src/renderer/moduletree.* 画模块树）。现有模块树只有状态色块，用户看不懂。project-team-pm 的 status --json 已新增 workers[]（ticketId,title,stage,host,character,hostHistory,rerouted,reason,conclusion,gap,run:{running,idleSec,stale,changedFiles,lastLine,tokensUsed,log,cwd}）与 hosts[]（host,character,state,headroom,note,free,model）。验收：1 改造 moduletree 为面向用户的协作看板：顶部一句话总进度（目标、完成 x/y、预计剩余）；中间每个在干活的工单显示宿主角色头像（复用桌宠现有角色素材）+ 标题 + 一行最新进展气泡 + 心跳（活跃/空闲 N 分钟/可能卡住 用颜色与文字）+ 改派轨迹（角色 A→B 接力）；底部各 AI 额度条与成本；2 文案全中文、面向非技术用户，不出现 ticketId/JSON 字段名，长文本截断；3 点击工单可打开其日志或工作树目录；4 每 15 秒刷新、无数据/CLI 缺失有空状态；5 截图 3 张存 out/teamboard/ 并补测试（scripts 下现有 test 不回退）。不要改桌宠主窗与气泡模块。
第一步：team status --json；只在租约路径内改文件并 report。
不要 push，不要合 main。提交信息由管理员收口。
回写只许一行：team ticket report --id T-016 --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径
禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。
做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。

## Router 派工（只读）

- Ticket: T-016
- Worker: w-teamboard
- Host: zcode
- 派工理由: 选 Zcode（智谱 GLM）：擅长[文案、render]，免费体验套餐约 3.0 亿 token（另：每周 积分已用 100%，重置前恢复），预估 ¥0；跳过 codex：5小时已用 99%，重置前恢复
- 派工时间: 2026-11-29T12:41:26.965Z

本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。


读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。
