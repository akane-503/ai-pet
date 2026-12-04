# HANDOFF — Worker 验收通知气泡去掉复制指令
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"zcode","kind":"ticket-dispatch","ticketId":"T-013","workerId":"w-m-验收通知气泡去掉复制指令","sessionLabel":"验收通知气泡去掉复制指令","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-验收通知气泡去掉复制指令.md","takeover":"$takeover 验收通知气泡去掉复制指令"} -->

> project-team-pm ticket dispatch · host=zcode · ticket=T-013

## Takeover

```
$takeover 验收通知气泡去掉复制指令
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「验收通知气泡去掉复制指令」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-m-验收通知气泡去掉复制指令.md`

Ticket：T-013 — 验收通知气泡去掉复制指令
Goal：sponsor 时刻（sponsor-gate/deliverable-ready/returned）不出复制指令小气泡；侧边操作气泡仅在真有可点动作（如可「已交回」或进行中交接）时出现，纯通知不露；普通外部交接仍可复制提示词；回归在册；npm test 全绿

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
