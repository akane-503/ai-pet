# HANDOFF — Worker 合并桌宠重复命中查询与 IPC
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"codex","kind":"ticket-dispatch","ticketId":"T-099","workerId":"w-m-v200-hit-test-cost","sessionLabel":"合并桌宠重复命中查询与 IPC","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-v200-hit-test-cost.md","takeover":"$takeover 合并桌宠重复命中查询与 IPC"} -->

> project-team-pm ticket dispatch · host=codex · ticket=T-099

## Takeover

```
$takeover 合并桌宠重复命中查询与 IPC
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「合并桌宠重复命中查询与 IPC」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-v200-hit-test-cost.md`

Ticket：T-099 — 合并桌宠重复命中查询与 IPC
Goal：复现窗口移动和状态回执重复查询，去重或合并无变化事件；保留透明区穿透、立绘/气泡交互、窗口移动和多缩放，用计数回归验证。实际安装保持退出。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
