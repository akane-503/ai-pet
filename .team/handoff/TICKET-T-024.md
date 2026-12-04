# HANDOFF — Worker 修复驾驶舱验收台账归属和托盘计数
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"codex","kind":"ticket-dispatch","ticketId":"T-024","workerId":"w-m-cockpit-ack-isolation","sessionLabel":"修复驾驶舱验收台账归属和托盘计数","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-cockpit-ack-isolation.md","takeover":"$takeover 修复驾驶舱验收台账归属和托盘计数"} -->

> project-team-pm ticket dispatch · host=codex · ticket=T-024

## Takeover

```
$takeover 修复驾驶舱验收台账归属和托盘计数
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「修复驾驶舱验收台账归属和托盘计数」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-cockpit-ack-isolation.md`

Ticket：T-024 — 修复驾驶舱验收台账归属和托盘计数
Goal：CR-028。写集 src/main/{main,cockpit,team-radar}.js、scripts/test-module-tree.js。避免跨项目同号串台账或同票新提交继承旧结论；托盘分别正确显示待确认、卡住。兼容可证归属的历史台账，保留历史记录，专项与 npm test。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
