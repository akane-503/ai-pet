# HANDOFF — Worker 协作进度看板
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"zcode","kind":"ticket-dispatch","ticketId":"T-016","workerId":"w-teamboard","sessionLabel":"协作进度看板","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-teamboard.md","takeover":"$takeover 协作进度看板"} -->

> project-team-pm ticket dispatch · host=zcode · ticket=T-016

## Takeover

```
$takeover 协作进度看板
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「协作进度看板」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-teamboard.md`

Ticket：T-016 — 协作进度看板（给用户看的可视化）
Goal：仓库 ai-pet（Electron，src/main 读 team status --json，src/renderer/moduletree.* 画模块树）。现有模块树只有状态色块，用户看不懂。project-team-pm 的 status --json 已新增 workers[]（ticketId,title,stage,host,character,hostHistory,rerouted,reason,conclusion,gap,run:{running,idleSec,stale,changedFiles,lastLine,tokensUsed,log,cwd}）与 hosts[]（host,character,state,headroom,note,free,model）。验收：1 改造 moduletree 为面向用户的协作看板：顶部一句话总进度（目标、完成 x/y、预计剩余）；中间每个在干活的工单显示宿主角色头像（复用桌宠现有角色素材）+ 标题 + 一行最新进展气泡 + 心跳（活跃/空闲 N 分钟/可能卡住 用颜色与文字）+ 改派轨迹（角色 A→B 接力）；底部各 AI 额度条与成本；2 文案全中文、面向非技术用户，不出现 ticketId/JSON 字段名，长文本截断；3 点击工单可打开其日志或工作树目录；4 每 15 秒刷新、无数据/CLI 缺失有空状态；5 截图 3 张存 out/teamboard/ 并补测试（scripts 下现有 test 不回退）。不要改桌宠主窗与气泡模块。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
