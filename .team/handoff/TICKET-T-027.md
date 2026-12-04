# HANDOFF — Worker 更新本机桌宠并验证新版小气泡
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"codex","kind":"ticket-dispatch","ticketId":"T-027","workerId":"w-m-charrail-local-release","sessionLabel":"更新本机桌宠并验证新版小气泡","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-charrail-local-release.md","takeover":"$takeover 更新本机桌宠并验证新版小气泡"} -->

> project-team-pm ticket dispatch · host=codex · ticket=T-027

## Takeover

```
$takeover 更新本机桌宠并验证新版小气泡
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「更新本机桌宠并验证新版小气泡」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-charrail-local-release.md`

Ticket：T-027 — 更新本机桌宠并验证新版小气泡
Goal：待 main 合入后基于已装 1.3.8 生成候选，仅更新三项已验改动。核对 EXE/ASAR、包内渲染和原生模块，备份后只重启 ai-pet；验证实际进程与产物，失败则恢复。无代码写集，不推远端。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
