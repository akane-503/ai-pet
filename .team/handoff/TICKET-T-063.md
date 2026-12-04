# HANDOFF — Worker 本机更新：崩溃修复 + 确认入口 + 立绘归属
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"dsh","kind":"ticket-dispatch","ticketId":"T-063","workerId":"w-本机更新：崩溃修复-+-确认入口-+-立绘归属","sessionLabel":"本机更新：崩溃修复 + 确认入口 + 立绘归属","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-本机更新：崩溃修复-+-确认入口-+-立绘归属.md","takeover":"/takeover 本机更新：崩溃修复 + 确认入口 + 立绘归属"} -->

> project-team-pm ticket dispatch · host=dsh · ticket=T-063

## Takeover

```
/takeover 本机更新：崩溃修复 + 确认入口 + 立绘归属
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「本机更新：崩溃修复 + 确认入口 + 立绘归属」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-本机更新：崩溃修复-+-确认入口-+-立绘归属.md`

Ticket：T-063 — 本机更新：崩溃修复 + 确认入口 + 立绘归属
Goal：基于 main 0112d03 构建本机候选，覆盖 E:/06_Software/ai-pet；包含 T-053 白底锚定、T-056 确认入口/立绘归属、T-057 env 原生路由、T-062 koffi 崩溃修复；核对 EXE/ASAR、koffi/winsnap、charrail 12+9 与 20 分钟压力；备份后用干净环境仅重启桌宠并验证 15 分钟不退出；失败恢复，不推远端；实机观感留人工。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
