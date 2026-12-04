# HANDOFF — Worker 修复值守条串用其他账户额度
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"codex","kind":"ticket-dispatch","ticketId":"T-023","workerId":"w-m-route-account-isolation","sessionLabel":"修复值守条串用其他账户额度","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-route-account-isolation.md","takeover":"$takeover 修复值守条串用其他账户额度"} -->

> project-team-pm ticket dispatch · host=codex · ticket=T-023

## Takeover

```
$takeover 修复值守条串用其他账户额度
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「修复值守条串用其他账户额度」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-route-account-isolation.md`

Ticket：T-023 — 修复值守条串用其他账户额度
Goal：CR-027。写集 src/main/{host-model,charrail,quota-route}.js 及 scripts/{test-panel-visual,test-data,test-portrait-state}.js。修模型继承、同立绘补值、普通无 Key 单源归属；保留已知账户、官方直连与真实模型切换，复跑专项与 npm test。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
