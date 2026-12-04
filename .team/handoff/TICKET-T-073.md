# HANDOFF — Worker 小气泡显示时主气泡让位
<!-- ai-pet-project:{"root":"D:\\01_Projects\\Active\\ai-pet"} -->
<!-- ai-pet-handoff:{"host":"dsh","kind":"ticket-dispatch","ticketId":"T-073","workerId":"w-小气泡显示时主气泡让位","sessionLabel":"小气泡显示时主气泡让位","promptPath":"D:/01_Projects/Active/ai-pet/.team/dsh-open/w-小气泡显示时主气泡让位.md","takeover":"/takeover 小气泡显示时主气泡让位"} -->

> project-team-pm ticket dispatch · host=dsh · ticket=T-073

## Takeover

```
/takeover 小气泡显示时主气泡让位
```

## 请新开 Worker 会话粘贴

在宿主里**新开**名为「小气泡显示时主气泡让位」的 Worker 会话（不要在 Router/$pm 会话里继续实现），
打开并粘贴：`D:/01_Projects/Active/ai-pet/.team/dsh-open/w-小气泡显示时主气泡让位.md`

Ticket：T-073 — 小气泡显示时主气泡让位
Goal：按用户要求：ziagent 小气泡/悬停卡显示期间主气泡不出现（让位）；卡片收起后主气泡恢复或补显；事件气泡不能丢，排队到卡片收起后显示；极端同显时再兜底避让。压缩悬停卡信息层级。覆盖 hover/pin、气泡超时、长文本、多宿主、100/125/150% DPI；前后截图与 npm test 全绿。截图 .team/local/evidence/T-070-user-screenshot.png。

Router 只盯 status / ask-sponsor；实现由本 Worker 完成。
