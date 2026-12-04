# HANDOFF — Worker 中转站无余额时显示累计已用
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"dsh","kind":"ticket-dispatch","ticketId":"T-065","workerId":"w-中转站无余额时显示累计已用","sessionLabel":"中转站无余额时显示累计已用","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-中转站无余额时显示累计已用.md","takeover":"/takeover 中转站无余额时显示累计已用"} -->

> project-team-pm ticket dispatch · host=dsh · ticket=T-065

## Takeover

```
/takeover 中转站无余额时显示累计已用
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「中转站无余额时显示累计已用」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-中转站无余额时显示累计已用.md`

Ticket：T-065 — 中转站无余额时显示累计已用
Goal：newapi 中转站返回 unlimited/balance=null 但有 usedTotal 时，额度页卡片/气泡应显示累计已用 usedTotal + 来源域名 + 该站不提供剩余余额，不得显示不可查询或空；与当前工具气泡口径一致；覆盖 unlimited、有余额、usedTotal 缺失、网络失败；回归在册；npm test 全绿。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
