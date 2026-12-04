# HANDOFF — Worker 本机更新：接手/转接卡住修复
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"dsh","kind":"ticket-dispatch","ticketId":"T-069","workerId":"w-本机更新：接手-转接卡住修复","sessionLabel":"本机更新：接手/转接卡住修复","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-本机更新：接手-转接卡住修复.md","takeover":"/takeover 本机更新：接手_转接卡住修复"} -->

> project-team-pm ticket dispatch · host=dsh · ticket=T-069

## Takeover

```
/takeover 本机更新：接手_转接卡住修复
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「本机更新：接手/转接卡住修复」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-本机更新：接手-转接卡住修复.md`

Ticket：T-069 — 本机更新：接手/转接卡住修复
Goal：基于 main 3f092b6 构建本机候选，覆盖 E:/06_Software/ai-pet；包含 T-068 交接枚举/会话扫描 worker + 超时降级；核对 EXE/ASAR、koffi/winsnap、接手菜单 23~46ms、无冻结、20 分钟压力；备份后用干净环境仅重启桌宠并验证 15 分钟；失败恢复，不推远端；实机观感留人工。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
