# HANDOFF — Worker 修复 T-053 后桌宠进程崩溃
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"dsh","kind":"ticket-dispatch","ticketId":"T-062","workerId":"w-修复-T-053-后桌宠进程崩溃","sessionLabel":"修复 T-053 后桌宠进程崩溃","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-修复-T-053-后桌宠进程崩溃.md","takeover":"/takeover 修复 T-053 后桌宠进程崩溃"} -->

> project-team-pm ticket dispatch · host=dsh · ticket=T-062

## Takeover

```
/takeover 修复 T-053 后桌宠进程崩溃
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「修复 T-053 后桌宠进程崩溃」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-修复-T-053-后桌宠进程崩溃.md`

Ticket：T-062 — 修复 T-053 后桌宠进程崩溃
Goal：本机装 T-055(main 3751f38) 后桌宠进程全部退出，回滚 before-t055 后稳定。基于 T-053 charrail.html/js 与 main 交互复现崩溃，抓主/渲染进程日志定位并修复；保留 T-053 白底锚定/白框跟随行为；跑 charrail 场景与 npm test；提交可回滚候选；不得再让主进程退出。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
