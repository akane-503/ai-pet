# HANDOFF — Worker 额度状态一致性
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"codex","kind":"ticket-dispatch","ticketId":"T-004","workerId":"w-m-quota-state","sessionLabel":"额度状态一致性","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-quota-state.md","takeover":"$takeover 额度状态一致性"} -->

> project-team-pm ticket dispatch · host=codex · ticket=T-004

## Takeover

```
$takeover 额度状态一致性
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「额度状态一致性」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-quota-state.md`

Ticket：T-004 — 额度状态一致性
Goal：P1。核对常用额度来源，桌宠气泡与快捷面板一致区分有效零、缺字段、凭证失效、限流和网络失败 5 种状态。失败结果误显示为 0% 的次数为 0。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
