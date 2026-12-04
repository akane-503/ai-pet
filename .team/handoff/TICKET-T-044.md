# HANDOFF — Worker Cursor 会话按实际模型显示角色
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"codex","kind":"ticket-dispatch","ticketId":"T-044","workerId":"w-m-cursor-session-model","sessionLabel":"Cursor 会话按实际模型显示角色","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-cursor-session-model.md","takeover":"$takeover Cursor 会话按实际模型显示角色"} -->

> project-team-pm ticket dispatch · host=codex · ticket=T-044

## Takeover

```
$takeover Cursor 会话按实际模型显示角色
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「Cursor 会话按实际模型显示角色」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-cursor-session-model.md`

Ticket：T-044 — Cursor 会话按实际模型显示角色
Goal：先只读定位桌宠主气泡、值守条、面板里 Cursor 会话的模型和角色各取自哪里（PM status 把 cursor 固定映射为 grok/cursor-auto）；Cursor 会话用 Claude 时显示 Claude，模型未知时显示未知而不借用其他宿主；回归在册，npm test 全绿；PM 仓侧需改的写进缺口。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
