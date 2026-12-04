# HANDOFF — Worker 修复接手/转接卡住
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"dsh","kind":"ticket-dispatch","ticketId":"T-068","workerId":"w-修复接手-转接卡住","sessionLabel":"修复接手/转接卡住","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-修复接手-转接卡住.md","takeover":"/takeover 修复接手_转接卡住"} -->

> project-team-pm ticket dispatch · host=dsh · ticket=T-068

## Takeover

```
/takeover 修复接手_转接卡住
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「修复接手/转接卡住」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-修复接手-转接卡住.md`

Ticket：T-068 — 修复接手/转接卡住
Goal：本机 main 90e17d6 点击接手/转接后动作无响应、卡住。重点排查 T-062 koffi 窗口枚举在目标查找时是否阻塞、T-058 harness/handoff 源逻辑、目标启动 await 无超时。要求窗口枚举/目标等待加超时与降级，失败出错误气泡而不是卡住；覆盖 Cursor/Claude/ZCode 目标、无窗口、工具未启动；回归与真实操作证据；npm test 全绿。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
